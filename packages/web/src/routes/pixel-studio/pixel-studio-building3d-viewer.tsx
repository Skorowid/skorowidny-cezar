import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { PixelBuilding3d } from '@open-mercato/cezar-api-client'
import { Button } from '@/components/ui/button'

import { buildingBounds, building3dQuads, quadBuffers } from './pixel-studio-building3d'
import { cameraDirection } from './pixel-studio-model3d'

/**
 * three.js preview of an exported `brinkrunners.building3d/0.1` (fork; PS-13, D-250): tier boxes and cards
 * textured from the atlas with nearest sampling and an alpha test, orthographic camera at the contract angle
 * (el 55°), drag to orbit, yaw slider. Same on-demand three.js loading as the model3d preview.
 *
 * Author: Skorowid
 */

type Three = typeof import('three')

interface Rig {
  three: Three
  renderer: import('three').WebGLRenderer
  scene: import('three').Scene
  pivot: import('three').Group
  radius: number
}

const SIZE: [number, number] = [448, 448]
/** Contract §3 reference camera: θ 55°. */
export const BUILDING_CAMERA = { az: 0, el: 55 }

export function Building3dPreview({ doc, atlasUrl }: { doc: PixelBuilding3d; atlasUrl: string }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const rigRef = useRef<Rig | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [ready, setReady] = useState(false)
  const [view, setView] = useState(BUILDING_CAMERA)
  const [yaw, setYaw] = useState(0)
  const drag = useRef<{ x: number; y: number; az: number; el: number } | null>(null)

  useEffect(() => {
    let cancelled = false
    setReady(false)
    void (async () => {
      let three: Three
      try {
        three = await import('three')
      } catch {
        if (!cancelled) setProblem('three.js could not be loaded')
        return
      }
      if (cancelled || !canvasRef.current) return
      let renderer: import('three').WebGLRenderer
      try {
        renderer = new three.WebGLRenderer({ canvas: canvasRef.current, antialias: false, preserveDrawingBuffer: true })
      } catch {
        setProblem('The 3D preview needs WebGL; the export and its QA are done by PixelForge.')
        return
      }
      renderer.setPixelRatio(1)
      renderer.setSize(SIZE[0], SIZE[1], false)
      let texture: import('three').Texture
      try {
        texture = await new three.TextureLoader().loadAsync(atlasUrl)
      } catch {
        if (!cancelled) setProblem('the atlas image could not be loaded')
        renderer.dispose()
        return
      }
      if (cancelled) {
        texture.dispose()
        renderer.dispose()
        return
      }
      texture.magFilter = three.NearestFilter
      texture.minFilter = three.NearestFilter
      texture.generateMipmaps = false
      texture.colorSpace = three.SRGBColorSpace
      const scene = new three.Scene()
      const pivot = new three.Group()
      const group = new three.Group()
      pivot.add(group)
      scene.add(pivot)
      const b = quadBuffers(building3dQuads(doc), doc.atlas.size)
      const geometry = new three.BufferGeometry()
      geometry.setAttribute('position', new three.BufferAttribute(b.positions, 3))
      geometry.setAttribute('uv', new three.BufferAttribute(b.uvs, 2))
      geometry.setIndex(new three.BufferAttribute(b.indices, 1))
      // painted faces: unlit, binary alpha (contract §4.3 a)
      group.add(new three.Mesh(geometry, new three.MeshBasicMaterial({ map: texture, alphaTest: 0.5, side: three.DoubleSide })))
      const { center, radius } = buildingBounds(doc)
      group.position.set(-center[0], -center[1], -center[2])
      rigRef.current = { three, renderer, scene, pivot, radius }
      setProblem(null)
      setReady(true)
    })()
    return () => {
      cancelled = true
      const rig = rigRef.current
      rigRef.current = null
      if (rig) {
        rig.scene.traverse((o) => {
          const m = o as import('three').Mesh
          m.geometry?.dispose()
          const mat = m.material as import('three').MeshBasicMaterial | undefined
          mat?.map?.dispose()
          mat?.dispose?.()
        })
        rig.renderer.dispose()
      }
    }
  }, [doc, atlasUrl])

  useEffect(() => {
    const rig = rigRef.current
    if (!ready || !rig) return
    const { three, renderer, scene, pivot, radius } = rig
    pivot.rotation.y = (yaw * Math.PI) / 180
    const half = radius * 1.1
    const cam = new three.OrthographicCamera(-half, half, half, -half, 0.1, radius * 20)
    const [x, y, z] = cameraDirection(view.az, view.el)
    cam.position.set(x * radius * 6, y * radius * 6, z * radius * 6)
    cam.lookAt(0, 0, 0)
    cam.updateProjectionMatrix()
    renderer.setClearColor(0x000000, 0)
    renderer.render(scene, cam)
  })

  const onPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    drag.current = { x: e.clientX, y: e.clientY, az: view.az, el: view.el }
    e.currentTarget.setPointerCapture?.(e.pointerId)
  }
  const onPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const d = drag.current
    if (!d) return
    setView({ az: d.az - (e.clientX - d.x) * 0.5, el: Math.min(89, Math.max(1, d.el + (e.clientY - d.y) * 0.4)) })
  }

  return (
    <div data-slot="pixel-building3d-preview" className="flex flex-col gap-2">
      {problem ? (
        <p role="status" className="text-xs text-soft-foreground">{problem}</p>
      ) : (
        <canvas
          ref={canvasRef}
          width={SIZE[0]}
          height={SIZE[1]}
          aria-label="Building 3D preview"
          className="max-w-full cursor-grab rounded-sm"
          style={{ imageRendering: 'pixelated', touchAction: 'none', background: 'repeating-conic-gradient(var(--color-muted) 0% 25%, transparent 0% 50%) 50% / 16px 16px' }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={() => { drag.current = null }}
        />
      )}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <label className="flex items-center gap-1">
          Rotate
          <input aria-label="Rotate building" type="range" min={-180} max={180} step={5} value={yaw} onChange={(e) => setYaw(Number(e.target.value))} />
          {yaw}°
        </label>
        <span className="text-soft-foreground">camera el {Math.round(view.el)}°{ready ? '' : ' · loading'}</span>
        <Button type="button" variant="ghost" size="xs" onClick={() => { setView(BUILDING_CAMERA); setYaw(0) }}>Contract camera</Button>
      </div>
    </div>
  )
}
