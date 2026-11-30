import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/api/query-client'
import type { PixelJob, PixelModelFitResult, PixelModelTemplateList, PixelStyleList } from '@open-mercato/cezar-api-client'
import { Generate, JobViewer } from './pixel-studio-route'

// Fork feature: Pixel Studio "Model 3D -> klatki" (D-206; docs/skorowidny-cezar/pixel-studio.md). Author: Skorowid.

const create = vi.hoisted(() => vi.fn(async () => ({ jobId: 'm1', status: 'queued' })))
const fit = vi.hoisted(() => vi.fn(async (): Promise<PixelModelFitResult> => ({
  fit: { fit_error_px: { rms: 0.5 } },
  mesh: { schema: 'pixelforge.mesh/1', template: 'sedan', kind: 'vehicle', parts: {}, nodes: [{ name: 'body', positions: [0, 0, 0, 1, 0, 0, 0, 1, 0] }] },
})))
const templates = vi.hoisted(() => vi.fn(async (): Promise<PixelModelTemplateList> => ({
  templates: [
    { id: 'sedan', kind: 'vehicle', anchors: ['headL', 'headR', 'tailL', 'tailR'], poses: [] },
    { id: 'character-humanoid', kind: 'character', anchors: ['head', 'neck', 'pelvis', 'footL'], poses: ['idle', 'walk'], poseFrames: { idle: 4, walk: 8 } },
  ],
  errors: [],
})))
const styles = vi.hoisted(() => vi.fn(async (): Promise<PixelStyleList> => ({
  styles: [{ id: 'brinkrunners-trimetric', name: 'Trimetric', camera: { name: 'trimetric', az: 9, el: 40 }, defaults: {}, references: [], tools: {} }],
  errors: [],
})))
vi.mock('@/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/client')>()),
  createPixelJob: create,
  fitPixelModel: fit,
  getPixelModelTemplates: templates,
  getPixelStyles: styles,
}))

const frameJob: PixelJob = { id: 'job1', tool: 'character8', status: 'done', backend: 'codex', created: '', updated: '', params: {}, outputs: { frames: ['out/frame.png'] }, qa: {}, error: null, raw: [] }
afterEach(() => { cleanup(); create.mockClear(); fit.mockClear() })

const renderGenerate = () => render(<QueryClientProvider client={createQueryClient()}><Generate jobs={[frameJob]} onStarted={vi.fn()} /></QueryClientProvider>)

async function openModel3d() {
  renderGenerate()
  fireEvent.change(screen.getByLabelText('Tool'), { target: { value: 'model3d' } })
  await screen.findByRole('option', { name: 'sedan (vehicle)' })
}

describe('Model 3D -> klatki', () => {
  it('needs a hero with 3 anchors, then starts a model3d job with the chosen options', async () => {
    await openModel3d()
    expect(screen.getByText(/hero 1: choose or upload an image/)).toBeTruthy()
    expect((screen.getByRole('button', { name: /Start job/ }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Hero from the library'), { target: { value: 'job1/out/frame.png' } })
    const hero = await screen.findByAltText('Hero 1')
    expect(hero.getAttribute('src')).toContain('path=out%2Fframe.png')
    // clicks place the template's anchors in order
    const anchors = screen.getByRole('list', { name: 'Anchors' })
    expect(within(anchors).getByRole('button', { name: /headL/ }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(hero, { clientX: 0, clientY: 0 })
    fireEvent.click(hero, { clientX: 0, clientY: 0 })
    expect(screen.getByText(/click at least 3 anchors \(2 so far\)/)).toBeTruthy()
    fireEvent.click(hero, { clientX: 0, clientY: 0 })
    expect(within(anchors).getByRole('button', { name: /tailR/ }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.change(screen.getByLabelText('Hero heading'), { target: { value: '90' } })
    fireEvent.change(screen.getByLabelText('Headings'), { target: { value: '16' } })
    fireEvent.change(screen.getByLabelText('Density'), { target: { value: 'fine' } })
    fireEvent.click(screen.getByLabelText('Paint-over'))
    fireEvent.change(screen.getByLabelText('Style'), { target: { value: 'brinkrunners-trimetric' } })
    expect(await screen.findByText('camera az 9° el 40°')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Start job/ }))
    await waitFor(() => expect(create).toHaveBeenCalledWith({
      tool: 'model3d', template: 'sedan', style: 'brinkrunners-trimetric', headings: 16, density: 'fine', paintOver: false, perCanvas: 4,
      anchors: { schema: 'pixelforge.anchors/1', template: 'sedan', heroes: [{ image: 'job1/out/frame.png', yaw_deg: 90, anchors: { headL: [0, 0], headR: [0, 0], tailL: [0, 0] } }] },
    }))
  })

  it('offers poses for character templates and fits a 3D preview (no WebGL in tests)', async () => {
    await openModel3d()
    fireEvent.change(screen.getByLabelText('Template'), { target: { value: 'character-humanoid' } })
    fireEvent.click(await screen.findByLabelText('Pose walk'))
    expect(screen.getByRole('option', { name: 'Auto (8)' })).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Hero from the library'), { target: { value: 'job1/out/frame.png' } })
    const hero = await screen.findByAltText('Hero 1')
    for (let i = 0; i < 3; i++) fireEvent.click(hero, { clientX: 0, clientY: 0 })
    fireEvent.click(screen.getByRole('button', { name: /Fit 3D preview/ }))
    await waitFor(() => expect(fit).toHaveBeenCalledWith(expect.objectContaining({ template: 'character-humanoid', anchors: expect.objectContaining({ heroes: [expect.objectContaining({ anchors: { head: [0, 0], neck: [0, 0], pelvis: [0, 0] } })] }) })))
    expect(await screen.findByText(/anchor fit error px: rms 0.50/)).toBeTruthy()
    expect(await screen.findByText(/needs WebGL|could not be loaded/, {}, { timeout: 5000 })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Start job/ }))
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ tool: 'model3d', template: 'character-humanoid', poses: ['walk'], paintOver: true })))
  })

  it('adds and removes heroes', async () => {
    await openModel3d()
    fireEvent.click(screen.getByRole('button', { name: 'Add hero' }))
    expect(screen.getByRole('tab', { name: /Hero 2/ }).getAttribute('aria-selected')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Remove hero' }))
    expect(screen.queryByRole('tab', { name: /Hero 2/ })).toBeNull()
  })
})

describe('model3d job in the Library', () => {
  it('shows the turn GIF, hero side-by-side and the QA drift table', () => {
    const job: PixelJob = {
      id: 'm1', tool: 'model3d', status: 'done', backend: 'codex', created: '', updated: '', params: { template: 'sedan' },
      outputs: { frames: ['out/frames/h00.png'], preview: 'out/preview.png', turn: 'out/turn.gif', hero_compare: 'out/hero-compare.png' },
      qa: {
        part_drift_max_px: 3, drift_limit_px: 2, part_drift: [{ part: 'wheel0', max_px: 3, frames_used: 32 }, { part: 'body', max_px: 1, frames_used: 32 }],
        size_drift_max: 0.01, size_limit: 0.05, lamp_flipped: [], fringe_px: 0, binary_alpha: true, scaling_ok: true,
        paintover: { frames: { h00: { iou: 0.98, bbox_delta_px: 0, accepted: true }, h01: { iou: 0.7, bbox_delta_px: 6, accepted: false } }, rejected: ['h01'], painted: 2, accepted: 1 }, passed: false,
      },
      error: null, raw: [],
    }
    render(<QueryClientProvider client={createQueryClient()}><JobViewer job={job} /></QueryClientProvider>)
    expect(screen.getByRole('heading', { name: 'Model 3D -> klatki' })).toBeTruthy()
    expect(screen.getByAltText('Turn').getAttribute('src')).toContain('path=out%2Fturn.gif')
    expect(screen.getByAltText('Hero, render and final side by side').getAttribute('src')).toContain('hero-compare.png')
    expect(screen.getByText('QA failed')).toBeTruthy()
    expect(screen.getByText('part drift 3 / 2 px')).toBeTruthy()
    expect(screen.getByText('lamp flipped: none')).toBeTruthy()
    expect(screen.getByText('key fringe 0 px')).toBeTruthy()
    expect(screen.getByText('paint-over: 1 accepted · 1 rejected (h01)')).toBeTruthy()
    const rows = within(screen.getByRole('table', { name: /Part drift/ })).getAllByRole('row')
    expect(rows.map((r) => r.textContent)).toEqual(['partmax pxframes used', 'wheel0332', 'body132'])
  })
})
