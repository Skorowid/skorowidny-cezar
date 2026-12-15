import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDownIcon, ArrowUpIcon, BoxIcon, PaintbrushIcon, TrashIcon } from 'lucide-react'
import { useMemo, useState } from 'react'

import { paintPixelBuilding, pixelBuildingFileUrl, pixelJobFileUrl, runPixelBuildingExport, runPixelBuildingFaces, runPixelBuildingGuide, uploadPixelImage } from '@/api/client'
import { queryKeys, usePixelBuilding, usePixelBuildingSpecs, usePixelStyles } from '@/api/queries'
import { pixelBuilding3dSchema, type PixelBuildingStepResult, type PixelJob } from '@open-mercato/cezar-api-client'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { toast } from '@/components/ui/toaster'
import { cn } from '@/lib/utils'

import { buildingQaBadges, defaultBuildingName, facesOf, paintProgress, specParts, type QaBadge } from './pixel-studio-building3d'
import { Building3dPreview } from './pixel-studio-building3d-viewer'
import { GEN_TOOL_LABEL, editSourceOptions, type GenTool } from './pixel-studio-model'

/**
 * Generate tool "Budynek 3D -> sciany" (fork; docs/skorowidny-cezar/pixel-studio.md; PS-13, owner decision D-250):
 * the technology-C building pipeline of PixelForge in three steps on one work directory
 * (`assets/buildings/<name>/`): guide (PS-10, roof-visible QA) -> faces (PS-12 per-face guides + masks; a Codex
 * edit job per face tile with a style profile, default brinkrunners-city-v0) -> export (brinkrunners.building3d/0.1
 * json + atlas, QA §4.3, three.js preview). Painted tiles are composed into the next export.
 *
 * Author: Skorowid
 */

const FIELD = 'flex flex-col gap-1 text-ui'
const SELECT = 'h-9 rounded-md border border-border bg-background px-2 text-ui outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50'
const CHECKER = 'repeating-conic-gradient(var(--color-muted) 0% 25%, transparent 0% 50%) 50% / 16px 16px'
const DEFAULT_STYLE = 'brinkrunners-city-v0'

/** An image picked from the Library (a finished job's file) or uploaded now: `<jobId>/<path>` or `upload:<name>`. */
function ImagePick({ label, value, onChange, jobs, accept = 'image/png,image/jpeg,image/webp', optional = true }: { label: string; value: string; onChange: (ref: string) => void; jobs: PixelJob[]; accept?: string; optional?: boolean }) {
  const sources = useMemo(() => editSourceOptions(jobs), [jobs])
  const upload = useMutation({
    mutationFn: (file: File) => uploadPixelImage(file),
    onSuccess: (r) => onChange(`upload:${r.name}`),
    onError: (e: Error) => toast(e.message, { tone: 'danger' }),
  })
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      <label className={FIELD}>
        {label}
        <select aria-label={label} className={SELECT} value={value.startsWith('upload:') ? '' : value} onChange={(e) => onChange(e.target.value)}>
          <option value="">{value.startsWith('upload:') ? value : optional ? 'None' : 'Choose a Library image'}</option>
          {sources.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
        </select>
      </label>
      <label className={FIELD}>
        {label} upload
        <input aria-label={`${label} upload`} type="file" accept={accept} className="text-ui" onChange={(e) => { const f = e.target.files?.[0]; if (f) upload.mutate(f) }} />
        <span className="text-xs text-soft-foreground">{upload.isPending ? 'Uploading…' : value.startsWith('upload:') ? `uploaded: ${value.slice(7)}` : ''}</span>
      </label>
    </div>
  )
}

function QaBadges({ badges }: { badges: QaBadge[] }) {
  return (
    <ul data-slot="pixel-building-qa" className="flex flex-wrap gap-2">
      {badges.map((b) => (
        <li key={b.id} title={b.detail}>
          <Badge variant={b.state === 'pass' ? 'default' : b.state === 'fail' ? 'destructive' : 'outline'} data-state={b.state}>
            {b.label}: {b.state === 'pass' ? 'ok' : b.state === 'fail' ? 'fail' : '—'}
          </Badge>
          <span className="ml-1 text-xs text-soft-foreground">{b.detail}</span>
        </li>
      ))}
    </ul>
  )
}

function StepImages({ building, step, result, names }: { building: string; step: string; result: PixelBuildingStepResult | undefined; names: string[] }) {
  if (!result) return null
  const shown = names.filter((n) => result.files.includes(n))
  return (
    <ul className="flex flex-wrap gap-2">
      {shown.map((n) => (
        <li key={n}>
          <figure className="flex flex-col gap-0.5 text-xs">
            <a href={pixelBuildingFileUrl(building, `${step}/${n}`)} target="_blank" rel="noreferrer">
              <img src={pixelBuildingFileUrl(building, `${step}/${n}`)} alt={`${step} ${n}`} className="max-h-72 max-w-full rounded-sm object-contain" style={{ imageRendering: 'pixelated', background: CHECKER }} />
            </a>
            <figcaption>{n}</figcaption>
          </figure>
        </li>
      ))}
    </ul>
  )
}

export function Building3dForm({ jobs, onTool, onStarted }: { jobs: PixelJob[]; onTool: (tool: GenTool) => void; onStarted: (id: string) => void }) {
  const queryClient = useQueryClient()
  const specs = usePixelBuildingSpecs()
  const styles = usePixelStyles()
  const list = specs.data?.specs ?? []
  const [specChoice, setSpecChoice] = useState('')
  const [specUpload, setSpecUpload] = useState('')
  const spec = specUpload || specChoice || list[0]?.name || ''
  const specInfo = list.find((s) => s.name === spec)
  const [nameInput, setNameInput] = useState('')
  const name = nameInput || defaultBuildingName(spec)
  const [part, setPart] = useState('')
  const [facade, setFacade] = useState('')
  const [yaw, setYaw] = useState(0)
  const [depthPx, setDepthPx] = useState('')
  const [mode, setMode] = useState<'' | 'tower' | 'low'>('')
  const [styleId, setStyleId] = useState(DEFAULT_STYLE)
  const [instruction, setInstruction] = useState('')
  const [picked, setPicked] = useState<string[] | null>(null)
  const [facades, setFacades] = useState<string[]>([''])
  const [exportId, setExportId] = useState('')
  const [whole, setWhole] = useState('')
  const [usePainted, setUsePainted] = useState(true)
  const [paintMask, setPaintMask] = useState('')
  const [facesMask, setFacesMask] = useState('')
  const building = usePixelBuilding(name)
  const current = building.data ?? null
  const faceIds = facesOf(current)
  const chosenFaces = picked ?? faceIds
  const exported = current?.steps.export
  const exportJson = typeof exported?.result.json === 'string' ? exported.result.json : null
  const doc = useQuery({
    queryKey: [...queryKeys.pixelStudio.building(name), 'doc', exported?.at ?? ''],
    enabled: Boolean(exportJson),
    retry: false,
    queryFn: async ({ signal }) => {
      const response = await fetch(pixelBuildingFileUrl(name, `export/${exportJson}`), { signal })
      if (!response.ok) throw new Error(`building3d JSON: HTTP ${response.status}`)
      return pixelBuilding3dSchema.parse(await response.json())
    },
  })
  const badges = buildingQaBadges(current, doc.data ?? null)
  const parts = specParts(specInfo)

  const refresh = () => void queryClient.invalidateQueries({ queryKey: queryKeys.pixelStudio.building(name) })
  const onError = (e: Error) => toast(e.message, { tone: 'danger' })
  const guide = useMutation({
    mutationFn: () => runPixelBuildingGuide({ building: name, spec, ...(part ? { part } : {}), ...(facade ? { facade } : {}), ...(!facade && yaw ? { yaw } : {}), ...(depthPx ? { depthPx: Number(depthPx) } : {}), ...(mode ? { mode } : {}) }),
    onSuccess: (r) => { toast(r.ok ? 'Guide ready: the roof is visible' : 'Guide ready: the roof is NOT visible', { tone: r.ok ? undefined : 'danger' }); refresh() },
    onError,
  })
  const faces = useMutation({
    mutationFn: () => runPixelBuildingFaces({ building: name, spec, ...(part ? { part } : {}), ...(facade ? { facade } : {}) }),
    onSuccess: () => { toast('Faces ready'); setPicked(null); refresh() },
    onError,
  })
  const paint = useMutation({
    mutationFn: (target: 'faces' | 'reference') => paintPixelBuilding({ building: name, target, style: styleId, ...(target === 'faces' ? { faces: chosenFaces } : {}), ...(instruction.trim() ? { instruction: instruction.trim() } : {}) }),
    onSuccess: (b, target) => {
      const tiles = b.paint[target]?.tiles ?? []
      toast(`Started ${tiles.length} Codex paint job${tiles.length === 1 ? '' : 's'}`)
      void queryClient.invalidateQueries({ queryKey: queryKeys.pixelStudio.jobs() })
      refresh()
    },
    onError,
  })
  const exportRun = useMutation({
    mutationFn: () => runPixelBuildingExport({ building: name, spec, facades: facades.filter(Boolean), ...(exportId ? { id: exportId } : {}), ...(whole ? { whole } : {}), usePainted, ...(paintMask ? { paintMask } : {}), ...(facesMask ? { facesMask } : {}) }),
    onSuccess: (r) => { toast(r.ok ? 'Exported: QA §4.3 ok' : 'Exported with QA problems', { tone: r.ok ? undefined : 'danger' }); refresh() },
    onError,
  })
  const busy = guide.isPending || faces.isPending || paint.isPending || exportRun.isPending
  const specUploadMutation = useMutation({
    mutationFn: (file: File) => uploadPixelImage(file),
    onSuccess: (r) => setSpecUpload(`upload:${r.name}`),
    onError,
  })
  const moveFacade = (i: number, d: -1 | 1) => setFacades((fs) => {
    const next = [...fs]
    const j = i + d
    if (j < 0 || j >= next.length) return fs
    ;[next[i], next[j]] = [next[j]!, next[i]!]
    return next
  })

  return (
    <div data-slot="pixel-generate" data-tool="building3d" className="flex max-w-3xl flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <label className={FIELD}>
          Tool
          <select aria-label="Tool" className={SELECT} value="building3d" onChange={(e) => onTool(e.target.value as GenTool)}>
            {(Object.keys(GEN_TOOL_LABEL) as GenTool[]).map((t) => <option key={t} value={t}>{GEN_TOOL_LABEL[t]}</option>)}
          </select>
        </label>
        <label className={FIELD}>
          Massing spec
          <select aria-label="Massing spec" className={SELECT} value={specUpload ? '' : spec} onChange={(e) => { setSpecUpload(''); setSpecChoice(e.target.value); setPart('') }}>
            {specUpload && <option value="">{specUpload}</option>}
            {list.map((s) => <option key={s.name} value={s.name}>{s.name} · {s.id}{s.mode ? ` · ${s.mode}` : ''}</option>)}
          </select>
          <span className="text-xs text-soft-foreground">{specs.isPending ? 'Loading specs…' : list.length === 0 ? (specs.data?.errors[0]?.error ?? 'no specs') : specInfo?.doc?.slice(0, 120) ?? ''}</span>
        </label>
        <label className={FIELD}>
          Spec JSON upload
          <input aria-label="Spec JSON upload" type="file" accept="application/json,.json" className="text-ui" onChange={(e) => { const f = e.target.files?.[0]; if (f) specUploadMutation.mutate(f) }} />
        </label>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className={FIELD}>
          Building
          <Input aria-label="Building" value={name} pattern="[A-Za-z0-9][A-Za-z0-9_\-]{0,63}" onChange={(e) => setNameInput(e.target.value)} />
          <span className="text-xs text-soft-foreground">work directory assets/buildings/{name}</span>
        </label>
        <label className={FIELD}>
          Part
          <select aria-label="Part" className={SELECT} value={part} onChange={(e) => setPart(e.target.value)}>
            <option value="">whole building</option>
            {parts.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
          </select>
        </label>
        <QaSummaryCell badges={badges} />
      </div>

      <section className="flex flex-col gap-2 rounded-md border border-border p-3">
        <h3 className="text-sm font-semibold">1. Guide (PS-10)</h3>
        <ImagePick label="Approved facade" value={facade} onChange={setFacade} jobs={jobs} />
        <div className="grid gap-3 sm:grid-cols-3">
          <label className={FIELD}>
            Side-wall yaw
            <Input aria-label="Side-wall yaw" type="number" min={-45} max={45} value={yaw} disabled={Boolean(facade)} onChange={(e) => setYaw(Number(e.target.value))} />
            {facade && <span className="text-xs text-soft-foreground">edit layouts stay at yaw 0</span>}
          </label>
          <label className={FIELD}>
            Depth (world px)
            <Input aria-label="Depth" type="number" min={8} max={1024} step={8} placeholder="spec / mode" value={depthPx} onChange={(e) => setDepthPx(e.target.value)} />
          </label>
          <label className={FIELD}>
            Mode
            <select aria-label="Mode" className={SELECT} value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
              <option value="">spec</option>
              <option value="tower">tower (2-tile deck)</option>
              <option value="low">low (full depth)</option>
            </select>
          </label>
        </div>
        <Button type="button" className="w-fit" disabled={busy || !spec} onClick={() => guide.mutate()}><BoxIcon /> Run guide</Button>
        <StepImages building={name} step="guide" result={current?.steps.guide} names={['composite.png', 'guide.png', 'compare.png', 'paint-mask.png']} />
      </section>

      <section className="flex flex-col gap-2 rounded-md border border-border p-3">
        <h3 className="text-sm font-semibold">2. Faces (PS-12) and Codex paint</h3>
        <p className="text-xs text-soft-foreground">For the export, run faces on the whole building (no part) whose tier heights match the approved parts; PixelForge refuses a faces sheet that does not match the export's massing.</p>
        <Button type="button" className="w-fit" disabled={busy || !spec} onClick={() => faces.mutate()}>Run faces</Button>
        <StepImages building={name} step="faces" result={current?.steps.faces} names={['faces.png', 'paint-mask.png']} />
        {faceIds.length > 0 && (
          <>
            <fieldset className="flex flex-wrap gap-3 text-xs">
              <legend className="mb-1 text-ui">Faces to paint</legend>
              {faceIds.map((f) => (
                <label key={f} className="flex items-center gap-1">
                  <input type="checkbox" aria-label={`Paint ${f}`} checked={chosenFaces.includes(f)} onChange={(e) => setPicked(e.target.checked ? [...chosenFaces, f] : chosenFaces.filter((x) => x !== f))} />
                  {f}
                </label>
              ))}
            </fieldset>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className={FIELD}>
                Paint style
                <select aria-label="Paint style" className={SELECT} value={styleId} onChange={(e) => setStyleId(e.target.value)}>
                  {!(styles.data?.styles ?? []).some((s) => s.id === styleId) && <option value={styleId}>{styleId}</option>}
                  {(styles.data?.styles ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </label>
              <label className={FIELD}>
                Extra instruction
                <Textarea aria-label="Extra instruction" rows={2} maxLength={1000} value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder="warm brick, teal window frames" />
              </label>
            </div>
            <Button type="button" variant="outline" className="w-fit" disabled={busy || chosenFaces.length === 0} onClick={() => paint.mutate('faces')}><PaintbrushIcon /> Paint {chosenFaces.length} face{chosenFaces.length === 1 ? '' : 's'} (Codex)</Button>
          </>
        )}
        <PaintTiles title="Face paint jobs" paint={current?.paint.faces} onOpen={onStarted} />
      </section>

      <section className="flex flex-col gap-2 rounded-md border border-border p-3">
        <h3 className="text-sm font-semibold">3. Export brinkrunners.building3d/0.1</h3>
        <span className="text-ui">Approved parts, bottom to top</span>
        <ol className="flex flex-col gap-2">
          {facades.map((f, i) => (
            <li key={i} className="flex flex-wrap items-end gap-2">
              <div className="grow"><ImagePick label={`Part ${i + 1}`} value={f} onChange={(ref) => setFacades((fs) => fs.map((x, j) => (j === i ? ref : x)))} jobs={jobs} optional={false} /></div>
              <Button type="button" variant="ghost" size="xs" aria-label={`Move part ${i + 1} down`} disabled={i === 0} onClick={() => moveFacade(i, -1)}><ArrowDownIcon /></Button>
              <Button type="button" variant="ghost" size="xs" aria-label={`Move part ${i + 1} up`} disabled={i === facades.length - 1} onClick={() => moveFacade(i, 1)}><ArrowUpIcon /></Button>
              <Button type="button" variant="ghost" size="xs" aria-label={`Remove part ${i + 1}`} disabled={facades.length === 1} onClick={() => setFacades((fs) => fs.filter((_, j) => j !== i))}><TrashIcon /></Button>
            </li>
          ))}
        </ol>
        <Button type="button" variant="outline" size="xs" className="w-fit" disabled={facades.length >= 8} onClick={() => setFacades((fs) => [...fs, ''])}>Add part</Button>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className={FIELD}>
            Building id
            <Input aria-label="Building id" placeholder={specInfo?.id ?? 'spec id'} value={exportId} onChange={(e) => setExportId(e.target.value)} />
          </label>
          <label className={FIELD}>
            static_check.whole
            <Input aria-label="Whole sprite path" placeholder="whole/SM-7-B.png" value={whole} onChange={(e) => setWhole(e.target.value)} />
          </label>
          <label className="flex items-center gap-2 text-ui">
            <input type="checkbox" aria-label="Use painted faces" checked={usePainted} onChange={(e) => setUsePainted(e.target.checked)} />
            Use finished paint jobs
          </label>
        </div>
        <details className="text-xs">
          <summary>PS-19 production paint masks (optional; default: the mask the reference was painted in, and the faces sheet's own)</summary>
          <div className="mt-2 flex flex-col gap-2">
            <ImagePick label="Reference paint mask" value={paintMask} onChange={setPaintMask} jobs={jobs} />
            <ImagePick label="Faces paint mask" value={facesMask} onChange={setFacesMask} jobs={jobs} />
          </div>
        </details>
        <Button type="button" className="w-fit" disabled={busy || !spec || !facades.some(Boolean)} onClick={() => exportRun.mutate()}>Export</Button>
        {exported && (
          <div className="flex flex-col gap-2">
            <QaBadges badges={badges} />
            {doc.data && typeof exported.result.id === 'string' && (
              <div className="flex flex-wrap gap-3">
                <Building3dPreview doc={doc.data} atlasUrl={pixelBuildingFileUrl(name, `export/${doc.data.atlas.image}`)} />
                <StepImages building={name} step="export" result={exported} names={[`${exported.result.id}.png`, `${exported.result.id}.render.png`]} />
              </div>
            )}
            {doc.isError && <p className="text-xs text-destructive">{(doc.error as Error).message}</p>}
            <div className="flex flex-wrap gap-2 text-xs">
              {exported.files.filter((f) => f.endsWith('.json')).map((f) => <a key={f} className="underline" href={pixelBuildingFileUrl(name, `export/${f}`)} target="_blank" rel="noreferrer">{f}</a>)}
            </div>
            <Button type="button" variant="outline" className="w-fit" disabled={busy} onClick={() => paint.mutate('reference')}><PaintbrushIcon /> Paint roof in the reference (Codex)</Button>
            <PaintTiles title="Roof paint jobs" paint={current?.paint.reference} onOpen={onStarted} />
          </div>
        )}
      </section>
    </div>
  )
}

function QaSummaryCell({ badges }: { badges: QaBadge[] }) {
  const roof = badges.find((b) => b.id === 'roof')
  return (
    <div className={FIELD}>
      Roof visible
      <span className={cn('text-xs', roof?.state === 'fail' ? 'text-destructive' : 'text-soft-foreground')}>{roof ? `${roof.state === 'pass' ? 'ok' : roof.state === 'fail' ? 'fail' : '—'} · ${roof.detail}` : '—'}</span>
    </div>
  )
}

function PaintTiles({ title, paint, onOpen }: { title: string; paint: Parameters<typeof paintProgress>[0]; onOpen: (jobId: string) => void }) {
  if (!paint) return null
  const p = paintProgress(paint)
  return (
    <details className="text-xs" open={p.running > 0}>
      <summary>{title}: {p.done}/{p.total} done{p.failed ? `, ${p.failed} failed` : ''}{p.running ? `, ${p.running} running` : ''}{paint.composed !== undefined ? ` · ${paint.composed} composed in the last export` : ''} · style {paint.style}</summary>
      <ul className="mt-1 flex flex-wrap gap-2">
        {paint.tiles.map((t, i) => (
          <li key={t.jobId ?? `tile-${i}`} className="flex flex-col items-start gap-0.5">
            {t.status === 'done' && t.jobId && <img src={pixelJobFileUrl(t.jobId, 'out/edited.png')} alt={`${t.face} painted`} className="h-16 rounded-sm" style={{ imageRendering: 'pixelated', background: CHECKER }} />}
            <Button type="button" variant="ghost" size="xs" disabled={!t.jobId} title={t.error} onClick={() => t.jobId && onOpen(t.jobId)}>{t.face} · {t.status ?? '?'}{t.jobId ? ` · ${t.jobId}` : ''}{t.error ? ` · ${t.error}` : ''}</Button>
          </li>
        ))}
      </ul>
    </details>
  )
}
