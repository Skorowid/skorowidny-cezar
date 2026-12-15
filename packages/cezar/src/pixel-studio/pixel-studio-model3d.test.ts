import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPixelJobInputSchema, pixelModelFitInputSchema, pixelMeshSchema, type PixelModelAnchors } from '@open-mercato/cezar-contract';
import {
  assertModelRequest,
  clearPixelModelTemplateCache,
  fitPixelModel,
  listPixelModelTemplates,
  parsePixelModelTemplates,
  execTree,
  readJob,
  startJob,
  uploadsDir,
  writeModelAnchors,
  type PixelForgeInstall,
} from './pixel-studio.ts';

// Fork feature: Pixel Studio "Model 3D -> klatki" (D-206; docs/skorowidny-cezar/pixel-studio.md). Author: Skorowid.

const anchors = (extra: Partial<PixelModelAnchors['heroes'][number]> = {}): PixelModelAnchors => ({
  schema: 'pixelforge.anchors/1',
  template: 'sedan',
  heroes: [{ image: 'upload:hero.png', yaw_deg: 45, anchors: { headL: [10, 20], headR: [30, 20], tailL: [90, 40] }, ...extra }],
});
const sedan = { id: 'sedan', kind: 'vehicle', anchors: ['headL', 'headR', 'tailL', 'tailR', 'wheel0'], poses: [] };
const human = { id: 'character-humanoid', kind: 'character', anchors: ['head', 'neck', 'pelvis', 'footL'], poses: ['idle', 'walk', 'run', 'shoot'] };
const mesh = {
  schema: 'pixelforge.mesh/1', template: 'sedan', kind: 'vehicle', units: 'm', parts: { body: { name: 'body', class: 'paint' } },
  nodes: [{ name: 'body', parent: null, positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1], part: [0, 0, 0], material: [0, 0, 4] }],
  anchors: { headL: { node: 0, p: [2, 0.6, -0.8] } }, poses: {}, hero_pose: null,
};

describe('model3d contract', () => {
  it('accepts a model3d job with defaults and rejects bad anchors', () => {
    const job = createPixelJobInputSchema.parse({ tool: 'model3d', template: 'sedan', anchors: anchors() });
    expect(job).toMatchObject({ tool: 'model3d', density: 'game', paintOver: true, perCanvas: 4, backend: 'codex' });
    expect(job).not.toHaveProperty('headings');
    const full = { tool: 'model3d', template: 'character-humanoid', style: 'brinkrunners-trimetric', headings: 8, poses: ['idle', 'walk'], density: 'fine', paintOver: false, perCanvas: 6, keyColor: '#00FF00', anchors: { ...anchors(), template: 'character-humanoid' } };
    expect(createPixelJobInputSchema.safeParse(full).success).toBe(true);
    for (const bad of [
      { headings: 12 },
      { backend: 'gpu' },
      { poses: ['dance'] },
      { density: 'huge' },
      { perCanvas: 0 },
      { perCanvas: 3 },
      { keyColor: 'green' },
      { template: '../x' },
      { anchors: { ...anchors(), template: 'van' } },
      { anchors: anchors({ anchors: { headL: [1, 2], headR: [3, 4] } }) },
      { anchors: anchors({ image: '/etc/passwd' }) },
      { anchors: anchors({ image: 'upload:../x.png' }) },
      { anchors: anchors({ el: 95 }) },
      { anchors: { ...anchors(), schema: 'pixelforge.anchors/2' } },
      { anchors: { ...anchors(), heroes: [] } },
      { anchors: anchors({ anchors: { 'bad name': [1, 2], headR: [3, 4], tailL: [5, 6] } }) },
      { unknown: true },
    ]) {
      expect(createPixelJobInputSchema.safeParse({ tool: 'model3d', template: 'sedan', anchors: anchors(), ...bad }).success, JSON.stringify(bad)).toBe(false);
    }
  });
  it('validates the fit request and the mesh', () => {
    expect(pixelModelFitInputSchema.safeParse({ template: 'sedan', anchors: anchors() }).success).toBe(true);
    expect(pixelModelFitInputSchema.safeParse({ template: 'sedan', anchors: anchors(), paintOver: true }).success).toBe(false);
    expect(pixelMeshSchema.parse(mesh).nodes[0]?.material).toEqual([0, 0, 4]);
    expect(pixelMeshSchema.safeParse({ ...mesh, schema: 'pixelforge.mesh/2' }).success).toBe(false);
  });
});

describe('model3d server module', () => {
  let base: string;
  let repo: string;
  let forge: string;
  let install: PixelForgeInstall;

  beforeEach(() => {
    clearPixelModelTemplateCache();
    base = mkdtempSync(join(tmpdir(), 'cez-pixel-model3d-'));
    repo = join(base, 'repo');
    forge = join(base, 'forge');
    mkdirSync(uploadsDir(repo), { recursive: true });
    mkdirSync(forge, { recursive: true });
    writeFileSync(join(uploadsDir(repo), 'hero.png'), 'PNGHERO');
    writeFileSync(join(uploadsDir(repo), 'notes.json'), '{}');
    install = { home: forge, pkg: forge, launcher: join(forge, 'mcp_launcher.py'), python: join(forge, 'python') };
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  const fakePython = (script: string) => {
    writeFileSync(install.python, `#!/bin/sh\ncd "${forge}"\n${script}\n`);
    chmodSync(install.python, 0o755);
  };

  it('parses template listings in both shapes and reports bad entries', () => {
    expect(parsePixelModelTemplates({ templates: [sedan] }).templates).toEqual([sedan]);
    const bare = parsePixelModelTemplates([{ id: 'prop-rotating', kind: 'prop', anchor_names: ['top', 'base', 'front'] }, { id: 'Bad Id', anchors: [] }, { kind: 'x' }]);
    expect(bare.templates).toEqual([{ id: 'prop-rotating', kind: 'prop', anchors: ['top', 'base', 'front'], poses: [] }]);
    expect(bare.errors).toEqual([{ id: 'Bad Id', error: 'template entry is not valid' }, { error: 'template entry is not valid' }]);
    expect(parsePixelModelTemplates('nope').errors[0]?.error).toMatch(/unexpected shape/);
    // PixelForge's own shape: poses as {name: frames}, extra keys ignored
    const real = parsePixelModelTemplates({ templates: [{ id: 'character-humanoid', kind: 'character', anchors: ['head'], poses: { idle: 4, walk: 8 }, source: 'x' }], densities: ['game', 'fine'] });
    expect(real.templates).toEqual([{ id: 'character-humanoid', kind: 'character', anchors: ['head'], poses: ['idle', 'walk'], poseFrames: { idle: 4, walk: 8 } }]);
  });

  it('lists templates through jobcli (cached) and never throws', async () => {
    expect((await listPixelModelTemplates(null, repo, 'not configured')).errors).toEqual([{ error: 'not configured' }]);
    writeFileSync(join(forge, 'templates.json'), JSON.stringify({ templates: [sedan, human] }));
    fakePython('echo "$@" >> calls.log\n[ "$7" = templates ] && cat templates.json');
    expect((await listPixelModelTemplates(install, repo)).templates.map((t) => t.id)).toEqual(['sedan', 'character-humanoid']);
    await listPixelModelTemplates(install, repo);
    expect(readFileSync(join(forge, 'calls.log'), 'utf8').trim().split('\n')).toHaveLength(1);
    clearPixelModelTemplateCache();
    fakePython('echo "no model3d command" >&2; exit 2');
    const failed = await listPixelModelTemplates(install, repo);
    expect(failed.templates).toEqual([]);
    expect(failed.errors[0]?.error).toMatch(/model3d templates failed: no model3d command/);
  });

  it('checks template, anchor names and poses against the listing', () => {
    const listing = { templates: [sedan, human], errors: [] };
    expect(assertModelRequest(listing, { template: 'sedan', anchors: anchors() }).id).toBe('sedan');
    expect(() => assertModelRequest(listing, { template: 'van', anchors: anchors() })).toThrow(/unknown model3d template van \(available: sedan, character-humanoid\)/);
    expect(() => assertModelRequest({ templates: [], errors: [{ error: 'old PixelForge' }] }, { template: 'sedan', anchors: anchors() })).toThrow(/available: none\) \(old PixelForge\)/);
    expect(() => assertModelRequest(listing, { template: 'sedan', anchors: anchors({ anchors: { headL: [1, 1], headR: [2, 2], roofX: [3, 3] } }) })).toThrow(/anchors not in template sedan: roofX/);
    expect(() => assertModelRequest(listing, { template: 'sedan', anchors: anchors(), poses: ['walk'] })).toThrow(/has no poses walk/);
    expect(() => assertModelRequest(listing, { template: 'character-humanoid', anchors: anchors({ anchors: { head: [1, 1], neck: [1, 2], pelvis: [1, 3] } }), poses: ['walk'] })).not.toThrow();
  });

  it('writes the anchors file with resolved hero paths and refuses non-images', async () => {
    const written = await writeModelAnchors(repo, anchors({ ppm: 40 }), 'sedan', join(base, 'out'));
    const file = JSON.parse(readFileSync(written.path, 'utf8'));
    expect(written.heroes).toEqual([join(uploadsDir(repo), 'hero.png')]);
    expect(file).toEqual({ schema: 'pixelforge.anchors/1', template: 'sedan', heroes: [{ image: join(uploadsDir(repo), 'hero.png'), yaw_deg: 45, ppm: 40, anchors: { headL: [10, 20], headR: [30, 20], tailL: [90, 40] } }] });
    await expect(writeModelAnchors(repo, anchors({ image: 'upload:notes.json' }), 'sedan', join(base, 'out'))).rejects.toMatchObject({ status: 400 });
    await expect(writeModelAnchors(repo, anchors({ image: 'upload:missing.png' }), 'sedan', join(base, 'out'))).rejects.toMatchObject({ status: 404 });
    await expect(writeModelAnchors(repo, anchors({ image: 'nojob/out/a.png' }), 'sedan', join(base, 'out'))).rejects.toMatchObject({ status: 404 });
  });

  it('fits through jobcli model3d fit --out and returns fit.json + mesh.json; the temp dir is removed', async () => {
    writeFileSync(join(forge, 'fit.json'), JSON.stringify({ fit_error_px: { rms: 0.8, max: 1.4 } }));
    writeFileSync(join(forge, 'mesh.json'), JSON.stringify(mesh));
    fakePython([
      'printf "%s\\n" "$@" > args.txt',
      'prev=""; for a in "$@"; do [ "$prev" = --out ] && out="$a"; [ "$prev" = --anchors ] && cp "$a" anchors-seen.json; prev="$a"; done',
      'mkdir -p "$out" && cp fit.json mesh.json "$out"/ && echo "{}"',
    ].join('\n'));
    const result = await fitPixelModel(install, repo, { template: 'sedan', style: 'brinkrunners-city-v0', anchors: anchors() });
    expect(result.fit).toEqual({ fit_error_px: { rms: 0.8, max: 1.4 } });
    expect(result.mesh.template).toBe('sedan');
    const args = readFileSync(join(forge, 'args.txt'), 'utf8').trim().split('\n').slice(4);
    expect(args.slice(0, 6)).toEqual(['--json', 'model3d', 'fit', '--template', 'sedan', '--anchors']);
    expect(args.slice(7)).toEqual(['--hero', join(uploadsDir(repo), 'hero.png'), '--style', 'brinkrunners-city-v0', '--out', expect.stringMatching(/cez-pixel-fit-.*\/out$/)]);
    expect(JSON.parse(readFileSync(join(forge, 'anchors-seen.json'), 'utf8')).heroes[0].image).toBe(join(uploadsDir(repo), 'hero.png'));
    expect(existsSync(join(args[6]!, '..'))).toBe(false);
    // no mesh written / a failing fit -> 409 with the reason
    fakePython('prev=""; for a in "$@"; do [ "$prev" = --out ] && out="$a"; prev="$a"; done; mkdir -p "$out" && cp fit.json "$out"/');
    await expect(fitPixelModel(install, repo, { template: 'sedan', anchors: anchors() })).rejects.toThrow(/no valid mesh.json/);
    fakePython('echo "anchor headL outside the hero" >&2; exit 1');
    await expect(fitPixelModel(install, repo, { template: 'sedan', anchors: anchors() })).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/fit failed: anchor headL outside the hero/) });
  });

  it('caches a failed template listing like a good one (review N3)', async () => {
    fakePython('echo "$@" >> calls.log; echo "broken install" >&2; exit 2');
    expect((await listPixelModelTemplates(install, repo)).errors[0]?.error).toMatch(/broken install/);
    expect((await listPixelModelTemplates(install, repo)).errors[0]?.error).toMatch(/broken install/);
    expect(readFileSync(join(forge, 'calls.log'), 'utf8').trim().split('\n')).toHaveLength(1);
    clearPixelModelTemplateCache();
    await listPixelModelTemplates(install, repo);
    expect(readFileSync(join(forge, 'calls.log'), 'utf8').trim().split('\n')).toHaveLength(2);
  });

  it('runs one fit at a time per project (review N4)', async () => {
    writeFileSync(join(forge, 'fit.json'), '{}');
    writeFileSync(join(forge, 'mesh.json'), JSON.stringify(mesh));
    fakePython('prev=""; for a in "$@"; do [ "$prev" = --out ] && out="$a"; prev="$a"; done; sleep 1; mkdir -p "$out" && cp fit.json mesh.json "$out"/');
    const first = fitPixelModel(install, repo, { template: 'sedan', anchors: anchors() });
    await expect(fitPixelModel(install, repo, { template: 'sedan', anchors: anchors() })).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/already running/) });
    // another project is not held back
    const other = join(base, 'other');
    mkdirSync(uploadsDir(other), { recursive: true });
    writeFileSync(join(uploadsDir(other), 'hero.png'), 'PNGHERO');
    await expect(fitPixelModel(install, other, { template: 'sedan', anchors: anchors() })).resolves.toMatchObject({ mesh: { template: 'sedan' } });
    await expect(first).resolves.toMatchObject({ mesh: { template: 'sedan' } });
    // released after success and after failure
    await expect(fitPixelModel(install, repo, { template: 'sedan', anchors: anchors() })).resolves.toBeTruthy();
    fakePython('exit 1');
    await expect(fitPixelModel(install, repo, { template: 'sedan', anchors: anchors() })).rejects.toMatchObject({ status: 409 });
    await expect(fitPixelModel(install, repo, { template: 'sedan', anchors: anchors() })).rejects.toThrow(/fit failed/);
  }, 20_000);

  it('stops a worker that does not create the job in time and says to refresh the Library (review N2)', async () => {
    fakePython('echo $$ > worker.pid; exec sleep 30');
    const input = createPixelJobInputSchema.parse({ tool: 'model3d', template: 'sedan', anchors: anchors() });
    await expect(startJob(install, repo, input, 300)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/worker was stopped\. Refresh the Library/) });
    const pid = Number(readFileSync(join(forge, 'worker.pid'), 'utf8'));
    await new Promise((r) => setTimeout(r, 200));
    expect(() => process.kill(pid, 0)).toThrow();
    expect(readdirSync(uploadsDir(repo)).filter((n) => n.startsWith('anchors-'))).toEqual([]);
  }, 10_000);

  // Codex review B1: PixelForge -> node renderer -> Chromium. Grandchildren (one in its own session, like a browser)
  // that ignore SIGTERM must still be gone when the 409 arrives.
  const treeWorker = 'trap "" TERM; sleep 30 & echo $! > g1.pid; setsid sleep 30 & echo $! > g2.pid; echo $$ > worker.pid; wait';
  const pids = () => ['worker.pid', 'g1.pid', 'g2.pid'].map((f) => Number(readFileSync(join(forge, f), 'utf8')));
  const isAlive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

  it('stops the whole worker tree on a create timeout, also SIGTERM-ignoring and setsid grandchildren (review B1)', async () => {
    fakePython(treeWorker);
    const input = createPixelJobInputSchema.parse({ tool: 'model3d', template: 'sedan', anchors: anchors() });
    await expect(startJob(install, repo, input, 500)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/worker was stopped/) });
    const all = pids();
    expect(all.every((pid) => pid > 0)).toBe(true);
    expect(all.filter(isAlive)).toEqual([]);
    expect(readdirSync(uploadsDir(repo)).filter((n) => n.startsWith('anchors-'))).toEqual([]);
  }, 20_000);

  it('also stops a process started after the first scan that leaves the group and is orphaned (re-review B1)', async () => {
    // on SIGTERM the worker starts a new-session grandchild that ignores SIGTERM, then exits at once (orphaning it)
    fakePython(`trap 'setsid sh -c "trap \\"\\" TERM; echo \\\$\\\$ > late.pid; exec sleep 30" & exit 0' TERM; echo $$ > worker.pid; while :; do sleep 0.1; done`);
    const input = createPixelJobInputSchema.parse({ tool: 'model3d', template: 'sedan', anchors: anchors() });
    await expect(startJob(install, repo, input, 500)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/worker was stopped/) });
    const late = Number(readFileSync(join(forge, 'late.pid'), 'utf8'));
    expect(late).toBeGreaterThan(0);
    expect(isAlive(late)).toBe(false);
  }, 20_000);

  it('a job id printed after the timeout does not turn the 409 into a success (re-review B2)', async () => {
    fakePython(`trap 'echo "{\\"jobId\\":\\"late\\",\\"status\\":\\"queued\\"}"; sleep 0.3; exit 0' TERM; echo $$ > worker.pid; while :; do sleep 0.1; done`);
    const input = createPixelJobInputSchema.parse({ tool: 'model3d', template: 'sedan', anchors: anchors() });
    // the refusal says whether the stop finished, and can stop the tree again (PS-13 round 2)
    await expect(startJob(install, repo, input, 500)).rejects.toMatchObject({ status: 409, stopped: true, stop: expect.any(Function) });
    expect(isAlive(Number(readFileSync(join(forge, 'worker.pid'), 'utf8')))).toBe(false);
    expect(readdirSync(uploadsDir(repo)).filter((n) => n.startsWith('anchors-'))).toEqual([]);
  }, 20_000);

  it('execTree stops the whole tree on timeout and keeps stdout/stderr (review B1)', async () => {
    fakePython(`echo partial; echo oops >&2; ${treeWorker}`);
    const err = await execTree(install.python, [], { cwd: forge, timeout: 500, maxBuffer: 1 << 20 }).catch((e) => e);
    expect(err).toMatchObject({ message: expect.stringMatching(/timed out/), stdout: 'partial\n', stderr: 'oops\n', stopped: true });
    expect(pids().filter(isAlive)).toEqual([]);
    // the rejection can stop the same tree again (PS-13 round 2): nothing is left, so it reports true
    await expect(err.stop()).resolves.toBe(true);
    fakePython('echo ok');
    await expect(execTree(install.python, [], { cwd: forge, timeout: 5_000, maxBuffer: 1 << 20 })).resolves.toEqual({ stdout: 'ok\n', stderr: '' });
    fakePython('echo bad >&2; exit 3');
    await expect(execTree(install.python, [], { cwd: forge, timeout: 5_000, maxBuffer: 1 << 20 })).rejects.toMatchObject({ code: 3, stderr: 'bad\n' });
  }, 20_000);
});

// Opt in: a PixelForge checkout with model3d (`PIXELFORGE_TEST_PKG=<checkout>/tools/pixelforge`): real templates and a
// real fit of the sedan example heroes through the cockpit's upload refs. No rendering, no image_gen.
const realPkg = process.env.PIXELFORGE_TEST_PKG;
const realPython = join(process.env.PIXELFORGE_HOME ?? join(process.env.HOME ?? '', 'ai-projects', 'PixelArt_Skorowid_Games'), '.venv', 'bin', 'python');
describe.skipIf(!realPkg || !existsSync(join(realPkg, 'pixelforge', 'model3d')) || !existsSync(realPython))('current PixelForge model3d', () => {
  it('lists the templates and fits the sedan example from uploads', async () => {
    clearPixelModelTemplateCache();
    const base = mkdtempSync(join(tmpdir(), 'cez-pixel-real3d-'));
    try {
      const repo = join(base, 'repo');
      const install: PixelForgeInstall = { home: base, pkg: realPkg!, launcher: '', python: realPython };
      mkdirSync(uploadsDir(repo), { recursive: true });
      const listing = await listPixelModelTemplates(install, repo);
      expect(listing.errors).toEqual([]);
      const ids = listing.templates.map((t) => t.id);
      for (const id of ['sedan', 'van', 'truck', 'police', 'taxi', 'prop-rotating', 'character-humanoid']) expect(ids).toContain(id);
      expect(listing.templates.find((t) => t.id === 'character-humanoid')?.poses).toEqual(expect.arrayContaining(['idle', 'walk', 'run', 'shoot']));
      const example = JSON.parse(readFileSync(join(realPkg!, 'examples', 'model3d', 'sedan', 'anchors.json'), 'utf8')) as { heroes: Array<{ image: string; yaw_deg: number; el?: number; fit_elevation?: boolean; anchors: Record<string, [number, number]> }> };
      const heroes = example.heroes.map((h) => {
        writeFileSync(join(uploadsDir(repo), h.image), readFileSync(join(realPkg!, 'examples', 'model3d', 'sedan', h.image)));
        return { image: `upload:${h.image}`, yaw_deg: h.yaw_deg, ...(h.el !== undefined ? { el: h.el } : {}), ...(h.fit_elevation !== undefined ? { fit_elevation: h.fit_elevation } : {}), anchors: h.anchors };
      });
      const input = pixelModelFitInputSchema.parse({ template: 'sedan', style: 'brinkrunners-city-v0', anchors: { schema: 'pixelforge.anchors/1', template: 'sedan', heroes } });
      expect(assertModelRequest(listing, input).id).toBe('sedan');
      const fitted = await fitPixelModel(install, repo, input);
      expect(fitted.mesh).toMatchObject({ schema: 'pixelforge.mesh/1', template: 'sedan', kind: 'vehicle' });
      expect(fitted.mesh.nodes[0]!.positions.length % 9).toBe(0);
      expect((fitted.fit.error_px as { rms: number }).rms).toBeLessThan(2);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }, 120_000);
});

// The worker's flag mapping, run by real Python against a stand-in `pixelforge` package.
const python = ['/usr/bin/python3', '/usr/local/bin/python3'].find((p) => existsSync(p));
describe.skipIf(!python)('model3d worker flags', () => {
  let base: string;
  beforeEach(() => { base = mkdtempSync(join(tmpdir(), 'cez-pixel-worker-')); });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  it('passes template, style, headings, poses, density, paint-over, per-canvas, anchors and heroes to jobcli create', async () => {
    const pkg = join(base, 'pkg');
    const repo = join(base, 'repo');
    mkdirSync(join(pkg, 'pixelforge', 'backends'), { recursive: true });
    mkdirSync(uploadsDir(repo), { recursive: true });
    writeFileSync(join(uploadsDir(repo), 'hero.png'), 'PNGHERO');
    writeFileSync(join(pkg, 'pixelforge', '__init__.py'), '');
    writeFileSync(join(pkg, 'pixelforge', 'backends', '__init__.py'), '');
    writeFileSync(join(pkg, 'pixelforge', 'backends', 'gpu.py'), 'def submit(d, q): pass\n');
    writeFileSync(join(pkg, 'pixelforge', 'jobs.py'), 'def load(d):\n    return {"status": "queued"}\n');
    writeFileSync(join(pkg, 'pixelforge', 'jobcli.py'), [
      'import json, os, pathlib',
      'class P:',
      '    def parse_args(self, argv): return argv',
      'def build_parser(): return P()',
      'def create(argv):',
      '    root = pathlib.Path(argv[1]); d = root / "m1"; d.mkdir(parents=True, exist_ok=True)',
      '    (root / "argv.json").write_text(json.dumps(argv))',
      '    a = [x for x in argv if x.startswith("--anchors=")]',
      '    if a: (root / "anchors-seen.json").write_text(pathlib.Path(a[0].split("=", 1)[1]).read_text())',
      '    (d / "job.json").write_text(json.dumps({"schema": "pixelforge.job/1", "id": "m1", "tool": "model3d", "backend": "codex", "status": "queued", "created": "", "updated": "", "params": {}, "outputs": {"turn": "out/turn.gif", "hero_compare": "out/hero-compare.png", "mesh": "inputs/mesh.json", "fit": "inputs/fit.json"}, "qa": {}, "error": None}))',
      '    return d, {"id": "m1", "backend": "codex"}',
      'def generate(d): return {"status": "failed"}',
      'def process(d): pass',
    ].join('\n'));
    const install: PixelForgeInstall = { home: base, pkg, launcher: '', python: python! };
    const input = createPixelJobInputSchema.parse({ tool: 'model3d', template: 'sedan', style: 'brinkrunners-city-v0', headings: 16, density: 'fine', paintOver: false, perCanvas: 6, keyColor: '#00FF00', anchors: anchors() });
    const started = await startJob(install, repo, input);
    expect(started).toEqual({ jobId: 'm1', status: 'queued' });
    const argv = JSON.parse(readFileSync(join(repo, 'assets', 'jobs', 'argv.json'), 'utf8')) as string[];
    expect(argv).toEqual([
      '--root', join(repo, 'assets', 'jobs'), 'create', 'model3d',
      '--template=sedan', '--style=brinkrunners-city-v0', '--headings=16', '--density=fine', '--no-paint-over', '--per-canvas=6', '--key-color=#00FF00',
      expect.stringMatching(/^--anchors=.*\/cez-pixel-anchors-[^/]+\/anchors-[^/]+\.json$/), '--backend=codex', `--hero=${join(uploadsDir(repo), 'hero.png')}`,
    ]);
    // review N1: the anchors file lived in a temp dir PixelForge read during create, not in the project's uploads
    const anchorsPath = argv[11]!.slice('--anchors='.length);
    expect(anchorsPath.startsWith(repo)).toBe(false);
    expect(existsSync(anchorsPath)).toBe(false);
    expect(readdirSync(uploadsDir(repo)).filter((n) => n.startsWith('anchors-'))).toEqual([]);
    expect(JSON.parse(readFileSync(join(repo, 'assets', 'jobs', 'anchors-seen.json'), 'utf8')).heroes[0].image).toBe(join(uploadsDir(repo), 'hero.png'));
    const poses = await startJob(install, repo, createPixelJobInputSchema.parse({ tool: 'model3d', template: 'character-humanoid', poses: ['idle', 'walk'], anchors: { ...anchors(), template: 'character-humanoid' } }));
    expect(poses.jobId).toBe('m1');
    const argv2 = JSON.parse(readFileSync(join(repo, 'assets', 'jobs', 'argv.json'), 'utf8')) as string[];
    expect(argv2).toContain('--poses=idle,walk');
    expect(argv2).toContain('--paint-over');
    const job = await readJob(join(repo, 'assets', 'jobs', 'm1'));
    expect(job.outputs).toEqual({ turn: 'out/turn.gif', hero_compare: 'out/hero-compare.png', mesh: 'inputs/mesh.json', fit: 'inputs/fit.json' });
  }, 30_000);
});
