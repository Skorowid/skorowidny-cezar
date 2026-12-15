import type { PixelJob, PixelStyle } from '@open-mercato/cezar-api-client'

/**
 * Pure logic of the Pixel Studio page (fork; docs/skorowidny-cezar/pixel-studio.md): reading the
 * Aseprite-style sheet JSON PixelForge writes, playing a tag, and the choices of the forms.
 *
 * Author: Skorowid
 */

export interface SheetFrame {
  x: number
  y: number
  w: number
  h: number
  duration: number
}

export interface SheetTag {
  name: string
  from: number
  to: number
  direction: 'forward' | 'reverse' | 'pingpong'
}

export interface Sheet {
  width: number
  height: number
  frames: SheetFrame[]
  tags: SheetTag[]
}

const num = (v: unknown, fallback = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)

/** Parse `out/sheet.json` (Aseprite json-array shape); anything malformed is dropped, never thrown. */
export function parseSheet(raw: unknown): Sheet | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as { frames?: unknown; meta?: { size?: { w?: unknown; h?: unknown }; frameTags?: unknown } }
  if (!Array.isArray(r.frames)) return null
  const frames: SheetFrame[] = []
  for (const f of r.frames) {
    const rect = (f as { frame?: Record<string, unknown> })?.frame
    if (!rect) continue
    frames.push({ x: num(rect.x), y: num(rect.y), w: num(rect.w), h: num(rect.h), duration: Math.max(10, num((f as { duration?: unknown }).duration, 100)) })
  }
  if (frames.length === 0) return null
  const tags: SheetTag[] = []
  if (Array.isArray(r.meta?.frameTags)) {
    for (const t of r.meta.frameTags as Array<Record<string, unknown>>) {
      const from = num(t.from, -1)
      const to = num(t.to, -1)
      if (typeof t.name !== 'string' || from < 0 || to < from || to >= frames.length) continue
      const direction = t.direction === 'reverse' || t.direction === 'pingpong' ? t.direction : 'forward'
      tags.push({ name: t.name, from, to, direction })
    }
  }
  return { width: num(r.meta?.size?.w), height: num(r.meta?.size?.h), frames, tags }
}

/** Frame indices to play for a tag (null = every frame, forward). */
export function tagSequence(sheet: Sheet, tagName: string | null): number[] {
  const tag = tagName ? sheet.tags.find((t) => t.name === tagName) : undefined
  const from = tag?.from ?? 0
  const to = tag?.to ?? sheet.frames.length - 1
  const forward = Array.from({ length: to - from + 1 }, (_, i) => from + i)
  if (tag?.direction === 'reverse') return forward.reverse()
  if (tag?.direction === 'pingpong' && forward.length > 2) return [...forward, ...forward.slice(1, -1).reverse()]
  return forward
}

/** Which frame of a looping sequence shows at `elapsedMs`. */
export function frameAt(sheet: Sheet, sequence: readonly number[], elapsedMs: number): number {
  if (sequence.length === 0) return 0
  const total = sequence.reduce((sum, i) => sum + (sheet.frames[i]?.duration ?? 100), 0)
  let t = ((elapsedMs % total) + total) % total
  for (const i of sequence) {
    const d = sheet.frames[i]?.duration ?? 100
    if (t < d) return i
    t -= d
  }
  return sequence[sequence.length - 1] ?? 0
}

export const TOOL_LABEL: Record<PixelJob['tool'], string> = {
  character8: '8 directions',
  animate: 'Animation',
  tileset: 'Tileset',
  image: 'Scene / map / object',
  ui: 'UI elements',
  edit: 'Edit / inpaint',
  isometric: 'Isometric tile',
  platformer: 'Platformer tileset',
  interpolate: 'Interpolate animation',
  rotate: 'Rotate sprite',
  resize: 'Resize sprite',
  vfx: 'Visual effect',
  tileset47: 'Wang 47 tileset',
  model3d: 'Model 3D -> klatki',
  forma: 'Model 3D — Forma',
}

/** Generate tools: every job tool plus "Budynek 3D -> sciany" (PS-13), which runs steps rather than one job. */
export type GenTool = PixelJob['tool'] | 'building3d'
export const GEN_TOOL_LABEL: Record<GenTool, string> = { ...TOOL_LABEL, building3d: 'Budynek 3D -> sciany' }

export const DIRECTIONS8 = ['south', 'south-west', 'west', 'north-west', 'north', 'north-east', 'east', 'south-east'] as const

export function isBusy(job: Pick<PixelJob, 'status'>): boolean {
  return job.status === 'queued' || job.status === 'generating' || job.status === 'processing'
}

/** Frames of finished jobs usable as an animation reference: `<jobId>/<frame path>`. */
export function referenceOptions(jobs: readonly PixelJob[]): Array<{ value: string; label: string }> {
  const out: Array<{ value: string; label: string }> = []
  for (const job of jobs) {
    if (job.status !== 'done' || job.tool !== 'character8') continue
    const desc = typeof job.params.description === 'string' ? job.params.description.slice(0, 40) : job.id
    ;(job.outputs.frames ?? []).forEach((frame, i) => {
      out.push({ value: `${job.id}/${frame}`, label: `${desc} — ${DIRECTIONS8[i] ?? `frame ${i + 1}`}` })
    })
  }
  return out
}

/** QA metrics worth showing, in a stable order. */
export function qaSummary(qa: Record<string, unknown>): Array<[string, string]> {
  const keys = ['parts', 'elapsed_ms', 'frames', 'tiles', 'colors', 'anchor_spread_px', 'height_spread_px', 'seam_errors_after', 'pitch']
  return keys.filter((k) => qa[k] !== undefined).map((k) => [k.replace(/_/g, ' '), String(qa[k])])
}

export const PALETTES = ['endesga-32', 'resurrect-64', 'sweetie-16', 'pico-8', 'apollo'] as const

// ---- PixelForge style profiles (`jobcli styles list`) ----------------------------------------------

/** Key of `style.tools` for a form tool: PixelForge tool names, `image` (scene), `image:map`, `image:object`. */
export function styleToolKey(tool: GenTool, kind?: 'scene' | 'map' | 'object'): string {
  return tool === 'image' && kind && kind !== 'scene' ? `image:${kind}` : tool
}

export interface StyleFormDefaults {
  view?: 'side' | 'low top-down' | 'high top-down'
  palette?: string
  colors?: number
  quality?: 'standard' | 'hd'
  outline?: 'black' | 'colored' | 'selective' | 'lineless'
  shading?: 'flat' | 'basic' | 'medium' | 'detailed' | 'highly-detailed'
  detail?: 'low' | 'medium' | 'high'
  width?: number
  height?: number
}

const oneOf = <T extends string>(values: readonly T[], v: unknown): T | undefined => (typeof v === 'string' && (values as readonly string[]).includes(v) ? (v as T) : undefined)
const positiveInt = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 1 ? Math.round(v) : undefined)

/**
 * Form values a style suggests for a tool (`tools[<key>].defaults`, falling back to the style's own
 * `defaults`): only fields the form has; other keys (processing, pitch, downscale, …) are ignored.
 * Numbers are the style's own values: the form shows one outside its range read-only (`128 (style)`).
 */
export function styleFormDefaults(style: PixelStyle, tool: GenTool, kind?: 'scene' | 'map' | 'object'): StyleFormDefaults {
  const own = style.tools[styleToolKey(tool, kind)]?.defaults ?? {}
  /** The tool's value when the form can show it, else the style-wide one. */
  const pick = <T,>(key: string, read: (v: unknown) => T | undefined): T | undefined => read(own[key]) ?? read(style.defaults[key])
  const paletteName = (v: unknown) => (typeof v === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(v) ? v : undefined)
  const out: StyleFormDefaults = {
    view: pick('view', (v) => oneOf(['side', 'low top-down', 'high top-down'] as const, v)),
    palette: pick('palette', paletteName),
    colors: pick('colors', positiveInt),
    quality: pick('quality', (v) => oneOf(['standard', 'hd'] as const, v)),
    outline: pick('outline', (v) => oneOf(['black', 'colored', 'selective', 'lineless'] as const, v)),
    shading: pick('shading', (v) => oneOf(['flat', 'basic', 'medium', 'detailed', 'highly-detailed'] as const, v)),
    detail: pick('detail', (v) => oneOf(['low', 'medium', 'high'] as const, v)),
    width: pick('width', positiveInt),
    height: pick('height', positiveInt),
  }
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined)) as StyleFormDefaults
}

/**
 * Request fields a style may set. With a style, the form sends one of them only when the user changed
 * it after the style pre-fill, so the style's own values (and its processing) apply otherwise.
 */
export const STYLE_FORM_KEYS = ['view', 'palette', 'colors', 'quality', 'outline', 'shading', 'detail', 'width', 'height', 'size', 'tileSize'] as const
export type StyleFormKey = (typeof STYLE_FORM_KEYS)[number]

/** The job request for the chosen style: `style` added, unedited style fields dropped; "None" changes nothing. */
export function styledPayload<T extends object>(input: T, styleId: string, edited: ReadonlySet<string>): T {
  if (!styleId) return input
  const out: Record<string, unknown> = { ...input, style: styleId }
  for (const key of STYLE_FORM_KEYS) if (!edited.has(key)) delete out[key]
  return out as T
}

/** Reference images a style attaches for a tool, with their roles (names served by the references route). */
export function styleReferences(style: PixelStyle, tool: GenTool, kind?: 'scene' | 'map' | 'object'): Array<{ name: string; role: string; description?: string }> {
  const names = style.tools[styleToolKey(tool, kind)]?.references ?? []
  return names.map((name) => {
    const ref = style.references.find((r) => r.name === name)
    return { name, role: ref?.role ?? 'reference', ...(ref?.description ? { description: ref.description } : {}) }
  })
}

/** Accepted palette files (`jobcli --palette <file>`): GIMP `.gpl` and Lospec `.hex`. */
export const PALETTE_FILE_ACCEPT = '.gpl,.hex,text/plain'

/** `upload:<name>.gpl|.hex` — a palette file uploaded for this job instead of a preset name. */
export function isPaletteUpload(palette: string): boolean {
  return /^upload:[A-Za-z0-9][A-Za-z0-9_.-]*\.(gpl|hex)$/.test(palette)
}

/** Whether a palette stays when the style is cleared: presets and uploaded files do, a style's project palette does not. */
export function keepsPaletteWithoutStyle(palette: string): boolean {
  return (PALETTES as readonly string[]).includes(palette) || isPaletteUpload(palette)
}

/** Select label of a palette option: uploaded files are shown as `file: <name>`. */
export function paletteLabel(palette: string): string {
  return isPaletteUpload(palette) ? `file: ${palette.slice('upload:'.length)}` : palette
}

/**
 * animate options of the pixel-studio feedback (`--body`, `--look`, `--motion`, `--attachments`, `--pose-guide`):
 * only what differs from PixelForge's defaults is sent, so the default form gives today's job.
 */
export interface AnimateFeedback {
  body: 'biped' | 'quadruped' | 'flyer' | 'blob'
  look: string
  motion: string
  attachments: 'full' | 'minimal'
  poseGuide: boolean
}
export const ANIMATE_FEEDBACK_DEFAULTS: AnimateFeedback = { body: 'biped', look: '', motion: '', attachments: 'full', poseGuide: true }
export function animateFeedbackPayload(f: AnimateFeedback): { body?: AnimateFeedback['body']; look?: string; motion?: string; attachments?: 'minimal'; poseGuide?: 'off' } {
  return {
    ...(f.body !== 'biped' ? { body: f.body } : {}),
    ...(f.look.trim() ? { look: f.look.trim() } : {}),
    ...(f.motion.trim() ? { motion: f.motion.trim() } : {}),
    ...(f.attachments === 'minimal' ? { attachments: 'minimal' as const } : {}),
    ...(!f.poseGuide ? { poseGuide: 'off' as const } : {}),
  }
}

/** Palette select options: the Lospec presets plus the current (style) palette when it is another one. */
export function paletteOptions(current: string): string[] {
  return current && !(PALETTES as readonly string[]).includes(current) ? [...PALETTES, current] : [...PALETTES]
}

/** What a job records about its style: `params.style.id` and, after processing, `qa.style`. */
export function jobStyle(job: Pick<PixelJob, 'params' | 'qa'>): { id: string; ok?: boolean; failed: string[] } | null {
  const style = job.params.style
  const id = style && typeof style === 'object' && typeof (style as { id?: unknown }).id === 'string' ? (style as { id: string }).id : typeof style === 'string' ? style : null
  if (!id) return null
  const qa = job.qa.style && typeof job.qa.style === 'object' ? (job.qa.style as { ok?: unknown; failed?: unknown }) : null
  return {
    id,
    ...(typeof qa?.ok === 'boolean' ? { ok: qa.ok } : {}),
    failed: Array.isArray(qa?.failed) ? qa.failed.map(String) : [],
  }
}

/** Finished-job frames, or the sheet when frames are unavailable, as job-relative image references. */
export function editSourceOptions(jobs: readonly PixelJob[]): Array<{ value: string; label: string }> {
  const out: Array<{ value: string; label: string }> = []
  for (const job of jobs) {
    if (job.status !== 'done') continue
    const desc = typeof job.params.description === 'string' ? job.params.description.slice(0, 32) : TOOL_LABEL[job.tool]
    const frames = job.outputs.frames ?? []
    if (frames.length === 0 && (job.outputs.sheet || job.outputs.preview)) {
      out.push({ value: `${job.id}/${job.outputs.sheet ?? job.outputs.preview}`, label: `${desc} — image` })
    }
    ;frames.forEach((frame, i) => {
      const label = job.tool === 'character8' ? DIRECTIONS8[i] ?? `frame ${i + 1}` : `frame ${i + 1}`
      out.push({ value: `${job.id}/${frame}`, label: `${desc} — ${label}` })
    })
  }
  return out
}

/** UI items typed one per line. */
export function parseItems(text: string): string[] {
  return text.split('\n').map((s) => s.trim()).filter((s) => s.length >= 2).slice(0, 16)
}
