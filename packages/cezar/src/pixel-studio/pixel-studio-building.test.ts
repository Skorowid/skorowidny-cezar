import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pixelBuildingExportInputSchema, pixelBuildingGuideInputSchema, pixelBuildingPaintInputSchema, pixelBuilding3dSchema, type PixelStyle } from '@open-mercato/cezar-contract';
import { execTree, jobsDir, uploadsDir, type PixelForgeInstall, type TrackedJob } from './pixel-studio.ts';
import {
  BUILDING_WORKER,
  buildingFsHooks,
  PAINT_TILE_MAX,
  buildingDir,
  buildingsDir,
  buildingSpecArg,
  listBuildingSpecs,
  listBuildings,
  paintBuilding,
  paintPrompt,
  paintQueueIdle,
  readBuilding,
  relativize,
  resolveBuildingFile,
  runBuildingExport,
  runBuildingFaces,
  runBuildingGuide,
} from './pixel-studio-building.ts';

// Pixel Studio "Budynek 3D -> sciany" (PS-13, D-250; docs/skorowidny-cezar/pixel-studio.md). Author: Skorowid.

// execTree runs for real unless a test makes one run fail with a stop that left processes alive (round 2, review #2)
vi.mock('./pixel-studio.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('./pixel-studio.ts')>();
  return { ...real, execTree: vi.fn(real.execTree) };
});

/** A stop the test controls: answers false `fails` times, then waits for `confirm()` and answers true. */
function stubbornStop(fails: number) {
  let calls = 0;
  let confirm!: () => void;
  const confirmed = new Promise<boolean>((r) => { confirm = () => r(true); });
  return { stop: async () => (++calls <= fails ? false : confirmed), calls: () => calls, confirm: () => confirm() };
}
const tick = (ms = 50) => new Promise((r) => setTimeout(r, ms));

const style: PixelStyle = { id: 'brinkrunners-city-v0', name: 'City', defaults: {}, references: [], tools: {} };

describe('building3d contract', () => {
  it('validates guide, export and paint requests', () => {
    expect(pixelBuildingGuideInputSchema.parse({ building: 'tw-b', spec: 'tw-b' })).toMatchObject({ yaw: 0 });
    expect(pixelBuildingGuideInputSchema.safeParse({ building: 'x', spec: 'upload:spec.json', facade: 'upload:f.png', part: 'crown', depthPx: 128, mode: 'tower', compare: ['job1/out/a.png'] }).success).toBe(true);
    for (const bad of [
      { building: '../x', spec: 'tw-b' }, { building: 'specs', spec: 'tw-b' }, { building: 'x', spec: '/etc/passwd' },
      { building: 'x', spec: 'upload:spec.png' }, { building: 'x', spec: 'tw-b', depthPx: 100 }, { building: 'x', spec: 'tw-b', yaw: 90 },
      { building: 'x', spec: 'tw-b', facade: '/abs.png' }, { building: 'x', spec: 'tw-b', facade: 'upload:f.png', yaw: 8 }, { building: 'x', spec: 'tw-b', mode: 'huge' }, { building: 'x', spec: 'tw-b', extra: 1 },
    ]) expect(pixelBuildingGuideInputSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    expect(pixelBuildingExportInputSchema.parse({ building: 'x', spec: 'tw-b', facades: ['upload:a.png'] }).usePainted).toBe(true);
    expect(pixelBuildingExportInputSchema.safeParse({ building: 'x', spec: 'tw-b', facades: [] }).success).toBe(false);
    expect(pixelBuildingExportInputSchema.safeParse({ building: 'x', spec: 'tw-b', facades: ['upload:a.png'], whole: '../x.png' }).success).toBe(false);
    expect(pixelBuildingPaintInputSchema.parse({ building: 'x', target: 'faces' }).style).toBe('brinkrunners-city-v0');
    expect(pixelBuildingPaintInputSchema.safeParse({ building: 'x', target: 'roof' }).success).toBe(false);
  });
});

describe('building3d server module', () => {
  let base: string;
  let repo: string;
  let forge: string;
  let install: PixelForgeInstall;

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'cez-pixel-building-'));
    repo = join(base, 'repo');
    forge = join(base, 'forge');
    mkdirSync(uploadsDir(repo), { recursive: true });
    mkdirSync(join(forge, 'pixelforge', 'building', 'specs'), { recursive: true });
    writeFileSync(join(forge, 'pixelforge', 'building', 'specs', 'tw-b.json'), JSON.stringify({ id: 'TW-B', mode: 'tower', width_px: 384, depth_px: 128, storey_px: 64, parts: { lower: 'TW-B-lower-A', crown: 'TW-B-crown-A' }, tiers: [{ height_px: 258, part: 'lower' }, { height_px: 156, part: 'crown' }], _doc: 'ring tower' }));
    writeFileSync(join(forge, 'pixelforge', 'building', 'specs', 'broken.json'), '{');
    writeFileSync(join(forge, 'pixelforge', 'building', 'specs', 'nowidth.json'), '{"tiers": [{"storeys": 2}]}');
    writeFileSync(join(forge, 'pixelforge', 'building', 'specs', 'sky.json'), JSON.stringify({ id: 'TW-SKY', width_px: 384, parts: { podium: 'P', shaft: null }, tiers: [{ height_px: 321, part: 'podium' }, { storeys: 4, part: 'shaft (proposal)' }] }));
    writeFileSync(join(uploadsDir(repo), 'facade.png'), 'PNG');
    writeFileSync(join(uploadsDir(repo), 'crown.png'), 'PNG');
    writeFileSync(join(uploadsDir(repo), 'spec.json'), '{}');
    install = { home: forge, pkg: forge, launcher: join(forge, 'mcp_launcher.py'), python: join(forge, 'python') };
    // python stand-in: jobcli building-* (answer from <cmd>.out with OUT = the output dir, exit from <cmd>.exit),
    // the building worker (tiles from tiles.out, compose copies a marker) and the job worker `create`.
    writeFileSync(install.python, [
      '#!/bin/sh',
      `cd "${forge}"`,
      'if [ "$5" = --json ]; then printf "%s\\n" "$@" | tail -n +6 > "args-$6.txt"; [ -f "$6.sleep" ] && sleep "$(cat "$6.sleep")"; mkdir -p "$8/masks"; echo PNG > "$8/$6.png"; echo PNG > "$8/masks/t0-roof.png"; echo "{}" > "$8/faces.json"; [ -f "$6.file" ] && cp "$6.file" "$8/TW-B.json"; [ -f "$6.out" ] && sed "s#OUT#$8#g" "$6.out"; exit "$(cat "$6.exit" 2>/dev/null || echo 0)"; fi',
      'if [ "$5" = tiles ]; then printf "%s" "$6" > tiles-arg.json; cat tiles.out; exit 0; fi',
      'if [ "$5" = compose ]; then printf "%s" "$6" >> compose-arg.json; echo >> compose-arg.json; out=$(printf "%s" "$6" | sed -n \'s/.*"out":"\\([^"]*\\)".*/\\1/p\'); echo PAINTED > "$out"; echo \'{"composed":1,"skipped":[]}\'; exit 0; fi',
      'if [ "$5" = create ]; then n=$(cat n 2>/dev/null || echo 0); n=$((n+1)); echo $n > n; printf "%s" "$7" > "create-$n.json"; mkdir -p "$6/e$n/out"; printf \'{"schema":"pixelforge.job/1","id":"e%s","tool":"edit","backend":"codex","status":"queued","created":"","updated":""}\' $n > "$6/e$n/job.json"; echo "{\\"jobId\\":\\"e$n\\",\\"status\\":\\"queued\\"}"; exit 0; fi',
      'exit 9',
    ].join('\n'));
    chmodSync(install.python, 0o755);
  });
  afterEach(() => {
    for (const k of Object.keys(buildingFsHooks)) delete (buildingFsHooks as Record<string, unknown>)[k];
    rmSync(base, { recursive: true, force: true });
  });

  const answer = (cmd: string, json: unknown, exit = 0) => {
    writeFileSync(join(forge, `${cmd}.out`), `${JSON.stringify(json)}\n`);
    writeFileSync(join(forge, `${cmd}.exit`), String(exit));
  };
  const args = (cmd: string) => readFileSync(join(forge, `args-${cmd}.txt`), 'utf8').trim().split('\n');

  it('lists bundled specs from the specs directory and never throws', async () => {
    expect(await listBuildingSpecs(null, 'not configured')).toEqual({ specs: [], errors: [{ error: 'not configured' }] });
    const listing = await listBuildingSpecs(install);
    expect(listing.specs).toEqual([{ name: 'sky', id: 'TW-SKY', width_px: 384, tiers: [{ part: 'podium', height_px: 321 }, { part: 'shaft (proposal)', storeys: 4 }], parts: { podium: 'P' } }, { name: 'tw-b', id: 'TW-B', mode: 'tower', width_px: 384, depth_px: 128, storey_px: 64, tiers: [{ part: 'lower', height_px: 258 }, { part: 'crown', height_px: 156 }], parts: { lower: 'TW-B-lower-A', crown: 'TW-B-crown-A' }, doc: 'ring tower' }]);
    expect(listing.errors).toEqual([{ name: 'broken', error: 'spec is not valid JSON' }, { name: 'nowidth', error: 'spec is not valid' }]);
    const old = await listBuildingSpecs({ ...install, pkg: join(base, 'old') });
    expect(old.specs).toEqual([]);
    expect(old.errors[0]?.error).toMatch(/no building specs/);
  });

  it('resolves spec arguments: listed names and uploaded JSON only', async () => {
    expect(await buildingSpecArg(install, repo, 'tw-b')).toBe('tw-b');
    await expect(buildingSpecArg(install, repo, 'tw-x')).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/unknown building spec tw-x \(available: sky, tw-b\)/) });
    expect(await buildingSpecArg(install, repo, 'upload:spec.json')).toBe(join(uploadsDir(repo), 'spec.json'));
    await expect(buildingSpecArg(install, repo, 'upload:facade.png')).rejects.toMatchObject({ status: 400 });
    await expect(buildingSpecArg(install, repo, 'upload:none.json')).rejects.toMatchObject({ status: 404 });
  });

  it('rewrites output paths as step-relative ones', () => {
    expect(relativize({ json: '/t/out/X.json', out: '/t/out', list: ['/t/out/a.png', '/t/other.png'], n: 3, q: { p: '/t/out/m/r.png' } }, '/t/out'))
      .toEqual({ json: 'X.json', out: '.', list: ['a.png', '/t/other.png'], n: 3, q: { p: 'm/r.png' } });
  });

  it('runs building-guide with every flag into <building>/guide and records it', async () => {
    answer('building-guide', { spec: 'TW-B', qa: { pass: true, deck_ratio: 1.75 }, files: ['guide.png'], out: 'OUT/guide.png' });
    const result = await runBuildingGuide(install, repo, { building: 'twb', spec: 'tw-b', part: 'crown', yaw: -8, depthPx: 128, mode: 'tower', compare: ['upload:facade.png', 'upload:crown.png'] });
    expect(result).toMatchObject({ step: 'guide', ok: true, result: { qa: { deck_ratio: 1.75 }, out: 'guide.png' }, files: ['building-guide.png', 'faces.json', 'masks/t0-roof.png'] });
    expect(args('building-guide')).toEqual(['building-guide', 'tw-b', expect.stringMatching(/\/\.guide-[^/]+\/out$/), '--part', 'crown', '--yaw=-8', '--depth-px', '128', '--mode', 'tower', '--compare', `${join(uploadsDir(repo), 'facade.png')},${join(uploadsDir(repo), 'crown.png')}`]);
    const dir = buildingDir(repo, 'twb');
    expect(readdirSync(dir).sort()).toEqual(['building.json', 'guide']);
    expect((await readBuilding(repo, 'twb')).steps.guide?.input).toMatchObject({ spec: 'tw-b', part: 'crown' });
    // exit 1 = roof not visible: kept, ok false; a re-run replaces the directory
    answer('building-guide', { spec: 'TW-B', qa: { pass: false, deck_ratio: 0.1 } }, 1);
    expect(await runBuildingGuide(install, repo, { building: 'twb', spec: 'tw-b' })).toMatchObject({ ok: false, result: { qa: { pass: false } } });
    expect(args('building-guide')).toEqual(['building-guide', 'tw-b', expect.stringMatching(/out$/)]);
    // exit 2 = an error: 409 with the last stderr line, nothing replaced
    writeFileSync(join(forge, 'building-guide.out'), '');
    writeFileSync(join(forge, 'building-guide.exit'), '2');
    await expect(runBuildingGuide(install, repo, { building: 'twb', spec: 'tw-b' })).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/building-guide failed/) });
    expect((await readBuilding(repo, 'twb')).steps.guide?.ok).toBe(false);
    expect(readdirSync(dir).filter((n) => n.startsWith('.'))).toEqual([]);
    await expect(runBuildingGuide(install, repo, { building: 'twb', spec: 'tw-b', facade: 'upload:none.png' })).rejects.toMatchObject({ status: 404 });
    await expect(runBuildingGuide(install, repo, { building: 'twb', spec: 'tw-b', facade: 'upload:spec.json' })).rejects.toMatchObject({ status: 400 });
  });

  it('runs one building run per project at a time', async () => {
    answer('building-guide', { qa: { pass: true } });
    writeFileSync(join(forge, 'building-guide.sleep'), '1');
    const first = runBuildingGuide(install, repo, { building: 'a', spec: 'tw-b' });
    await expect(runBuildingFaces(install, repo, { building: 'b', spec: 'tw-b' })).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/already in progress/) });
    await expect(first).resolves.toMatchObject({ ok: true });
    answer('building-faces', { faces: ['t0-roof'], roof_visible: { pass: true }, facade_colours_ok: true });
    await expect(runBuildingFaces(install, repo, { building: 'b', spec: 'tw-b' })).resolves.toMatchObject({ ok: true });
  }, 15_000);

  it('serves building files inside the building directory only', async () => {
    answer('building-guide', { qa: { pass: true } });
    await runBuildingGuide(install, repo, { building: 'twb', spec: 'tw-b' });
    expect(await resolveBuildingFile(repo, 'twb', 'guide/building-guide.png')).toMatchObject({ type: 'image/png' });
    expect(await resolveBuildingFile(repo, 'twb', 'building.json')).toMatchObject({ type: 'application/json' });
    await expect(resolveBuildingFile(repo, 'twb', '../../pixel-uploads/facade.png')).rejects.toMatchObject({ status: 400 });
    await expect(resolveBuildingFile(repo, 'twb', '/etc/passwd')).rejects.toMatchObject({ status: 400 });
    await expect(resolveBuildingFile(repo, 'twb', 'guide/none.png')).rejects.toMatchObject({ status: 404 });
    await expect(resolveBuildingFile(repo, 'nope', 'guide/x.png')).rejects.toMatchObject({ status: 404 });
    await expect(resolveBuildingFile(repo, '../x', 'guide/x.png')).rejects.toMatchObject({ status: 400 });
    writeFileSync(join(buildingDir(repo, 'twb'), 'guide', 'run.sh'), 'x');
    await expect(resolveBuildingFile(repo, 'twb', 'guide/run.sh')).rejects.toMatchObject({ status: 400 });
    symlinkSync(join(uploadsDir(repo), 'facade.png'), join(buildingDir(repo, 'twb'), 'guide', 'link.png'));
    await expect(resolveBuildingFile(repo, 'twb', 'guide/link.png')).rejects.toMatchObject({ status: 400 });
    expect((await listBuildings(repo)).buildings.map((b) => b.name)).toEqual(['twb']);
  });

  it('exports with the facades bottom to top, id and whole; paints face tiles through edit jobs and composes them', async () => {
    answer('building-faces', { faces: ['t0-roof', 't0-side-w'], roof_visible: { pass: true }, facade_colours_ok: true });
    await runBuildingFaces(install, repo, { building: 'twb', spec: 'tw-b', part: 'crown', facade: 'upload:crown.png' });
    expect(args('building-faces')).toEqual(['building-faces', 'tw-b', expect.stringMatching(/out$/), '--part', 'crown', '--facade', join(uploadsDir(repo), 'crown.png')]);
    answer('building-export', { id: 'TW-B', json: 'OUT/TW-B.json', qa: { ok: true, errors: [] }, contract_errors: [], ok: true });
    const exported = await runBuildingExport(install, repo, { building: 'twb', spec: 'tw-b', facades: ['upload:facade.png', 'upload:crown.png'], id: 'TW-B', whole: 'whole/TW-B.png' });
    expect(exported).toMatchObject({ ok: true, result: { json: 'TW-B.json' } });
    expect(args('building-export')).toEqual(['building-export', 'tw-b', expect.stringMatching(/out$/), '--facade', `${join(uploadsDir(repo), 'facade.png')},${join(uploadsDir(repo), 'crown.png')}`, '--id', 'TW-B', '--whole', 'whole/TW-B.png']);

    // paint: tiles become uploads, one edit job each with the style profile
    writeFileSync(join(uploadsDir(repo), 'bt-t0-roof-0.png'), 'PNG');
    writeFileSync(join(uploadsDir(repo), 'bt-t0-roof-0-mask.png'), 'PNG');
    writeFileSync(join(uploadsDir(repo), 'bt-t0-side-w-0.png'), 'PNG');
    writeFileSync(join(uploadsDir(repo), 'bt-t0-side-w-0-mask.png'), 'PNG');
    writeFileSync(join(forge, 'tiles.out'), JSON.stringify([
      { face: 't0-roof', kind: 'roof', rect: [112, 0, 192, 112], source: 'bt-t0-roof-0.png', mask: 'bt-t0-roof-0-mask.png' },
      { face: 't0-side-w', kind: 'side-w', rect: [0, 112, 112, 76], source: 'bt-t0-side-w-0.png', mask: 'bt-t0-side-w-0-mask.png' },
    ]));
    const painted = await paintBuilding(install, repo, { building: 'twb', target: 'faces', faces: ['t0-roof', 't0-side-w'], instruction: 'red brick' }, style);
    // answered at once with the tiles queued; the queue starts the jobs one after another
    expect(painted.paint.faces?.tiles.map((t) => [t.face, t.status])).toEqual([['t0-roof', 'pending'], ['t0-side-w', 'pending']]);
    await paintQueueIdle(repo);
    expect((await readBuilding(repo, 'twb')).paint.faces?.tiles.map((t) => [t.face, t.jobId, t.status])).toEqual([['t0-roof', 'e1', 'queued'], ['t0-side-w', 'e2', 'queued']]);
    const tilesArg = JSON.parse(readFileSync(join(forge, 'tiles-arg.json'), 'utf8'));
    expect(tilesArg).toMatchObject({ target: 'faces', base: join(buildingDir(repo, 'twb'), 'faces', 'faces.png'), paintMask: join(buildingDir(repo, 'twb'), 'faces', 'paint-mask.png'), only: ['t0-roof', 't0-side-w'], max: PAINT_TILE_MAX, outDir: uploadsDir(repo) });
    const created = JSON.parse(readFileSync(join(forge, 'create-1.json'), 'utf8'));
    expect(created).toMatchObject({ tool: 'edit', source: join(uploadsDir(repo), 'bt-t0-roof-0.png'), mask: join(uploadsDir(repo), 'bt-t0-roof-0-mask.png'), style: 'brinkrunners-city-v0', backend: 'codex' });
    expect(created.instruction).toMatch(/roof deck.*red brick$/);

    // the first job finishes: export composes it into painted/faces and passes that directory
    const job = join(jobsDir(repo), 'e1');
    writeFileSync(join(job, 'job.json'), readFileSync(join(job, 'job.json'), 'utf8').replace('"queued"', '"done"'));
    writeFileSync(join(job, 'out', 'edited.png'), 'PNG');
    await runBuildingExport(install, repo, { building: 'twb', spec: 'tw-b', facades: ['upload:facade.png'] });
    const exportArgs = args('building-export');
    expect(exportArgs.slice(-2)).toEqual(['--faces', join(buildingDir(repo, 'twb'), 'painted', 'faces')]);
    const compose = JSON.parse(readFileSync(join(forge, 'compose-arg.json'), 'utf8').trim());
    expect(compose.tiles).toEqual([{ jobId: 'e1', rect: [112, 0, 192, 112], image: join(job, 'out', 'edited.png'), mask: join(uploadsDir(repo), 'bt-t0-roof-0-mask.png') }]);
    expect(readFileSync(join(buildingDir(repo, 'twb'), 'painted', 'faces', 'faces.png'), 'utf8').trim()).toBe('PAINTED');
    const after = await readBuilding(repo, 'twb');
    expect(after.paint.faces?.composed).toBe(1);
    expect(after.paint.faces?.tiles.map((t) => t.status)).toEqual(['done', 'queued']);
    // usePainted false: no --faces
    await runBuildingExport(install, repo, { building: 'twb', spec: 'tw-b', facades: ['upload:facade.png'], usePainted: false });
    expect(args('building-export')).not.toContain('--faces');
    // a new faces sheet drops the stale paint
    await runBuildingFaces(install, repo, { building: 'twb', spec: 'tw-b' });
    expect((await readBuilding(repo, 'twb')).paint.faces).toBeUndefined();
  }, 20_000);

  it('paints the reference only after an export and refuses unknown buildings or empty tiles', async () => {
    await expect(paintBuilding(install, repo, { building: 'none', target: 'faces' }, style)).rejects.toMatchObject({ status: 404 });
    answer('building-guide', { qa: { pass: true } });
    await runBuildingGuide(install, repo, { building: 'twb', spec: 'tw-b' });
    await expect(paintBuilding(install, repo, { building: 'twb', target: 'faces' }, style)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/faces step first/) });
    await expect(paintBuilding(install, repo, { building: 'twb', target: 'reference' }, style)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/export step first/) });
    answer('building-export', { id: 'TW-B', ok: false, qa: { ok: false, errors: ['(e) reference render identical 0.9 < 0.98'] } }, 1);
    // fake export writes <cmd>.png; the reference image is named <id>.reference.png
    const exported = await runBuildingExport(install, repo, { building: 'twb', spec: 'tw-b', facades: ['upload:facade.png'] });
    expect(exported.ok).toBe(false);
    writeFileSync(join(buildingDir(repo, 'twb'), 'export', 'TW-B.reference.png'), 'PNG');
    // review #3: no production mask from PixelForge -> refused, never rebuilt from guide colours
    await expect(paintBuilding(install, repo, { building: 'twb', target: 'reference' }, style)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/no production paint mask \(TW-B\.paint-mask\.png\).*never rebuilds/) });
    writeFileSync(join(buildingDir(repo, 'twb'), 'export', 'TW-B.paint-mask.png'), 'MASK');
    writeFileSync(join(forge, 'tiles.out'), '[]');
    await expect(paintBuilding(install, repo, { building: 'twb', target: 'reference' }, style)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/nothing to paint/) });
    const dir = buildingDir(repo, 'twb');
    expect(JSON.parse(readFileSync(join(forge, 'tiles-arg.json'), 'utf8'))).toEqual({ target: 'reference', base: join(dir, 'paint', 'reference-base.png'), paintMask: join(dir, 'paint', 'reference-mask.png'), outDir: uploadsDir(repo), max: PAINT_TILE_MAX, prefix: expect.any(String) });
    expect(readFileSync(join(dir, 'paint', 'reference-mask.png'), 'utf8')).toBe('MASK');
    // a refused paint frees the project slot
    await expect(runBuildingGuide(install, repo, { building: 'twb', spec: 'tw-b' })).resolves.toBeTruthy();

    // painted reference: export passes it with its production mask (PS-19 --paint-mask); explicit masks win
    writeFileSync(join(uploadsDir(repo), 'r-0.png'), 'PNG');
    writeFileSync(join(uploadsDir(repo), 'r-0-mask.png'), 'PNG');
    writeFileSync(join(forge, 'tiles.out'), JSON.stringify([{ face: 'roof', kind: 'reference', rect: [0, 0, 10, 10], source: 'r-0.png', mask: 'r-0-mask.png' }]));
    await paintBuilding(install, repo, { building: 'twb', target: 'reference' }, style);
    await paintQueueIdle(repo);
    const job = join(jobsDir(repo), 'e1');
    writeFileSync(join(job, 'job.json'), readFileSync(join(job, 'job.json'), 'utf8').replace('"queued"', '"done"'));
    writeFileSync(join(job, 'out', 'edited.png'), 'PNG');
    await runBuildingExport(install, repo, { building: 'twb', spec: 'tw-b', facades: ['upload:facade.png'] });
    expect(args('building-export').slice(-4)).toEqual(['--reference', join(dir, 'painted', 'reference.png'), '--paint-mask', join(dir, 'paint', 'reference-mask.png')]);
    writeFileSync(join(uploadsDir(repo), 'own-mask.png'), 'PNG');
    await runBuildingExport(install, repo, { building: 'twb', spec: 'tw-b', facades: ['upload:facade.png'], paintMask: 'upload:own-mask.png', facesMask: 'upload:own-mask.png' });
    expect(args('building-export').slice(-6)).toEqual(['--reference', join(dir, 'painted', 'reference.png'), '--paint-mask', join(uploadsDir(repo), 'own-mask.png'), '--faces-mask', join(uploadsDir(repo), 'own-mask.png')]);
    await expect(runBuildingExport(install, repo, { building: 'twb', spec: 'tw-b', facades: ['upload:facade.png'], paintMask: 'upload:spec.json' })).rejects.toMatchObject({ status: 400 });
  }, 20_000);

  // review #2: paint workers run one at a time and hold the project slot until the last one ends
  it('runs paint jobs one at a time, holding the building slot until the last worker exits; stops one that runs too long', async () => {
    answer('building-faces', { faces: ['a', 'b', 'c'], roof_visible: { pass: true } });
    await runBuildingFaces(install, repo, { building: 'twb', spec: 'tw-b' });
    for (const n of ['a', 'b', 'c']) { writeFileSync(join(uploadsDir(repo), `${n}.png`), 'PNG'); writeFileSync(join(uploadsDir(repo), `${n}-m.png`), 'PNG'); }
    writeFileSync(join(forge, 'tiles.out'), JSON.stringify(['a', 'b', 'c'].map((n) => ({ face: n, kind: 'side-w', rect: [0, 0, 4, 4], source: `${n}.png`, mask: `${n}-m.png` }))));
    const log: string[] = [];
    const finish: Array<() => void> = [];
    let stops = 0;
    const start = async (input: Record<string, unknown>): Promise<TrackedJob> => {
      const name = String(input.source).replace(/^upload:/, '').replace('.png', '');
      log.push(`start ${name}`);
      // c never exits by itself: the time limit stops it
      const exited = new Promise<void>((done) => { if (name !== 'c') finish.push(() => { log.push(`exit ${name}`); done(); }); });
      return { jobId: `j-${name}`, status: 'queued', exited, stop: async () => { stops += 1; log.push(`stop ${name}`); return true; } };
    };
    await paintBuilding(install, repo, { building: 'twb', target: 'faces' }, style, { start, jobMaxMs: 300 });
    await new Promise((r) => setTimeout(r, 50));
    expect(log).toEqual(['start a']);
    // overlapping requests are refused while the queue holds the slot
    await expect(runBuildingGuide(install, repo, { building: 'other', spec: 'tw-b' })).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/painting twb/) });
    await expect(paintBuilding(install, repo, { building: 'twb', target: 'faces' }, style, { start })).rejects.toMatchObject({ status: 409 });
    expect((await readBuilding(repo, 'twb')).paint.faces?.tiles.map((t) => t.status)).toEqual(['failed', 'pending', 'pending']);
    finish.shift()!();
    await new Promise((r) => setTimeout(r, 50));
    expect(log).toEqual(['start a', 'exit a', 'start b']);
    finish.shift()!();
    await paintQueueIdle(repo);
    expect(log).toEqual(['start a', 'exit a', 'start b', 'exit b', 'start c', 'stop c']);
    expect(stops).toBe(1);
    const tiles = (await readBuilding(repo, 'twb')).paint.faces!.tiles;
    expect(tiles.map((t) => t.jobId)).toEqual(['j-a', 'j-b', 'j-c']);
    expect(tiles[2]).toMatchObject({ status: 'failed', error: 'stopped after 0 min' });
    // the slot is free again
    answer('building-guide', { qa: { pass: true } });
    await expect(runBuildingGuide(install, repo, { building: 'other', spec: 'tw-b' })).resolves.toBeTruthy();
    // a start that is refused marks that tile failed and the queue goes on
    let n = 0;
    await paintBuilding(install, repo, { building: 'twb', target: 'faces' }, style, { start: async () => { n += 1; if (n === 1) throw new Error('worker refused'); return { jobId: `k${n}`, status: 'queued', exited: Promise.resolve(), stop: async () => true }; } });
    await paintQueueIdle(repo);
    expect((await readBuilding(repo, 'twb')).paint.faces!.tiles.map((t) => [t.jobId ?? null, t.error ?? null])).toEqual([[null, 'worker refused'], ['k2', null], ['k3', null]]);
  }, 20_000);

  // review #1: no write follows a symlink out of the project
  it('refuses symlinked buildings, building roots and paint directories; outside files stay unchanged', async () => {
    const outside = join(base, 'outside');
    mkdirSync(join(outside, 'guide'), { recursive: true });
    writeFileSync(join(outside, 'guide', 'keep.txt'), 'KEEP');
    writeFileSync(join(outside, 'building.json'), 'OUTSIDE');
    answer('building-guide', { qa: { pass: true } });
    mkdirSync(buildingsDir(repo), { recursive: true });
    symlinkSync(outside, join(buildingsDir(repo), 'evil'));
    await expect(runBuildingGuide(install, repo, { building: 'evil', spec: 'tw-b' })).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/symlink/) });
    await expect(resolveBuildingFile(repo, 'evil', 'building.json')).rejects.toMatchObject({ status: 400 });
    // the whole buildings root as a symlink
    const repo2 = join(base, 'repo2');
    mkdirSync(join(repo2, 'assets'), { recursive: true });
    symlinkSync(outside, buildingsDir(repo2));
    await expect(runBuildingGuide(install, repo2, { building: 'guide', spec: 'tw-b' })).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/symlink/) });
    // a symlinked paint directory inside a real building
    await runBuildingGuide(install, repo, { building: 'twb', spec: 'tw-b' });
    answer('building-export', { id: 'TW-B', ok: true, qa: { ok: true } });
    await runBuildingExport(install, repo, { building: 'twb', spec: 'tw-b', facades: ['upload:facade.png'] });
    writeFileSync(join(buildingDir(repo, 'twb'), 'export', 'TW-B.reference.png'), 'PNG');
    writeFileSync(join(buildingDir(repo, 'twb'), 'export', 'TW-B.paint-mask.png'), 'PNG');
    symlinkSync(outside, join(buildingDir(repo, 'twb'), 'paint'));
    await expect(paintBuilding(install, repo, { building: 'twb', target: 'reference' }, style)).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/symlink in a building path: assets\/buildings\/twb\/paint/) });
    expect(readFileSync(join(outside, 'guide', 'keep.txt'), 'utf8')).toBe('KEEP');
    expect(readFileSync(join(outside, 'building.json'), 'utf8')).toBe('OUTSIDE');
    expect(readdirSync(outside).sort()).toEqual(['building.json', 'guide']);
  });

  // round 2, review #1: a symlink INSIDE the faces tree is never copied into painted/faces and written through
  it('refuses a symlinked faces image when composing the paint; the outside PNG stays byte-identical', async () => {
    const outside = join(base, 'outside');
    mkdirSync(outside);
    const victim = join(outside, 'victim.png');
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    writeFileSync(victim, bytes);
    answer('building-faces', { faces: ['t0-roof'], roof_visible: { pass: true }, facade_colours_ok: true });
    await runBuildingFaces(install, repo, { building: 'twb', spec: 'tw-b' });
    writeFileSync(join(uploadsDir(repo), 'r.png'), 'PNG');
    writeFileSync(join(uploadsDir(repo), 'r-m.png'), 'PNG');
    writeFileSync(join(forge, 'tiles.out'), JSON.stringify([{ face: 't0-roof', kind: 'roof', rect: [0, 0, 4, 4], source: 'r.png', mask: 'r-m.png' }]));
    await paintBuilding(install, repo, { building: 'twb', target: 'faces' }, style);
    await paintQueueIdle(repo);
    const job = join(jobsDir(repo), 'e1');
    writeFileSync(join(job, 'job.json'), readFileSync(join(job, 'job.json'), 'utf8').replace('"queued"', '"done"'));
    writeFileSync(join(job, 'out', 'edited.png'), 'PNG');
    const faces = join(buildingDir(repo, 'twb'), 'faces');
    answer('building-export', { id: 'TW-B', ok: true, qa: { ok: true } });
    // the composed image itself as a link out of the project
    rmSync(join(faces, 'faces.png'), { force: true });
    symlinkSync(victim, join(faces, 'faces.png'));
    await expect(runBuildingExport(install, repo, { building: 'twb', spec: 'tw-b', facades: ['upload:facade.png'] })).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/symlink in a building path: assets\/buildings\/twb\/faces\/faces\.png/) });
    expect(readFileSync(victim)).toEqual(bytes);
    expect(existsSync(join(forge, 'compose-arg.json'))).toBe(false);
    // a link deeper in the tree (masks/) is refused the same way; nothing of painted/faces is left behind
    rmSync(join(faces, 'faces.png'));
    writeFileSync(join(faces, 'faces.png'), 'PNG');
    symlinkSync(victim, join(faces, 'masks', 'evil.png'));
    await expect(runBuildingExport(install, repo, { building: 'twb', spec: 'tw-b', facades: ['upload:facade.png'] })).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/symlink in a building path: assets\/buildings\/twb\/faces\/masks\/evil\.png/) });
    expect(existsSync(join(buildingDir(repo, 'twb'), 'painted', 'faces'))).toBe(false);
    // the whole faces directory as a link (to a tree that looks like a faces sheet)
    const outsideFaces = join(base, 'outside-faces');
    mkdirSync(outsideFaces);
    writeFileSync(join(outsideFaces, 'faces.json'), '{}');
    writeFileSync(join(outsideFaces, 'faces.png'), bytes);
    rmSync(faces, { recursive: true });
    symlinkSync(outsideFaces, faces);
    await expect(runBuildingExport(install, repo, { building: 'twb', spec: 'tw-b', facades: ['upload:facade.png'] })).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/symlink in a building path: assets\/buildings\/twb\/faces$/) });
    expect(readFileSync(victim)).toEqual(bytes);
    expect(readFileSync(join(outsideFaces, 'faces.png'))).toEqual(bytes);
    expect(readdirSync(outside)).toEqual(['victim.png']);
    // the slot is free after a refusal, and a clean tree composes as before
    rmSync(faces);
    answer('building-faces', { faces: ['t0-roof'], roof_visible: { pass: true }, facade_colours_ok: true });
    await runBuildingFaces(install, repo, { building: 'twb', spec: 'tw-b' });
    writeFileSync(join(forge, 'tiles.out'), JSON.stringify([{ face: 't0-roof', kind: 'roof', rect: [0, 0, 4, 4], source: 'r.png', mask: 'r-m.png' }]));
    await paintBuilding(install, repo, { building: 'twb', target: 'faces' }, style);
    await paintQueueIdle(repo);
    const job2 = join(jobsDir(repo), 'e2');
    writeFileSync(join(job2, 'job.json'), readFileSync(join(job2, 'job.json'), 'utf8').replace('"queued"', '"done"'));
    writeFileSync(join(job2, 'out', 'edited.png'), 'PNG');
    await runBuildingExport(install, repo, { building: 'twb', spec: 'tw-b', facades: ['upload:facade.png'] });
    expect(readFileSync(join(buildingDir(repo, 'twb'), 'painted', 'faces', 'faces.png'), 'utf8').trim()).toBe('PAINTED');
    expect(readFileSync(victim)).toEqual(bytes);
  }, 20_000);

  it('refuses a symlinked export reference or mask as the paint source; the outside file is not copied in', async () => {
    const victim = join(base, 'secret.png');
    writeFileSync(victim, 'SECRET');
    answer('building-export', { id: 'TW-B', ok: true, qa: { ok: true } });
    await runBuildingExport(install, repo, { building: 'twb', spec: 'tw-b', facades: ['upload:facade.png'] });
    const dir = buildingDir(repo, 'twb');
    symlinkSync(victim, join(dir, 'export', 'TW-B.reference.png'));
    writeFileSync(join(dir, 'export', 'TW-B.paint-mask.png'), 'MASK');
    await expect(paintBuilding(install, repo, { building: 'twb', target: 'reference' }, style)).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/not a regular file in a building path: assets\/buildings\/twb\/export\/TW-B\.reference\.png/) });
    expect(existsSync(join(dir, 'paint', 'reference-base.png'))).toBe(false);
    rmSync(join(dir, 'export', 'TW-B.reference.png'));
    writeFileSync(join(dir, 'export', 'TW-B.reference.png'), 'PNG');
    rmSync(join(dir, 'export', 'TW-B.paint-mask.png'));
    symlinkSync(victim, join(dir, 'export', 'TW-B.paint-mask.png'));
    await expect(paintBuilding(install, repo, { building: 'twb', target: 'reference' }, style)).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/TW-B\.paint-mask\.png/) });
    expect(existsSync(join(dir, 'paint', 'reference-mask.png'))).toBe(false);
    expect(readFileSync(victim, 'utf8')).toBe('SECRET');
  });

  // round 2, review #2: a stop that reports surviving processes keeps the slot closed until a retried stop confirms it
  it('keeps the slot closed after a timed-out paint worker that did not stop, and moves on only once it has', async () => {
    answer('building-faces', { faces: ['a', 'b'], roof_visible: { pass: true } });
    await runBuildingFaces(install, repo, { building: 'twb', spec: 'tw-b' });
    for (const n of ['a', 'b']) { writeFileSync(join(uploadsDir(repo), `${n}.png`), 'PNG'); writeFileSync(join(uploadsDir(repo), `${n}-m.png`), 'PNG'); }
    writeFileSync(join(forge, 'tiles.out'), JSON.stringify(['a', 'b'].map((n) => ({ face: n, kind: 'side-w', rect: [0, 0, 4, 4], source: `${n}.png`, mask: `${n}-m.png` }))));
    const log: string[] = [];
    const stubborn = stubbornStop(2);
    const start = async (input: Record<string, unknown>): Promise<TrackedJob> => {
      const name = String(input.source).replace(/^upload:/, '').replace('.png', '');
      log.push(`start ${name}`);
      // a's worker never exits by itself and its first stops leave processes alive
      if (name === 'a') return { jobId: 'j-a', status: 'queued', exited: new Promise<void>(() => {}), stop: async () => { log.push('stop a'); return stubborn.stop(); } };
      return { jobId: `j-${name}`, status: 'queued', exited: Promise.resolve(), stop: async () => true };
    };
    await paintBuilding(install, repo, { building: 'twb', target: 'faces' }, style, { start, jobMaxMs: 100, stopRetryMs: 30 });
    await tick(400);
    // the failed stops are retried; b is NOT started while a's worker may still run
    expect(log.filter((l) => l.startsWith('start'))).toEqual(['start a']);
    expect(stubborn.calls()).toBe(3);
    const a = (await readBuilding(repo, 'twb')).paint.faces!.tiles[0]!;
    expect(a.error).toMatch(/ran longer than 0 min; stopping its worker did not finish - the building slot stays closed until it has stopped/);
    expect(a.error).not.toMatch(/^stopped/);
    // overlapping requests are refused, saying why
    await expect(runBuildingGuide(install, repo, { building: 'other', spec: 'tw-b' })).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/painting twb: a paint worker that did not stop is still being stopped/) });
    await expect(paintBuilding(install, repo, { building: 'twb', target: 'faces' }, style, { start })).rejects.toMatchObject({ status: 409 });
    expect(existsSync(buildingDir(repo, 'other'))).toBe(false);
    // the stop is confirmed: the queue goes on with b, then frees the slot
    stubborn.confirm();
    await paintQueueIdle(repo);
    expect(log.filter((l) => l.startsWith('start'))).toEqual(['start a', 'start b']);
    expect((await readBuilding(repo, 'twb')).paint.faces!.tiles.map((t) => [t.jobId, t.error ?? null])).toEqual([['j-a', 'stopped after 0 min'], ['j-b', null]]);
    answer('building-guide', { qa: { pass: true } });
    await expect(runBuildingGuide(install, repo, { building: 'other', spec: 'tw-b' })).resolves.toBeTruthy();
  }, 20_000);

  it('keeps the slot closed after a job start whose timed-out worker did not stop', async () => {
    answer('building-faces', { faces: ['a', 'b'], roof_visible: { pass: true } });
    await runBuildingFaces(install, repo, { building: 'twb', spec: 'tw-b' });
    for (const n of ['a', 'b']) { writeFileSync(join(uploadsDir(repo), `${n}.png`), 'PNG'); writeFileSync(join(uploadsDir(repo), `${n}-m.png`), 'PNG'); }
    writeFileSync(join(forge, 'tiles.out'), JSON.stringify(['a', 'b'].map((n) => ({ face: n, kind: 'side-w', rect: [0, 0, 4, 4], source: `${n}.png`, mask: `${n}-m.png` }))));
    const stubborn = stubbornStop(0);
    const started: string[] = [];
    const start = async (input: Record<string, unknown>): Promise<TrackedJob> => {
      const name = String(input.source).replace(/^upload:/, '').replace('.png', '');
      started.push(name);
      if (name === 'a') throw Object.assign(new Error('PixelForge did not create the job in time; stopping the worker did not finish'), { status: 409, stopped: false, stop: stubborn.stop });
      return { jobId: `j-${name}`, status: 'queued', exited: Promise.resolve(), stop: async () => true };
    };
    await paintBuilding(install, repo, { building: 'twb', target: 'faces' }, style, { start, stopRetryMs: 30 });
    await tick(200);
    expect(started).toEqual(['a']);
    expect((await readBuilding(repo, 'twb')).paint.faces!.tiles[0]).toMatchObject({ status: 'failed', error: expect.stringMatching(/the building slot stays closed until it has stopped/) });
    await expect(runBuildingGuide(install, repo, { building: 'other', spec: 'tw-b' })).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/did not stop/) });
    stubborn.confirm();
    await paintQueueIdle(repo);
    expect(started).toEqual(['a', 'b']);
    expect((await readBuilding(repo, 'twb')).paint.faces!.tiles[0]!.error).toMatch(/its worker has now stopped$/);
  }, 20_000);

  it('keeps the slot closed after a building step or tiles worker that timed out and did not stop', async () => {
    const stubborn = stubbornStop(0);
    const stuck = () => Promise.reject(Object.assign(new Error('python timed out after 1 ms'), { stdout: '', stderr: '', stopped: false, stop: stubborn.stop }));
    vi.mocked(execTree).mockImplementationOnce(stuck);
    await expect(runBuildingGuide(install, repo, { building: 'twb', spec: 'tw-b' })).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/building-guide failed: python timed out.*slot stays closed until it has stopped/) });
    await expect(runBuildingFaces(install, repo, { building: 'b', spec: 'tw-b' })).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/\(guide: a PixelForge worker that did not stop is still being stopped\)/) });
    stubborn.confirm();
    await tick();
    answer('building-faces', { faces: ['a'], roof_visible: { pass: true } });
    await expect(runBuildingFaces(install, repo, { building: 'twb', spec: 'tw-b' })).resolves.toMatchObject({ ok: true });
    // the same for the tiles worker of a paint request
    const again = stubbornStop(0);
    vi.mocked(execTree).mockImplementationOnce(() => Promise.reject(Object.assign(new Error('python timed out after 1 ms'), { stdout: '', stderr: '', stopped: false, stop: again.stop })));
    await expect(paintBuilding(install, repo, { building: 'twb', target: 'faces' }, style)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/building tiles failed.*slot stays closed/) });
    await tick();
    expect(again.calls()).toBe(1);
    await expect(runBuildingGuide(install, repo, { building: 'other', spec: 'tw-b' })).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/painting twb: a PixelForge worker that did not stop/) });
    again.confirm();
    await tick();
    answer('building-guide', { qa: { pass: true } });
    await expect(runBuildingGuide(install, repo, { building: 'other', spec: 'tw-b' })).resolves.toBeTruthy();
    // a timeout whose stop DID finish frees the slot at once, as before
    vi.mocked(execTree).mockImplementationOnce(() => Promise.reject(Object.assign(new Error('python timed out after 1 ms'), { stdout: '', stderr: '', stopped: true, stop: async () => true })));
    await expect(runBuildingGuide(install, repo, { building: 'twb', spec: 'tw-b' })).rejects.toMatchObject({ status: 409, message: expect.not.stringMatching(/slot stays closed/) });
    await expect(runBuildingGuide(install, repo, { building: 'twb', spec: 'tw-b' })).resolves.toBeTruthy();
  }, 20_000);

  // round 3, R2-3: the temporary output of a step whose worker survived a stop goes only after the stop is confirmed
  it('keeps a step\'s temporary output while its worker has not stopped and removes it once stop is confirmed', async () => {
    const stubborn = stubbornStop(0);
    vi.mocked(execTree).mockImplementationOnce(async (_file, argv) => {
      const out = (argv as string[])[7]!;
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, 'partial.png'), 'PARTIAL');
      throw Object.assign(new Error('python timed out after 1 ms'), { stdout: '', stderr: '', stopped: false, stop: stubborn.stop });
    });
    await expect(runBuildingGuide(install, repo, { building: 'twb', spec: 'tw-b' })).rejects.toMatchObject({ status: 409 });
    await tick();
    const dir = buildingDir(repo, 'twb');
    expect(readdirSync(dir).filter((n) => n.startsWith('.guide-'))).toHaveLength(1);
    stubborn.confirm();
    await tick();
    expect(readdirSync(dir).filter((n) => n.startsWith('.guide-'))).toHaveLength(0);
  });

  async function exportedBuilding() {
    answer('building-export', { id: 'TW-B', ok: true, qa: { ok: true } });
    await runBuildingExport(install, repo, { building: 'twb', spec: 'tw-b', facades: ['upload:facade.png'] });
    const dir = buildingDir(repo, 'twb');
    writeFileSync(join(dir, 'export', 'TW-B.reference.png'), 'PNG');
    writeFileSync(join(dir, 'export', 'TW-B.paint-mask.png'), 'MASK');
    return dir;
  }

  // round 3, R2-1: replacement DURING the copy (after the lstat / before the destination check) is refused too
  it('refuses a source swapped for a symlink after its lstat; the outside file is untouched', async () => {
    const dir = await exportedBuilding();
    const victim = join(base, 'secret.png');
    writeFileSync(victim, 'SECRET');
    buildingFsHooks.afterSourceCheck = (from) => {
      if (!from.endsWith('TW-B.reference.png')) return;
      rmSync(from);
      symlinkSync(victim, from);
    };
    await expect(paintBuilding(install, repo, { building: 'twb', target: 'reference' }, style)).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/symlink in a building path: assets\/buildings\/twb\/export\/TW-B\.reference\.png/) });
    expect(existsSync(join(dir, 'paint', 'reference-base.png'))).toBe(false);
    expect(readFileSync(victim, 'utf8')).toBe('SECRET');
  });

  it('refuses a destination parent swapped for a symlink before the write; the outside directory stays empty', async () => {
    const dir = await exportedBuilding();
    const outside = join(base, 'outside');
    mkdirSync(outside);
    buildingFsHooks.beforeDestCheck = (to) => {
      if (!to.endsWith('reference-base.png')) return;
      rmSync(join(dir, 'paint'), { recursive: true, force: true });
      symlinkSync(outside, join(dir, 'paint'));
    };
    await expect(paintBuilding(install, repo, { building: 'twb', target: 'reference' }, style)).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/leaves the building directory/) });
    expect(readdirSync(outside)).toEqual([]);
  });

  it('refuses a destination parent swapped for a symlink between the removal and the open; the outside directory stays empty', async () => {
    const dir = await exportedBuilding();
    const outside = join(base, 'outside');
    mkdirSync(outside);
    buildingFsHooks.afterDestRemoval = (to) => {
      if (!to.endsWith('reference-base.png')) return;
      rmSync(join(dir, 'paint'), { recursive: true, force: true });
      symlinkSync(outside, join(dir, 'paint'));
    };
    await expect(paintBuilding(install, repo, { building: 'twb', target: 'reference' }, style)).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/leaves the building directory/) });
    expect(readdirSync(outside)).toEqual([]);
  });

  it('fails when the destination parent is swapped right after the write (the window that stays open), without deleting outside', async () => {
    const dir = await exportedBuilding();
    const outside = join(base, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'reference-base.png'), 'OUTSIDE');
    buildingFsHooks.afterWrite = (to) => {
      if (!to.endsWith('reference-base.png')) return;
      renameSync(join(dir, 'paint'), join(dir, 'paint-moved'));
      symlinkSync(outside, join(dir, 'paint'));
    };
    await expect(paintBuilding(install, repo, { building: 'twb', target: 'reference' }, style)).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/leaves the building directory/) });
    expect(readFileSync(join(outside, 'reference-base.png'), 'utf8')).toBe('OUTSIDE');
  });

  it('R3-1: a destination parent swapped after the source check refuses before anything is removed outside', async () => {
    const dir = await exportedBuilding();
    const outside = join(base, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'reference-base.png'), 'OUTSIDE');
    buildingFsHooks.afterSourceCheck = (from) => {
      if (!from.endsWith('TW-B.reference.png')) return;
      rmSync(join(dir, 'paint'), { recursive: true, force: true });
      symlinkSync(outside, join(dir, 'paint'));
    };
    await expect(paintBuilding(install, repo, { building: 'twb', target: 'reference' }, style)).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/leaves the building directory/) });
    expect(readFileSync(join(outside, 'reference-base.png'), 'utf8')).toBe('OUTSIDE');
    expect(readdirSync(outside)).toEqual(['reference-base.png']);
  });

  it('R3-3: building.json is not written when the building directory is swapped before the metadata write', async () => {
    answer('building-guide', { spec: 'TW-B', qa: { pass: true }, files: [] });
    const outside = join(base, 'outside');
    mkdirSync(outside);
    const dir = join(repo, 'assets', 'buildings', 'twb');
    buildingFsHooks.beforeDestCheck = (to) => {
      if (!/\.building\.json\.tmp-/.test(to)) return;
      renameSync(dir, `${dir}-moved`);
      symlinkSync(outside, dir);
    };
    await expect(runBuildingGuide(install, repo, { building: 'twb', spec: 'tw-b' })).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/leaves the building directory/) });
    expect(readdirSync(outside).filter((f) => f.startsWith('.building.json') || f === 'building.json')).toEqual([]);
  });

  it('R3-3: the export contract JSON is not rewritten when the output directory is swapped first', async () => {
    const outside = join(base, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'TW-B.json'), 'OUTSIDE');
    writeFileSync(join(forge, 'building-export.file'), JSON.stringify({ sources: [{ path: join(repo, 'assets', 'x.png') }] }));
    answer('building-export', { id: 'TW-B', json: 'OUT/TW-B.json', qa: { ok: true, errors: [] }, contract_errors: [], ok: true });
    buildingFsHooks.beforeDestCheck = (to) => {
      if (!/\.export-[^/]+\/out\/TW-B\.json$/.test(to)) return;
      const out = dirname(to);
      renameSync(out, `${out}-moved`);
      symlinkSync(outside, out);
    };
    await expect(runBuildingExport(install, repo, { building: 'twb', spec: 'tw-b', facades: ['upload:facade.png'], id: 'TW-B' })).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/leaves the building directory/) });
    expect(readFileSync(join(outside, 'TW-B.json'), 'utf8')).toBe('OUTSIDE');
  });

  describe('R4-1: the step temporary directory is created and removed only inside the building', () => {
    const TMP = /\/\.guide-[^/]{6}$/;
    const swapToOutside = (outside: string, then?: (tmpName: string) => void) => (to: string) => {
      if (!TMP.test(to)) return;
      const dir = dirname(to);
      mkdirSync(join(outside, basename(to)), { recursive: true });
      writeFileSync(join(outside, basename(to), 'keep.txt'), 'OUTSIDE');
      renameSync(dir, `${dir}-moved`);
      symlinkSync(outside, dir);
      then?.(basename(to));
    };

    it('(a) leaves an outside directory of the same name alone when the building is swapped before the finally cleanup', async () => {
      answer('building-guide', { spec: 'TW-B', qa: { pass: true }, files: [] });
      const outside = join(base, 'outside');
      mkdirSync(outside);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      buildingFsHooks.beforeDestCheck = swapToOutside(outside);
      await runBuildingGuide(install, repo, { building: 'twb', spec: 'tw-b' }).catch(() => {});
      expect(readdirSync(outside).length).toBe(1);
      expect(readFileSync(join(outside, readdirSync(outside)[0]!, 'keep.txt'), 'utf8')).toBe('OUTSIDE');
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/not removed/));
      warn.mockRestore();
    });

    it('(b) leaves an outside directory of the same name alone when the building is swapped before the deferred cleanup', async () => {
      const stubborn = stubbornStop(0);
      vi.mocked(execTree).mockImplementationOnce(() => Promise.reject(Object.assign(new Error('python timed out after 1 ms'), { stdout: '', stderr: '', stopped: false, stop: stubborn.stop })));
      const outside = join(base, 'outside');
      mkdirSync(outside);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      let swapped = false;
      await expect(runBuildingGuide(install, repo, { building: 'twb', spec: 'tw-b' })).rejects.toMatchObject({ status: 409 });
      buildingFsHooks.beforeDestCheck = (to) => { if (!swapped && TMP.test(to)) { swapped = true; swapToOutside(outside)(to); } };
      stubborn.confirm();
      await tick();
      expect(swapped).toBe(true);
      expect(readFileSync(join(outside, readdirSync(outside)[0]!, 'keep.txt'), 'utf8')).toBe('OUTSIDE');
      warn.mockRestore();
    });

    it('skips the removal when the path is no longer the directory that was created', async () => {
      answer('building-guide', { spec: 'TW-B', qa: { pass: true }, files: [] });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      let kept = '';
      buildingFsHooks.beforeDestCheck = (to) => {
        if (!TMP.test(to)) return;
        renameSync(to, `${to}-orig`);
        mkdirSync(to);
        writeFileSync(join(to, 'keep.txt'), 'OTHER');
        kept = to;
      };
      await runBuildingGuide(install, repo, { building: 'twb', spec: 'tw-b' });
      expect(readFileSync(join(kept, 'keep.txt'), 'utf8')).toBe('OTHER');
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/not removed/));
      warn.mockRestore();
    });

    it('refuses mkdtemp when the building directory is swapped first; nothing is created outside', async () => {
      const outside = join(base, 'outside');
      mkdirSync(outside);
      const dir = join(repo, 'assets', 'buildings', 'twb');
      buildingFsHooks.beforeDestCheck = (to) => {
        if (!/\/\.guide-$/.test(to)) return;
        renameSync(dir, `${dir}-moved`);
        symlinkSync(outside, dir);
      };
      await expect(runBuildingGuide(install, repo, { building: 'twb', spec: 'tw-b' })).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/leaves the building directory/) });
      expect(readdirSync(outside)).toEqual([]);
    });
  });

  it('says what each face is in the paint prompt', () => {
    expect(paintPrompt('roof')).toMatch(/roof deck seen from above/);
    expect(paintPrompt('side-e')).toMatch(/side wall/);
    expect(paintPrompt('crown-s')).toMatch(/crown/);
    expect(paintPrompt('reference', ' warm light ')).toMatch(/setback decks.*warm light$/);
    expect(paintPrompt('weird')).toMatch(/this building surface/);
  });
});

// Real Python (PixelForge venv: numpy + PIL) for the building worker, and the whole pipeline against a PixelForge
// checkout with building-guide/faces/export (`PIXELFORGE_TEST_PKG=<pixel-studio checkout>` or `<PixelArt>/tools/pixelforge`).
const realPython = join(process.env.PIXELFORGE_HOME ?? join(process.env.HOME ?? '', 'ai-projects', 'PixelArt_Skorowid_Games'), '.venv', 'bin', 'python');
const realPkg = process.env.PIXELFORGE_TEST_PKG;
const hasPil = existsSync(realPython) && (() => { try { execFileSync(realPython, ['-c', 'import numpy, PIL']); return true; } catch { return false; } })();
const png = (path: string, code: string) => execFileSync(realPython, ['-c', `import sys, numpy as np; from PIL import Image\n${code}\nImage.fromarray(img, "RGBA").save(sys.argv[1])`, path]);
const pixel = (path: string, x: number, y: number) => execFileSync(realPython, ['-c', 'import sys; from PIL import Image; print(list(Image.open(sys.argv[1]).convert("RGBA").getpixel((int(sys.argv[2]), int(sys.argv[3])))))', path, String(x), String(y)]).toString().trim();

describe.skipIf(!hasPil)('building worker (real Python)', () => {
  let base: string;
  beforeEach(() => { base = mkdtempSync(join(tmpdir(), 'cez-pixel-bworker-')); });
  afterEach(() => rmSync(base, { recursive: true, force: true }));
  const run = (mode: string, arg: unknown) => JSON.parse(execFileSync(realPython, ['-I', '-c', BUILDING_WORKER, base, mode, JSON.stringify(arg)]).toString());

  it('cuts faces into <= 256 px tiles with masks and composes edits back inside the masks only', () => {
    // a 600x300 sheet: face A 520x300 (3x2 tiles), face B 40x40 with no paint pixels (skipped)
    png(join(base, 'faces.png'), 'img = np.zeros((300, 600, 4), np.uint8); img[..., 3] = 255; img[..., 0] = 90');
    png(join(base, 'paint.png'), 'img = np.zeros((300, 600, 4), np.uint8); img[..., 3] = 255; img[:, :520, :3] = 255');
    writeFileSync(join(base, 'faces.json'), JSON.stringify({ faces: [{ id: 'A', kind: 'roof', rect: [0, 0, 520, 300] }, { id: 'B', kind: 'side-w', rect: [540, 0, 40, 40] }] }));
    execFileSync(realPython, ['-c', 'import sys; from PIL import Image; Image.open(sys.argv[1]).convert("L").save(sys.argv[1])', join(base, 'paint.png')]);
    const tiles = run('tiles', { target: 'faces', base: join(base, 'faces.png'), paintMask: join(base, 'paint.png'), facesJson: join(base, 'faces.json'), only: null, outDir: base, max: 256, prefix: 'p' }) as Array<{ face: string; rect: number[]; source: string; mask: string }>;
    expect(tiles.map((t) => t.face)).toEqual(['A', 'A', 'A', 'A', 'A', 'A']);
    expect(tiles.every((t) => t.rect[2]! <= 256 && t.rect[3]! <= 256)).toBe(true);
    expect(tiles.reduce((s, t) => s + t.rect[2]! * t.rect[3]!, 0)).toBe(520 * 300);
    expect(existsSync(join(base, tiles[0]!.source)) && existsSync(join(base, tiles[0]!.mask))).toBe(true);
    // an "edit" of tile 0 paints its left half green; the mask covers only the left 10 columns
    const t = tiles[0]!;
    png(join(base, 'edit.png'), `img = np.zeros((${t.rect[3]}, ${t.rect[2]}, 4), np.uint8); img[...] = (0, 200, 0, 255)`);
    png(join(base, 'm.png'), `img = np.zeros((${t.rect[3]}, ${t.rect[2]}, 4), np.uint8); img[..., 3] = 255; img[:, :10, :3] = 255`);
    expect(run('compose', { base: join(base, 'faces.png'), tiles: [{ jobId: 'e1', rect: t.rect, image: join(base, 'edit.png'), mask: join(base, 'm.png') }, { jobId: 'bad', rect: [0, 0, 5, 5], image: join(base, 'edit.png'), mask: join(base, 'm.png') }], out: join(base, 'out.png') }))
      .toEqual({ composed: 1, skipped: ['bad'] });
    expect(pixel(join(base, 'out.png'), t.rect[0]! + 2, t.rect[1]! + 2)).toBe('[0, 200, 0, 255]');
    expect(pixel(join(base, 'out.png'), t.rect[0]! + 20, t.rect[1]! + 2)).toBe('[90, 0, 0, 255]');
    // only: a face filter; B has no paint pixels
    expect(run('tiles', { target: 'faces', base: join(base, 'faces.png'), paintMask: join(base, 'paint.png'), facesJson: join(base, 'faces.json'), only: ['B'], outDir: base, max: 256, prefix: 'q' })).toEqual([]);
  }, 30_000);
});

const hasBuilding = Boolean(realPkg && existsSync(join(realPkg, 'pixelforge', 'building', 'export3d.py')));
describe.skipIf(!hasPil || !hasBuilding)('current PixelForge building pipeline', () => {
  it('guide -> faces -> paint tiles -> compose -> export with real PixelForge (no image generation)', async () => {
    const base = mkdtempSync(join(tmpdir(), 'cez-pixel-realb-'));
    try {
      const repo = join(base, 'repo');
      const install: PixelForgeInstall = { home: base, pkg: realPkg!, launcher: '', python: realPython };
      mkdirSync(uploadsDir(repo), { recursive: true });
      const specs = await listBuildingSpecs(install);
      expect(specs.errors).toEqual([]);
      for (const name of ['tw-b', 'tw-c', 'tw-sky']) expect(specs.specs.map((s) => s.name)).toContain(name);
      // the PixelForge export test's synthetic tower: two parts, 160 px wide, a 2-tile deck
      writeFileSync(join(uploadsDir(repo), 'spec.json'), JSON.stringify({ id: 'T-1', mode: 'tower', width_px: 160, depth_px: 128, storey_px: 64, tiers: [{ height_px: 120, part: 'lower' }, { height_px: 60, part: 'crown' }], parapet: { height_px: 8, width_px: 6 }, roof_equipment: [{ x: 0.1, z: 0.2, w: 0.2, d: 0.3, h_px: 16 }], canopies: [], crown: null, spire: null }));
      const part = (name: string, w: number, h: number, seed: number) => png(join(uploadsDir(repo), name), `rng = np.random.default_rng(${seed}); pal = rng.integers(0, 256, (40, 3)); img = np.zeros((${h}, ${w}, 4), np.uint8); idx = rng.integers(0, 40, (${h} // 2 + 1, ${w} // 2 + 1)).repeat(2, 0).repeat(2, 1)[:${h}, :${w}]; img[..., :3] = pal[idx]; img[..., 3] = 255`);
      part('lower.png', 160, 120, 1);
      part('crown.png', 160, 60, 2);

      const guide = await runBuildingGuide(install, repo, { building: 't1', spec: 'tw-b' });
      expect(guide.ok).toBe(true);
      expect(guide.files).toEqual(expect.arrayContaining(['guide.png', 'labels.png', 'guide.json']));
      expect((guide.result.qa as { deck_ratio: number }).deck_ratio).toBeGreaterThanOrEqual(0.2);
      const edit = await runBuildingGuide(install, repo, { building: 't1', spec: 'upload:spec.json', part: 'crown', facade: 'upload:crown.png' });
      expect(edit.files).toEqual(expect.arrayContaining(['composite.png', 'paint-mask.png']));

      const faces = await runBuildingFaces(install, repo, { building: 't1', spec: 'upload:spec.json' });
      expect(faces.files).toEqual(expect.arrayContaining(['faces.json', 'faces.png', 'paint-mask.png']));
      expect(faces.files.some((f) => f.startsWith('masks/'))).toBe(true);

      const placeholder = await runBuildingExport(install, repo, { building: 't1', spec: 'upload:spec.json', facades: ['upload:lower.png', 'upload:crown.png'], id: 'T-1' });
      expect(placeholder.result).toMatchObject({ id: 'T-1', provenance: 'placeholder', contract_errors: [] });
      expect(placeholder.ok).toBe(true);
      expect(placeholder.files).toEqual(expect.arrayContaining(['T-1.json', 'T-1.png', 'T-1.reference.png', 'T-1.qa.json']));
      const doc = pixelBuilding3dSchema.parse(JSON.parse(readFileSync((await resolveBuildingFile(repo, 't1', 'export/T-1.json')).path, 'utf8')));
      expect((doc as { sources?: Array<{ path: string }> }).sources?.map((x) => x.path)).toEqual(['assets/pixel-uploads/lower.png', 'assets/pixel-uploads/crown.png', 'T-1.reference.png']);
      expect(doc.tiers.length).toBeGreaterThanOrEqual(1);

      // paint through the real tiling (PixelForge venv) with a stand-in for the Codex job: each "edit" is a flat colour
      const dir = buildingDir(repo, 't1');
      let jobs = 0;
      const fakeEdit = (rgb: string) => async (input: Record<string, unknown>): Promise<TrackedJob> => {
        const id = `j${(jobs += 1)}`;
        const job = join(jobsDir(repo), id);
        mkdirSync(join(job, 'out'), { recursive: true });
        writeFileSync(join(job, 'job.json'), JSON.stringify({ schema: 'pixelforge.job/1', id, tool: 'edit', backend: 'codex', status: 'done', created: '', updated: '' }));
        execFileSync(realPython, ['-c', `import sys, numpy as np; from PIL import Image; a = np.array(Image.open(sys.argv[1]).convert("RGBA")); a[...] = (${rgb}, 255); Image.fromarray(a).save(sys.argv[2])`, join(uploadsDir(repo), String(input.source).replace(/^upload:/, '')), join(job, 'out', 'edited.png')]);
        return { jobId: id, status: 'done', exited: Promise.resolve(), stop: async () => true };
      };
      await paintBuilding(install, repo, { building: 't1', target: 'faces' }, style, { start: fakeEdit('120, 90, 70') });
      await paintQueueIdle(repo);
      const faceTiles = (await readBuilding(repo, 't1')).paint.faces!.tiles;
      expect(faceTiles.length).toBeGreaterThan(0);
      expect(faceTiles.every((t) => t.rect[2] <= 256 && t.rect[3] <= 256 && t.status === 'done')).toBe(true);
      const painted = await runBuildingExport(install, repo, { building: 't1', spec: 'upload:spec.json', facades: ['upload:lower.png', 'upload:crown.png'], id: 'T-1' });
      expect(painted.input).toMatchObject({ painted: ['faces'] });
      expect(painted.result).toMatchObject({ id: 'T-1', contract_errors: [] });
      expect((await readBuilding(repo, 't1')).paint.faces?.composed).toBe(faceTiles.length);
      expect(existsSync(join(dir, 'painted', 'faces', 'faces.json'))).toBe(true);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }, 300_000);

  // Codex review #3: an approved facade that contains a guide colour is never painted over
  it('paints the reference only inside the production mask, also when the facade contains a guide colour', async () => {
    const base = mkdtempSync(join(tmpdir(), 'cez-pixel-realref-'));
    try {
      const repo = join(base, 'repo');
      const install: PixelForgeInstall = { home: base, pkg: realPkg!, launcher: '', python: realPython };
      mkdirSync(uploadsDir(repo), { recursive: true });
      writeFileSync(join(uploadsDir(repo), 'spec.json'), JSON.stringify({ id: 'T-1', mode: 'tower', width_px: 160, depth_px: 128, storey_px: 64, tiers: [{ height_px: 120, part: 'lower' }, { height_px: 60, part: 'crown' }], parapet: { height_px: 8, width_px: 6 }, roof_equipment: [], canopies: [], crown: null, spire: null }));
      const gc = execFileSync(realPython, ['-I', '-c', 'import sys; sys.path.insert(0, sys.argv[1]); from pixelforge.building.guide import GUIDE_COLORS as G; c = G["roof_deck"].lstrip("#"); print(",".join(str(int(c[i:i + 2], 16)) for i in (0, 2, 4)))', realPkg!]).toString().trim();
      png(join(uploadsDir(repo), 'lower.png'), 'img = np.zeros((120, 160, 4), np.uint8); img[...] = (60, 70, 80, 255)');
      // the crown facade: a 30x10 block of approved pixels in the roof-deck GUIDE colour
      png(join(uploadsDir(repo), 'crown.png'), `img = np.zeros((60, 160, 4), np.uint8); img[...] = (90, 60, 50, 255); img[20:30, 40:70, :3] = (${gc})`);
      await runBuildingFaces(install, repo, { building: 't1', spec: 'upload:spec.json' });
      const first = await runBuildingExport(install, repo, { building: 't1', spec: 'upload:spec.json', facades: ['upload:lower.png', 'upload:crown.png'], id: 'T-1' });
      expect(first.files).toContain('T-1.paint-mask.png');
      const dir = buildingDir(repo, 't1');
      const count = (file: string, cond: string) => Number(execFileSync(realPython, ['-c', `import sys, numpy as np; from PIL import Image; a = np.array(Image.open(sys.argv[1]).convert("RGBA")); m = np.array(Image.open(sys.argv[2]).convert("L")) > 0; g = np.all(a[..., :3] == (${gc}), axis=2) & (a[..., 3] > 0); print(int((${cond}).sum()))`, file, join(dir, 'export', 'T-1.paint-mask.png')]).toString().trim());
      const facadeInGuideColour = count(join(dir, 'export', 'T-1.reference.png'), 'g & ~m');
      expect(facadeInGuideColour).toBeGreaterThanOrEqual(300);
      let jobs = 0;
      await paintBuilding(install, repo, { building: 't1', target: 'reference' }, style, {
        start: async (input: Record<string, unknown>): Promise<TrackedJob> => {
          const id = `r${(jobs += 1)}`;
          const job = join(jobsDir(repo), id);
          mkdirSync(join(job, 'out'), { recursive: true });
          writeFileSync(join(job, 'job.json'), JSON.stringify({ schema: 'pixelforge.job/1', id, tool: 'edit', backend: 'codex', status: 'done', created: '', updated: '' }));
          // a careless "edit" that repaints the WHOLE tile: only its mask may reach the reference
          execFileSync(realPython, ['-c', 'import sys, numpy as np; from PIL import Image; a = np.array(Image.open(sys.argv[1]).convert("RGBA")); a[...] = (200, 30, 30, 255); Image.fromarray(a).save(sys.argv[2])', join(uploadsDir(repo), String(input.source).replace(/^upload:/, '')), join(job, 'out', 'edited.png')]);
          return { jobId: id, status: 'done', exited: Promise.resolve(), stop: async () => true };
        },
      });
      await paintQueueIdle(repo);
      expect(readFileSync(join(dir, 'paint', 'reference-mask.png'))).toEqual(readFileSync(join(dir, 'export', 'T-1.paint-mask.png')));
      const second = await runBuildingExport(install, repo, { building: 't1', spec: 'upload:spec.json', facades: ['upload:lower.png', 'upload:crown.png'], id: 'T-1' });
      expect(second.input).toMatchObject({ painted: ['reference'] });
      expect((second.result.qa as { painted_gate?: { masks?: { reference?: string } } }).painted_gate?.masks?.reference).toBe(join(dir, 'paint', 'reference-mask.png'));
      // the facade's guide-coloured pixels survived; the masked area was painted
      const paintedRef = join(dir, 'painted', 'reference.png');
      expect(count(paintedRef, 'g & ~m')).toBe(facadeInGuideColour);
      expect(count(paintedRef, 'm & np.all(a[..., :3] == (200, 30, 30), axis=2)')).toBeGreaterThan(0);
      expect(count(paintedRef, '~m & np.all(a[..., :3] == (200, 30, 30), axis=2)')).toBe(0);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }, 300_000);
});
