import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pixelBuildingListSchema, pixelBuildingSchema, pixelBuildingSpecListSchema, pixelBuildingStepResultSchema, pixelGpuQueueSchema, pixelJobListSchema, pixelJobSchema, pixelModelFitResultSchema, pixelModelTemplateListSchema, pixelStudioStatusSchema, pixelStyleListSchema } from '@open-mercato/cezar-contract';
import { clearPixelModelTemplateCache, clearPixelStyleCache } from '../pixel-studio/pixel-studio.ts';
import { RunStore } from '../runs/store.ts';
import { mergeWriteWorkspaceConfig } from '../workspace/config.ts';
import type { RunManager } from '../workflows/run.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { createApp } from './server.ts';

// Fork feature (docs/skorowidny-cezar/pixel-studio.md). Author: Skorowid.
describe('Pixel Studio API', () => {
  const savedHome = process.env.CEZ_HOME;
  const savedRemote = process.env.CEZ_REMOTE;
  let base: string;
  let repoRoot: string;
  let forge: string;
  let store: RunStore;
  let app: Hono;

  const json = (method: string, body: unknown) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  beforeEach(async () => {
    base = mkdtempSync(join(tmpdir(), 'cez-pixel-api-'));
    process.env.CEZ_HOME = join(base, 'cezar-home');
    delete process.env.CEZ_REMOTE;
    repoRoot = join(base, 'repo');
    forge = join(base, 'PixelArt');
    mkdirSync(join(repoRoot, '.ai/cezar'), { recursive: true });
    mkdirSync(join(forge, 'tools', 'pixelforge'), { recursive: true });
    mkdirSync(join(forge, '.venv', 'bin'), { recursive: true });
    writeFileSync(join(forge, 'tools', 'pixelforge', 'mcp_launcher.py'), '');
    writeFileSync(join(forge, '.venv', 'bin', 'python'), '');
    const job = join(repoRoot, 'assets', 'jobs', 'job1');
    mkdirSync(join(job, 'out'), { recursive: true });
    writeFileSync(join(job, 'job.json'), JSON.stringify({
      schema: 'pixelforge.job/1', id: 'job1', tool: 'animate', backend: 'codex', status: 'done',
      created: '2026-11-23T10:00:00Z', updated: '2026-11-23T10:00:00Z', params: { action: 'walk' },
      generation: [{ step: 'frames', prompt: 'p', raw: [] }], outputs: { sheet: 'out/sheet.png', json: 'out/sheet.json' },
      qa: { frames: 8 }, error: null,
    }));
    writeFileSync(join(job, 'out', 'sheet.png'), 'PNGDATA');
    writeFileSync(join(job, 'out', 'sheet.json'), '{"frames":[]}');
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    await mergeWriteWorkspaceConfig((config) => {
      config.projects = [{ id: 'repo', name: 'Repo', root: repoRoot, addedAt: '', lastOpenedAt: '', source: 'local' }];
    });
    app = createApp({ repoRoot, bootProjectId: 'repo', store, manager: {} as RunManager, version: 'test', pixelStudioHome: join(base, 'home') });
  });

  afterEach(() => {
    store.flush();
    if (savedHome === undefined) delete process.env.CEZ_HOME;
    else process.env.CEZ_HOME = savedHome;
    if (savedRemote === undefined) delete process.env.CEZ_REMOTE;
    else process.env.CEZ_REMOTE = savedRemote;
    rmSync(base, { recursive: true, force: true });
  });

  it('configures the PixelForge home and connects a project', async () => {
    const before = pixelStudioStatusSchema.parse(await (await apiRequest(app, '/api/v1/workspace/pixel-studio')).json());
    expect(before.installed).toBe(false);
    expect((await apiRequest(app, '/api/v1/workspace/pixel-studio', json('PUT', { home: join(base, 'none') }))).status).toBe(409);
    expect((await apiRequest(app, '/api/v1/workspace/pixel-studio', json('PUT', { home: 'relative' }))).status).toBe(400);
    const set = await apiRequest(app, '/api/v1/workspace/pixel-studio', json('PUT', { home: forge }));
    expect(pixelStudioStatusSchema.parse(await set.json())).toMatchObject({ installed: true, home: forge });
    const on = await apiRequest(app, '/api/v1/workspace/pixel-studio/projects/repo', json('PUT', { connected: true }));
    expect(pixelStudioStatusSchema.parse(await on.json()).projects[0]?.status).toBe('connected');
    const file = JSON.parse(readFileSync(join(repoRoot, '.ai/cezar/mcp.local.json'), 'utf8'));
    expect(file.mcpServers.pixelforge.args[1]).toBe(join(forge, 'tools', 'pixelforge', 'mcp_launcher.py'));
    for (const body of [{}, { connected: true, command: 'sh' }]) {
      expect((await apiRequest(app, '/api/v1/workspace/pixel-studio/projects/repo', json('PUT', body))).status).toBe(400);
    }
    expect((await apiRequest(app, '/api/v1/workspace/pixel-studio/projects/nope', json('PUT', { connected: true }))).status).toBe(404);
  });

  it('lists jobs, reads one and serves its files with a guarded path', async () => {
    const list = pixelJobListSchema.parse(await (await apiRequest(app, '/api/v1/p/repo/pixel-studio/jobs')).json());
    expect(list.jobs.map((j) => j.id)).toEqual(['job1']);
    expect(pixelJobSchema.parse(await (await apiRequest(app, '/api/v1/p/repo/pixel-studio/jobs/job1')).json()).tool).toBe('animate');
    const png = await apiRequest(app, '/api/v1/p/repo/pixel-studio/jobs/job1/file?path=out/sheet.png');
    expect(png.status).toBe(200);
    expect(png.headers.get('content-type')).toBe('image/png');
    expect(await png.text()).toBe('PNGDATA');
    writeFileSync(join(repoRoot, '.ai/cezar/mcp.local.json'), '{"mcpServers":{}}');
    expect((await apiRequest(app, '/api/v1/p/repo/pixel-studio/jobs/job1/file?path=../../../.ai/cezar/mcp.local.json')).status).toBe(400);
    expect((await apiRequest(app, '/api/v1/p/repo/pixel-studio/jobs/nojob')).status).toBe(404);
    expect([400, 404]).toContain((await apiRequest(app, '/api/v1/p/repo/pixel-studio/jobs/..%2Fx')).status);
  });

  it('creates a Forma job over HTTP and serves its model with the correct MIME', async () => {
    await apiRequest(app, '/api/v1/workspace/pixel-studio', json('PUT', { home: forge }));
    const response = await apiRequest(app, '/api/v1/p/repo/pixel-studio/jobs', json('POST', {tool:'forma',code:'part = box(1, 1, 1)'}));
    expect(response.status).toBe(201);
    const {jobId,status} = await response.json() as {jobId:string;status:string};
    expect(status).toBe('done');
    const job = pixelJobSchema.parse(await (await apiRequest(app, `/api/v1/p/repo/pixel-studio/jobs/${jobId}`)).json());
    expect(job.backend).toBe('forma');
    const glb = await apiRequest(app, `/api/v1/p/repo/pixel-studio/jobs/${jobId}/file?path=out/model.glb`);
    expect(glb.status).toBe(200);
    expect(glb.headers.get('content-type')).toBe('model/gltf-binary');
    expect(Buffer.from(await glb.arrayBuffer()).subarray(0,4).toString()).toBe('glTF');
    process.env.CEZ_REMOTE='1';
    expect((await apiRequest(app, '/api/v1/p/repo/pixel-studio/jobs', json('POST', {tool:'forma',code:'part = box(1, 1, 1)'}))).status).toBe(409);
  },20_000);

  it('validates new jobs and refuses them while PixelForge is not configured', async () => {
    const post = (body: unknown) => apiRequest(app, '/api/v1/p/repo/pixel-studio/jobs', json('POST', body));
    expect((await post({ tool: 'sculpt' })).status).toBe(400);
    expect((await post({ tool: 'character8', description: 'x' })).status).toBe(400);
    expect((await post({ tool: 'tileset', lower: 'grass', upper: 'sand', tileSize: 20 })).status).toBe(400);
    const r = await post({ tool: 'tileset', lower: 'grass', upper: 'sand' });
    expect(r.status).toBe(409);
    expect(((await r.json()) as { error: string }).error).toMatch(/not configured/);
  });

  it('accepts image uploads only and stores them under assets/pixel-uploads', async () => {
    const upload = (blob: Blob, name: string) => {
      const form = new FormData();
      form.set('file', blob, name);
      return apiRequest(app, '/api/v1/p/repo/pixel-studio/uploads', { method: 'POST', body: form });
    };
    const ok = await upload(new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }), 'sketch.png');
    expect(ok.status).toBe(201);
    const { name } = (await ok.json()) as { name: string };
    expect(name).toMatch(/^[0-9TZ]+-[a-z0-9]+\.png$/);
    expect(readFileSync(join(repoRoot, 'assets', 'pixel-uploads', name)).length).toBe(4);
    expect((await upload(new Blob(['<svg/>'], { type: 'image/svg+xml' }), 'x.svg')).status).toBe(400);
    const metadata = await upload(new Blob(['{\"frames\":[]}'], { type: 'application/json' }), 'sheet.json');
    expect(metadata.status).toBe(201);
    expect(((await metadata.json()) as { name: string }).name).toMatch(/\.json$/);
    // palette files (pixel-studio feedback): the file name decides for text/plain and octet-stream
    const gpl = await upload(new Blob(['GIMP Palette\n255 0 0 red\n'], { type: 'text/plain' }), 'city.gpl');
    expect(gpl.status).toBe(201);
    expect(((await gpl.json()) as { name: string }).name).toMatch(/\.gpl$/);
    const hex = await upload(new Blob(['ff0000\n'], { type: 'application/octet-stream' }), 'city.hex');
    expect(((await hex.json()) as { name: string }).name).toMatch(/\.hex$/);
    expect((await upload(new Blob(['notes'], { type: 'text/plain' }), 'notes.txt')).status).toBe(400);
  });

  it('validates the new tools', async () => {
    const post = (body: unknown) => apiRequest(app, '/api/v1/p/repo/pixel-studio/jobs', json('POST', body));
    expect((await post({ tool: 'image', description: 'market', width: 600 })).status).toBe(400);
    expect((await post({ tool: 'ui', items: [] })).status).toBe(400);
    expect((await post({ tool: 'edit', source: 'upload:../x', instruction: 'hat' })).status).toBe(400);
    expect((await post({ tool: 'character8', description: 'knight', palette: 'mspaint' })).status).toBe(400);
    expect((await post({ tool: 'character8', description: 'knight', palette: 'upload:city.png' })).status).toBe(400);
    expect((await post({ tool: 'animate', reference: 'job1/out/frames/000.png', body: 'snake' })).status).toBe(400);
    expect((await post({ tool: 'animate', reference: 'job1/out/frames/000.png', poseGuide: true })).status).toBe(400);
    expect((await post({ tool: 'character8', description: 'knight', concept: '../../etc/passwd' })).status).toBe(400);
    // valid shapes reach the install check
    for (const body of [
      { tool: 'image', description: 'market street', kind: 'map', width: 192, height: 192 },
      { tool: 'ui', items: ['button', 'orb'], theme: 'dark' },
      { tool: 'edit', source: 'job1/out/sheet.png', instruction: 'add a hat' },
      { tool: 'character8', description: 'knight', palette: 'endesga-32', quality: 'hd' },
      { tool: 'character8', description: 'knight', palette: 'upload:city.gpl' },
      { tool: 'animate', reference: 'job1/out/frames/000.png', body: 'quadruped', look: 'robot dog', motion: 'trot', attachments: 'minimal', poseGuide: 'off' },
    ]) {
      expect((await post(body)).status, JSON.stringify(body)).toBe(409);
    }
  });

  it('validates every new tool and the export route', async () => {
    const post = (body: unknown) => apiRequest(app, '/api/v1/p/repo/pixel-studio/jobs', json('POST', body));
    for (const body of [
      { tool: 'isometric', description: 'stone tile' }, { tool: 'platformer', material: 'stone' },
      { tool: 'interpolate', start: 'job1/out/sheet.png', end: 'job1/out/sheet.png' },
      { tool: 'rotate', reference: 'job1/out/sheet.png' }, { tool: 'resize', reference: 'job1/out/sheet.png' },
      { tool: 'vfx', description: 'magic fire' }, { tool: 'tileset47', lower: 'grass', upper: 'dirt' },
    ]) expect((await post(body)).status, JSON.stringify(body)).toBe(409);
    const path = '/api/v1/p/repo/pixel-studio/jobs/job1/export';
    expect((await apiRequest(app, path, json('POST', { format: '../bad' }))).status).toBe(400);
    expect((await apiRequest(app, path, json('POST', { format: 'web' }))).status).toBe(409);
    await apiRequest(app, '/api/v1/workspace/pixel-studio', json('PUT', { home: forge }));
    expect((await apiRequest(app, path, json('POST', { format: 'tiled' }))).status).toBe(400);
  });

  it.skipIf(!process.env.PIXELFORGE_TEST_PKG)('exports a finished job through the HTTP route', async () => {
    const python = join(homedir(), 'ai-projects', 'PixelArt_Skorowid_Games', '.venv', 'bin', 'python');
    const install = join(base, 'current-pixelforge');
    mkdirSync(join(install, 'tools'), { recursive: true });
    symlinkSync(process.env.PIXELFORGE_TEST_PKG!, join(install, 'tools', 'pixelforge'));
    symlinkSync(join(homedir(), 'ai-projects', 'PixelArt_Skorowid_Games', '.venv'), join(install, '.venv'));
    const job = join(repoRoot, 'assets', 'jobs', 'job1');
    const data = JSON.parse(readFileSync(join(job, 'job.json'), 'utf8'));
    data.tool = 'isometric';
    delete data.outputs.json;
    writeFileSync(join(job, 'job.json'), JSON.stringify(data));
    execFileSync(python, ['-c', 'from PIL import Image; import sys; Image.new("RGBA", (16,16), (120,50,20,255)).save(sys.argv[1])', join(job, 'out', 'sheet.png')]);
    expect((await apiRequest(app, '/api/v1/workspace/pixel-studio', json('PUT', { home: install }))).status).toBe(200);
    const response = await apiRequest(app, '/api/v1/p/repo/pixel-studio/jobs/job1/export', json('POST', { format: 'web' }));
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(body).toMatchObject({ paths: { image: 'export/web/atlas.png', json: 'export/web/atlas.json' } });
  }, 60_000);

  it('lists style profiles, serves only listed references inside styles/ and checks job styles', async () => {
    clearPixelStyleCache();
    const empty = pixelStyleListSchema.parse(await (await apiRequest(app, '/api/v1/p/repo/pixel-studio/styles')).json());
    expect(empty.styles).toEqual([]);
    expect(empty.errors[0]?.error).toMatch(/not configured/);
    const styles = join(forge, 'tools', 'pixelforge', 'styles');
    mkdirSync(styles, { recursive: true });
    writeFileSync(join(styles, 'look.png'), 'PNGLOOK');
    writeFileSync(join(base, 'secret.png'), 'SECRET');
    const listing = {
      project: null,
      styles: [{
        id: 'city-v0', name: 'City', palette: 'city-pal', defaults: { colors: 51 },
        references: [{ name: 'look', role: 'look', path: join(styles, 'look.png') }, { name: 'secret', role: 'look', path: join(base, 'secret.png') }],
        tools: { character8: { role: 'character', defaults: { palette: 'city-pal' }, references: ['look'] } },
      }],
      errors: [],
    };
    writeFileSync(join(forge, 'listing.json'), JSON.stringify(listing));
    // python stand-in: `styles list` prints the listing, a worker `create` answers a job id
    writeFileSync(join(forge, '.venv', 'bin', 'python'), `#!/bin/sh\nif [ "$5" = create ]; then printf '%s' "$7" > "${join(forge, 'request.json')}"; echo '{"jobId":"j9","status":"queued"}'; else cat "${join(forge, 'listing.json')}"; fi\n`);
    chmodSync(join(forge, '.venv', 'bin', 'python'), 0o755);
    expect((await apiRequest(app, '/api/v1/workspace/pixel-studio', json('PUT', { home: forge }))).status).toBe(200);
    const list = pixelStyleListSchema.parse(await (await apiRequest(app, '/api/v1/p/repo/pixel-studio/styles')).json());
    expect(list.styles.map((s) => s.id)).toEqual(['city-v0']);
    expect(JSON.stringify(list)).not.toContain(styles);
    const png = await apiRequest(app, '/api/v1/p/repo/pixel-studio/styles/city-v0/references/look');
    expect(png.status).toBe(200);
    expect(png.headers.get('content-type')).toBe('image/png');
    expect(await png.text()).toBe('PNGLOOK');
    expect((await apiRequest(app, '/api/v1/p/repo/pixel-studio/styles/city-v0/references/secret')).status).toBe(400);
    expect((await apiRequest(app, '/api/v1/p/repo/pixel-studio/styles/city-v0/references/other')).status).toBe(404);
    expect((await apiRequest(app, '/api/v1/p/repo/pixel-studio/styles/nope/references/look')).status).toBe(404);
    expect((await apiRequest(app, '/api/v1/p/repo/pixel-studio/styles/city-v0/references/..%2F..%2Fsecret')).status).toBe(400);
    expect((await apiRequest(app, '/api/v1/p/repo/pixel-studio/styles/Bad%20Id/references/look')).status).toBe(400);
    const post = (body: unknown) => apiRequest(app, '/api/v1/p/repo/pixel-studio/jobs', json('POST', body));
    const unknown = await post({ tool: 'character8', description: 'knight', style: 'village-v1' });
    expect(unknown.status).toBe(400);
    expect(((await unknown.json()) as { error: string }).error).toMatch(/unknown PixelForge style village-v1/);
    expect((await post({ tool: 'character8', description: 'knight', palette: 'city-pal' })).status).toBe(400);
    const started = await post({ tool: 'character8', description: 'knight', style: 'city-v0', palette: 'city-pal', backend: 'gpu' });
    expect(started.status).toBe(201);
    const request = JSON.parse(readFileSync(join(forge, 'request.json'), 'utf8'));
    expect(request).toMatchObject({ tool: 'character8', style: 'city-v0', palette: 'city-pal', quality: 'hd', view: 'low top-down' });
    // the schema default colours (16) must not override the style's colours (51)
    expect(request).not.toHaveProperty('colors');
    expect((await post({ tool: 'character8', description: 'knight', style: 'city-v0', colors: 24, backend: 'gpu' })).status).toBe(201);
    expect(JSON.parse(readFileSync(join(forge, 'request.json'), 'utf8'))).toMatchObject({ colors: 24 });
    const plain = await post({ tool: 'character8', description: 'knight', backend: 'gpu' });
    expect(plain.status).toBe(201);
    expect(JSON.parse(readFileSync(join(forge, 'request.json'), 'utf8'))).toMatchObject({ colors: 16 });
    expect(JSON.parse(readFileSync(join(forge, 'request.json'), 'utf8'))).not.toHaveProperty('style');
  });

  it('model3d: lists templates, fits a preview, checks and starts jobs, serves the turn GIF', async () => {
    clearPixelModelTemplateCache();
    clearPixelStyleCache();
    const none = pixelModelTemplateListSchema.parse(await (await apiRequest(app, '/api/v1/p/repo/pixel-studio/model3d/templates')).json());
    expect(none.templates).toEqual([]);
    expect(none.errors[0]?.error).toMatch(/not configured/);
    const heroAnchors = { schema: 'pixelforge.anchors/1', heroes: [{ image: 'upload:hero.png', yaw_deg: 45, anchors: { headL: [10, 20], headR: [30, 20], tailL: [90, 40] } }] };
    const fitBody = { template: 'sedan', anchors: heroAnchors };
    expect((await apiRequest(app, '/api/v1/p/repo/pixel-studio/model3d/fit', json('POST', fitBody))).status).toBe(409);
    mkdirSync(join(repoRoot, 'assets', 'pixel-uploads'), { recursive: true });
    writeFileSync(join(repoRoot, 'assets', 'pixel-uploads', 'hero.png'), 'PNGHERO');
    writeFileSync(join(forge, 'templates.json'), JSON.stringify({ templates: [{ id: 'sedan', kind: 'vehicle', anchors: ['headL', 'headR', 'tailL', 'tailR'], poses: [] }] }));
    writeFileSync(join(forge, 'fit.json'), JSON.stringify({ fit_error_px: 0.7 }));
    writeFileSync(join(forge, 'mesh.json'), JSON.stringify({ schema: 'pixelforge.mesh/1', template: 'sedan', kind: 'vehicle', parts: {}, nodes: [{ name: 'body', positions: [0, 0, 0, 1, 0, 0, 0, 1, 0] }] }));
    writeFileSync(join(forge, 'listing.json'), JSON.stringify({ styles: [], errors: [] }));
    // python stand-in: worker create records the request; jobcli model3d templates|fit; styles list
    writeFileSync(join(forge, '.venv', 'bin', 'python'), [
      '#!/bin/sh',
      `cd "${forge}"`,
      'if [ "$5" = create ]; then printf "%s" "$7" > request.json; a=$(printf "%s" "$7" | sed -n \'s/.*"anchors":"\\([^"]*\\)".*/\\1/p\'); cp "$a" anchors-seen.json; echo \'{"jobId":"m9","status":"queued"}\'; exit 0; fi',
      'if [ "$7" = templates ]; then cat templates.json; exit 0; fi',
      'if [ "$7" = fit ]; then prev=""; for a in "$@"; do [ "$prev" = --out ] && out="$a"; prev="$a"; done; mkdir -p "$out"; cp fit.json mesh.json "$out"/; echo "{}"; exit 0; fi',
      'cat listing.json',
    ].join('\n'));
    chmodSync(join(forge, '.venv', 'bin', 'python'), 0o755);
    expect((await apiRequest(app, '/api/v1/workspace/pixel-studio', json('PUT', { home: forge }))).status).toBe(200);
    const listed = pixelModelTemplateListSchema.parse(await (await apiRequest(app, '/api/v1/p/repo/pixel-studio/model3d/templates')).json());
    expect(listed.templates.map((t) => t.id)).toEqual(['sedan']);
    const fitted = await apiRequest(app, '/api/v1/p/repo/pixel-studio/model3d/fit', json('POST', fitBody));
    expect(fitted.status).toBe(200);
    expect(pixelModelFitResultSchema.parse(await fitted.json())).toMatchObject({ fit: { fit_error_px: 0.7 }, mesh: { template: 'sedan' } });
    for (const [body, status] of [
      [{ ...fitBody, template: 'van' }, 400],
      [{ ...fitBody, anchors: { ...heroAnchors, heroes: [{ ...heroAnchors.heroes[0], anchors: { headL: [1, 1], headR: [2, 2], roof: [3, 3] } }] } }, 400],
      [{ ...fitBody, style: 'nope' }, 400],
      [{ ...fitBody, anchors: { ...heroAnchors, heroes: [{ ...heroAnchors.heroes[0], image: 'upload:missing.png' }] } }, 404],
      [{ ...fitBody, anchors: { ...heroAnchors, heroes: [{ ...heroAnchors.heroes[0], image: '/etc/passwd' }] } }, 400],
      [{ template: 'sedan' }, 400],
    ] as const) {
      expect((await apiRequest(app, '/api/v1/p/repo/pixel-studio/model3d/fit', json('POST', body))).status, JSON.stringify(body)).toBe(status);
    }
    const post = (body: unknown) => apiRequest(app, '/api/v1/p/repo/pixel-studio/jobs', json('POST', body));
    expect((await post({ tool: 'model3d', template: 'van', anchors: heroAnchors })).status).toBe(400);
    expect((await post({ tool: 'model3d', template: 'sedan', poses: ['walk'], anchors: heroAnchors })).status).toBe(400);
    expect((await post({ tool: 'model3d', template: 'sedan', backend: 'gpu', anchors: heroAnchors })).status).toBe(400);
    const started = await post({ tool: 'model3d', template: 'sedan', headings: 32, paintOver: false, anchors: heroAnchors });
    expect(started.status).toBe(201);
    expect(await started.json()).toEqual({ jobId: 'm9', status: 'queued' });
    const request = JSON.parse(readFileSync(join(forge, 'request.json'), 'utf8'));
    expect(request).toMatchObject({ tool: 'model3d', template: 'sedan', headings: 32, paintOver: false, density: 'game', perCanvas: 4, hero: [join(repoRoot, 'assets', 'pixel-uploads', 'hero.png')] });
    // review N1: a temp file outside the project, gone once the job id is back
    expect(request.anchors).toMatch(/cez-pixel-anchors-[^/]+\/anchors-.*\.json$/);
    expect(request.anchors.startsWith(repoRoot)).toBe(false);
    expect(existsSync(request.anchors)).toBe(false);
    expect(JSON.parse(readFileSync(join(forge, 'anchors-seen.json'), 'utf8'))).toMatchObject({ schema: 'pixelforge.anchors/1', template: 'sedan', heroes: [{ image: join(repoRoot, 'assets', 'pixel-uploads', 'hero.png'), yaw_deg: 45 }] });
    // the Library reads model3d outputs and serves the turn GIF
    const job = join(repoRoot, 'assets', 'jobs', 'm9');
    mkdirSync(join(job, 'out'), { recursive: true });
    writeFileSync(join(job, 'job.json'), JSON.stringify({
      schema: 'pixelforge.job/1', id: 'm9', tool: 'model3d', backend: 'codex', status: 'done', created: '', updated: '', params: { template: 'sedan' },
      generation: [], outputs: { frames: ['out/frames/h00.png'], turn: 'out/turn.gif', hero_compare: 'out/hero-compare.png', mesh: 'inputs/mesh.json', fit: 'inputs/fit.json' },
      qa: { part_drift_max_px: 1, part_drift: [{ part: 'wheel0', max_px: 1, frames_used: 32 }], passed: true }, error: null,
    }));
    writeFileSync(join(job, 'out', 'turn.gif'), 'GIF89a');
    const read = pixelJobSchema.parse(await (await apiRequest(app, '/api/v1/p/repo/pixel-studio/jobs/m9')).json());
    expect(read.outputs).toMatchObject({ turn: 'out/turn.gif', hero_compare: 'out/hero-compare.png', mesh: 'inputs/mesh.json', fit: 'inputs/fit.json' });
    const gif = await apiRequest(app, '/api/v1/p/repo/pixel-studio/jobs/m9/file?path=out%2Fturn.gif');
    expect(gif.status).toBe(200);
    expect(gif.headers.get('content-type')).toBe('image/gif');
  });

  it('building3d (PS-13): specs, guide/faces/export/paint validation, runs, building files and paint jobs', async () => {
    clearPixelStyleCache();
    const specs = pixelBuildingSpecListSchema.parse(await (await apiRequest(app, '/api/v1/p/repo/pixel-studio/buildings/specs')).json());
    expect(specs.specs).toEqual([]);
    expect(specs.errors[0]?.error).toMatch(/not configured/);
    const post = (step: string, body: unknown) => apiRequest(app, `/api/v1/p/repo/pixel-studio/buildings/${step}`, json('POST', body));
    for (const [step, body] of [
      ['guide', { building: '../x', spec: 'tw-b' }], ['guide', { building: 'b', spec: '/etc/passwd' }], ['guide', { building: 'b', spec: 'tw-b', yaw: 8, facade: 'upload:f.png' }],
      ['faces', { building: 'b', spec: 'tw-b', extra: 1 }], ['export', { building: 'b', spec: 'tw-b', facades: [] }], ['paint', { building: 'b', target: 'walls' }],
    ] as const) expect((await post(step, body)).status, `${step} ${JSON.stringify(body)}`).toBe(400);
    expect((await post('guide', { building: 'b', spec: 'tw-b' })).status).toBe(409);
    expect((await apiRequest(app, '/api/v1/p/repo/pixel-studio/buildings/b')).status).toBe(404);
    expect(pixelBuildingListSchema.parse(await (await apiRequest(app, '/api/v1/p/repo/pixel-studio/buildings')).json()).buildings).toEqual([]);

    const pkg = join(forge, 'tools', 'pixelforge');
    mkdirSync(join(pkg, 'pixelforge', 'building', 'specs'), { recursive: true });
    writeFileSync(join(pkg, 'pixelforge', 'building', 'specs', 'tw-b.json'), JSON.stringify({ id: 'TW-B', width_px: 384, parts: {}, tiers: [{ height_px: 258, part: 'lower' }] }));
    mkdirSync(join(repoRoot, 'assets', 'pixel-uploads'), { recursive: true });
    writeFileSync(join(repoRoot, 'assets', 'pixel-uploads', 'facade.png'), 'PNG');
    writeFileSync(join(forge, 'listing.json'), JSON.stringify({ styles: [{ id: 'brinkrunners-city-v0', name: 'City', defaults: {}, references: [], tools: {} }], errors: [] }));
    // python stand-in: jobcli building-* write a guide.png and answer; styles list
    writeFileSync(join(forge, '.venv', 'bin', 'python'), [
      '#!/bin/sh',
      `cd "${forge}"`,
      'if [ "$5" = --json ] && [ "$6" = building-guide ]; then printf "%s\\n" "$@" > guide-args.txt; mkdir -p "$8"; echo PNG > "$8/guide.png"; echo \'{"spec":"TW-B","qa":{"pass":true,"deck_ratio":1.75}}\'; exit 0; fi',
      'if [ "$5" = --json ] && [ "$6" = building-faces ]; then mkdir -p "$8"; echo PNG > "$8/faces.png"; echo \'{"faces":["t0-roof"],"roof_visible":{"pass":true}}\'; exit 0; fi',
      'if [ "$5" = --json ] && [ "$6" = building-export ]; then mkdir -p "$8"; echo PNG > "$8/TW-B.png"; echo \'{"schema":"brinkrunners.building3d/0.1"}\' > "$8/TW-B.json"; echo \'{"id":"TW-B","ok":false,"qa":{"ok":false,"errors":["(c) t.front: pad is not the duplicated edge"]},"contract_errors":[]}\'; exit 1; fi',
      'cat listing.json',
    ].join('\n'));
    chmodSync(join(forge, '.venv', 'bin', 'python'), 0o755);
    expect((await apiRequest(app, '/api/v1/workspace/pixel-studio', json('PUT', { home: forge }))).status).toBe(200);
    expect(pixelBuildingSpecListSchema.parse(await (await apiRequest(app, '/api/v1/p/repo/pixel-studio/buildings/specs')).json()).specs.map((s) => s.name)).toEqual(['tw-b']);
    expect((await post('guide', { building: 'b', spec: 'tw-x' })).status).toBe(400);
    expect((await post('guide', { building: 'b', spec: 'tw-b', facade: 'upload:missing.png' })).status).toBe(404);
    const guide = await post('guide', { building: 'b', spec: 'tw-b', facade: 'upload:facade.png', part: 'crown' });
    expect(guide.status).toBe(200);
    expect(pixelBuildingStepResultSchema.parse(await guide.json())).toMatchObject({ step: 'guide', ok: true, files: ['guide.png'] });
    expect(readFileSync(join(forge, 'guide-args.txt'), 'utf8')).toContain(join(repoRoot, 'assets', 'pixel-uploads', 'facade.png'));
    expect((await post('faces', { building: 'b', spec: 'tw-b' })).status).toBe(200);
    const exported = await post('export', { building: 'b', spec: 'tw-b', facades: ['upload:facade.png'] });
    expect(pixelBuildingStepResultSchema.parse(await exported.json())).toMatchObject({ ok: false, result: { qa: { errors: ['(c) t.front: pad is not the duplicated edge'] } } });
    const building = pixelBuildingSchema.parse(await (await apiRequest(app, '/api/v1/p/repo/pixel-studio/buildings/b')).json());
    expect(Object.keys(building.steps).sort()).toEqual(['export', 'faces', 'guide']);
    const file = await apiRequest(app, '/api/v1/p/repo/pixel-studio/buildings/b/file?path=export%2FTW-B.json');
    expect(file.status).toBe(200);
    expect(file.headers.get('content-type')).toBe('application/json');
    expect(file.headers.get('x-content-type-options')).toBe('nosniff');
    expect(file.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    expect((await apiRequest(app, '/api/v1/p/repo/pixel-studio/buildings/b/file?path=..%2F..%2Fpixel-uploads%2Ffacade.png')).status).toBe(400);
    expect((await apiRequest(app, '/api/v1/p/repo/pixel-studio/buildings/..%2Fx/file?path=a.png')).status).toBe(400);
    // paint: unknown style refused before anything runs
    const unknown = await post('paint', { building: 'b', target: 'faces', style: 'village-v1' });
    expect(unknown.status).toBe(400);
    expect(((await unknown.json()) as { error: string }).error).toMatch(/unknown PixelForge style village-v1/);
    // hosted cockpit: no runs
    process.env.CEZ_REMOTE = '1';
    const hosted = createApp({ repoRoot, bootProjectId: 'repo', store, manager: {} as RunManager, version: 'test', pixelStudioHome: join(base, 'home') });
    for (const step of ['guide', 'faces', 'export', 'paint']) {
      const body = step === 'export' ? { building: 'b', spec: 'tw-b', facades: ['upload:facade.png'] } : step === 'paint' ? { building: 'b', target: 'faces' } : { building: 'b', spec: 'tw-b' };
      expect((await apiRequest(hosted, `/api/v1/p/repo/pixel-studio/buildings/${step}`, json('POST', body))).status, step).toBe(409);
    }
  });

  it('lists the GPU queue', async () => {
    const q = pixelGpuQueueSchema.parse(await (await apiRequest(app, '/api/v1/p/repo/pixel-studio/gpu-queue')).json());
    expect(q.entries).toEqual([]);
  });
});
