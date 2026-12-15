import type { PixelBuilding, PixelBuilding3d, PixelBuildingPaint, PixelBuildingSpec } from '@open-mercato/cezar-api-client'

/**
 * Pure helpers of "Budynek 3D -> sciany" (fork; docs/skorowidny-cezar/pixel-studio.md; PS-13, D-250): the
 * `brinkrunners.building3d/0.1` document as textured quads for the three.js preview, texel density per face,
 * the QA badges (roof visible, seams, texel density, contract §4.3) and paint progress.
 *
 * Author: Skorowid
 */

/** Contract §1-§2: depth z (world px) is round(z·k) texels, k = 7/8 (T-371). */
export const DEPTH_K = 7 / 8
export const kz = (z: number): number => Math.round(z * DEPTH_K)

export type Vec3 = [number, number, number]
export interface Quad {
  /** `<tier>.<face>` or `<card>.face`. */
  name: string
  /** Corners in texture order: top-left, top-right, bottom-right, bottom-left. World: x right, y up, z toward the viewer (front = 0). */
  corners: [Vec3, Vec3, Vec3, Vec3]
  /** Atlas rect x, y, w, h. */
  rect: [number, number, number, number]
}

/**
 * Tier boxes and cards as quads (§2 orientation): front row 0 = top; top row 0 = back; left col 0 = back;
 * right col 0 = front. z is measured from the front, so the front of the footprint is world z = 0.
 */
export function building3dQuads(doc: PixelBuilding3d): Quad[] {
  const quads: Quad[] = []
  const Z = (z: number) => (z === 0 ? 0 : -z) // world z of a depth from the front; never -0
  for (const t of doc.tiers) {
    const [x0, x1] = t.x
    const [zf, zb] = t.z
    const [h0, h1] = t.h
    const f = t.faces
    quads.push({ name: `${t.id}.front`, rect: f.front, corners: [[x0, h1, Z(zf)], [x1, h1, Z(zf)], [x1, h0, Z(zf)], [x0, h0, Z(zf)]] })
    quads.push({ name: `${t.id}.top`, rect: f.top, corners: [[x0, h1, Z(zb)], [x1, h1, Z(zb)], [x1, h1, Z(zf)], [x0, h1, Z(zf)]] })
    if (f.left) quads.push({ name: `${t.id}.left`, rect: f.left, corners: [[x0, h1, Z(zb)], [x0, h1, Z(zf)], [x0, h0, Z(zf)], [x0, h0, Z(zb)]] })
    if (f.right) quads.push({ name: `${t.id}.right`, rect: f.right, corners: [[x1, h1, Z(zf)], [x1, h1, Z(zb)], [x1, h0, Z(zb)], [x1, h0, Z(zf)]] })
  }
  for (const c of doc.cards ?? []) {
    const [x0, x1] = c.x
    const [h0, h1] = c.h
    quads.push({ name: `${c.id}.face`, rect: c.face, corners: [[x0, h1, Z(c.z)], [x1, h1, Z(c.z)], [x1, h0, Z(c.z)], [x0, h0, Z(c.z)]] })
  }
  return quads
}

export interface QuadBuffers {
  positions: Float32Array
  uvs: Float32Array
  indices: Uint32Array
}

/** One indexed geometry for all quads; UVs for a texture loaded with flipY (v = 1 at the atlas top). */
export function quadBuffers(quads: readonly Quad[], atlas: readonly [number, number]): QuadBuffers {
  const [W, H] = atlas
  const positions = new Float32Array(quads.length * 12)
  const uvs = new Float32Array(quads.length * 8)
  const indices = new Uint32Array(quads.length * 6)
  quads.forEach((q, i) => {
    q.corners.forEach((c, j) => positions.set(c, i * 12 + j * 3))
    const [x, y, w, h] = q.rect
    const u0 = x / W
    const u1 = (x + w) / W
    const v0 = 1 - y / H
    const v1 = 1 - (y + h) / H
    uvs.set([u0, v0, u1, v0, u1, v1, u0, v1], i * 8)
    const b = i * 4
    indices.set([b, b + 3, b + 2, b, b + 2, b + 1], i * 6)
  })
  return { positions, uvs, indices }
}

/** Footprint centre and size, for framing the camera. */
export function buildingBounds(doc: PixelBuilding3d): { center: Vec3; radius: number } {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, h1 = 0
  for (const t of doc.tiers) {
    x0 = Math.min(x0, t.x[0]); x1 = Math.max(x1, t.x[1])
    z0 = Math.min(z0, t.z[0]); z1 = Math.max(z1, t.z[1])
    h1 = Math.max(h1, t.h[1])
  }
  for (const c of doc.cards ?? []) h1 = Math.max(h1, c.h[1])
  if (!Number.isFinite(x0)) return { center: [0, 0, 0], radius: 1 }
  const center: Vec3 = [(x0 + x1) / 2, h1 / 2, -(z0 + z1) / 2]
  return { center, radius: Math.max(1, Math.hypot(x1 - x0, h1, z1 - z0) / 2) }
}

export interface TexelDensity {
  /** Per face: texels per world unit across and down (1 = contract density). */
  faces: Array<{ name: string; across: number; down: number }>
  ok: boolean
  min: number
  max: number
}

/**
 * Texel density against the contract units: front w = x extent and h = height; top w = x extent and h = kz(depth);
 * sides w = kz(depth) and h = height. A face is right when each side is within one texel.
 */
export function texelDensity(doc: PixelBuilding3d): TexelDensity {
  const faces: TexelDensity['faces'] = []
  let ok = true
  const add = (name: string, rect: readonly number[] | undefined, across: number, down: number) => {
    if (!rect || across <= 0 || down <= 0) return
    const [, , w, h] = rect as [number, number, number, number]
    faces.push({ name, across: w / across, down: h / down })
    if (Math.abs(w - across) > 1 || Math.abs(h - down) > 1) ok = false
  }
  for (const t of doc.tiers) {
    const width = t.x[1] - t.x[0]
    const depth = kz(t.z[1] - t.z[0])
    const height = t.h[1] - t.h[0]
    add(`${t.id}.front`, t.faces.front, width, height)
    add(`${t.id}.top`, t.faces.top, width, depth)
    add(`${t.id}.left`, t.faces.left, depth, height)
    add(`${t.id}.right`, t.faces.right, depth, height)
  }
  const values = faces.flatMap((f) => [f.across, f.down])
  return { faces, ok: ok && faces.length > 0, min: values.length ? Math.min(...values) : 0, max: values.length ? Math.max(...values) : 0 }
}

export type BadgeState = 'pass' | 'fail' | 'unknown'
export interface QaBadge {
  id: 'roof' | 'seams' | 'texel' | 'contract' | 'provenance'
  label: string
  state: BadgeState
  detail: string
}

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

/** The badges of one building: from the last guide / faces / export answers and the exported document. */
export function buildingQaBadges(building: PixelBuilding | null | undefined, doc: PixelBuilding3d | null | undefined): QaBadge[] {
  const guideQa = rec(building?.steps.guide?.result.qa)
  const facesQa = rec(building?.steps.faces?.result.roof_visible)
  const roof = Object.keys(guideQa).length ? guideQa : facesQa
  const ratio = typeof roof.deck_ratio === 'number' ? roof.deck_ratio : null
  const fails = strings(roof.fails)
  const badges: QaBadge[] = [{
    id: 'roof',
    label: 'Roof visible',
    state: typeof roof.pass === 'boolean' ? (roof.pass ? 'pass' : 'fail') : 'unknown',
    detail: ratio === null ? 'run the guide' : `deck ratio ${ratio}${fails.length ? ` · ${fails.join(', ')}` : ''}`,
  }]
  const exported = building?.steps.export?.result
  const qa = rec(exported?.qa)
  const errors = strings(qa.errors)
  const seamErrors = errors.filter((e) => /^\((c|d)\)/.test(e))
  badges.push({
    id: 'seams',
    label: 'Seams',
    state: exported ? (seamErrors.length ? 'fail' : 'pass') : 'unknown',
    detail: exported ? (seamErrors.length ? seamErrors.join('; ') : 'pad ≥ 2 with duplicated edges, no overlapping rects') : 'run the export',
  })
  const density = doc ? texelDensity(doc) : null
  badges.push({
    id: 'texel',
    label: 'Texel density',
    state: density ? (density.ok ? 'pass' : 'fail') : 'unknown',
    detail: density ? `${density.min.toFixed(2)}-${density.max.toFixed(2)} texel/px (1 texel = 1 view px, depth ×7/8)` : 'run the export',
  })
  const contractErrors = strings(exported?.contract_errors)
  badges.push({
    id: 'contract',
    label: 'Contract §4.3',
    state: exported ? (exported.ok === true ? 'pass' : 'fail') : 'unknown',
    detail: exported
      ? [typeof qa.identical === 'number' ? `reference identical ${qa.identical}` : null, ...errors.filter((e) => !seamErrors.includes(e)), ...contractErrors].filter(Boolean).join('; ') || 'ok'
      : 'run the export',
  })
  if (exported && typeof exported.provenance === 'string') {
    badges.push({ id: 'provenance', label: exported.provenance === 'approved' ? 'Painted (approved)' : 'Placeholder', state: exported.provenance === 'approved' ? 'pass' : 'unknown', detail: exported.provenance === 'approved' ? 'reference and faces painted' : 'paint the faces and the roof, then export again' })
  }
  return badges
}

export interface PaintProgress { total: number; done: number; failed: number; running: number }

export function paintProgress(paint: PixelBuildingPaint | undefined): PaintProgress {
  const tiles = paint?.tiles ?? []
  const done = tiles.filter((t) => t.status === 'done').length
  const failed = tiles.filter((t) => t.status === 'failed' || t.status === 'cancelled').length
  return { total: tiles.length, done, failed, running: tiles.length - done - failed }
}

/** Part names of a spec, bottom to top, for the Part select (tiers without a part are listed by index). */
export function specParts(spec: PixelBuildingSpec | undefined): Array<{ value: string; label: string }> {
  return (spec?.tiers ?? []).map((t, i) => ({ value: t.part && /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(t.part) ? t.part : String(i), label: t.part ?? `tier ${i}` }))
}

/** A default work-directory name for a spec: its file name. */
export function defaultBuildingName(spec: string): string {
  const name = spec.replace(/^upload:/, '').replace(/\.json$/, '').replace(/[^A-Za-z0-9_-]/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 64)
  return name && name !== 'specs' ? name : 'building'
}

/** Paintable faces of a faces step (ids from its answer), for the paint checkboxes. */
export function facesOf(building: PixelBuilding | null | undefined): string[] {
  return strings(building?.steps.faces?.result.faces)
}
