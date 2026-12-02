import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPixelJobInputSchema, isPixelPaletteUpload } from '@open-mercato/cezar-contract';
import { installFor, saveUpload, startJob, uploadExtension, uploadsDir } from './pixel-studio.ts';

// pixel-studio feedback (pixel-studio main f0a1be4, README "Processing feedback"): animate --body/--look/
// --motion/--attachments/--pose-guide and --palette <.gpl|.hex file>. Fork feature
// (docs/skorowidny-cezar/pixel-studio.md). Author: Skorowid.

describe('animate feedback options in the contract', () => {
  const base = { tool: 'animate', reference: 'job/out/frames/000.png' };

  it('sends nothing new by default, so an older PixelForge keeps working', () => {
    const parsed = createPixelJobInputSchema.parse(base);
    for (const key of ['body', 'look', 'motion', 'attachments', 'poseGuide']) expect(parsed).not.toHaveProperty(key);
  });

  it('accepts body, look, motion, attachments and poseGuide', () => {
    for (const body of ['biped', 'quadruped', 'flyer', 'blob']) expect(createPixelJobInputSchema.safeParse({ ...base, body }).success).toBe(true);
    const full = { ...base, body: 'quadruped', look: 'adult courier, orange jacket', motion: 'limping walk', attachments: 'minimal', poseGuide: 'off' };
    expect(createPixelJobInputSchema.parse(full)).toMatchObject(full);
  });

  it('rejects invalid values and fields on other tools', () => {
    for (const bad of [
      { ...base, body: 'snake' },
      { ...base, attachments: 'none' },
      { ...base, poseGuide: true },
      { ...base, look: 'x'.repeat(501) },
      { ...base, motion: '' },
      { tool: 'character8', description: 'knight', body: 'biped' },
      { tool: 'character8', description: 'knight', motion: 'walk' },
    ]) expect(createPixelJobInputSchema.safeParse(bad).success).toBe(false);
  });
});

describe('palette files in the contract', () => {
  it('accepts an uploaded .gpl/.hex palette with or without a style', () => {
    expect(isPixelPaletteUpload('upload:20261202-abc.gpl')).toBe(true);
    expect(isPixelPaletteUpload('upload:p.HEX')).toBe(false);
    expect(isPixelPaletteUpload('endesga-32')).toBe(false);
    for (const palette of ['upload:20261202-abc.gpl', 'upload:20261202-abc.hex']) {
      expect(createPixelJobInputSchema.safeParse({ tool: 'character8', description: 'knight', palette }).success).toBe(true);
      expect(createPixelJobInputSchema.safeParse({ tool: 'animate', reference: 'job/out/a.png', palette, style: 'brinkrunners-city-v0' }).success).toBe(true);
      expect(createPixelJobInputSchema.safeParse({ tool: 'tileset47', lower: 'grass', upper: 'dirt', palette }).success).toBe(true);
    }
  });

  it('rejects other uploads and paths as a palette', () => {
    for (const palette of ['upload:p.png', 'upload:../p.gpl', '/etc/p.gpl', 'p.gpl', 'upload:p.gpl.png'])
      expect(createPixelJobInputSchema.safeParse({ tool: 'character8', description: 'knight', palette }).success).toBe(false);
  });
});

describe('palette uploads', () => {
  let repo: string;
  beforeEach(() => { repo = mkdtempSync(join(tmpdir(), 'cez-pixel-pal-')); });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  it('decides the palette extension by file name for text, octet-stream and untyped files', () => {
    expect(uploadExtension('text/plain', 'city.gpl')).toBe('.gpl');
    expect(uploadExtension('application/octet-stream', 'CITY.HEX')).toBe('.hex');
    expect(uploadExtension('', 'city.gpl')).toBe('.gpl');
    expect(uploadExtension('text/plain;charset=utf-8', 'city.hex')).toBe('.hex');
    expect(uploadExtension('image/png', 'city.png')).toBe('.png');
    expect(uploadExtension('text/plain', 'notes.txt')).toBeNull();
    expect(uploadExtension('application/octet-stream', 'tool.exe')).toBeNull();
    expect(uploadExtension('image/png', 'city.gpl')).toBe('.png'); // an image stays an image whatever its name
  });

  it('stores a palette under its extension and refuses binary or oversized palettes', async () => {
    const text = new TextEncoder().encode('GIMP Palette\nName: city\n255 0 0 red\n');
    const name = await saveUpload(repo, text, 'text/plain', 'city.gpl');
    expect(name).toMatch(/\.gpl$/);
    expect(readFileSync(join(uploadsDir(repo), name), 'utf8')).toContain('GIMP Palette');
    await expect(saveUpload(repo, new Uint8Array([102, 0, 102]), '', 'p.hex')).rejects.toMatchObject({ status: 400 });
    await expect(saveUpload(repo, new Uint8Array(256 * 1024 + 1).fill(65), 'text/plain', 'p.hex')).rejects.toMatchObject({ status: 400 });
    await expect(saveUpload(repo, text, 'text/plain', 'p.txt')).rejects.toMatchObject({ status: 400 });
  });
});

describe('WORKER maps the new fields to jobcli flags', () => {
  let base: string;
  let forge: string;
  let repo: string;

  /** A stand-in `pixelforge` package: jobcli.build_parser().parse_args records argv, create makes a GPU job. */
  function stubPixelForge(dir: string) {
    const pkg = join(dir, 'tools', 'pixelforge', 'pixelforge');
    mkdirSync(join(pkg, 'backends'), { recursive: true });
    mkdirSync(join(dir, '.venv', 'bin'), { recursive: true });
    writeFileSync(join(dir, 'tools', 'pixelforge', 'mcp_launcher.py'), '');
    writeFileSync(join(pkg, '__init__.py'), '');
    writeFileSync(join(pkg, 'backends', '__init__.py'), '');
    writeFileSync(join(pkg, 'backends', 'gpu.py'), 'def submit(d, q): pass\n');
    writeFileSync(join(pkg, 'jobs.py'), 'def load(d): return {"status": "queued"}\n');
    writeFileSync(join(pkg, 'jobcli.py'), [
      'import json',
      `OUT = ${JSON.stringify(join(dir, 'argv.json'))}`,
      'class _P:',
      '    def parse_args(self, argv):',
      '        open(OUT, "w").write(json.dumps(argv))',
      '        return argv',
      'def build_parser(): return _P()',
      'def create(argv): return ("d", {"id": "j1", "backend": "gpu"})',
      '',
    ].join('\n'));
    symlinkSync(process.env.PYTHON3 ?? '/usr/bin/python3', join(dir, '.venv', 'bin', 'python'));
  }
  const argv = (): string[] => JSON.parse(readFileSync(join(forge, 'argv.json'), 'utf8')) as string[];

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'cez-pixel-worker-'));
    forge = join(base, 'PixelArt');
    repo = join(base, 'repo');
    mkdirSync(join(repo, 'assets', 'jobs', 'src', 'out'), { recursive: true });
    writeFileSync(join(repo, 'assets', 'jobs', 'src', 'job.json'), '{}');
    writeFileSync(join(repo, 'assets', 'jobs', 'src', 'out', 'frame.png'), 'PNG');
    stubPixelForge(forge);
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  it('animate: body, look, motion, attachments and pose-guide', async () => {
    const input = createPixelJobInputSchema.parse({
      tool: 'animate', reference: 'src/out/frame.png', body: 'flyer', look: 'adult courier, cyan visor', motion: 'hovering glide',
      attachments: 'minimal', poseGuide: 'off', backend: 'gpu',
    });
    expect(await startJob(installFor(forge), repo, input)).toEqual({ jobId: 'j1', status: 'queued' });
    const args = argv();
    expect(args).toEqual(expect.arrayContaining(['--body=flyer', '--look=adult courier, cyan visor', '--motion=hovering glide', '--attachments=minimal', '--pose-guide=off']));
    expect(args.slice(2, 4)).toEqual(['create', 'animate']);
    expect(args.some((a) => a.startsWith('--poseGuide'))).toBe(false);
  });

  it('animate defaults pass none of the new flags', async () => {
    await startJob(installFor(forge), repo, createPixelJobInputSchema.parse({ tool: 'animate', reference: 'src/out/frame.png', backend: 'gpu' }));
    for (const flag of ['--body', '--look', '--motion', '--attachments', '--pose-guide']) expect(argv().some((a) => a.startsWith(flag))).toBe(false);
  });

  it('resolves an uploaded palette file to its absolute path; keeps preset names', async () => {
    const name = await saveUpload(repo, new TextEncoder().encode('ff0000\n00ff00\n'), 'text/plain', 'city.hex');
    await startJob(installFor(forge), repo, createPixelJobInputSchema.parse({ tool: 'character8', description: 'knight', palette: `upload:${name}`, backend: 'gpu' }));
    expect(argv()).toContain(`--palette=${join(uploadsDir(repo), name)}`);
    await startJob(installFor(forge), repo, createPixelJobInputSchema.parse({ tool: 'character8', description: 'knight', palette: 'endesga-32', backend: 'gpu' }));
    expect(argv()).toContain('--palette=endesga-32');
    await expect(startJob(installFor(forge), repo, createPixelJobInputSchema.parse({ tool: 'character8', description: 'knight', palette: 'upload:missing.gpl', backend: 'gpu' }))).rejects.toMatchObject({ status: 404 });
  });
});
