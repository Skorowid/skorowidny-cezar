import { describe, expect, it } from 'vitest'

import type { PixelJob, PixelStyle } from '@open-mercato/cezar-api-client'

import { ANIMATE_FEEDBACK_DEFAULTS, PALETTES, animateFeedbackPayload, isPaletteUpload, keepsPaletteWithoutStyle, paletteLabel, TOOL_LABEL, editSourceOptions, frameAt, jobStyle, paletteOptions, parseItems, styledPayload, parseSheet, qaSummary, referenceOptions, styleFormDefaults, styleReferences, styleToolKey, tagSequence } from './pixel-studio-model'

// Fork feature (docs/skorowidny-cezar/pixel-studio.md). Author: Skorowid.

const sheetJson = {
  frames: [0, 1, 2, 3].map((i) => ({ frame: { x: i * 16, y: 0, w: 16, h: 16 }, duration: i === 1 ? 200 : 100 })),
  meta: {
    size: { w: 64, h: 16 },
    frameTags: [
      { name: 'walk', from: 0, to: 3, direction: 'pingpong' },
      { name: 'back', from: 1, to: 2, direction: 'reverse' },
      { name: 'bad', from: 2, to: 9 },
    ],
  },
}

describe('parseSheet', () => {
  it('reads frames, durations and valid tags only', () => {
    const s = parseSheet(sheetJson)!
    expect(s.frames).toHaveLength(4)
    expect(s.frames[1]).toEqual({ x: 16, y: 0, w: 16, h: 16, duration: 200 })
    expect(s.tags.map((t) => t.name)).toEqual(['walk', 'back'])
    expect(s.width).toBe(64)
  })

  it('returns null for garbage', () => {
    expect(parseSheet(null)).toBeNull()
    expect(parseSheet({ frames: 'x' })).toBeNull()
    expect(parseSheet({ frames: [] })).toBeNull()
  })
})

describe('playback', () => {
  const s = parseSheet(sheetJson)!
  it('builds sequences per direction', () => {
    expect(tagSequence(s, null)).toEqual([0, 1, 2, 3])
    expect(tagSequence(s, 'walk')).toEqual([0, 1, 2, 3, 2, 1])
    expect(tagSequence(s, 'back')).toEqual([2, 1])
  })

  it('picks the frame by elapsed time with per-frame durations and loops', () => {
    const seq = tagSequence(s, null) // 100 + 200 + 100 + 100 = 500 ms
    expect(frameAt(s, seq, 0)).toBe(0)
    expect(frameAt(s, seq, 99)).toBe(0)
    expect(frameAt(s, seq, 100)).toBe(1)
    expect(frameAt(s, seq, 299)).toBe(1)
    expect(frameAt(s, seq, 300)).toBe(2)
    expect(frameAt(s, seq, 500)).toBe(0)
    expect(frameAt(s, [], 50)).toBe(0)
  })
})

describe('forms and summaries', () => {
  const job = (over: Partial<PixelJob>): PixelJob => ({
    id: 'j1', tool: 'character8', backend: 'codex', status: 'done', created: '', updated: '',
    params: { description: 'mage' }, outputs: { frames: ['out/frames/000.png', 'out/frames/001.png'] },
    qa: {}, error: null, raw: [], ...over,
  })

  it('offers frames of finished 8-direction jobs as references', () => {
    const opts = referenceOptions([job({}), job({ id: 'j2', status: 'generating' }), job({ id: 'j3', tool: 'tileset' })])
    expect(opts).toEqual([
      { value: 'j1/out/frames/000.png', label: 'mage — south' },
      { value: 'j1/out/frames/001.png', label: 'mage — south-west' },
    ])
  })

  it('offers every frame of every finished job as an edit source', () => {
    const opts = editSourceOptions([job({}), job({ id: 'u1', tool: 'ui', params: {}, outputs: { frames: ['out/frames/000.png'] } }), job({ id: 'x', status: 'failed' })])
    expect(opts.map((o) => o.value)).toEqual(['j1/out/frames/000.png', 'j1/out/frames/001.png', 'u1/out/frames/000.png'])
    expect(opts[2]?.label).toBe('UI elements — frame 1')
  })

  it('offers sheets from jobs without individual frames', () => {
    expect(editSourceOptions([job({ id: 'tile', tool: 'platformer', params: {}, outputs: { sheet: 'out/tiles.png' } })])).toEqual([{ value: 'tile/out/tiles.png', label: 'Platformer tileset — image' }])
  })

  it('parses UI items one per line, dropping blanks, capped at 16', () => {
    expect(parseItems(' button \n\n x\norb\n')).toEqual(['button', 'orb'])
    expect(parseItems(Array.from({ length: 20 }, (_, i) => `item ${i}`).join('\n'))).toHaveLength(16)
  })

  it('summarises QA in a stable order', () => {
    expect(qaSummary({ pitch: 6.35, frames: 8, other: 1, anchor_spread_px: 0 })).toEqual([
      ['frames', '8'], ['anchor spread px', '0'], ['pitch', '6.35'],
    ])
  })
})


it('labels every additional PixelForge tool', () => {
  for (const tool of ['isometric', 'platformer', 'interpolate', 'rotate', 'resize', 'vfx', 'tileset47'] as const) {
    expect(TOOL_LABEL[tool]).toBeTruthy()
  }
})

describe('style profiles', () => {
  const style: PixelStyle = {
    id: 'city-v0', name: 'City', palette: 'brinkrunners-v0',
    defaults: { quality: 'hd', outline: 'selective', shading: 'detailed', detail: 'high', colors: 51 },
    references: [{ name: 'sample-0', role: 'look', description: 'sample' }, { name: 'plate', role: 'look' }],
    tools: {
      character8: { role: 'character', defaults: { palette: 'brinkrunners-v0', view: 'low top-down', colors: 99, outline: 'glow' }, references: ['sample-0', 'gone'] },
      image: { role: 'scene', defaults: { width: 384, height: 256, palette: 'brinkrunners-v0' }, references: ['plate'] },
      'image:object': { role: 'prop', defaults: { width: 900 }, references: [] },
    },
  }

  it('maps form tools to style tool keys', () => {
    expect(styleToolKey('character8')).toBe('character8')
    expect(styleToolKey('image', 'scene')).toBe('image')
    expect(styleToolKey('image', 'map')).toBe('image:map')
    expect(styleToolKey('image', 'object')).toBe('image:object')
  })

  it('pre-fills only fields the form has, with the style\'s own numbers', () => {
    expect(styleFormDefaults(style, 'character8')).toEqual({ view: 'low top-down', palette: 'brinkrunners-v0', colors: 99, quality: 'hd', outline: 'selective', shading: 'detailed', detail: 'high' })
    expect(styleFormDefaults(style, 'image', 'scene')).toMatchObject({ width: 384, height: 256, colors: 51 })
    expect(styleFormDefaults(style, 'image', 'object')).toMatchObject({ width: 900 })
    const area: PixelStyle = { ...style, tools: { image: { role: 'scene', defaults: { colors: 128, width: 768, height: 512, downscale: 'area', scale_divisor: 2, palette_mode: 'limit', colour_cap: 128 }, references: [] } } }
    expect(styleFormDefaults(area, 'image', 'scene')).toEqual({ colors: 128, width: 768, height: 512, quality: 'hd', outline: 'selective', shading: 'detailed', detail: 'high' })
    expect(styleFormDefaults(style, 'vfx')).toEqual({ colors: 51, quality: 'hd', outline: 'selective', shading: 'detailed', detail: 'high' })
  })

  it('lists the reference images of a tool with roles', () => {
    expect(styleReferences(style, 'character8')).toEqual([{ name: 'sample-0', role: 'look', description: 'sample' }, { name: 'gone', role: 'reference' }])
    expect(styleReferences(style, 'image', 'map')).toEqual([])
    expect(styleReferences(style, 'image', 'scene')).toEqual([{ name: 'plate', role: 'look' }])
  })

  it('sends only edited style fields with a style and leaves None unchanged', () => {
    const input = { tool: 'character8' as const, description: 'knight', colors: 51, palette: 'p-v0', quality: 'hd' as const, view: 'side' as const, size: 48, backend: 'codex' as const }
    expect(styledPayload(input, '', new Set())).toBe(input)
    expect(styledPayload(input, 'city-v0', new Set())).toEqual({ tool: 'character8', description: 'knight', backend: 'codex', style: 'city-v0' })
    expect(styledPayload(input, 'city-v0', new Set(['colors', 'view']))).toEqual({ tool: 'character8', description: 'knight', backend: 'codex', colors: 51, view: 'side', style: 'city-v0' })
  })

  it('adds the style palette to the presets only when it is another one', () => {
    expect(paletteOptions('')).toEqual([...PALETTES])
    expect(paletteOptions('pico-8')).toEqual([...PALETTES])
    expect(paletteOptions('brinkrunners-v0')).toEqual([...PALETTES, 'brinkrunners-v0'])
  })

  it('reads the style a job recorded and its QA', () => {
    const base = { params: {}, qa: {} }
    expect(jobStyle(base)).toBeNull()
    expect(jobStyle({ params: { style: { id: 'city-v0', name: 'City' } }, qa: {} })).toEqual({ id: 'city-v0', failed: [] })
    expect(jobStyle({ params: { style: { id: 'city-v0' } }, qa: { style: { ok: false, failed: ['brightness'] } } })).toEqual({ id: 'city-v0', ok: false, failed: ['brightness'] })
  })
})


describe('pixel-studio feedback helpers', () => {
  it('sends only animate options that differ from PixelForge defaults', () => {
    expect(animateFeedbackPayload(ANIMATE_FEEDBACK_DEFAULTS)).toEqual({})
    expect(animateFeedbackPayload({ body: 'blob', look: '  slime  ', motion: 'bounce', attachments: 'minimal', poseGuide: false })).toEqual({ body: 'blob', look: 'slime', motion: 'bounce', attachments: 'minimal', poseGuide: 'off' })
    expect(animateFeedbackPayload({ ...ANIMATE_FEEDBACK_DEFAULTS, look: '   ' })).toEqual({})
  })

  it('recognises palette uploads, labels them and keeps them without a style', () => {
    expect(isPaletteUpload('upload:a.gpl')).toBe(true)
    expect(isPaletteUpload('upload:a.hex')).toBe(true)
    expect(isPaletteUpload('upload:a.png')).toBe(false)
    expect(isPaletteUpload('brinkrunners-v0')).toBe(false)
    expect(paletteLabel('upload:a.gpl')).toBe('file: a.gpl')
    expect(paletteLabel('endesga-32')).toBe('endesga-32')
    expect(keepsPaletteWithoutStyle('upload:a.hex')).toBe(true)
    expect(keepsPaletteWithoutStyle('pico-8')).toBe(true)
    expect(keepsPaletteWithoutStyle('brinkrunners-v0')).toBe(false)
    expect(paletteOptions('upload:a.gpl')).toContain('upload:a.gpl')
  })
})
