import { describe, expect, it } from 'vitest'
import type { PixelBuilding, PixelBuilding3d } from '@open-mercato/cezar-api-client'
import { buildingBounds, buildingQaBadges, building3dQuads, defaultBuildingName, facesOf, kz, paintProgress, quadBuffers, specParts, texelDensity } from './pixel-studio-building3d'

// Fork feature: Pixel Studio "Budynek 3D -> sciany" (PS-13, D-250; docs/skorowidny-cezar/pixel-studio.md). Author: Skorowid.

// TW-B-like: one 356 x 128 tier, 258 high; depth 128 -> 112 texels; one card above the roof
const doc: PixelBuilding3d = {
  schema: 'brinkrunners.building3d/0.1', id: 'TW-B', provenance: 'placeholder',
  atlas: { image: 'TW-B.png', size: [952, 617], pad: 2 },
  footprint: { w: 356, d: 128 },
  tiers: [{ id: 'body', x: [0, 356], z: [0, 128], h: [0, 258], faces: { front: [2, 2, 356, 258], top: [234, 264, 356, 112], left: [362, 2, 112, 258], right: [478, 2, 112, 258] } }],
  cards: [{ id: 'card0', x: [0, 356], z: 0, h: [640, 677], face: [2, 578, 356, 37] }],
}

const building = (patch: Partial<PixelBuilding['steps']> = {}, paint: PixelBuilding['paint'] = {}): PixelBuilding => ({ name: 'twb', updated: '', steps: patch, paint })
const step = (s: 'guide' | 'faces' | 'export', ok: boolean, result: Record<string, unknown>) => ({ step: s, ok, result, files: [], input: {}, at: '' })

describe('building3d quads', () => {
  it('maps every face with the contract orientation (front row 0 top, top row 0 back, left col 0 back, right col 0 front)', () => {
    const quads = building3dQuads(doc)
    expect(quads.map((q) => q.name)).toEqual(['body.front', 'body.top', 'body.left', 'body.right', 'card0.face'])
    const byName = Object.fromEntries(quads.map((q) => [q.name, q.corners]))
    expect(byName['body.front']).toEqual([[0, 258, 0], [356, 258, 0], [356, 0, 0], [0, 0, 0]])
    expect(byName['body.top']).toEqual([[0, 258, -128], [356, 258, -128], [356, 258, 0], [0, 258, 0]])
    expect(byName['body.left']![0]).toEqual([0, 258, -128])
    expect(byName['body.right']![0]).toEqual([356, 258, 0])
    expect(byName['card0.face']).toEqual([[0, 677, 0], [356, 677, 0], [356, 640, 0], [0, 640, 0]])
  })
  it('builds indexed buffers with flipY UVs from the atlas rects', () => {
    const b = quadBuffers(building3dQuads(doc).slice(0, 1), doc.atlas.size)
    expect(Array.from(b.positions.slice(0, 3))).toEqual([0, 258, 0])
    expect(Array.from(b.uvs)).toEqual([2 / 952, 1 - 2 / 617, 358 / 952, 1 - 2 / 617, 358 / 952, 1 - 260 / 617, 2 / 952, 1 - 260 / 617].map((v) => Math.fround(v)))
    expect(Array.from(b.indices)).toEqual([0, 3, 2, 0, 2, 1])
    expect(quadBuffers(building3dQuads(doc), doc.atlas.size).indices.length).toBe(30)
  })
  it('frames the building around its centre', () => {
    const { center, radius } = buildingBounds(doc)
    expect(center).toEqual([178, 677 / 2, -64])
    expect(radius).toBeGreaterThan(677 / 2)
    expect(buildingBounds({ ...doc, tiers: [], cards: [] })).toEqual({ center: [0, 0, 0], radius: 1 })
  })
})

describe('texel density', () => {
  it('is 1 texel per view px with depth x 7/8, within one texel', () => {
    expect(kz(128)).toBe(112)
    const d = texelDensity(doc)
    expect(d.ok).toBe(true)
    expect(d.faces).toHaveLength(4)
    expect(d.min).toBeCloseTo(1, 5)
    const stretched = texelDensity({ ...doc, tiers: [{ ...doc.tiers[0]!, faces: { ...doc.tiers[0]!.faces, top: [234, 264, 356, 128] } }] })
    expect(stretched.ok).toBe(false)
    expect(stretched.max).toBeCloseTo(128 / 112, 5)
  })
})

describe('QA badges', () => {
  it('reads roof visible, seams, texel density, contract and provenance', () => {
    expect(buildingQaBadges(null, null).map((b) => [b.id, b.state])).toEqual([['roof', 'unknown'], ['seams', 'unknown'], ['texel', 'unknown'], ['contract', 'unknown']])
    const good = buildingQaBadges(building({
      guide: step('guide', true, { qa: { pass: true, deck_ratio: 1.75, fails: [] } }),
      export: step('export', true, { id: 'TW-B', provenance: 'approved', ok: true, qa: { ok: true, errors: [], identical: 0.991 }, contract_errors: [] }),
    }), doc)
    expect(good.map((b) => [b.id, b.state])).toEqual([['roof', 'pass'], ['seams', 'pass'], ['texel', 'pass'], ['contract', 'pass'], ['provenance', 'pass']])
    expect(good[0]!.detail).toBe('deck ratio 1.75')
    expect(good[3]!.detail).toBe('reference identical 0.991')
    const bad = buildingQaBadges(building({
      faces: step('faces', false, { roof_visible: { pass: false, deck_ratio: 0.1, fails: ['deck_ratio'] } }),
      export: step('export', false, { provenance: 'placeholder', ok: false, qa: { errors: ['(c) body.front: pad is not the duplicated edge', '(e) reference render identical 0.9 < 0.98'] }, contract_errors: ['id required'] }),
    }), null)
    expect(bad.map((b) => [b.id, b.state])).toEqual([['roof', 'fail'], ['seams', 'fail'], ['texel', 'unknown'], ['contract', 'fail'], ['provenance', 'unknown']])
    expect(bad[0]!.detail).toBe('deck ratio 0.1 · deck_ratio')
    expect(bad[1]!.detail).toMatch(/^\(c\) body.front/)
    expect(bad[3]!.detail).toBe('(e) reference render identical 0.9 < 0.98; id required')
  })
})

describe('helpers', () => {
  it('counts paint progress, lists parts, faces and a default name', () => {
    const tile = (status: 'done' | 'failed' | 'queued' | 'pending' | 'cancelled') => ({ face: 'f', kind: 'roof', rect: [0, 0, 1, 1] as [number, number, number, number], source: 's', mask: 'm', jobId: 'j', status })
    expect(paintProgress(undefined)).toEqual({ total: 0, done: 0, failed: 0, running: 0 })
    expect(paintProgress({ target: 'faces', style: 's', at: '', tiles: [tile('done'), tile('failed'), tile('queued')] })).toEqual({ total: 3, done: 1, failed: 1, running: 1 })
    // pending tiles wait in the one-at-a-time queue; cancelled ones (the queue is gone) are over
    expect(paintProgress({ target: 'faces', style: 's', at: '', tiles: [tile('pending'), tile('cancelled')] })).toEqual({ total: 2, done: 0, failed: 1, running: 1 })
    expect(specParts({ name: 'tw-sky', id: 'TW-SKY', width_px: 384, parts: {}, tiers: [{ part: 'podium', height_px: 321 }, { part: 'shaft (proposal)', storeys: 4 }, {}] }))
      .toEqual([{ value: 'podium', label: 'podium' }, { value: '1', label: 'shaft (proposal)' }, { value: '2', label: 'tier 2' }])
    expect(defaultBuildingName('tw-b')).toBe('tw-b')
    expect(defaultBuildingName('upload:20261201-ab.json')).toBe('20261201-ab')
    expect(defaultBuildingName('')).toBe('building')
    expect(defaultBuildingName('specs')).toBe('building')
    expect(facesOf(building({ faces: step('faces', true, { faces: ['t0-roof', 3, 't0-side-w'] }) }))).toEqual(['t0-roof', 't0-side-w'])
  })
})
