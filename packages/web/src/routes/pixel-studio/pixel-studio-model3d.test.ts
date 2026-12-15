import { describe, expect, it } from 'vitest'
import type { PixelMesh, PixelStyle } from '@open-mercato/cezar-api-client'

import {
  anchorsPayload,
  cameraDirection,
  headingOf,
  heroPose,
  heroProblem,
  imagePoint,
  meshBuffers,
  meshRadius,
  modelQa,
  newHero,
  nextAnchor,
  nodeMatrix,
  poseNames,
  previewHeadings,
  styleCamera,
} from './pixel-studio-model3d'

// Fork feature: Pixel Studio "Model 3D -> klatki" (D-206). Author: Skorowid.

const sedan = { id: 'sedan', kind: 'vehicle', anchors: ['headL', 'headR', 'tailL', 'tailR'], poses: [] }
const mesh: PixelMesh = {
  schema: 'pixelforge.mesh/1', template: 'humanoid', kind: 'character', parts: {},
  nodes: [
    { name: 'torso', positions: [0, 0, 0, 1, 0, 0, 0, 2, 0, 9, 9], material: [5, 5, 9] },
    { name: 'empty', positions: [0, 0] },
  ],
  poses: { walk: [[[1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.5, 0, 0, 1]], [[1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0]]] },
}

describe('model3d form logic', () => {
  it('maps a click on a scaled image to natural pixels, clamped', () => {
    const rect = { left: 10, top: 20, width: 200, height: 100 }
    expect(imagePoint(110, 70, rect, { width: 400, height: 200 })).toEqual([200, 100])
    expect(imagePoint(0, 0, rect, { width: 400, height: 200 })).toEqual([0, 0])
    expect(imagePoint(500, 500, rect, { width: 400, height: 200 })).toEqual([399, 199])
  })
  it('walks to the next unset anchor', () => {
    expect(nextAnchor(['a', 'b', 'c'], { a: [1, 1] }, 'a')).toBe('b')
    expect(nextAnchor(['a', 'b'], { a: [1, 1], b: [2, 2] }, 'b')).toBe('b')
  })
  it('explains what a hero still needs', () => {
    expect(heroProblem(newHero(), 0)).toMatch(/choose or upload/)
    const h = { ...newHero(), ref: 'upload:h.png', anchors: { a: [1, 1] as [number, number], b: [2, 2] as [number, number] } }
    expect(heroProblem(h, 1)).toBe('hero 2: click at least 3 anchors (2 so far)')
    const ready = { ...h, anchors: { ...h.anchors, c: [3, 3] as [number, number] } }
    expect(heroProblem(ready, 0)).toBeNull()
    expect(heroProblem({ ...ready, el: '95' }, 0)).toMatch(/elevation/)
    expect(heroProblem({ ...ready, ppm: '-1' }, 0)).toMatch(/px per metre/)
  })
  it('builds the pixelforge.anchors/1 payload with template anchors only, in template order', () => {
    const hero = { ref: 'job1/out/frames/h04.png', url: '', yaw: 90, el: '40', ppm: '', anchors: { tailL: [9, 9] as [number, number], headL: [1, 2] as [number, number], roof: [5, 5] as [number, number] } }
    const payload = anchorsPayload('sedan', [hero], sedan)
    expect(payload).toEqual({ schema: 'pixelforge.anchors/1', template: 'sedan', heroes: [{ image: 'job1/out/frames/h04.png', yaw_deg: 90, el: 40, anchors: { headL: [1, 2], tailL: [9, 9] } }] })
    expect(Object.keys(payload.heroes[0]!.anchors)).toEqual(['headL', 'tailL'])
    expect(anchorsPayload('sedan', [{ ...hero, el: '', ppm: '38.5' }]).heroes[0]).toMatchObject({ ppm: 38.5, anchors: { roof: [5, 5] } })
  })
  it('reads the style camera with the PixelForge default', () => {
    expect(styleCamera(undefined)).toEqual({ az: 0, el: 55 })
    expect(styleCamera({ camera: { az: 9, el: 40 } } as unknown as PixelStyle)).toEqual({ az: 9, el: 40 })
    expect(styleCamera({ camera: { name: 'x' } } as unknown as PixelStyle)).toEqual({ az: 0, el: 55 })
  })
  it('spreads preview headings and frame headings', () => {
    expect(previewHeadings(45)).toEqual([45, 135, 225, 315])
    expect(previewHeadings(-90)).toEqual([270, 0, 90, 180])
    expect(headingOf(4, 32)).toBe(45)
    expect(headingOf(-1, 8)).toBe(315)
  })
  it('puts the az 0 camera south of the model, looking down', () => {
    const [x, y, z] = cameraDirection(0, 90)
    expect([Math.round(x * 1e6), y, Math.round(z * 1e6)]).toEqual([0, 1, 0])
    const d = cameraDirection(90, 0)
    expect(d.map((v) => Math.round(v * 1e6) / 1e6)).toEqual([1, 0, 0])
  })
})

describe('model3d mesh helpers', () => {
  it('builds whole-triangle buffers with material colours and skips empty nodes', () => {
    const b = meshBuffers(mesh)
    expect(b).toHaveLength(1)
    expect(b[0]!.positions).toHaveLength(9)
    expect(b[0]!.normals).toBeNull()
    expect(Array.from(b[0]!.colors.slice(0, 3)).map((v) => Math.round(v * 100))).toEqual([93, 70, 55])
    // unknown material index -> paint colour
    expect(Array.from(b[0]!.colors.slice(6, 9)).map((v) => Math.round(v * 100))).toEqual([55, 60, 68])
  })
  it('reads pose matrices, wrapping frames and rejecting malformed ones', () => {
    expect(poseNames(mesh)).toEqual(['walk'])
    expect(nodeMatrix(mesh, null, 0, 0)).toBeNull()
    expect(nodeMatrix(mesh, 'walk', 0, 0)?.[12]).toBe(0.5)
    expect(nodeMatrix(mesh, 'walk', 2, 0)?.[12]).toBe(0.5)
    expect(nodeMatrix(mesh, 'walk', 1, 0)).toBeNull()
    expect(nodeMatrix(mesh, 'run', 0, 0)).toBeNull()
    expect(meshRadius(mesh)).toBe(2)
    expect(heroPose(mesh)).toBeNull()
    expect(heroPose({ ...mesh, hero_pose: ['walk', 1] })).toEqual({ pose: 'walk', frame: 1 })
    expect(heroPose({ ...mesh, hero_pose: ['rest', 0] })).toBeNull()
  })
})

describe('model3d QA gate', () => {
  it('reads drift rows, limits, lamp flips and paint-over results', () => {
    const qa = modelQa({
      part_drift_max_px: 3, drift_limit_px: 2,
      part_drift: [{ part: 'wheel0', max_px: 1, frames_used: 32 }, { part: 'body', max_px: 3, frames_used: 32 }, { nope: 1 }],
      size_drift_max: 0.02, lamp_flipped: ['h17'],
      paintover: { frames: [{ frame: 'h00', iou: 0.97, bbox_delta_px: 1, lamp_offset_px: 0, accepted: true }, { frame: 'h01', iou: 0.8, accepted: false }], rejected: ['h01'] },
      fit_error_px: { rms: 0.812, max: 1.5 }, passed: false,
    })
    expect(qa.drift).toEqual([{ part: 'body', maxPx: 3, framesUsed: 32, ok: false }, { part: 'wheel0', maxPx: 1, framesUsed: 32, ok: true }])
    expect(qa).toMatchObject({ driftMax: 3, driftLimit: 2, driftOk: false, sizeDrift: 0.02, sizeOk: true, lampFlipped: ['h17'], passed: false, fitError: 'rms 0.81 · max 1.5' })
    expect(qa.paintover).toMatchObject({ accepted: 1, rejected: ['h01'] })
    expect(qa.paintover?.rows[1]).toEqual({ frame: 'h01', iou: 0.8, bboxDeltaPx: null, lampOffsetPx: null, accepted: false })
  })
  it('reads PixelForge\'s own shape: paint-over rows keyed by frame, size_limit, null drift rows, other gates', () => {
    const qa = modelQa({
      part_drift: [{ part: 'lampL', max_px: null, frames_used: 1, pairs: 0 }, { part: 'wheel0', max_px: 0.4, frames_used: 32 }],
      part_drift_max_px: 0.4, drift_limit_px: 2, size_drift_max: 0.06, size_limit: 0.05, lamp_flipped: [],
      binary_alpha: true, fringe_px: 0, scaling_ok: true, fit_error_px: { rms: 0.712, max: 0.86 },
      paintover: { frames: { h00: { iou: 0.97, bbox_delta_px: 1, lamp_offset_px: null, lamps_missing: 0, accepted: true }, h01: { iou: 0.5, bbox_delta_px: 9, accepted: false } }, rejected: ['h01'], painted: 2, accepted: 1 },
      passed: false,
    })
    expect(qa.drift).toEqual([{ part: 'wheel0', maxPx: 0.4, framesUsed: 32, ok: true }, { part: 'lampL', maxPx: null, framesUsed: 1, ok: true }])
    expect(qa).toMatchObject({ driftMax: 0.4, driftOk: true, sizeLimit: 0.05, sizeOk: false, binaryAlpha: true, fringePx: 0, scalingOk: true, fitError: 'rms 0.71 · max 0.86' })
    expect(qa.paintover).toMatchObject({ accepted: 1, rejected: ['h01'] })
    expect(qa.paintover?.rows.map((r) => r.frame)).toEqual(['h00', 'h01'])
  })
  it('accepts a bare paint-over list and an empty qa', () => {
    expect(modelQa({ paintover: [{ frame: 'h00', accepted: false }] }).paintover).toMatchObject({ accepted: 0, rejected: ['h00'] })
    expect(modelQa({})).toMatchObject({ drift: [], driftMax: null, driftOk: null, sizeOk: null, lampFlipped: [], paintover: null, fitError: null, passed: null })
    expect(modelQa({ part_drift: [{ part: 'a', max_px: 2.5 }] })).toMatchObject({ driftMax: 2.5, driftOk: false })
  })
})
