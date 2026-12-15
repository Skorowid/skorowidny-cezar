import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/api/query-client'
import type { PixelJob, PixelStyleList } from '@open-mercato/cezar-api-client'
import { Generate, JobViewer, NewToolForm } from './pixel-studio-route'

const exportJob = vi.hoisted(() => vi.fn(async () => ({ paths: { image: 'export/web/atlas.png' } })))
const create = vi.hoisted(() => vi.fn(async () => ({ jobId: 'new-job', status: 'queued' })))
const styleList: PixelStyleList = {
  styles: [{
    id: 'brinkrunners-city-v0', name: 'Brinkrunners city', palette: 'brinkrunners-v0', camera: { name: 'v0-high-angle-frontal' },
    defaults: { quality: 'hd', outline: 'selective', shading: 'detailed', detail: 'high', colors: 51 },
    references: [{ name: 'sample-0', role: 'look', description: 'approved sample 0' }, { name: 'plate', role: 'look' }],
    tools: {
      character8: { role: 'character', defaults: { palette: 'brinkrunners-v0', quality: 'standard', outline: 'selective', shading: 'detailed', detail: 'high', colors: 51, view: 'high top-down' }, references: ['sample-0'] },
      image: { role: 'scene', defaults: { palette: 'brinkrunners-v0', colors: 51, width: 384, height: 256 }, references: ['sample-0', 'plate'] },
      vfx: { role: 'vfx', defaults: { palette: 'brinkrunners-v0', colors: 51, outline: 'lineless' }, references: [] },
    },
  }],
  errors: [],
}
const getStyles = vi.hoisted(() => vi.fn(async (): Promise<PixelStyleList> => ({ styles: [], errors: [] })))
const uploadImage = vi.hoisted(() => vi.fn(async () => ({ name: '20261202-pal.gpl' })))
vi.mock('@/api/client', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/api/client')>()), createPixelJob: create, exportPixelJob: exportJob, getPixelStyles: getStyles, uploadPixelImage: uploadImage }))
const job: PixelJob = { id: 'job1', tool: 'character8', status: 'done', backend: 'codex', created: '', updated: '', params: {}, outputs: { frames: ['out/frame.png'], sheet: 'out/sheet.png', json: 'out/sheet.json' }, qa: {}, error: null, raw: [] }
afterEach(() => { cleanup(); create.mockClear() })

describe('additional PixelForge forms', () => {
  it.each([
    ['isometric', 'Description', 'stone tile'],
    ['platformer', 'Material', 'stone'],
    ['interpolate', null, null],
    ['rotate', null, null],
    ['resize', null, null],
    ['vfx', 'Description', 'magic fire'],
    ['tileset47', 'Lower terrain', 'grass'],
  ] as const)('submits %s through its form', async (tool, label, value) => {
    const onStarted = vi.fn()
    render(<QueryClientProvider client={createQueryClient()}><NewToolForm tool={tool} jobs={[job]} onTool={vi.fn()} onStarted={onStarted} /></QueryClientProvider>)
    if (label && value) fireEvent.change(screen.getByLabelText(label), { target: { value } })
    if (tool === 'tileset47') fireEvent.change(screen.getByLabelText('Upper terrain'), { target: { value: 'dirt' } })
    fireEvent.change(screen.getByLabelText('Outline'), { target: { value: 'black' } })
    fireEvent.click(screen.getByRole('button', { name: 'Generate' }))
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ tool, quality: 'hd', outline: 'black' })))
    await waitFor(() => expect(onStarted).toHaveBeenCalledWith('new-job'))
  })
})


it('exports a finished tileset and shows returned paths', async () => {
  const tileset = { ...job, tool: 'tileset47' as const, outputs: { preview: 'out/preview.png' } }
  render(<QueryClientProvider client={createQueryClient()}><JobViewer job={tileset} /></QueryClientProvider>)
  fireEvent.change(screen.getByLabelText('Export format'), { target: { value: 'tiled' } })
  fireEvent.click(screen.getByRole('button', { name: 'Export' }))
  await waitFor(() => expect(exportJob).toHaveBeenCalledWith('job1', 'tiled'))
  expect(await screen.findByText('image: export/web/atlas.png')).toBeTruthy()
})

it('passes selected edit style with a library image', async () => {
  render(<QueryClientProvider client={createQueryClient()}><Generate jobs={[job]} onStarted={vi.fn()} /></QueryClientProvider>)
  fireEvent.change(screen.getByLabelText('Tool'), { target: { value: 'edit' } })
  fireEvent.change(screen.getByLabelText('Change'), { target: { value: 'add a hat' } })
  fireEvent.change(screen.getByLabelText('Outline'), { target: { value: 'lineless' } })
  fireEvent.click(screen.getByRole('button', { name: 'Generate' }))
  await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ tool: 'edit', source: 'job1/out/frame.png', quality: 'hd', outline: 'lineless' })))
})


it('submits animation auto size and optional animation fields', async () => {
  render(<QueryClientProvider client={createQueryClient()}><Generate jobs={[job]} onStarted={vi.fn()} /></QueryClientProvider>)
  fireEvent.change(screen.getByLabelText('Tool'), { target: { value: 'animate' } })
  expect((screen.getByLabelText('Size') as HTMLInputElement).value).toBe('')
  fireEvent.click(screen.getByRole('button', { name: 'Generate' }))
  await waitFor(() => expect(create).toHaveBeenCalled())
  expect((create.mock.calls[0] as unknown[] | undefined)?.[0]).not.toHaveProperty('size')
  fireEvent.change(screen.getByLabelText('Size'), { target: { value: '64' } })
  fireEvent.change(screen.getByLabelText('Weapon'), { target: { value: 'sword' } })
  fireEvent.change(screen.getByLabelText('Motion'), { target: { value: 'red cloak flapping' } })
  fireEvent.click(screen.getByRole('button', { name: 'Generate' }))
  await waitFor(() => expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ size: 64, weapon: 'sword', motion: 'red cloak flapping' })))
})

describe('animate feedback fields (body, look, motion, attachments, pose guide)', () => {
  const renderAnimate = () => {
    render(<QueryClientProvider client={createQueryClient()}><Generate jobs={[job]} onStarted={vi.fn()} /></QueryClientProvider>)
    fireEvent.change(screen.getByLabelText('Tool'), { target: { value: 'animate' } })
  }
  const sent = () => (create.mock.calls.at(-1) as unknown[] | undefined)?.[0] as Record<string, unknown>

  it("defaults to today's behaviour: biped, full attachments, pose guide on, nothing new sent", async () => {
    renderAnimate()
    expect((screen.getByLabelText('Body type') as HTMLSelectElement).value).toBe('biped')
    expect((screen.getByLabelText('Attachments') as HTMLSelectElement).value).toBe('full')
    expect((screen.getByLabelText('Pose guide') as HTMLInputElement).checked).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Generate' }))
    await waitFor(() => expect(create).toHaveBeenCalled())
    for (const key of ['body', 'look', 'motion', 'attachments', 'poseGuide', 'description']) expect(sent()).not.toHaveProperty(key)
  })

  it('sends the chosen body, look, motion, attachments and pose guide', async () => {
    renderAnimate()
    fireEvent.change(screen.getByLabelText('Body type'), { target: { value: 'quadruped' } })
    fireEvent.change(screen.getByLabelText('Look'), { target: { value: ' robot dog, chrome plates ' } })
    fireEvent.change(screen.getByLabelText('Motion'), { target: { value: 'fast trot' } })
    fireEvent.change(screen.getByLabelText('Attachments'), { target: { value: 'minimal' } })
    fireEvent.click(screen.getByLabelText('Pose guide'))
    fireEvent.click(screen.getByRole('button', { name: 'Generate' }))
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ tool: 'animate', body: 'quadruped', look: 'robot dog, chrome plates', motion: 'fast trot', attachments: 'minimal', poseGuide: 'off' })))
  })
})

describe('palette file upload', () => {
  afterEach(() => uploadImage.mockClear())

  it('uploads a .gpl palette and sends it as upload:<name>, also without a style', async () => {
    render(<QueryClientProvider client={createQueryClient()}><Generate jobs={[job]} onStarted={vi.fn()} /></QueryClientProvider>)
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'adult courier' } })
    const file = new File(['GIMP Palette\n255 0 0 red\n'], 'city.gpl', { type: '' })
    fireEvent.change(screen.getByLabelText('Palette file'), { target: { files: [file] } })
    await waitFor(() => expect((screen.getByLabelText('Palette') as HTMLSelectElement).value).toBe('upload:20261202-pal.gpl'))
    expect(uploadImage).toHaveBeenCalledWith(file)
    expect(screen.getByRole('option', { name: 'file: 20261202-pal.gpl' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Generate' }))
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ tool: 'character8', palette: 'upload:20261202-pal.gpl' })))
  })

  it('offers the palette file field on the new terrain tools', () => {
    render(<QueryClientProvider client={createQueryClient()}><NewToolForm tool="tileset47" jobs={[job]} onTool={vi.fn()} onStarted={vi.fn()} /></QueryClientProvider>)
    expect((screen.getByLabelText('Palette file') as HTMLInputElement).accept).toBe('.gpl,.hex,text/plain')
  })
})

describe('project Style select', () => {
  const renderGenerate = () => render(<QueryClientProvider client={createQueryClient()}><Generate jobs={[job]} onStarted={vi.fn()} /></QueryClientProvider>)
  afterEach(() => getStyles.mockReset())

  it('offers None plus the PixelForge styles and pre-fills the form from the tool defaults', async () => {
    getStyles.mockResolvedValue(styleList)
    renderGenerate()
    const select = screen.getByLabelText('Style') as HTMLSelectElement
    await screen.findByRole('option', { name: 'Brinkrunners city' })
    expect(Array.from(select.options).map((o) => [o.value, o.text])).toEqual([['', "None (today's behaviour)"], ['brinkrunners-city-v0', 'Brinkrunners city']])
    fireEvent.change(select, { target: { value: 'brinkrunners-city-v0' } })
    await waitFor(() => expect((screen.getByLabelText('Palette') as HTMLSelectElement).value).toBe('brinkrunners-v0'))
    expect((screen.getByLabelText('Colors') as HTMLInputElement).value).toBe('51')
    expect((screen.getByLabelText('View') as HTMLSelectElement).value).toBe('high top-down')
    expect((screen.getByLabelText('Quality') as HTMLSelectElement).value).toBe('standard')
    expect((screen.getByLabelText('Outline') as HTMLSelectElement).value).toBe('selective')
    expect((screen.getByLabelText('Shading') as HTMLSelectElement).value).toBe('detailed')
    expect((screen.getByLabelText('Detail') as HTMLSelectElement).value).toBe('high')
    const thumb = screen.getByAltText('approved sample 0') as HTMLImageElement
    expect(thumb.src).toContain('/pixel-studio/styles/brinkrunners-city-v0/references/sample-0')
    expect(screen.getByText('sample-0 · look')).toBeTruthy()
    expect(screen.getByLabelText('Style reference')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'adult courier' } })
    fireEvent.click(screen.getByRole('button', { name: 'Generate' }))
    await waitFor(() => expect(create).toHaveBeenCalled())
    // pre-filled values are not sent: the style's own values apply
    expect((create.mock.calls[0] as unknown[] | undefined)?.[0]).toEqual({ tool: 'character8', description: 'adult courier', backend: 'codex', style: 'brinkrunners-city-v0' })
    fireEvent.change(screen.getByLabelText('Colors'), { target: { value: '40' } })
    fireEvent.change(screen.getByLabelText('Outline'), { target: { value: 'black' } })
    fireEvent.click(screen.getByRole('button', { name: 'Generate' }))
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2))
    expect((create.mock.calls[1] as unknown[] | undefined)?.[0]).toEqual({ tool: 'character8', description: 'adult courier', backend: 'codex', style: 'brinkrunners-city-v0', colors: 40, outline: 'black' })
  })

  it('shows style numbers beyond the form range read-only and sends them only when changed', async () => {
    const wide: PixelStyleList = { styles: [{ ...styleList.styles[0]!, tools: { image: { role: 'scene', defaults: { colors: 128, width: 768, height: 512, downscale: 'area', scale_divisor: 2, palette_mode: 'limit', colour_cap: 128 }, references: [] } } }], errors: [] }
    getStyles.mockResolvedValue(wide)
    renderGenerate()
    await screen.findByRole('option', { name: 'Brinkrunners city' })
    fireEvent.change(screen.getByLabelText('Tool'), { target: { value: 'image' } })
    fireEvent.change(screen.getByLabelText('Style'), { target: { value: 'brinkrunners-city-v0' } })
    await waitFor(() => expect((screen.getByLabelText('Colors') as HTMLInputElement).value).toBe('128 (style)'))
    expect((screen.getByLabelText('Width') as HTMLInputElement).value).toBe('768 (style)')
    expect((screen.getByLabelText('Height') as HTMLInputElement).value).toBe('512')
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'night street' } })
    fireEvent.click(screen.getByRole('button', { name: 'Generate' }))
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect((create.mock.calls[0] as unknown[] | undefined)?.[0]).toEqual({ tool: 'image', description: 'night street', kind: 'scene', backend: 'codex', style: 'brinkrunners-city-v0' })
    fireEvent.click(screen.getByRole('button', { name: 'Change colors' }))
    fireEvent.change(screen.getByLabelText('Colors'), { target: { value: '48' } })
    fireEvent.click(screen.getByRole('button', { name: 'Generate' }))
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2))
    expect((create.mock.calls[1] as unknown[] | undefined)?.[0]).toMatchObject({ colors: 48 })
    expect((create.mock.calls[1] as unknown[] | undefined)?.[0]).not.toHaveProperty('width')
  })

  it('re-applies the style when the tool changes and carries it into the other tools', async () => {
    getStyles.mockResolvedValue(styleList)
    renderGenerate()
    await screen.findByRole('option', { name: 'Brinkrunners city' })
    fireEvent.change(screen.getByLabelText('Style'), { target: { value: 'brinkrunners-city-v0' } })
    fireEvent.change(screen.getByLabelText('Tool'), { target: { value: 'image' } })
    await waitFor(() => expect((screen.getByLabelText('Width') as HTMLInputElement).value).toBe('384'))
    expect((screen.getByLabelText('Height') as HTMLInputElement).value).toBe('256')
    expect(screen.getByText('plate · look')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Tool'), { target: { value: 'vfx' } })
    await waitFor(() => expect((screen.getByLabelText('Outline') as HTMLSelectElement).value).toBe('lineless'))
    expect((screen.getByLabelText('Style') as HTMLSelectElement).value).toBe('brinkrunners-city-v0')
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'neon sparks' } })
    fireEvent.click(screen.getByRole('button', { name: 'Generate' }))
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect((create.mock.calls[0] as unknown[] | undefined)?.[0]).toEqual({ tool: 'vfx', description: 'neon sparks', frames: 8, backend: 'codex', style: 'brinkrunners-city-v0' })
  })

  it('sends no style key with None and drops a style-only palette', async () => {
    getStyles.mockResolvedValue(styleList)
    renderGenerate()
    await screen.findByRole('option', { name: 'Brinkrunners city' })
    fireEvent.change(screen.getByLabelText('Style'), { target: { value: 'brinkrunners-city-v0' } })
    await waitFor(() => expect((screen.getByLabelText('Palette') as HTMLSelectElement).value).toBe('brinkrunners-v0'))
    fireEvent.change(screen.getByLabelText('Style'), { target: { value: '' } })
    expect((screen.getByLabelText('Palette') as HTMLSelectElement).value).toBe('')
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'adult courier' } })
    fireEvent.click(screen.getByRole('button', { name: 'Generate' }))
    await waitFor(() => expect(create).toHaveBeenCalled())
    const sent = (create.mock.calls[0] as unknown[] | undefined)?.[0]
    expect(sent).not.toHaveProperty('style')
    expect(sent).not.toHaveProperty('palette')
  })

  it('explains an empty listing', async () => {
    getStyles.mockResolvedValue({ styles: [], errors: [{ error: 'PixelForge is not configured' }] })
    renderGenerate()
    expect(await screen.findByText('PixelForge is not configured')).toBeTruthy()
    expect((screen.getByLabelText('Style') as HTMLSelectElement).options).toHaveLength(1)
  })

  it('shows the style of a job and its style QA', () => {
    render(<QueryClientProvider client={createQueryClient()}><JobViewer job={{ ...job, params: { style: { id: 'brinkrunners-city-v0' } }, qa: { style: { ok: false, failed: ['brightness'] } } }} /></QueryClientProvider>)
    expect(screen.getByText('brinkrunners-city-v0')).toBeTruthy()
    expect(screen.getByText('style QA failed: brightness')).toBeTruthy()
  })
})



it('selects Forma, submits its source and opens the produced library job', async () => {
  const onStarted=vi.fn()
  render(<QueryClientProvider client={createQueryClient()}><Generate jobs={[]} onStarted={onStarted} /></QueryClientProvider>)
  fireEvent.change(screen.getByLabelText('Tool'),{target:{value:'forma'}})
  fireEvent.change(screen.getByLabelText('Projekt Forma'),{target:{value:'part = box(1, 1, 1)'}})
  fireEvent.click(screen.getByRole('button',{name:'Utwórz model'}))
  await waitFor(()=>expect(create).toHaveBeenCalledWith({tool:'forma', description:'Rekwizyt 3D', code:'part = box(1, 1, 1)',size:512,view:'iso'}))
  await waitFor(()=>expect(onStarted).toHaveBeenCalledWith('new-job'))
})
it('shows Forma model downloads without sprite processing or sprite export',()=>{
  const forma: PixelJob={...job,tool:'forma',backend:'forma',outputs:{model:'out/model.glb',source:'out/source.forma',preview:'out/preview.png'}}
  render(<QueryClientProvider client={createQueryClient()}><JobViewer job={forma} /></QueryClientProvider>)
  expect(screen.getByRole('link',{name:'model'}).getAttribute('href')).toContain('model.glb')
  expect(screen.getByRole('link',{name:'source'})).toBeTruthy()
  expect(screen.getByRole('img',{name:'Model 3D — Forma preview'})).toBeTruthy()
  expect(screen.queryByRole('button',{name:'Re-process'})).toBeNull()
  expect(screen.queryByLabelText('Export format')).toBeNull()
})
