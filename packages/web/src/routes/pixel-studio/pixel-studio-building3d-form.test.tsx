import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/api/query-client'
import { ApiError } from '@/api/client'
import type { PixelBuilding, PixelBuildingSpecList, PixelBuildingStepResult, PixelJob, PixelStyleList } from '@open-mercato/cezar-api-client'
import { Generate } from './pixel-studio-route'

// Fork feature: Pixel Studio "Budynek 3D -> sciany" (PS-13, D-250; docs/skorowidny-cezar/pixel-studio.md). Author: Skorowid.

const state = vi.hoisted(() => ({ building: null as PixelBuilding | null }))
const step = (s: 'guide' | 'faces' | 'export', ok: boolean, result: Record<string, unknown>, files: string[] = []): PixelBuildingStepResult => ({ step: s, ok, result, files, input: {}, at: '2026-12-01T00:00:00Z' })
const specs = vi.hoisted(() => vi.fn(async (): Promise<PixelBuildingSpecList> => ({
  specs: [{ name: 'tw-b', id: 'TW-B', mode: 'tower', width_px: 384, parts: { lower: 'TW-B-lower-A', crown: 'TW-B-crown-A' }, tiers: [{ part: 'lower', height_px: 258 }, { part: 'crown', height_px: 156 }] }],
  errors: [],
})))
const styles = vi.hoisted(() => vi.fn(async (): Promise<PixelStyleList> => ({ styles: [{ id: 'brinkrunners-city-v0', name: 'City v0', defaults: {}, references: [], tools: {} }], errors: [] })))
const getBuilding = vi.hoisted(() => vi.fn(async () => {
  if (!state.building) throw new (await import('@/api/client')).ApiError(404, 'unknown building')
  return state.building
}))
const guide = vi.hoisted(() => vi.fn(async (): Promise<PixelBuildingStepResult> => {
  const r = { step: 'guide' as const, ok: true, result: { qa: { pass: true, deck_ratio: 1.75 } }, files: ['guide.png'], input: {}, at: '' }
  state.building = { name: 'tw-b', updated: '', steps: { guide: r }, paint: {} }
  return r
}))
const faces = vi.hoisted(() => vi.fn(async (): Promise<PixelBuildingStepResult> => {
  const r = { step: 'faces' as const, ok: true, result: { faces: ['t0-roof', 't0-side-w', 't0-front'], roof_visible: { pass: true, deck_ratio: 1.75 } }, files: ['faces.png'], input: {}, at: '' }
  state.building = { ...state.building!, steps: { ...state.building!.steps, faces: r } }
  return r
}))
const paint = vi.hoisted(() => vi.fn(async (): Promise<PixelBuilding> => {
  state.building = { ...state.building!, paint: { faces: { target: 'faces', style: 'brinkrunners-city-v0', at: '', tiles: [{ face: 't0-roof', kind: 'roof', rect: [0, 0, 10, 10], source: 's.png', mask: 'm.png', jobId: 'e1', status: 'queued' }] } } }
  return state.building
}))
const exportRun = vi.hoisted(() => vi.fn(async (): Promise<PixelBuildingStepResult> => {
  const r = { step: 'export' as const, ok: false, result: { id: 'TW-B', json: 'TW-B.json', provenance: 'placeholder', ok: false, qa: { ok: false, errors: ['(c) body.front: pad is not the duplicated edge'] }, contract_errors: [] }, files: ['TW-B.json', 'TW-B.png'], input: {}, at: '' }
  state.building = { ...state.building!, steps: { ...state.building!.steps, export: r } }
  return r
}))
vi.mock('@/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/client')>()),
  getPixelBuildingSpecs: specs,
  getPixelStyles: styles,
  getPixelBuilding: getBuilding,
  runPixelBuildingGuide: guide,
  runPixelBuildingFaces: faces,
  runPixelBuildingExport: exportRun,
  paintPixelBuilding: paint,
}))

const frameJob: PixelJob = { id: 'job1', tool: 'character8', status: 'done', backend: 'codex', created: '', updated: '', params: {}, outputs: { frames: ['out/frame.png'] }, qa: {}, error: null, raw: [] }
afterEach(() => { cleanup(); state.building = null; vi.clearAllMocks() })

async function openBuilding() {
  render(<QueryClientProvider client={createQueryClient()}><Generate jobs={[frameJob]} onStarted={vi.fn()} /></QueryClientProvider>)
  fireEvent.change(screen.getByLabelText('Tool'), { target: { value: 'building3d' } })
  await screen.findByRole('option', { name: 'tw-b · TW-B · tower' })
}

describe('Budynek 3D -> sciany', () => {
  it('runs guide -> faces -> paint -> export with the chosen options and shows QA', async () => {
    expect(ApiError).toBeTruthy()
    await openBuilding()
    expect((screen.getByLabelText('Building') as HTMLInputElement).value).toBe('tw-b')
    fireEvent.change(screen.getByLabelText('Part'), { target: { value: 'crown' } })
    fireEvent.change(screen.getByLabelText('Side-wall yaw'), { target: { value: '8' } })
    fireEvent.change(screen.getByLabelText('Depth'), { target: { value: '128' } })
    fireEvent.change(screen.getByLabelText('Mode'), { target: { value: 'tower' } })
    fireEvent.click(screen.getByRole('button', { name: /Run guide/ }))
    await waitFor(() => expect(guide).toHaveBeenCalledWith({ building: 'tw-b', spec: 'tw-b', part: 'crown', yaw: 8, depthPx: 128, mode: 'tower' }))
    expect(await screen.findByText(/ok · deck ratio 1.75/)).toBeTruthy()
    // a facade switches to the edit layout: yaw is off and not sent
    fireEvent.change(screen.getByLabelText('Approved facade'), { target: { value: 'job1/out/frame.png' } })
    expect((screen.getByLabelText('Side-wall yaw') as HTMLInputElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /Run guide/ }))
    await waitFor(() => expect(guide).toHaveBeenLastCalledWith({ building: 'tw-b', spec: 'tw-b', part: 'crown', facade: 'job1/out/frame.png', depthPx: 128, mode: 'tower' }))

    fireEvent.change(screen.getByLabelText('Part'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Run faces' }))
    await waitFor(() => expect(faces).toHaveBeenCalledWith({ building: 'tw-b', spec: 'tw-b', facade: 'job1/out/frame.png' }))
    fireEvent.click(await screen.findByLabelText('Paint t0-front'))
    fireEvent.change(screen.getByLabelText('Extra instruction'), { target: { value: 'warm brick' } })
    fireEvent.click(screen.getByRole('button', { name: /Paint 2 faces/ }))
    await waitFor(() => expect(paint).toHaveBeenCalledWith({ building: 'tw-b', target: 'faces', style: 'brinkrunners-city-v0', faces: ['t0-roof', 't0-side-w'], instruction: 'warm brick' }))
    expect(await screen.findByText(/Face paint jobs: 0\/1 done, 1 running/)).toBeTruthy()

    expect((screen.getByRole('button', { name: 'Export' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Part 1'), { target: { value: 'job1/out/frame.png' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add part' }))
    fireEvent.change(screen.getByLabelText('Part 2'), { target: { value: 'job1/out/frame.png' } })
    fireEvent.change(screen.getByLabelText('Building id'), { target: { value: 'TW-B' } })
    fireEvent.click(screen.getByLabelText('Use painted faces'))
    fireEvent.click(screen.getByRole('button', { name: 'Export' }))
    await waitFor(() => expect(exportRun).toHaveBeenCalledWith({ building: 'tw-b', spec: 'tw-b', facades: ['job1/out/frame.png', 'job1/out/frame.png'], id: 'TW-B', usePainted: false }))
    expect(await screen.findByText('Seams: fail')).toBeTruthy()
    expect(screen.getByText('Roof visible: ok')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'TW-B.json' }).getAttribute('href')).toContain('/pixel-studio/buildings/tw-b/file?path=export%2FTW-B.json')
    fireEvent.click(screen.getByRole('button', { name: /Paint roof in the reference/ }))
    await waitFor(() => expect(paint).toHaveBeenLastCalledWith({ building: 'tw-b', target: 'reference', style: 'brinkrunners-city-v0', instruction: 'warm brick' }))
  })

  it('says why there are no specs', async () => {
    specs.mockResolvedValueOnce({ specs: [], errors: [{ error: 'this PixelForge has no building specs (PS-10 building-guide is missing)' }] })
    render(<QueryClientProvider client={createQueryClient()}><Generate jobs={[]} onStarted={vi.fn()} /></QueryClientProvider>)
    fireEvent.change(screen.getByLabelText('Tool'), { target: { value: 'building3d' } })
    expect(await screen.findByText(/no building specs/)).toBeTruthy()
    expect((screen.getByRole('button', { name: /Run guide/ }) as HTMLButtonElement).disabled).toBe(true)
  })
})
