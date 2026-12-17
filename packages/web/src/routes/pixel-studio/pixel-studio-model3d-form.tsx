import { useMutation, useQueryClient } from '@tanstack/react-query'
import { BoxIcon, SparklesIcon, TrashIcon } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type FormEvent, type MouseEvent as ReactMouseEvent } from 'react'

import { createPixelJob, fitPixelModel, pixelJobFileUrl, uploadPixelImage } from '@/api/client'
import { queryKeys, usePixelModelTemplates, usePixelStyles } from '@/api/queries'
import type { CreatePixelJobInput, PixelJob, PixelModelFitResult } from '@open-mercato/cezar-api-client'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { toast } from '@/components/ui/toaster'
import { cn } from '@/lib/utils'

import { GEN_TOOL_LABEL, editSourceOptions, type GenTool } from './pixel-studio-model'
import { MAX_HEROES, anchorsPayload, heroProblem, imagePoint, modelQa, newHero, nextAnchor, styleCamera, type HeroDraft } from './pixel-studio-model3d'
import { ModelPreview } from './pixel-studio-model3d-viewer'

/**
 * Generate tool "Model 3D -> klatki" (fork; docs/skorowidny-cezar/pixel-studio.md; owner decisions D-205,
 * D-206, D-207): pick or upload painted heroes, click the template's anchors on them, choose template, style,
 * headings, density, paint-over and frames per canvas, fit the template for a live three.js preview (also
 * 4 headings), then start the PixelForge `model3d` job. `Model3dJobPanel` shows its QA gate in the Library.
 *
 * Author: Skorowid
 */

const FIELD = 'flex flex-col gap-1 text-ui'
const SELECT = 'h-9 rounded-md border border-border bg-background px-2 text-ui outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50'
const CHECKER = 'repeating-conic-gradient(var(--color-muted) 0% 25%, transparent 0% 50%) 50% / 16px 16px'


export function Model3dForm({ jobs, onTool, onStarted, styleId, onStyle }: { jobs: PixelJob[]; onTool: (tool: GenTool) => void; onStarted: (id: string) => void; styleId: string; onStyle: (id: string) => void }) {
  const queryClient = useQueryClient()
  const templates = usePixelModelTemplates()
  const styles = usePixelStyles()
  const list = templates.data?.templates ?? []
  const [templateId, setTemplateId] = useState('')
  const template = list.find((t) => t.id === templateId) ?? list[0]
  const style = styles.data?.styles.find((s) => s.id === styleId)
  const camera = useMemo(() => styleCamera(style), [style])
  const isCharacter = template?.kind === 'character'
  const [headings, setHeadings] = useState<'' | '8' | '16' | '32'>('')
  const [density, setDensity] = useState<'game' | 'fine'>('game')
  const [paintOver, setPaintOver] = useState(true)
  const [perCanvas, setPerCanvas] = useState<1 | 2 | 4 | 6 | 8>(4)
  const [poses, setPoses] = useState<string[]>([])
  const [heroes, setHeroes] = useState<HeroDraft[]>(() => [newHero()])
  const [active, setActive] = useState(0)
  const [anchor, setAnchor] = useState('')
  const [fit, setFit] = useState<PixelModelFitResult | null>(null)
  const [heading, setHeading] = useState(45)
  const sources = useMemo(() => editSourceOptions(jobs), [jobs])
  const hero = heroes[active] ?? heroes[0]!
  const names = template?.anchors ?? []
  const currentAnchor = names.includes(anchor) ? anchor : nextAnchor(names, hero.anchors, names[0] ?? '')
  const headingCount = Number(headings || (isCharacter ? 8 : 32))

  // A new template: anchors of other templates do not apply; the fit is stale.
  const lastTemplate = useRef(template?.id)
  useEffect(() => {
    if (lastTemplate.current === template?.id) return
    lastTemplate.current = template?.id
    setHeroes((hs) => hs.map((h) => ({ ...h, anchors: Object.fromEntries(Object.entries(h.anchors).filter(([n]) => template?.anchors.includes(n))) })))
    setPoses([])
    setFit(null)
  }, [template])

  const updateHero = (patch: Partial<HeroDraft>) => {
    setHeroes((hs) => hs.map((h, i) => (i === active ? { ...h, ...patch } : h)))
    setFit(null)
  }
  const upload = useMutation({
    mutationFn: async (file: File) => ({ name: (await uploadPixelImage(file)).name, url: URL.createObjectURL(file) }),
    onSuccess: (r) => updateHero({ ref: `upload:${r.name}`, url: r.url, anchors: {} }),
    onError: (e: Error) => toast(e.message, { tone: 'danger' }),
  })
  const pick = (value: string) => {
    const [jobId, ...rest] = value.split('/')
    updateHero(value ? { ref: value, url: pixelJobFileUrl(jobId ?? '', rest.join('/')), anchors: {} } : { ref: '', url: '', anchors: {} })
  }
  const clickImage = (e: ReactMouseEvent<HTMLImageElement>) => {
    if (!currentAnchor) return
    const img = e.currentTarget
    const point = imagePoint(e.clientX, e.clientY, img.getBoundingClientRect(), { width: img.naturalWidth || img.width, height: img.naturalHeight || img.height })
    const anchors = { ...hero.anchors, [currentAnchor]: point }
    updateHero({ anchors })
    setAnchor(nextAnchor(names, anchors, currentAnchor))
  }

  const problems = [
    ...(template ? [] : [templates.isPending ? 'loading templates…' : (templates.data?.errors[0]?.error ?? 'no model3d templates')]),
    ...heroes.map(heroProblem).filter((p): p is string => p !== null),
  ]
  const anchorsBody = () => anchorsPayload(template?.id ?? '', heroes, template)

  const fitMutation = useMutation({
    mutationFn: () => fitPixelModel({ template: template!.id, ...(styleId ? { style: styleId } : {}), anchors: anchorsBody() }),
    onSuccess: (r) => { setFit(r); setHeading(heroes[0]?.yaw ?? 45) },
    onError: (e: Error) => toast(e.message, { tone: 'danger' }),
  })
  const start = useMutation({
    mutationFn: (input: CreatePixelJobInput) => createPixelJob(input),
    onSuccess: (r) => {
      toast(`Started ${r.jobId}`)
      void queryClient.invalidateQueries({ queryKey: queryKeys.pixelStudio.jobs() })
      onStarted(r.jobId)
    },
    onError: (e: Error) => toast(e.message, { tone: 'danger' }),
  })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!template || problems.length) return
    start.mutate({
      tool: 'model3d',
      template: template.id,
      ...(styleId ? { style: styleId } : {}),
      ...(headings ? { headings: Number(headings) as 8 | 16 | 32 } : {}),
      ...(isCharacter && poses.length ? { poses: poses as Array<'idle' | 'walk' | 'run' | 'shoot'> } : {}),
      density,
      paintOver,
      perCanvas,
      anchors: anchorsBody(),
    })
  }

  return (
    <form data-slot="pixel-generate" data-tool="model3d" onSubmit={submit} className="flex max-w-3xl flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <label className={FIELD}>
          Tool
          <select aria-label="Tool" className={SELECT} value="model3d" onChange={(e) => onTool(e.target.value as GenTool)}>
            {(Object.keys(GEN_TOOL_LABEL) as GenTool[]).map((t) => <option key={t} value={t}>{GEN_TOOL_LABEL[t]}</option>)}
          </select>
        </label>
        <label className={FIELD}>
          Style
          <select aria-label="Style" data-slot="pixel-style" className={SELECT} value={styleId} onChange={(e) => { onStyle(e.target.value); setFit(null) }}>
            <option value="">None (PixelForge default camera)</option>
            {(styles.data?.styles ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <span className="text-xs text-soft-foreground">camera az {camera.az}° el {camera.el}°</span>
        </label>
        <label className={FIELD}>
          Template
          <select aria-label="Template" className={SELECT} value={template?.id ?? ''} onChange={(e) => setTemplateId(e.target.value)}>
            {list.length === 0 && <option value="">{templates.isPending ? 'Loading…' : 'No templates'}</option>}
            {list.map((t) => <option key={t.id} value={t.id}>{t.name ?? t.id} ({t.kind})</option>)}
          </select>
        </label>
      </div>

      <fieldset className="flex flex-col gap-2 rounded-md border border-border p-3">
        <legend className="px-1 text-ui font-medium">Heroes (painted in the style)</legend>
        <div role="tablist" aria-label="Heroes" className="flex flex-wrap items-center gap-1">
          {heroes.map((h, i) => (
            <Button key={i} type="button" role="tab" aria-selected={i === active} variant={i === active ? 'outline' : 'ghost'} size="xs" onClick={() => { setActive(i); setAnchor('') }}>
              Hero {i + 1} · {Object.keys(h.anchors).length} anchors
            </Button>
          ))}
          {heroes.length < MAX_HEROES && (
            <Button type="button" variant="outline" size="xs" onClick={() => { setHeroes((hs) => [...hs, newHero()]); setActive(heroes.length); setAnchor(''); setFit(null) }}>Add hero</Button>
          )}
          {heroes.length > 1 && (
            <Button type="button" variant="ghost" size="xs" aria-label="Remove hero" onClick={() => { setHeroes((hs) => hs.filter((_, i) => i !== active)); setActive(0); setFit(null) }}>
              <TrashIcon aria-hidden="true" />
            </Button>
          )}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className={FIELD}>
            Hero from the library
            <select aria-label="Hero from the library" className={SELECT} value={hero.ref.startsWith('upload:') ? '' : hero.ref} onChange={(e) => pick(e.target.value)}>
              <option value="">{sources.length ? 'Choose an image' : 'No finished images yet'}</option>
              {sources.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
          </label>
          <label className={FIELD}>
            …or upload a hero
            <input aria-label="Upload hero" type="file" accept="image/png,image/jpeg,image/webp" className="text-ui" onChange={(e) => { const f = e.target.files?.[0]; if (f) upload.mutate(f) }} />
            <span className="text-xs text-soft-foreground">{upload.isPending ? 'Uploading…' : hero.ref.startsWith('upload:') ? `uploaded: ${hero.ref.slice(7)}` : 'PNG with a flat key or transparent background'}</span>
          </label>
          <label className={FIELD}>
            Hero heading (yaw °)
            <Input aria-label="Hero heading" type="number" min={-360} max={360} value={hero.yaw} onChange={(e) => updateHero({ yaw: Number(e.target.value) })} />
            <span className="text-xs text-soft-foreground">0 = facing east (screen right), 90 = facing the viewer</span>
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className={FIELD}>Elevation °<Input aria-label="Hero elevation" type="number" min={0} max={90} placeholder={`${camera.el} (style)`} value={hero.el} onChange={(e) => updateHero({ el: e.target.value })} /></label>
            <label className={FIELD}>px per metre<Input aria-label="Hero px per metre" type="number" min={0} step="any" placeholder="auto" value={hero.ppm} onChange={(e) => updateHero({ ppm: e.target.value })} /></label>
          </div>
        </div>
        {hero.url && (
          <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_14rem]">
            <div data-slot="pixel-model3d-hero" className="relative w-fit max-w-full overflow-auto rounded-sm" style={{ background: CHECKER }}>
              <img src={hero.url} alt={`Hero ${active + 1}`} onClick={clickImage} className="block max-w-full cursor-crosshair" style={{ imageRendering: 'pixelated' }} />
              <AnchorMarkers anchors={hero.anchors} active={currentAnchor} />
            </div>
            <ul aria-label="Anchors" className="flex flex-col gap-0.5 text-xs">
              {names.map((n) => (
                <li key={n} className="flex items-center gap-1">
                  <button type="button" aria-pressed={n === currentAnchor} onClick={() => setAnchor(n)} className={cn('flex-1 rounded-sm px-1 py-0.5 text-left', n === currentAnchor ? 'bg-primary text-primary-foreground' : 'hover:bg-muted')}>
                    {n}
                    <span className="float-right">{hero.anchors[n] ? hero.anchors[n].join(', ') : '—'}</span>
                  </button>
                  {hero.anchors[n] && (
                    <button type="button" aria-label={`Clear ${n}`} className="text-soft-foreground" onClick={() => { const { [n]: _gone, ...rest } = hero.anchors; updateHero({ anchors: rest }); setAnchor(n) }}>×</button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
        {hero.url && currentAnchor && <p className="text-xs text-soft-foreground">Click the image to place <strong>{currentAnchor}</strong>.</p>}
      </fieldset>

      <div className="grid gap-3 sm:grid-cols-4">
        <label className={FIELD}>
          Headings
          <select aria-label="Headings" className={SELECT} value={headings} onChange={(e) => setHeadings(e.target.value as typeof headings)}>
            <option value="">Auto ({isCharacter ? 8 : 32})</option>
            {['8', '16', '32'].map((h) => <option key={h} value={h}>{h}</option>)}
          </select>
        </label>
        <label className={FIELD}>
          Density
          <select aria-label="Density" className={SELECT} value={density} onChange={(e) => setDensity(e.target.value as typeof density)}>
            <option value="game">game (38.576 px/m)</option>
            <option value="fine">fine (x2, provisional)</option>
          </select>
        </label>
        <label className={FIELD}>
          Frames per canvas
          <select aria-label="Frames per canvas" className={SELECT} disabled={!paintOver} value={perCanvas} onChange={(e) => setPerCanvas(Number(e.target.value) as typeof perCanvas)}>
            {[1, 2, 4, 6, 8].map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-2 self-end pb-2 text-ui">
          <input aria-label="Paint-over" type="checkbox" checked={paintOver} onChange={(e) => setPaintOver(e.target.checked)} />
          Paint-over (Codex)
        </label>
      </div>
      {isCharacter && (template?.poses.length ?? 0) > 0 && (
        <fieldset className="flex flex-wrap items-center gap-3 text-ui">
          <legend className="sr-only">Animations</legend>
          <span className="text-muted-foreground">Animations</span>
          {template!.poses.map((p) => (
            <label key={p} className="flex items-center gap-1">
              <input type="checkbox" aria-label={`Pose ${p}`} checked={poses.includes(p)} onChange={(e) => setPoses((ps) => (e.target.checked ? [...ps, p] : ps.filter((x) => x !== p)))} />
              {p}{template!.poseFrames?.[p] ? ` (${template!.poseFrames[p]})` : ''}
            </label>
          ))}
        </fieldset>
      )}

      {problems.length > 0 && <p data-slot="pixel-model3d-problems" className="text-xs text-soft-foreground">{problems.join(' · ')}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" disabled={problems.length > 0 || fitMutation.isPending} onClick={() => fitMutation.mutate()}>
          <BoxIcon aria-hidden="true" /> {fitMutation.isPending ? 'Fitting…' : 'Fit 3D preview'}
        </Button>
        <Button type="submit" disabled={problems.length > 0 || start.isPending}>
          <SparklesIcon aria-hidden="true" /> {start.isPending ? 'Starting…' : 'Start job'}
        </Button>
      </div>
      {fit && (
        <section data-slot="pixel-model3d-fit" className="flex flex-col gap-2 rounded-md border border-border p-3">
          <FitSummary fit={fit.fit} />
          <ModelPreview mesh={fit.mesh} camera={camera} heading={heading} onHeading={setHeading} headings={headingCount} />
        </section>
      )}
      <p className="text-xs text-soft-foreground">
        The job fits the template, renders every heading with the style camera headless in PixelForge, then (with paint-over) lets Codex paint {perCanvas} frames per canvas over the renders; the QA gate rejects painted frames that moved.
      </p>
    </form>
  )
}

function AnchorMarkers({ anchors, active }: { anchors: Record<string, [number, number]>; active: string }) {
  const ref = useRef<HTMLDivElement | null>(null)
  const [scale, setScale] = useState<{ sx: number; sy: number } | null>(null)
  useEffect(() => {
    const img = ref.current?.parentElement?.querySelector('img')
    if (!img) return
    const update = () => setScale(img.naturalWidth ? { sx: img.clientWidth / img.naturalWidth, sy: img.clientHeight / img.naturalHeight } : null)
    update()
    img.addEventListener('load', update)
    window.addEventListener('resize', update)
    return () => { img.removeEventListener('load', update); window.removeEventListener('resize', update) }
  }, [])
  return (
    <div ref={ref} aria-hidden="true" className="pointer-events-none absolute inset-0">
      {scale && Object.entries(anchors).map(([name, [x, y]]) => (
        <span key={name} className={cn('absolute -translate-x-1/2 -translate-y-1/2 rounded-full border border-white', name === active ? 'size-3 bg-primary' : 'size-2 bg-danger')} style={{ left: (x + 0.5) * scale.sx, top: (y + 0.5) * scale.sy }}>
          <span className="absolute left-3 top-[-4px] whitespace-nowrap rounded-sm bg-background/80 px-0.5 text-micro text-foreground">{name}</span>
        </span>
      ))}
    </div>
  )
}

function FitSummary({ fit }: { fit: Record<string, unknown> }) {
  const err = fit.fit_error_px ?? fit.error_px ?? fit.rms_px
  const text = err === undefined ? null : typeof err === 'object' && err ? Object.entries(err).map(([k, v]) => `${k} ${typeof v === 'number' ? v.toFixed(2) : String(v)}`).join(' · ') : typeof err === 'number' ? err.toFixed(2) : String(err)
  return <p className="text-xs text-muted-foreground">Template fitted{text ? ` · anchor fit error px: ${text}` : ''}. Drag to orbit; the job renders with the style camera.</p>
}

/** Library: turn GIF, hero | render | final, and the QA gate of a model3d job. */
export function Model3dJobPanel({ job }: { job: PixelJob }) {
  const qa = modelQa(job.qa)
  const tone = (v: boolean | null) => (v === null ? '' : v ? 'border-primary text-primary' : 'border-destructive text-destructive')
  return (
    <section data-slot="pixel-model3d-job" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start gap-3">
        {job.outputs.turn && (
          <figure className="flex flex-col gap-0.5 text-xs">
            <img src={pixelJobFileUrl(job.id, job.outputs.turn)} alt="Turn" className="rounded-sm" style={{ imageRendering: 'pixelated', background: CHECKER }} />
            <figcaption>turn</figcaption>
          </figure>
        )}
        {job.outputs.hero_compare && (
          <figure className="flex max-w-full flex-col gap-0.5 text-xs">
            <img src={pixelJobFileUrl(job.id, job.outputs.hero_compare)} alt="Hero, render and final side by side" className="max-w-full rounded-sm" style={{ imageRendering: 'pixelated', background: CHECKER }} />
            <figcaption>hero | render | final</figcaption>
          </figure>
        )}
      </div>
      <div className="flex flex-wrap gap-2 text-xs">
        {qa.passed !== null && <Badge variant="outline" className={tone(qa.passed)}>{qa.passed ? 'QA passed' : 'QA failed'}</Badge>}
        {qa.driftMax !== null && <Badge variant="outline" className={tone(qa.driftOk)}>part drift {qa.driftMax} / {qa.driftLimit} px</Badge>}
        {qa.sizeDrift !== null && <Badge variant="outline" className={tone(qa.sizeOk)}>size drift {qa.sizeDrift} / {qa.sizeLimit}</Badge>}
        <Badge variant="outline" className={tone(qa.lampFlipped.length === 0)}>lamp flipped: {qa.lampFlipped.length ? qa.lampFlipped.join(', ') : 'none'}</Badge>
        {qa.paintover && <Badge variant="outline">paint-over: {qa.paintover.accepted} accepted · {qa.paintover.rejected.length} rejected{qa.paintover.rejected.length ? ` (${qa.paintover.rejected.join(', ')})` : ''}</Badge>}
        {qa.binaryAlpha === false && <Badge variant="outline" className={tone(false)}>alpha not binary</Badge>}
        {qa.fringePx !== null && <Badge variant="outline" className={tone(qa.fringePx === 0)}>key fringe {qa.fringePx} px</Badge>}
        {qa.scalingOk === false && <Badge variant="outline" className={tone(false)}>scaling not integer</Badge>}
        {qa.fitError && <span className="text-soft-foreground">fit error px: {qa.fitError}</span>}
      </div>
      {qa.drift.length > 0 && (
        <table data-slot="pixel-model3d-drift" className="w-fit text-xs">
          <caption className="text-left text-muted-foreground">Part drift (logical px, limit {qa.driftLimit})</caption>
          <thead><tr className="text-left text-muted-foreground"><th className="pr-4 font-normal">part</th><th className="pr-4 font-normal">max px</th><th className="font-normal">frames used</th></tr></thead>
          <tbody>
            {qa.drift.map((r) => (
              <tr key={r.part} className={r.ok ? undefined : 'text-destructive'}>
                <td className="pr-4">{r.part}</td><td className="pr-4">{r.maxPx ?? '—'}</td><td>{r.framesUsed ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {qa.paintover && qa.paintover.rows.length > 0 && (
        <details className="text-xs">
          <summary>Paint-over frames</summary>
          <table className="w-fit">
            <thead><tr className="text-left text-muted-foreground"><th className="pr-3 font-normal">frame</th><th className="pr-3 font-normal">IoU</th><th className="pr-3 font-normal">bbox Δ px</th><th className="pr-3 font-normal">lamp offset px</th><th className="font-normal">accepted</th></tr></thead>
            <tbody>
              {qa.paintover.rows.map((r) => (
                <tr key={r.frame} className={r.accepted ? undefined : 'text-destructive'}>
                  <td className="pr-3">{r.frame}</td><td className="pr-3">{r.iou ?? '—'}</td><td className="pr-3">{r.bboxDeltaPx ?? '—'}</td><td className="pr-3">{r.lampOffsetPx ?? '—'}</td><td>{r.accepted ? 'yes' : 'no'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </section>
  )
}
