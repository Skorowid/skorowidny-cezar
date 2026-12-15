import { describe, expect, it } from 'vitest';
import { createPixelJobInputSchema, pixelExportInputSchema, pixelStyleListSchema } from '@open-mercato/cezar-contract';

const examples = [
  { tool: 'isometric', description: 'stone floor', edgeOutline: 'outer' },
  { tool: 'platformer', material: 'mossy stone', edgeOutline: 'outer' },
  { tool: 'interpolate', start: 'job/out/start.png', end: 'upload:end.png' },
  { tool: 'rotate', reference: 'upload:sprite.png', direction: 'all' },
  { tool: 'resize', reference: 'job/out/frame.png', size: 128 },
  { tool: 'vfx', description: 'magic fire', frames: 16 },
  { tool: 'tileset47', lower: 'grass', upper: 'dirt' },
];
describe('Pixel Studio job contract', () => {
  it.each(examples)('accepts $tool and defaults quality to HD', (example) => {
    expect(createPixelJobInputSchema.parse(example)).toMatchObject({ tool: example.tool, quality: 'hd' });
  });
  it('accepts sheet interpolation and rejects incomplete or mixed forms', () => {
    expect(createPixelJobInputSchema.safeParse({ tool: 'interpolate', sheet: 'job/out/sheet.png', sheetJson: 'job/out/sheet.json', instruction: 'change pose' }).success).toBe(true);
    expect(createPixelJobInputSchema.safeParse({ tool: 'interpolate', sheet: 'upload:sheet.png', sheetJson: 'upload:sheet.json', instruction: 'change pose' }).success).toBe(true);
    for (const invalid of [
      { tool: 'interpolate', start: 'job/out/a.png' },
      { tool: 'interpolate', start: 'job/out/a.png', end: 'job/out/b.png', sheet: 'job/out/sheet.png' },
      { tool: 'rotate', reference: 'upload:../secret' },
      { tool: 'resize', reference: '/etc/passwd' },
      { tool: 'vfx', description: 'magic', frames: 17 },
      { tool: 'platformer', material: 'grass', tileSize: 64 },
      { tool: 'isometric', description: 'stone', outline: 'glow' },
    ]) expect(createPixelJobInputSchema.safeParse(invalid).success).toBe(false);
  });
  it('validates animation options without defaulting size', () => {
    const base = { tool: 'animate', reference: 'upload:sprite.png' };
    expect(createPixelJobInputSchema.parse(base)).not.toHaveProperty('size');
    for (const weapon of ['sword', 'staff', 'bow']) expect(createPixelJobInputSchema.safeParse({ ...base, weapon, description: 'x'.repeat(500) }).success).toBe(true);
    expect(createPixelJobInputSchema.safeParse({ ...base, weapon: 'axe' }).success).toBe(false);
    expect(createPixelJobInputSchema.safeParse({ ...base, description: 'x'.repeat(501) }).success).toBe(false);
  });
  it('accepts only supported export formats', () => {
    for (const format of ['web', 'tiled', 'godot', 'unity']) expect(pixelExportInputSchema.safeParse({ format }).success).toBe(true);
    expect(pixelExportInputSchema.safeParse({ format: '../x' }).success).toBe(false);
  });
  it('accepts a style id on every tool and a style palette only together with a style', () => {
    const all = [
      ...examples,
      { tool: 'character8', description: 'knight' },
      { tool: 'animate', reference: 'upload:sprite.png' },
      { tool: 'tileset', lower: 'grass', upper: 'dirt' },
      { tool: 'image', description: 'street' },
      { tool: 'ui', items: ['button'] },
      { tool: 'edit', source: 'upload:a.png', instruction: 'add a hat' },
    ];
    for (const example of all) {
      expect(createPixelJobInputSchema.parse({ ...example, style: 'brinkrunners-city-v0' }), example.tool).toMatchObject({ style: 'brinkrunners-city-v0' });
      expect(createPixelJobInputSchema.parse(example)).not.toHaveProperty('style');
    }
    for (const style of ['Brinkrunners', '../x', '-a', 'a'.repeat(65), '', 'a b']) {
      expect(createPixelJobInputSchema.safeParse({ tool: 'character8', description: 'knight', style }).success, style).toBe(false);
    }
    const styled = { tool: 'character8', description: 'knight', style: 'brinkrunners-city-v0' };
    expect(createPixelJobInputSchema.safeParse({ ...styled, palette: 'brinkrunners-v0' }).success).toBe(true);
    expect(createPixelJobInputSchema.safeParse({ ...styled, palette: '../etc' }).success).toBe(false);
    expect(createPixelJobInputSchema.safeParse({ tool: 'character8', description: 'knight', palette: 'brinkrunners-v0' }).success).toBe(false);
    expect(createPixelJobInputSchema.safeParse({ tool: 'tileset47', lower: 'a1', upper: 'b1', palette: 'endesga-32' }).success).toBe(true);
  });
  it('parses a styles listing and strips server-only paths', () => {
    const listing = pixelStyleListSchema.parse({
      styles: [{
        id: 'brinkrunners-city-v0', name: 'City', project: 'brinkrunners', palette: 'brinkrunners-v0', key_color: '#00FF00',
        camera: { name: 'v0', az: 0, el: 55, sentence: 'high angle' }, defaults: { colors: 51 },
        references: [{ name: 'sample-0', role: 'look', path: '/abs/sample-0.png', sha256: 'x', default: true }],
        tools: { character8: { role: 'character', defaults: { palette: 'brinkrunners-v0' }, references: ['sample-0'] } },
      }],
      errors: [{ id: 'broken', error: 'bad file' }],
    });
    expect(listing.styles[0]?.references[0]).toEqual({ name: 'sample-0', role: 'look', default: true });
    expect(pixelStyleListSchema.safeParse({ styles: [{ id: 'Bad Id', name: 'x', defaults: {}, references: [], tools: {} }], errors: [] }).success).toBe(false);
  });
});

describe('colour limit (D-211: up to 128 colours per element)', () => {
  it('accepts 128 colours and rejects 129', () => {
    const tile = { tool: 'tileset', lower: 'grass', upper: 'dirt path' };
    expect(createPixelJobInputSchema.safeParse({ ...tile, colors: 128 }).success).toBe(true);
    expect(createPixelJobInputSchema.safeParse({ ...tile, colors: 129 }).success).toBe(false);
    expect(createPixelJobInputSchema.safeParse({ tool: 'vfx', description: 'neon spark', colors: 128 }).success).toBe(true);
  });
});
