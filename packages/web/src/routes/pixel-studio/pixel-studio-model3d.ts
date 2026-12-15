import type { PixelMesh, PixelModelAnchors, PixelModelTemplate, PixelStyle } from '@open-mercato/cezar-api-client'

/**
 * Pure logic of the "Model 3D -> klatki" tool (fork; docs/skorowidny-cezar/pixel-studio.md, D-205/D-206/D-207,
 * PixelForge `tools/pixelforge/docs/model3d.md`): hero anchors, the request, the style camera, mesh buffers for
 * the three.js preview and the QA gate shown in the Library.
 *
 * Author: Skorowid
 */

/** One hero painting in the form: where it comes from, how to show it and the clicked anchors (hero px). */
export interface HeroDraft {
  /** `upload:<name>` or `<jobId>/<job-relative path>`; '' until chosen. */
  ref: string
  /** URL the browser shows (object URL of the upload or the job file route). */
  url: string
  yaw: number
  /** Elevation override in degrees; '' = the style camera's. */
  el: string
  /** Hero pixels per metre; '' = keep the template proportions. */
  ppm: string
  anchors: Record<string, [number, number]>
}

export const MIN_ANCHORS = 3
export const MAX_HEROES = 8

export function newHero(yaw = 45): HeroDraft {
  return { ref: '', url: '', yaw, el: '', ppm: '', anchors: {} }
}

/** A click on the shown image as natural-image pixels (rounded, clamped inside the image). */
export function imagePoint(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
  natural: { width: number; height: number },
): [number, number] {
  const sx = rect.width > 0 ? natural.width / rect.width : 1
  const sy = rect.height > 0 ? natural.height / rect.height : 1
  const x = Math.round((clientX - rect.left) * sx)
  const y = Math.round((clientY - rect.top) * sy)
  return [Math.min(Math.max(x, 0), Math.max(natural.width - 1, 0)), Math.min(Math.max(y, 0), Math.max(natural.height - 1, 0))]
}

/** The next anchor to click: the first name of the template without a point, else the current one. */
export function nextAnchor(names: readonly string[], anchors: Record<string, unknown>, current: string): string {
  return names.find((n) => anchors[n] === undefined) ?? current
}

/** Why a hero is not ready yet, or null. */
export function heroProblem(hero: HeroDraft, i: number): string | null {
  if (!hero.ref) return `hero ${i + 1}: choose or upload an image`
  const n = Object.keys(hero.anchors).length
  if (n < MIN_ANCHORS) return `hero ${i + 1}: click at least ${MIN_ANCHORS} anchors (${n} so far)`
  if (hero.el !== '' && !(Number(hero.el) >= 0 && Number(hero.el) <= 90)) return `hero ${i + 1}: elevation must be 0..90`
  if (hero.ppm !== '' && !(Number(hero.ppm) > 0)) return `hero ${i + 1}: px per metre must be positive`
  return null
}

/** The `pixelforge.anchors/1` object the server resolves and writes as the job's anchors file. */
export function anchorsPayload(template: string, heroes: readonly HeroDraft[], template3d?: PixelModelTemplate): PixelModelAnchors {
  return {
    schema: 'pixelforge.anchors/1',
    template,
    heroes: heroes.map((h) => ({
      image: h.ref,
      yaw_deg: h.yaw,
      ...(h.el !== '' ? { el: Number(h.el) } : {}),
      ...(h.ppm !== '' ? { ppm: Number(h.ppm) } : {}),
      // only names of the template, in its order
      anchors: Object.fromEntries(
        Object.entries(h.anchors)
          .filter(([name]) => !template3d || template3d.anchors.includes(name))
          .sort(([a], [b]) => (template3d ? template3d.anchors.indexOf(a) - template3d.anchors.indexOf(b) : a.localeCompare(b))),
      ),
    })),
  }
}

/** Style camera (degrees) from the style profile; PixelForge's default is the city-v0 camera (az 0, el 55). */
export function styleCamera(style: PixelStyle | undefined): { az: number; el: number } {
  const az = style?.camera?.az
  const el = style?.camera?.el
  return { az: typeof az === 'number' && Number.isFinite(az) ? az : 0, el: typeof el === 'number' && Number.isFinite(el) ? el : 55 }
}

/** Headings for "preview 4 headings": the hero heading and three more, 90° apart. */
export function previewHeadings(yaw: number, n = 4): number[] {
  return Array.from({ length: n }, (_, i) => (((yaw + (360 / n) * i) % 360) + 360) % 360)
}

/** Heading of frame `i` of `count` (0 = east, counter-clockwise on screen as yaw grows toward the viewer). */
export function headingOf(i: number, count: number): number {
  return ((i % count) + count) % count * (360 / count)
}

/** Direction from the target to an orthographic camera at azimuth `az`, elevation `el` (three.js, y up). */
export function cameraDirection(az: number, el: number): [number, number, number] {
  const a = (az * Math.PI) / 180
  const e = (el * Math.PI) / 180
  return [Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)]
}

/** Flat colours per mesh material (0 paint, 1 tyre, 2 rim, 3 glass, 4 lamp, 5 skin); unknown = paint. */
export const MESH_MATERIAL_COLORS: ReadonlyArray<[number, number, number]> = [
  [0.55, 0.6, 0.68],
  [0.12, 0.12, 0.14],
  [0.78, 0.8, 0.84],
  [0.35, 0.65, 0.85],
  [1, 0.85, 0.35],
  [0.93, 0.7, 0.55],
]

export interface NodeBuffers {
  name: string
  positions: Float32Array
  normals: Float32Array | null
  colors: Float32Array
}

/** Per-node vertex buffers with material colours; nodes with no whole triangles are skipped. */
export function meshBuffers(mesh: PixelMesh): NodeBuffers[] {
  const out: NodeBuffers[] = []
  for (const node of mesh.nodes) {
    const count = Math.floor(node.positions.length / 9) * 3
    if (count === 0) continue
    const positions = Float32Array.from(node.positions.slice(0, count * 3))
    const normals = node.normals && node.normals.length >= count * 3 ? Float32Array.from(node.normals.slice(0, count * 3)) : null
    const colors = new Float32Array(count * 3)
    for (let v = 0; v < count; v++) {
      const c = MESH_MATERIAL_COLORS[node.material?.[v] ?? 0] ?? MESH_MATERIAL_COLORS[0]!
      colors.set(c, v * 3)
    }
    out.push({ name: node.name, positions, normals, colors })
  }
  return out
}

/** The pose the hero shows (`hero_pose: [name, frame]`), when the mesh names one. */
export function heroPose(mesh: PixelMesh): { pose: string; frame: number } | null {
  const h = mesh.hero_pose
  if (!Array.isArray(h) || typeof h[0] !== 'string' || !mesh.poses?.[h[0]]) return null
  return { pose: h[0], frame: typeof h[1] === 'number' ? h[1] : 0 }
}

/** Pose names of the mesh (characters); vehicles and props usually have only `rest`. */
export function poseNames(mesh: PixelMesh): string[] {
  return Object.keys(mesh.poses ?? {})
}

/** Column-major world matrix of node `i` in a pose frame, or null (= identity / rest pose). */
export function nodeMatrix(mesh: PixelMesh, pose: string | null, frame: number, i: number): number[] | null {
  if (!pose) return null
  const frames = mesh.poses?.[pose]
  const m = frames?.[((frame % (frames?.length || 1)) + (frames?.length || 1)) % (frames?.length || 1)]?.[i]
  return Array.isArray(m) && m.length === 16 && m.every((x) => Number.isFinite(x)) ? m : null
}

/** Largest distance of a vertex from the model origin (camera framing), at least 1 m. */
export function meshRadius(mesh: PixelMesh): number {
  let r = 1
  for (const node of mesh.nodes) {
    for (let k = 0; k + 2 < node.positions.length; k += 3) {
      r = Math.max(r, Math.hypot(node.positions[k]!, node.positions[k + 1]!, node.positions[k + 2]!))
    }
  }
  return r
}

// ---- QA gate (job.json `qa` of a model3d job) -------------------------------------------------------------

export interface ModelQa {
  drift: Array<{ part: string; maxPx: number | null; framesUsed: number | null; ok: boolean }>
  driftMax: number | null
  driftLimit: number
  driftOk: boolean | null
  sizeDrift: number | null
  sizeLimit: number
  sizeOk: boolean | null
  lampFlipped: string[]
  /** Other gates of docs/model3d.md §5: alpha 0/255, key fringe px, integer scaling. */
  binaryAlpha: boolean | null
  fringePx: number | null
  scalingOk: boolean | null
  paintover: { accepted: number; rejected: string[]; rows: Array<{ frame: string; iou: number | null; bboxDeltaPx: number | null; lampOffsetPx: number | null; accepted: boolean }> } | null
  fitError: string | null
  passed: boolean | null
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const fmt = (v: unknown): string => (typeof v === 'number' ? String(Math.round(v * 100) / 100) : typeof v === 'string' ? v : JSON.stringify(v))

/** Read the model3d QA keys (docs/model3d.md §5); missing keys stay null, nothing throws. */
export function modelQa(qa: Record<string, unknown>): ModelQa {
  const driftLimit = num(qa.drift_limit_px) ?? 2
  const sizeLimit = num(qa.size_limit) ?? num(qa.size_drift_limit) ?? 0.05
  const drift = (Array.isArray(qa.part_drift) ? qa.part_drift : [])
    .map((row) => (row && typeof row === 'object' ? (row as Record<string, unknown>) : {}))
    .filter((row) => typeof row.part === 'string' || typeof row.part === 'number')
    .map((row) => {
      const maxPx = num(row.max_px)
      return { part: String(row.part), maxPx, framesUsed: num(row.frames_used), ok: maxPx === null || maxPx <= driftLimit }
    })
    .sort((a, b) => (b.maxPx ?? -1) - (a.maxPx ?? -1))
  const driftMax = num(qa.part_drift_max_px) ?? drift[0]?.maxPx ?? null
  const sizeDrift = num(qa.size_drift_max)
  let paintover: ModelQa['paintover'] = null
  const po = qa.paintover
  if (po && typeof po === 'object') {
    // PixelForge: {frames: {<frame>: row}, rejected, accepted, painted}; a list of rows with `frame` is read too
    const frames = Array.isArray(po) ? po : (po as { frames?: unknown }).frames
    const list: Array<[string | null, unknown]> = Array.isArray(frames)
      ? frames.map((r) => [null, r])
      : frames && typeof frames === 'object' ? Object.entries(frames as Record<string, unknown>) : []
    const rows = list
      .map(([name, r]) => [name, r && typeof r === 'object' ? (r as Record<string, unknown>) : {}] as const)
      .map(([name, r]) => ({ frame: String(name ?? r.frame ?? r.id ?? '?'), iou: num(r.iou), bboxDeltaPx: num(r.bbox_delta_px), lampOffsetPx: num(r.lamp_offset_px), accepted: r.accepted === true }))
    const rejectedRaw = !Array.isArray(po) && Array.isArray((po as { rejected?: unknown }).rejected) ? (po as { rejected: unknown[] }).rejected : null
    const rejected = rejectedRaw ? rejectedRaw.map(fmt) : rows.filter((r) => !r.accepted).map((r) => r.frame)
    paintover = { accepted: rows.filter((r) => r.accepted).length, rejected, rows }
  }
  const fit = qa.fit_error_px
  return {
    drift,
    driftMax,
    driftLimit,
    driftOk: driftMax === null ? null : driftMax <= driftLimit,
    sizeDrift,
    sizeLimit,
    sizeOk: sizeDrift === null ? null : sizeDrift <= sizeLimit,
    lampFlipped: Array.isArray(qa.lamp_flipped) ? qa.lamp_flipped.map(fmt) : [],
    binaryAlpha: typeof qa.binary_alpha === 'boolean' ? qa.binary_alpha : null,
    fringePx: num(qa.fringe_px),
    scalingOk: typeof qa.scaling_ok === 'boolean' ? qa.scaling_ok : null,
    paintover,
    fitError: fit === undefined ? null : fit && typeof fit === 'object' && !Array.isArray(fit) ? Object.entries(fit).map(([k, v]) => `${k} ${fmt(v)}`).join(' · ') : fmt(fit),
    passed: typeof qa.passed === 'boolean' ? qa.passed : null,
  }
}
