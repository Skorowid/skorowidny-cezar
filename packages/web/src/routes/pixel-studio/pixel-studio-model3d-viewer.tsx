import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { PixelMesh } from '@open-mercato/cezar-api-client'
import { Button } from '@/components/ui/button'

import { cameraDirection, heroPose, meshBuffers, meshRadius, nodeMatrix, poseNames, previewHeadings } from './pixel-studio-model3d'

/**
 * Live three.js preview of a fitted `pixelforge.mesh/1` (fork; docs/skorowidny-cezar/pixel-studio.md, D-206):
 * orthographic style camera (az/el of the style profile), drag to orbit, heading slider, pose/frame for
 * characters and "Preview 4 headings" (four still renders at the style camera). three.js is loaded on
 * demand, so the page bundle does not grow; without WebGL the panel says so.
 *
 * Author: Skorowid
 */

type Three = typeof import('three')

interface Rig {
  three: Three
  renderer: import('three').WebGLRenderer
  scene: import('three').Scene
  group: import('three').Group
  meshes: import('three').Mesh[]
  radius: number
}

const SIZE: [number, number] = [384, 256]
const SHOT: [number, number] = [192, 128]
const KEY = 0x00ff00

export function ModelPreview({ mesh, camera, heading, onHeading, headings }: { mesh: PixelMesh; camera: { az: number; el: number }; heading: number; onHeading: (deg: number) => void; headings: number }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const rigRef = useRef<Rig | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [ready, setReady] = useState(false)
  const [view, setView] = useState(camera)
  const [pose, setPose] = useState<string | null>(() => heroPose(mesh)?.pose ?? null)
  const [frame, setFrame] = useState(() => heroPose(mesh)?.frame ?? 0)
  const [shots, setShots] = useState<Array<{ heading: number; url: string }>>([])
  const poses = useMemo(() => poseNames(mesh), [mesh])
  const frameCount = pose ? (mesh.poses?.[pose]?.length ?? 1) : 1
  const drag = useRef<{ x: number; y: number; az: number; el: number } | null>(null)

  useEffect(() => setView(camera), [camera])
  useEffect(() => {
    const h = heroPose(mesh)
    setPose(h?.pose ?? null)
    setFrame(h?.frame ?? 0)
  }, [mesh])

  // Build the scene once per mesh.
  useEffect(() => {
    let cancelled = false
    setReady(false)
    setShots([])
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
        setProblem('The 3D preview needs WebGL; the job itself renders headless in PixelForge.')
        return
      }
      renderer.setPixelRatio(1)
      renderer.setSize(SIZE[0], SIZE[1], false)
      const scene = new three.Scene()
      scene.add(new three.AmbientLight(0xffffff, 1.1))
      const sun = new three.DirectionalLight(0xffffff, 1.6)
      sun.position.set(-4, 10, 6) // light from the top-left of the screen
      scene.add(sun)
      const group = new three.Group()
      scene.add(group)
      const meshes: import('three').Mesh[] = []
      for (const b of meshBuffers(mesh)) {
        const geometry = new three.BufferGeometry()
        geometry.setAttribute('position', new three.BufferAttribute(b.positions, 3))
        geometry.setAttribute('color', new three.BufferAttribute(b.colors, 3))
        if (b.normals) geometry.setAttribute('normal', new three.BufferAttribute(b.normals, 3))
        else geometry.computeVertexNormals()
        const m = new three.Mesh(geometry, new three.MeshLambertMaterial({ vertexColors: true, side: three.DoubleSide }))
        m.name = b.name
        m.matrixAutoUpdate = false
        group.add(m)
        meshes.push(m)
      }
      for (const a of Object.values(mesh.anchors ?? {})) {
        if (a.p.length < 3) continue
        const dot = new three.Mesh(new three.SphereGeometry(0.05, 8, 6), new three.MeshBasicMaterial({ color: 0xff2e88 }))
        dot.position.set(a.p[0]!, a.p[1]!, a.p[2]!)
        group.add(dot)
      }
      rigRef.current = { three, renderer, scene, group, meshes, radius: meshRadius(mesh) }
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
          const mat = m.material as import('three').Material | undefined
          mat?.dispose?.()
        })
        rig.renderer.dispose()
      }
    }
  }, [mesh])

  const draw = (rig: Rig, az: number, el: number, deg: number, size: [number, number]) => {
    const { three, renderer, scene, group, meshes, radius } = rig
    meshes.forEach((m, i) => {
      const matrix = nodeMatrix(mesh, pose, frame, i)
      if (matrix) m.matrix.fromArray(matrix)
      else m.matrix.identity()
    })
    group.rotation.y = (-deg * Math.PI) / 180 // heading 0 = east, 90 = toward the viewer (PixelForge yaw)
    group.updateMatrixWorld(true)
    const aspect = size[0] / size[1]
    const half = radius * 1.15
    const cam = new three.OrthographicCamera(-half * aspect, half * aspect, half, -half, 0.1, radius * 20)
    const [x, y, z] = cameraDirection(az, el)
    cam.position.set(x * radius * 6, y * radius * 6 + radius * 0.3, z * radius * 6)
    cam.lookAt(0, radius * 0.3, 0)
    cam.updateProjectionMatrix()
    renderer.setSize(size[0], size[1], false)
    renderer.setClearColor(KEY, 1)
    renderer.render(scene, cam)
  }

  useEffect(() => {
    const rig = rigRef.current
    if (ready && rig) draw(rig, view.az, view.el, heading, SIZE)
  })

  const shootFour = () => {
    const rig = rigRef.current
    if (!rig) return
    const out = previewHeadings(heading).map((h) => {
      draw(rig, camera.az, camera.el, h, SHOT)
      return { heading: h, url: rig.renderer.domElement.toDataURL('image/png') }
    })
    setShots(out)
    draw(rig, view.az, view.el, heading, SIZE)
  }

  const onPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    drag.current = { x: e.clientX, y: e.clientY, az: view.az, el: view.el }
    e.currentTarget.setPointerCapture?.(e.pointerId)
  }
  const onPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const d = drag.current
    if (!d) return
    setView({ az: d.az - (e.clientX - d.x) * 0.5, el: Math.min(89, Math.max(1, d.el + (e.clientY - d.y) * 0.4)) })
  }
  const step = 360 / headings

  return (
    <div data-slot="pixel-model3d-preview" className="flex flex-col gap-2">
      {problem ? (
        <p role="status" className="text-xs text-soft-foreground">{problem}</p>
      ) : (
        <canvas
          ref={canvasRef}
          width={SIZE[0]}
          height={SIZE[1]}
          aria-label="3D preview"
          className="max-w-full cursor-grab rounded-sm"
          style={{ imageRendering: 'pixelated', touchAction: 'none' }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={() => { drag.current = null }}
        />
      )}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <label className="flex items-center gap-1">
          Heading
          <input aria-label="Heading" type="range" min={0} max={360 - step} step={step} value={heading} onChange={(e) => onHeading(Number(e.target.value))} />
          {Math.round(heading)}°
        </label>
        <span className="text-soft-foreground">camera az {Math.round(view.az)}° el {Math.round(view.el)}°</span>
        <Button type="button" variant="ghost" size="xs" onClick={() => setView(camera)}>Style camera</Button>
        {poses.length > 1 && (
          <label className="flex items-center gap-1">
            Pose
            <select aria-label="Pose" className="rounded-sm border border-border bg-background px-1 py-0.5 outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50" value={pose ?? ''} onChange={(e) => { setPose(e.target.value || null); setFrame(0) }}>
              <option value="">model rest</option>
              {poses.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </label>
        )}
        {pose && frameCount > 1 && (
          <label className="flex items-center gap-1">
            Frame
            <input aria-label="Pose frame" type="range" min={0} max={frameCount - 1} value={frame} onChange={(e) => setFrame(Number(e.target.value))} />
            {frame + 1}/{frameCount}
          </label>
        )}
        <Button type="button" variant="outline" size="xs" disabled={!ready} onClick={shootFour}>Preview 4 headings</Button>
      </div>
      {shots.length > 0 && (
        <ul data-slot="pixel-model3d-shots" className="flex flex-wrap gap-2">
          {shots.map((s) => (
            <li key={s.heading}>
              <figure className="flex flex-col gap-0.5 text-xs">
                <img src={s.url} alt={`heading ${s.heading}°`} width={SHOT[0]} height={SHOT[1]} style={{ imageRendering: 'pixelated' }} />
                <figcaption>{s.heading}°</figcaption>
              </figure>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
