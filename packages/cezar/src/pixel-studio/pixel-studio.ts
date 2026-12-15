import { createFormaJob } from './forma.ts';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, openSync, closeSync, statSync, accessSync, constants, readdirSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import type {
  CreatePixelJobInput,
  PixelGpuQueue,
  PixelJob,
  PixelJobList,
  PixelModelAnchors,
  PixelModelFitInput,
  PixelModelFitResult,
  PixelModelTemplate,
  PixelModelTemplateList,
  PixelStudioProject,
  PixelStudioProjectStatus,
  PixelStudioStatus,
  PixelStyle,
  PixelStyleList,
} from '@open-mercato/cezar-contract';
import { isPixelPaletteUpload, pixelJobStatusSchema, pixelJobToolSchema, pixelMeshSchema, pixelModelTemplateSchema, pixelStyleSchema } from '@open-mercato/cezar-contract';
import { privateMcpPath } from '../core/private-mcp.ts';
import { parseMcpFile, readTextOrNull, setPrivateMcpServer, type McpWriteOps } from '../core/private-mcp-write.ts';

/**
 * Pixel Studio (fork feature; docs/skorowidny-cezar/pixel-studio.md).
 *
 * PixelForge (repo Skorowid/PixelArt_Skorowid_Games, `tools/pixelforge`) is a Python toolchain:
 * Codex image_gen (or the GPU cezar) draws, PixelForge turns the drawing into true pixel art
 * (8-direction characters, animations, dual-grid tilesets) and writes jobs to
 * `<project>/assets/jobs/<id>/job.json`. This module:
 *  - keeps the path of the PixelForge checkout (`~/.local/share/skorowidny-cezar/pixel-studio.json`);
 *  - adds/removes the `pixelforge` private MCP server of a project (agents get the tools);
 *  - lists and reads jobs, serves their files, starts jobs from the cockpit, and syncs the
 *    `gpu-queue/` directory with the remote for the GPU cezar.
 * Every path from the browser is resolved inside the project's jobs directory.
 *
 * Author: Skorowid
 */

export const PIXEL_SERVER_NAME = 'pixelforge';
const execFileP = promisify(execFile);

export interface PixelStudioPaths {
  config: string;
}

export function pixelStudioPaths(home: string = homedir()): PixelStudioPaths {
  return { config: join(home, '.local', 'share', 'skorowidny-cezar', 'pixel-studio.json') };
}

const configSchema = z.object({ home: z.string().refine((p) => isAbsolute(p)) });

export interface PixelForgeInstall {
  home: string;
  launcher: string;
  python: string;
  pkg: string;
}

export function installFor(home: string): PixelForgeInstall {
  const pkg = existsSync(join(home, 'mcp_launcher.py')) && existsSync(join(home, 'pixelforge'))
    ? home : join(home, 'tools', 'pixelforge');
  return { home, pkg, launcher: join(pkg, 'mcp_launcher.py'), python: join(home, '.venv', 'bin', 'python') };
}

export async function readPixelHome(paths: PixelStudioPaths): Promise<string | null> {
  const text = await readTextOrNull(paths.config).catch(() => null);
  if (text === null) return null;
  try {
    return configSchema.parse(JSON.parse(text)).home;
  } catch {
    return null;
  }
}

export class PixelStudioRefusal extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409,
  ) {
    super(message);
  }
}

export function installProblem(install: PixelForgeInstall): string | null {
  if (!existsSync(install.launcher)) return `no PixelForge launcher at ${install.launcher}`;
  if (!existsSync(install.python)) return `no PixelForge venv python at ${install.python} (create it: see tools/pixelforge/README.md)`;
  return null;
}

export async function setPixelHome(paths: PixelStudioPaths, home: string): Promise<void> {
  const problem = installProblem(installFor(home));
  if (problem) throw new PixelStudioRefusal(problem, 409);
  await mkdir(dirname(paths.config), { recursive: true });
  const tmp = `${paths.config}.tmp-${process.pid}`;
  await writeFile(tmp, `${JSON.stringify({ home }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  await rename(tmp, paths.config);
}

export function jobsDir(projectRoot: string): string {
  return join(projectRoot, 'assets', 'jobs');
}

/** The MCP entry: venv python, isolated mode, launcher; jobs land in the project's main library. */
export function pixelEntry(install: PixelForgeInstall, projectRoot: string) {
  return {
    type: 'stdio' as const,
    command: install.python,
    args: ['-I', install.launcher],
    env: { PIXELFORGE_JOBS: jobsDir(projectRoot) },
  };
}

/** Preserve the deployed legacy and standalone MCP layouts without adopting unrelated launchers. */
export function isPixelLauncher(command: string, launcher: string): boolean {
  if (launcher.endsWith(`${sep}tools${sep}pixelforge${sep}mcp_launcher.py`)) return true;
  if (!isAbsolute(launcher) || basename(launcher) !== 'mcp_launcher.py') return false;
  return command === join(dirname(launcher), '.venv', 'bin', 'python');
}

export function isOurPixelEntry(entry: unknown): boolean {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
  const e = entry as Record<string, unknown>;
  return (
    typeof e.command === 'string' &&
    (e.type === undefined || e.type === 'stdio') &&
    Array.isArray(e.args) &&
    e.args.length === 2 &&
    e.args[0] === '-I' &&
    typeof e.args[1] === 'string' &&
    isPixelLauncher(e.command, e.args[1])
  );
}

export function onPath(name: string, env: NodeJS.ProcessEnv = process.env): boolean {
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (!dir || !isAbsolute(dir)) continue;
    try {
      const p = join(dir, name);
      if (statSync(p).isFile()) {
        accessSync(p, constants.X_OK);
        return true;
      }
    } catch {
      // not here
    }
  }
  return false;
}

export interface PixelProjectRef {
  id: string;
  name: string;
  root: string;
  missing: boolean;
}

async function projectState(root: string): Promise<{ status: PixelStudioProjectStatus; problem?: string }> {
  let text: string | null;
  try {
    text = await readTextOrNull(privateMcpPath(root));
  } catch {
    return { status: 'broken', problem: 'mcp.local.json could not be read' };
  }
  const file = parseMcpFile(text);
  if (!file.ok) return { status: 'broken', problem: 'mcp.local.json is not valid' };
  const entry = file.data.mcpServers[PIXEL_SERVER_NAME];
  if (entry === undefined) return { status: 'disconnected' };
  return isOurPixelEntry(entry)
    ? { status: 'connected' }
    : { status: 'foreign', problem: 'a "pixelforge" entry that does not start the PixelForge launcher; edit it in Agent config' };
}

export async function readPixelStudioStatus(
  paths: PixelStudioPaths,
  projects: readonly PixelProjectRef[],
  writable: boolean,
  env: NodeJS.ProcessEnv = process.env,
): Promise<PixelStudioStatus> {
  const problems: string[] = [];
  const home = await readPixelHome(paths);
  let installed = false;
  if (home === null) {
    problems.push('PixelForge is not configured: set the path of the PixelArt_Skorowid_Games checkout.');
  } else {
    const problem = installProblem(installFor(home));
    installed = problem === null;
    if (problem) problems.push(writable ? problem : 'The PixelForge checkout or its venv is missing on the host.');
  }
  const codex = onPath('codex', env);
  if (!codex) problems.push('codex is not on PATH: Codex image_gen is the default generator.');
  const rows: PixelStudioProject[] = await Promise.all(
    projects.map(async (p): Promise<PixelStudioProject> => {
      if (p.missing) return { id: p.id, name: p.name, status: 'missing' };
      const { status, problem } = await projectState(p.root);
      return { id: p.id, name: p.name, status, ...(problem ? { problem } : {}) };
    }),
  );
  return {
    installed,
    ...(writable && home ? { home } : {}),
    codex,
    aseprite: onPath('aseprite', env),
    writable,
    problems,
    projects: rows,
  };
}

export async function setProjectPixelStudio(
  paths: PixelStudioPaths,
  root: string,
  connected: boolean,
  ops?: McpWriteOps,
): Promise<void> {
  const home = await readPixelHome(paths);
  const install = home ? installFor(home) : null;
  await setPrivateMcpServer(root, {
    name: PIXEL_SERVER_NAME,
    next: connected ? (install ? pixelEntry(install, root) : null) : undefined,
    isOurs: isOurPixelEntry,
    assertInstalled: () => {
      const problem = install ? installProblem(install) : 'PixelForge is not configured';
      if (problem) throw new PixelStudioRefusal(problem, 409);
    },
    refuse: (message) => new PixelStudioRefusal(message, 409),
    messages: {
      broken: (problem) => `${problem}; fix it in Agent config first`,
      foreign: 'this project has its own "pixelforge" entry; change or remove it in Agent config',
      stale: 'mcp.local.json changed while it was being updated; nothing was written, try again',
      exdev: 'mcp.local.json links to another filesystem; add or remove the "pixelforge" entry in Agent config',
    },
    ...(ops ? { ops } : {}),
  });
}

// ---- jobs ---------------------------------------------------------------------------------------

const rawJobSchema = z.object({
  schema: z.literal('pixelforge.job/1'),
  id: z.string(),
  tool: pixelJobToolSchema,
  backend: z.enum(['codex', 'gpu', 'forma']),
  status: pixelJobStatusSchema,
  created: z.string(),
  updated: z.string(),
  params: z.record(z.string(), z.unknown()).default({}),
  generation: z.array(z.object({ raw: z.array(z.string()).optional() }).passthrough()).default([]),
  outputs: z.record(z.string(), z.unknown()).default({}),
  qa: z.record(z.string(), z.unknown()).default({}),
  error: z.string().nullable().default(null),
});

const JOB_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,120}$/;

function toPixelJob(raw: z.infer<typeof rawJobSchema>): PixelJob {
  const o = raw.outputs;
  const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
  const outputs: PixelJob['outputs'] = {};
  for (const key of ['sheet', 'json', 'aseprite', 'palette', 'preview', 'turn', 'hero_compare', 'mesh', 'fit', 'model', 'source'] as const) {
    const v = str(o[key]);
    if (v) outputs[key] = v;
  }
  if (Array.isArray(o.frames)) outputs.frames = o.frames.filter((f): f is string => typeof f === 'string');
  return {
    id: raw.id,
    tool: raw.tool,
    backend: raw.backend,
    status: raw.status,
    created: raw.created,
    updated: raw.updated,
    params: raw.params,
    outputs,
    qa: raw.qa,
    error: raw.error,
    raw: raw.generation.flatMap((s) => s.raw ?? []),
  };
}

export async function readJob(dir: string): Promise<PixelJob> {
  const text = await readFile(join(dir, 'job.json'), 'utf8');
  return toPixelJob(rawJobSchema.parse(JSON.parse(text)));
}

export async function listJobs(projectRoot: string, root: string = jobsDir(projectRoot)): Promise<PixelJobList> {
  const problems: string[] = [];
  let names: string[] = [];
  try {
    names = (await readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') problems.push(`cannot read ${relative(projectRoot, root)}`);
  }
  const jobs: PixelJob[] = [];
  for (const name of names.sort().reverse()) {
    if (!JOB_ID_RE.test(name) || !existsSync(join(root, name, 'job.json'))) continue;
    try {
      jobs.push(await readJob(join(root, name)));
    } catch {
      problems.push(`job ${name}: job.json is not valid`);
    }
  }
  return { jobs, problems };
}

export function jobDirFor(projectRoot: string, jobId: string): string {
  if (!JOB_ID_RE.test(jobId)) throw new PixelStudioRefusal('invalid job id', 400);
  const dir = join(jobsDir(projectRoot), jobId);
  if (!existsSync(join(dir, 'job.json'))) throw new PixelStudioRefusal(`unknown job ${jobId}`, 404);
  return dir;
}

const FILE_TYPES: Record<string, string> = {
  '.glb': 'model/gltf-binary',
  '.forma': 'text/plain',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.json': 'application/json',
  '.hex': 'text/plain; charset=utf-8',
  '.aseprite': 'application/octet-stream',
  '.log': 'text/plain; charset=utf-8',
};

/** A job file for the browser: inside the job dir (symlinks resolved), known type only. */
export async function resolveJobFile(projectRoot: string, jobId: string, rel: string): Promise<{ path: string; type: string }> {
  const dir = await realpath(jobDirFor(projectRoot, jobId));
  const root = await realpath(jobsDir(projectRoot));
  if (!dir.startsWith(root + sep)) throw new PixelStudioRefusal('job outside the library', 400);
  if (!rel || rel.includes('\0') || isAbsolute(rel)) throw new PixelStudioRefusal('invalid path', 400);
  let path: string;
  try {
    path = await realpath(resolve(dir, rel));
  } catch {
    throw new PixelStudioRefusal('file not found', 404);
  }
  if (!path.startsWith(dir + sep)) throw new PixelStudioRefusal('path outside the job', 400);
  const ext = path.slice(path.lastIndexOf('.')).toLowerCase();
  const type = FILE_TYPES[ext];
  if (!type) throw new PixelStudioRefusal('file type not served', 400);
  return { path, type };
}

/** Python snippet run by the cockpit: create (or reuse) the job, then generate + process. */
const WORKER = [
  'import sys, json',
  'sys.path.insert(0, sys.argv[1])',
  'from pathlib import Path',
  'from pixelforge import jobcli, jobs',
  'from pixelforge.backends import gpu',
  'mode, root, arg = sys.argv[2], Path(sys.argv[3]), json.loads(sys.argv[4])',
  'if mode == "create":',
  '    t = arg["tool"]',
  '    keys = {"tileSize": "tile", "blockHeight": "block-height", "edgeOutline": "edge-outline", "sheetJson": "sheet-json", "perCanvas": "per-canvas", "paintOver": "paint-over", "keyColor": "key-color", "poseGuide": "pose-guide"}',
  '    argv = ["--root", str(root), "create", t]',
  '    if t == "ui":',
  '        from pixelforge.prompts import resolve_style',
  '        arg.update(resolve_style({k: arg[k] for k in ("outline", "shading", "detail") if arg.get(k)}, arg.get("quality", "hd")))',
  '    for key, value in arg.items():',
  '        if key in ("tool", "queue") or value is None: continue',
  '        if key == "source": key = "reference"',
  '        if key == "instruction" and t == "edit": key = "description"',
  '        if key == "theme" and t == "ui": key = "description"',
  '        if key == "styles":',
  '            for v in value: argv.append("--style=" + v)',
  '            continue',
  '        if key == "items": value = ";".join(value)',
  '        if isinstance(value, bool):',
  '            argv.append("--" + ("" if value else "no-") + keys.get(key, key))',
  '            continue',
  '        if key == "hero":',
  '            for v in value: argv.append("--hero=" + v)',
  '            continue',
  '        if key == "poses": value = ",".join(value)',
  '        argv.append("--" + keys.get(key, key) + "=" + str(value))',
  '    d, j = jobcli.create(jobcli.build_parser().parse_args(argv))',

  '    if j["backend"] == "gpu": gpu.submit(d, Path(arg["queue"]))',
  '    print(json.dumps({"jobId": j["id"], "status": jobs.load(d)["status"]}), flush=True)',
  '    sys.stdout.close()',
  '    if j["backend"] == "codex":',
  '        j = jobcli.generate(d)',
  '        if j["status"] == "generated": jobcli.process(d)',
  'elif mode == "process":',
  '    jobcli.process(root / arg["jobId"])',
  'elif mode == "collect":',
  '    d = root / arg["jobId"]',
  '    j = gpu.collect(d, Path(arg["queue"]))',
  '    if j["status"] == "generated": jobcli.process(d)',
].join('\n');

// ---- uploads (concept art, sketches, style references, masks, images to edit) -------------------

const UPLOAD_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,120}$/;
export const UPLOAD_TYPES: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'application/json': '.json' };
/**
 * Palette files (`--palette <file>`: GIMP `.gpl`, Lospec `.hex`). Browsers send them as text/plain, an
 * octet stream or with no type at all, so the extension of the uploaded file name decides.
 */
export const PALETTE_UPLOAD_TYPES: readonly string[] = ['text/plain', 'application/octet-stream', 'application/x-gimp-palette', ''];
export const PALETTE_UPLOAD_EXTS: readonly string[] = ['.gpl', '.hex'];
export const PALETTE_UPLOAD_MAX_BYTES = 256 * 1024;
export const UPLOAD_MAX_BYTES = 10 * 1024 * 1024;

/** The stored extension of an upload, or null when its type (and, for palettes, file name) is not accepted. */
export function uploadExtension(type: string, fileName?: string): string | null {
  const bare = type.split(';')[0]!.trim().toLowerCase();
  const dot = fileName ? fileName.lastIndexOf('.') : -1;
  const ext = dot >= 0 ? fileName!.slice(dot).toLowerCase() : '';
  if (PALETTE_UPLOAD_EXTS.includes(ext) && PALETTE_UPLOAD_TYPES.includes(bare)) return ext;
  return UPLOAD_TYPES[type] ?? null;
}

export function uploadsDir(projectRoot: string): string {
  return join(projectRoot, 'assets', 'pixel-uploads');
}

export async function saveUpload(projectRoot: string, bytes: Uint8Array, type: string, fileName?: string): Promise<string> {
  const ext = uploadExtension(type, fileName);
  if (!ext) throw new PixelStudioRefusal('use a PNG, JPEG, WebP image, JSON metadata or a .gpl/.hex palette', 400);
  if (bytes.byteLength < 1 || bytes.byteLength > UPLOAD_MAX_BYTES) throw new PixelStudioRefusal('file must be smaller than 10 MB', 400);
  if (PALETTE_UPLOAD_EXTS.includes(ext)) {
    if (bytes.byteLength > PALETTE_UPLOAD_MAX_BYTES) throw new PixelStudioRefusal('a palette file must be smaller than 256 KB', 400);
    if (bytes.includes(0)) throw new PixelStudioRefusal('a palette file must be text (.gpl or .hex)', 400);
  }
  const dir = uploadsDir(projectRoot);
  await mkdir(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '');
  const name = `${stamp}-${Math.random().toString(36).slice(2, 8)}${ext}`;
  await writeFile(join(dir, name), bytes, { flag: 'wx' });
  return name;
}

export function uploadPath(projectRoot: string, name: string): string {
  if (!UPLOAD_NAME_RE.test(name)) throw new PixelStudioRefusal('invalid upload name', 400);
  const path = join(uploadsDir(projectRoot), name);
  if (!existsSync(path)) throw new PixelStudioRefusal(`upload not found: ${name}`, 404);
  return path;
}

/** An upload name as an absolute path inside the upload directory (symlinks resolved). */
export async function safeUploadPath(projectRoot: string, name: string): Promise<string> {
  const path = await realpath(uploadPath(projectRoot, name));
  const dir = await realpath(uploadsDir(projectRoot));
  if (!path.startsWith(dir + sep)) throw new PixelStudioRefusal('upload outside the upload directory', 400);
  return path;
}

/** `upload:<name>` or `<jobId>/<job-relative path>` as an absolute, guarded path. */
export async function fileRefPath(projectRoot: string, ref: string): Promise<string> {
  if (ref.startsWith('upload:')) return safeUploadPath(projectRoot, ref.slice('upload:'.length));
  const [jobId, ...rest] = ref.split('/');
  return (await resolveJobFile(projectRoot, jobId ?? '', rest.join('/'))).path;
}

/**
 * model3d anchors (`pixelforge.anchors/1`): hero images resolved to absolute paths and written as a JSON
 * file in `dir`; returns that file and the hero paths in order (passed as `--anchors` and `--hero`).
 */
export async function writeModelAnchors(projectRoot: string, anchors: PixelModelAnchors, template: string, dir: string): Promise<{ path: string; heroes: string[] }> {
  const heroes: string[] = [];
  for (const hero of anchors.heroes) {
    const path = await fileRefPath(projectRoot, hero.image);
    if (!/\.(png|jpe?g|webp)$/i.test(path)) throw new PixelStudioRefusal('a hero must be a PNG, JPEG or WebP image', 400);
    heroes.push(path);
  }
  const file = { schema: 'pixelforge.anchors/1', template, heroes: anchors.heroes.map((hero, i) => ({ ...hero, image: heroes[i] })) };
  await mkdir(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '');
  const path = join(dir, `anchors-${stamp}-${Math.random().toString(36).slice(2, 8)}.json`);
  await writeFile(path, `${JSON.stringify(file, null, 2)}\n`, { flag: 'wx' });
  return { path, heroes };
}

export interface StartedJob {
  jobId: string;
  status: PixelJob['status'];
}


/** Environment variable that marks every process of one PixelForge run; children inherit it, also after reparenting. */
export const TREE_MARK_ENV = 'CEZ_PIXEL_TREE';

/** Spawn options for a PixelForge run: own process group plus an inherited marker (Codex review B1). */
export function treeSpawnEnv(): { mark: string; env: NodeJS.ProcessEnv } {
  const mark = randomUUID();
  return { mark, env: { ...process.env, [TREE_MARK_ENV]: mark } };
}

/**
 * Linux: live processes of one run, read from /proc: descendants of `root` (any group or session) and every process
 * whose environment carries `mark` (found even after its parent died and it was reparented). Empty elsewhere.
 */
export function treePids(root: number, mark?: string): number[] {
  let entries: string[];
  try { entries = readdirSync('/proc'); } catch { return []; }
  const children = new Map<number, number[]>();
  const marked: number[] = [];
  const needle = mark ? `${TREE_MARK_ENV}=${mark}\0` : null;
  for (const name of entries) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    try {
      const stat = readFileSync(`/proc/${name}/stat`, 'utf8');
      const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
      const list = children.get(ppid) ?? [];
      list.push(pid);
      children.set(ppid, list);
    } catch { continue; /* process ended while scanning */ }
    if (needle && pid !== process.pid) {
      try { if (`${readFileSync(`/proc/${name}/environ`, 'latin1')}\0`.includes(needle)) marked.push(pid); } catch { /* other user or gone */ }
    }
  }
  const out = new Set<number>(marked);
  const queue = [root, ...marked];
  while (queue.length) for (const pid of children.get(queue.shift()!) ?? []) if (!out.has(pid)) { out.add(pid); queue.push(pid); }
  out.delete(root);
  return [...out];
}

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const signal = (pid: number, sig: NodeJS.Signals) => { try { process.kill(pid, sig); } catch { /* already gone */ } };

/**
 * Stop a run and everything it started (Codex review B1): SIGTERM to its process group and to every process found by
 * `treePids` (Chromium may run in its own session; orphans are found by the marker), repeated for processes that
 * appear later; after `graceMs` SIGKILL on every rescan until none is left. Resolves true when no process is alive.
 */
export async function stopProcessTree(child: { pid?: number }, mark?: string, graceMs = 5_000): Promise<boolean> {
  const pid = child.pid;
  if (!pid) return true;
  const signalled = new Set<number>();
  const seen = new Set<number>([pid]);
  // remember every process ever found: an orphan is no longer a descendant of `pid` (and without a marker not found again)
  const living = () => { for (const p of treePids(pid, mark)) seen.add(p); return [...seen].filter(alive); };
  const round = async (sig: NodeJS.Signals, ms: number, every: boolean) => {
    const until = Date.now() + ms;
    for (;;) {
      signal(-pid, sig);
      const now = living();
      for (const p of now) if (every || !signalled.has(p)) { signal(p, sig); signalled.add(p); }
      if (!now.length) return true;
      if (Date.now() >= until) return false;
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  if (await round('SIGTERM', graceMs, false)) return true;
  return round('SIGKILL', 2_000, true);
}

/**
 * execFile for PixelForge commands that can start renderers (node -> Chromium): the command runs in its own process
 * group and, on timeout, its whole tree is stopped before the promise rejects (Codex review B1). The rejection carries
 * `stdout`/`stderr` like execFile's; after a timeout or overflow also `stopped` (the stop's result) and `stop` (stops
 * the same tree again), so a caller can keep a slot closed while processes survive (PS-13 review round 2).
 */
export function execTree(file: string, args: string[], opts: { cwd: string; timeout: number; maxBuffer: number }): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolveRun, reject) => {
    const { mark, env } = treeSpawnEnv();
    const child = spawn(file, args, { cwd: opts.cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: true, env });
    let stdout = '';
    let stderr = '';
    let failure: Error | null = null;
    const fail = (message: string) => {
      if (failure) return;
      failure = Object.assign(new Error(message), { stdout, stderr, stop: () => stopProcessTree(child, mark) });
      clearTimeout(timer);
      void stopProcessTree(child, mark).then((stopped) => reject(Object.assign(failure!, { stopped })));
    };
    const timer = setTimeout(() => fail(`${file} timed out after ${opts.timeout} ms`), opts.timeout);
    const take = (which: 'stdout' | 'stderr') => (chunk: Buffer) => {
      if (which === 'stdout') stdout += chunk.toString('utf8'); else stderr += chunk.toString('utf8');
      if (stdout.length + stderr.length > opts.maxBuffer) fail(`${file} output exceeded ${opts.maxBuffer} bytes`);
    };
    child.stdout?.on('data', take('stdout'));
    child.stderr?.on('data', take('stderr'));
    child.on('error', (err) => { if (!failure) { failure = Object.assign(err, { stdout, stderr }); clearTimeout(timer); reject(failure); } });
    child.on('close', (code, sig) => {
      if (failure) return;
      clearTimeout(timer);
      if (code === 0) resolveRun({ stdout, stderr });
      else {
        failure = Object.assign(new Error(`${file} exited with ${code ?? sig}`), { stdout, stderr, code });
        reject(failure);
      }
    });
  });
}

/**
 * Start a job: the worker prints {jobId, status} as soon as the job exists, then keeps generating
 * in the background (Codex takes 1–3 minutes per step). Its output goes to `<jobs>/worker.log`.
 */
export async function startJob(install: PixelForgeInstall, projectRoot: string, input: CreatePixelJobInput & Record<string, unknown>, timeoutMs?: number): Promise<StartedJob> {
  const { jobId, status } = await startJobTracked(install, projectRoot, input, timeoutMs);
  return { jobId, status };
}

/** A started job plus its worker's lifetime: `exited` settles when the worker process ends, `stop` ends its whole tree. */
export interface TrackedJob extends StartedJob {
  exited: Promise<void>;
  stop: () => Promise<boolean>;
}

/** `startJob` for callers that must wait for the worker itself (the building paint queue: one worker at a time). */
export async function startJobTracked(install: PixelForgeInstall, projectRoot: string, input: CreatePixelJobInput & Record<string, unknown>, timeoutMs?: number): Promise<TrackedJob> {
  const root = jobsDir(projectRoot);
  if (input.tool === 'forma') {
    try { return { ...await createFormaJob(root, input, timeoutMs), exited: Promise.resolve(), stop: async () => true }; }
    catch (error) { throw new PixelStudioRefusal(error instanceof Error ? error.message : 'Forma failed', 409); }
  }
  await mkdir(root, { recursive: true });
  const arg: Record<string, unknown> = { ...input, queue: join(projectRoot, 'gpu-queue') };
  const safeUpload = (name: string) => safeUploadPath(projectRoot, name);
  const jobFile = (ref: string) => fileRefPath(projectRoot, ref);
  // model3d anchors hold this machine's absolute paths: a temp file, never the project tree (review N1).
  // PixelForge copies them into the job's inputs/ before it prints the job id, so the file goes when we return.
  let anchorsDir: string | null = null;
  const logFd = openSync(join(root, 'worker.log'), 'a');
  try {
    if (input.tool === 'model3d') {
      anchorsDir = await mkdtemp(join(tmpdir(), 'cez-pixel-anchors-'));
      const written = await writeModelAnchors(projectRoot, input.anchors as PixelModelAnchors, String(input.template), anchorsDir);
      arg.anchors = written.path;
      arg.hero = written.heroes;
    }
    for (const key of ['reference', 'source', 'start', 'end', 'sheet', 'sheetJson'] as const) {
      if (typeof arg[key] === 'string') arg[key] = await jobFile(arg[key] as string);
    }
    if (typeof arg.palette === 'string' && isPixelPaletteUpload(arg.palette)) arg.palette = await safeUpload(arg.palette.slice('upload:'.length));
    if (typeof arg.mask === 'string') arg.mask = await safeUpload(arg.mask);
    if (typeof arg.concept === 'string') arg.concept = await safeUpload(arg.concept);
    if (Array.isArray(arg.styles)) arg.styles = await Promise.all(arg.styles.map((name) => safeUpload(String(name))));
    const { mark, env } = treeSpawnEnv();
    const child = spawn(install.python, ['-I', '-c', WORKER, install.pkg, 'create', root, JSON.stringify(arg)], {
      cwd: projectRoot,
      env,
      stdio: ['ignore', 'pipe', logFd],
      // own process group, so a timeout can stop the whole tree (PixelForge -> node renderer -> Chromium; Codex review B1)
      detached: true,
    });
    const exited = new Promise<void>((done) => {
      child.on('exit', () => done());
      child.on('error', () => done());
    });
    const first = await new Promise<string>((resolveLine, reject) => {
      let buf = '';
      let stopping = false;
      // model3d fits and renders every frame before the job exists (no image_gen yet). On timeout the
      // worker is stopped so no job appears after the 409 (review N2); a half-created one may remain.
      const timer = setTimeout(() => {
        stopping = true;
        void stopProcessTree(child, mark).then((stopped) => reject(Object.assign(new PixelStudioRefusal(
          stopped
            ? 'PixelForge did not create the job in time; the worker was stopped. Refresh the Library: a partly created job may be listed as failed'
            : 'PixelForge did not create the job in time; stopping the worker did not finish - check running processes. Refresh the Library',
          409,
        ), { stopped, stop: () => stopProcessTree(child, mark) })));
      }, timeoutMs ?? (input.tool === 'model3d' ? MODEL3D_CREATE_MS : 30_000));
      child.stdout?.on('data', (chunk: Buffer) => {
        // after the timeout fired the run is being stopped: a late job id must not turn the 409 into a success (review B2)
        if (stopping) return;
        buf += chunk.toString('utf8');
        const nl = buf.indexOf('\n');
        if (nl !== -1) {
          clearTimeout(timer);
          resolveLine(buf.slice(0, nl));
        }
      });
      child.on('exit', (code) => {
        clearTimeout(timer);
        if (!stopping && !buf.includes('\n')) reject(new PixelStudioRefusal(`PixelForge exited with ${code}; see assets/jobs/worker.log`, 409));
      });
    });
    child.unref();
    const started = z.object({ jobId: z.string(), status: pixelJobStatusSchema }).parse(JSON.parse(first));
    return { ...started, exited, stop: () => stopProcessTree(child, mark) };
  } finally {
    closeSync(logFd);
    if (anchorsDir) await rm(anchorsDir, { recursive: true, force: true });
  }
}

/** How long a model3d `create` may take (fit + style-rig render of all headings) before the job id is printed. */
export const MODEL3D_CREATE_MS = 300_000;


/** Re-run post-processing (done/generated jobs) or collect a GPU job; waits for completion. */
export async function runWorker(install: PixelForgeInstall, projectRoot: string, mode: 'process' | 'collect', jobId: string): Promise<PixelJob> {
  const dir = jobDirFor(projectRoot, jobId);
  if ((await readJob(dir)).tool === 'forma') throw new PixelStudioRefusal('Forma models cannot use PixelForge processing', 400);
  try {
    await execTree(install.python, ['-I', '-c', WORKER, install.pkg, mode, jobsDir(projectRoot), JSON.stringify({ jobId, queue: join(projectRoot, 'gpu-queue') })], {
      cwd: projectRoot,
      timeout: 300_000,
      maxBuffer: 1 << 20,
    });
  } catch (err) {
    const stderr = (err as { stderr?: string }).stderr ?? '';
    throw new PixelStudioRefusal(`PixelForge ${mode} failed: ${stderr.trim().split('\n').slice(-1)[0] ?? 'error'}`, 409);
  }
  return readJob(dir);
}

/** Export a completed job to its fixed, job-local output directory. */
export async function exportPixelJob(install: PixelForgeInstall, projectRoot: string, jobId: string, format: 'web' | 'tiled' | 'godot' | 'unity'): Promise<{ paths: Record<string, string> }> {
  const dir = await realpath(jobDirFor(projectRoot, jobId));
  const root = await realpath(jobsDir(projectRoot));
  if (!dir.startsWith(root + sep)) throw new PixelStudioRefusal('job outside the library', 400);
  const job = await readJob(dir);
  if (job.tool === 'forma') throw new PixelStudioRefusal('Download the Forma GLB model directly', 400);
  if (job.status !== 'done') throw new PixelStudioRefusal('only finished jobs can be exported', 409);
  if ('passed' in job.qa && job.qa.passed !== true) {
    throw new PixelStudioRefusal('export requires passed QA; completion is not acceptance', 409);
  }
  for (const path of [job.outputs.sheet, job.outputs.json]) {
    if (path) await resolveJobFile(projectRoot, jobId, path);
  }
  if (format === 'tiled' && !['tileset', 'platformer', 'tileset47'].includes(job.tool)) throw new PixelStudioRefusal('Tiled export requires a tileset', 400);
  const base = join(dir, 'export');
  await mkdir(base, { recursive: true });
  if ((await realpath(base)) !== base) throw new PixelStudioRefusal('invalid export directory', 400);
  const out = join(base, format);
  await mkdir(out, { recursive: true });
  if ((await realpath(out)) !== out) throw new PixelStudioRefusal('invalid export directory', 400);
  const rejectSymlinks = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) throw new PixelStudioRefusal('symlink in export directory', 400);
      if (entry.isDirectory()) await rejectSymlinks(join(dir, entry.name));
    }
  };
  await rejectSymlinks(out);
  try {
    const code = 'import sys, runpy; sys.path.insert(0, sys.argv.pop(1)); sys.argv[0] = "pixelforge"; runpy.run_module("pixelforge", run_name="__main__")';
    const result = await execTree(install.python, ['-I', '-c', code, install.pkg, '--json', 'export', format, dir, out], { cwd: projectRoot, timeout: 300_000, maxBuffer: 1 << 20 });
    const paths = z.record(z.string(), z.string()).parse(JSON.parse(result.stdout));
    for (const path of Object.values(paths)) {
      const actual = await realpath(path);
      if (!actual.startsWith(out + sep)) throw new PixelStudioRefusal('export path outside the job', 409);
    }
    return { paths: Object.fromEntries(Object.entries(paths).map(([key, path]) => [key, relative(dir, path)])) };
  } catch (err) {
    if (err instanceof PixelStudioRefusal) throw err;
    const stderr = (err as { stderr?: string }).stderr ?? '';
    throw new PixelStudioRefusal(`PixelForge export failed: ${stderr.trim().split('\n').slice(-1)[0] || 'error'}`, 409);
  }
}

// ---- style profiles (PixelForge `jobcli styles list`) -------------------------------------------

/** A listing for the browser plus the absolute reference paths only the server sees. */
export interface PixelStyleListing extends PixelStyleList {
  /** `<styleId>/<reference name>` → absolute PNG path as PixelForge reported it. */
  referencePaths: Map<string, string>;
}

const STYLE_CACHE_MS = 15_000;
const styleCache = new Map<string, { at: number; listing: Promise<PixelStyleListing> }>();

/** Forget cached listings (tests; a new PixelForge home). */
export function clearPixelStyleCache(): void {
  styleCache.clear();
}

const rawStyleListSchema = z.object({
  styles: z.array(z.unknown()),
  errors: z.array(z.object({ id: z.string().optional(), error: z.string() }).passthrough()).default([]),
});

/** Parse `styles list` output: invalid entries become errors, reference paths are kept server-side. */
export function parsePixelStyleList(raw: unknown): PixelStyleListing {
  const listing: PixelStyleListing = { styles: [], errors: [], referencePaths: new Map() };
  const parsed = rawStyleListSchema.safeParse(raw);
  if (!parsed.success) {
    listing.errors.push({ error: 'PixelForge styles list answered an unexpected shape' });
    return listing;
  }
  for (const e of parsed.data.errors) listing.errors.push({ ...(e.id ? { id: e.id } : {}), error: e.error });
  for (const entry of parsed.data.styles) {
    const style = pixelStyleSchema.safeParse(entry);
    const id = (entry as { id?: unknown } | null)?.id;
    if (!style.success) {
      listing.errors.push({ ...(typeof id === 'string' ? { id } : {}), error: 'style entry is not valid' });
      continue;
    }
    listing.styles.push(style.data);
    for (const ref of (entry as { references?: unknown }).references as Array<{ name?: unknown; path?: unknown }>) {
      if (typeof ref?.name === 'string' && typeof ref.path === 'string' && isAbsolute(ref.path)) {
        listing.referencePaths.set(`${style.data.id}/${ref.name}`, ref.path);
      }
    }
  }
  return listing;
}

/**
 * The style profiles of the PixelForge install (`jobcli --json styles list`), cached briefly. Never
 * throws: a missing install, an old PixelForge without `styles` or bad output gives an empty list
 * with the reason in `errors`.
 */
export function listPixelStyles(install: PixelForgeInstall | null, projectRoot: string, problem?: string): Promise<PixelStyleListing> {
  if (!install) return Promise.resolve({ styles: [], errors: [{ error: problem ?? 'PixelForge is not configured' }], referencePaths: new Map() });
  const key = `${install.python}\0${install.pkg}`;
  const hit = styleCache.get(key);
  if (hit && Date.now() - hit.at < STYLE_CACHE_MS) return hit.listing;
  const listing = (async (): Promise<PixelStyleListing> => {
    try {
      const code = 'import sys, runpy; sys.path.insert(0, sys.argv.pop(1)); sys.argv[0] = "pixelforge.jobcli"; runpy.run_module("pixelforge.jobcli", run_name="__main__")';
      const result = await execTree(install.python, ['-I', '-c', code, install.pkg, '--json', 'styles', 'list'], { cwd: projectRoot, timeout: 30_000, maxBuffer: 4 << 20 });
      return parsePixelStyleList(JSON.parse(result.stdout));
    } catch (err) {
      const stderr = String((err as { stderr?: string }).stderr ?? '').trim().split('\n').slice(-1)[0];
      // a failure is cached like a listing: no new Python per refresh while PixelForge is broken (review N3)
      return { styles: [], errors: [{ error: `PixelForge styles list failed: ${stderr || (err as Error).message}` }], referencePaths: new Map() };
    }
  })();
  styleCache.set(key, { at: Date.now(), listing });
  return listing;
}

const STYLE_REF_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,120}$/;

/** A style reference PNG: only a (style, name) pair of the current listing, inside `<pkg>/styles/`. */
export async function resolveStyleReference(install: PixelForgeInstall, listing: PixelStyleListing, styleId: string, name: string): Promise<string> {
  if (!STYLE_REF_NAME_RE.test(name)) throw new PixelStudioRefusal('invalid reference name', 400);
  const listed = listing.referencePaths.get(`${styleId}/${name}`);
  if (!listed) throw new PixelStudioRefusal(`unknown style reference ${styleId}/${name}`, 404);
  let root: string;
  let path: string;
  try {
    root = await realpath(join(install.pkg, 'styles'));
    path = await realpath(listed);
  } catch {
    throw new PixelStudioRefusal('style reference not found', 404);
  }
  if (!path.startsWith(root + sep)) throw new PixelStudioRefusal('style reference outside the styles directory', 400);
  if (!path.toLowerCase().endsWith('.png')) throw new PixelStudioRefusal('file type not served', 400);
  return path;
}

/** A listed style for a job request, or a refusal naming the available ones. */
export function assertKnownStyle(listing: PixelStyleListing, styleId: string): PixelStyle {
  const style = listing.styles.find((s) => s.id === styleId);
  if (style) return style;
  const available = listing.styles.map((s) => s.id).join(', ') || 'none';
  throw new PixelStudioRefusal(`unknown PixelForge style ${styleId} (available: ${available})`, 400);
}

/**
 * With a style, a value the request did not carry (a schema default such as `colors: 16` or
 * `quality: hd`) must not override what the style sets: drop defaulted keys the style's defaults
 * name (style-wide or for this tool / image kind). Sent keys and keys the style does not set stay.
 */
export function styleExplicitInput<T extends { tool: string }>(input: T, raw: unknown, style: PixelStyle): T {
  const sent = new Set(raw && typeof raw === 'object' ? Object.keys(raw) : []);
  const kind = (input as { kind?: unknown }).kind;
  const key = input.tool === 'image' && typeof kind === 'string' && kind !== 'scene' ? `image:${kind}` : input.tool;
  const styled = new Set([...Object.keys(style.defaults), ...Object.keys(style.tools[key]?.defaults ?? {})]);
  const names = (k: string) => [k, k.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`), k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`), ...(k === 'tileSize' ? ['tile'] : [])];
  return Object.fromEntries(Object.entries(input).filter(([k]) => k === 'tool' || sent.has(k) || !names(k).some((n) => styled.has(n)))) as T;
}

// ---- model3d (D-206): templates and the fit preview -------------------------------------------

export const JOBCLI = 'import sys, runpy; sys.path.insert(0, sys.argv.pop(1)); sys.argv[0] = "pixelforge.jobcli"; runpy.run_module("pixelforge.jobcli", run_name="__main__")';
const TEMPLATE_CACHE_MS = 15_000;
const templateCache = new Map<string, { at: number; listing: Promise<PixelModelTemplateList> }>();

/** Forget cached template listings (tests; a new PixelForge home). */
export function clearPixelModelTemplateCache(): void {
  templateCache.clear();
}

/**
 * Parse `model3d templates` output: `{templates: [...]}` or a bare list; `anchor_names` is read as
 * `anchors`, `poses` as a list or `{name: frames}`; entries without an id or anchors become errors.
 */
export function parsePixelModelTemplates(raw: unknown): PixelModelTemplateList {
  const out: PixelModelTemplateList = { templates: [], errors: [] };
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' && Array.isArray((raw as { templates?: unknown }).templates) ? (raw as { templates: unknown[] }).templates : null;
  if (!list) {
    out.errors.push({ error: 'PixelForge model3d templates answered an unexpected shape' });
    return out;
  }
  for (const entry of list) {
    const e = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
    const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : undefined);
    const poseFrames = e.poses && typeof e.poses === 'object' && !Array.isArray(e.poses)
      ? Object.fromEntries(Object.entries(e.poses as Record<string, unknown>).filter((kv): kv is [string, number] => typeof kv[1] === 'number'))
      : undefined;
    const parsed = pixelModelTemplateSchema.safeParse({
      id: e.id,
      kind: typeof e.kind === 'string' ? e.kind : 'unknown',
      ...(typeof e.name === 'string' ? { name: e.name } : {}),
      anchors: strings(e.anchors) ?? strings(e.anchor_names),
      // PixelForge lists poses as {name: frames}; a plain list is read too
      poses: strings(e.poses) ?? (poseFrames ? Object.keys(poseFrames) : []),
      ...(poseFrames ? { poseFrames } : {}),
    });
    if (parsed.success) out.templates.push(parsed.data);
    else out.errors.push({ ...(typeof e.id === 'string' ? { id: e.id } : {}), error: 'template entry is not valid' });
  }
  return out;
}

/** `jobcli --json model3d templates`, cached briefly; never throws (errors explain an empty list). */
export function listPixelModelTemplates(install: PixelForgeInstall | null, projectRoot: string, problem?: string): Promise<PixelModelTemplateList> {
  if (!install) return Promise.resolve({ templates: [], errors: [{ error: problem ?? 'PixelForge is not configured' }] });
  const key = `${install.python}\0${install.pkg}`;
  const hit = templateCache.get(key);
  if (hit && Date.now() - hit.at < TEMPLATE_CACHE_MS) return hit.listing;
  const listing = (async (): Promise<PixelModelTemplateList> => {
    try {
      const result = await execTree(install.python, ['-I', '-c', JOBCLI, install.pkg, '--json', 'model3d', 'templates'], { cwd: projectRoot, timeout: 30_000, maxBuffer: 4 << 20 });
      return parsePixelModelTemplates(JSON.parse(result.stdout));
    } catch (err) {
      const stderr = String((err as { stderr?: string }).stderr ?? '').trim().split('\n').slice(-1)[0];
      return { templates: [], errors: [{ error: `PixelForge model3d templates failed: ${stderr || (err as Error).message}` }] };
    }
  })();
  templateCache.set(key, { at: Date.now(), listing });
  return listing;
}

/**
 * A model3d request against the template listing: known template, anchor names of that template, poses
 * it has. Refuses (400) with what is available, so an old PixelForge never sees an unknown template.
 */
export function assertModelRequest(listing: PixelModelTemplateList, input: { template: string; anchors: PixelModelAnchors; poses?: readonly string[] }): PixelModelTemplate {
  const template = listing.templates.find((t) => t.id === input.template);
  if (!template) {
    const why = listing.templates.length === 0 && listing.errors[0] ? ` (${listing.errors[0].error})` : '';
    throw new PixelStudioRefusal(`unknown model3d template ${input.template} (available: ${listing.templates.map((t) => t.id).join(', ') || 'none'})${why}`, 400);
  }
  for (const hero of input.anchors.heroes) {
    const unknown = Object.keys(hero.anchors).filter((name) => !template.anchors.includes(name));
    if (unknown.length) throw new PixelStudioRefusal(`anchors not in template ${template.id}: ${unknown.join(', ')}`, 400);
  }
  const poses = (input.poses ?? []).filter((p) => !template.poses.includes(p));
  if (poses.length) throw new PixelStudioRefusal(`template ${template.id} has no poses ${poses.join(', ')}`, 400);
  return template;
}

const FIT_FILE_MAX = 32 * 1024 * 1024;

/**
 * Fit the template to the heroes without a job (`jobcli --json model3d fit … --out <tmp>`) and return
 * `fit.json` + `mesh.json` for the browser's 3D preview. The temporary directory is always removed.
 */
export async function fitPixelModel(install: PixelForgeInstall, projectRoot: string, input: PixelModelFitInput): Promise<PixelModelFitResult> {
  // one fit at a time per project (review N4); each may run for up to 120 s
  const key = resolve(projectRoot);
  if (fitsRunning.has(key)) throw new PixelStudioRefusal('a model3d fit is already running for this project; try again when it finishes', 409);
  fitsRunning.add(key);
  try {
    return await fitOnce(install, projectRoot, input);
  } finally {
    fitsRunning.delete(key);
  }
}

const fitsRunning = new Set<string>();

async function fitOnce(install: PixelForgeInstall, projectRoot: string, input: PixelModelFitInput): Promise<PixelModelFitResult> {
  const dir = await mkdtemp(join(tmpdir(), 'cez-pixel-fit-'));
  try {
    const { path, heroes } = await writeModelAnchors(projectRoot, input.anchors, input.template, dir);
    const out = join(dir, 'out');
    const args = ['--json', 'model3d', 'fit', '--template', input.template, '--anchors', path, ...heroes.flatMap((h) => ['--hero', h]), ...(input.style ? ['--style', input.style] : []), '--out', out];
    try {
      const result = await execTree(install.python, ['-I', '-c', JOBCLI, install.pkg, ...args], { cwd: projectRoot, timeout: 120_000, maxBuffer: 4 << 20 });
      if (result.stdout.trim()) JSON.parse(result.stdout);
    } catch (err) {
      const stderr = String((err as { stderr?: string }).stderr ?? '').trim().split('\n').slice(-1)[0];
      throw new PixelStudioRefusal(`PixelForge model3d fit failed: ${stderr || (err as Error).message}`, 409);
    }
    const read = async (name: string) => {
      const file = join(out, name);
      try {
        if ((await stat(file)).size > FIT_FILE_MAX) throw new PixelStudioRefusal(`${name} is too large`, 409);
        return JSON.parse(await readFile(file, 'utf8')) as unknown;
      } catch (err) {
        if (err instanceof PixelStudioRefusal) throw err;
        throw new PixelStudioRefusal(`PixelForge model3d fit wrote no valid ${name}`, 409);
      }
    };
    const fit = z.record(z.string(), z.unknown()).safeParse(await read('fit.json'));
    const mesh = pixelMeshSchema.safeParse(await read('mesh.json'));
    if (!fit.success) throw new PixelStudioRefusal('fit.json is not an object', 409);
    if (!mesh.success) throw new PixelStudioRefusal('mesh.json is not pixelforge.mesh/1', 409);
    return { fit: fit.data, mesh: mesh.data };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ---- GPU queue ----------------------------------------------------------------------------------

export async function readGpuQueue(projectRoot: string): Promise<PixelGpuQueue> {
  const root = join(projectRoot, 'gpu-queue');
  const entries: PixelGpuQueue['entries'] = [];
  let names: string[] = [];
  try {
    names = (await readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return { entries };
  }
  for (const name of names.sort().reverse()) {
    if (!JOB_ID_RE.test(name)) continue;
    try {
      const job = await readJob(join(root, name));
      entries.push({ id: job.id, tool: job.tool, status: job.status, error: job.error });
    } catch {
      // not a job directory
    }
  }
  return { entries };
}

/**
 * Exchange `gpu-queue/` with the remote: pull --rebase, then commit and push only that
 * directory. A user-initiated button: it never touches other paths and refuses when the pull
 * does not apply cleanly.
 */
export async function syncGpuQueue(projectRoot: string, git: (args: string[]) => Promise<string> = defaultGit(projectRoot)): Promise<{ ok: boolean; log: string }> {
  const log: string[] = [];
  const step = async (args: string[]) => {
    log.push(`$ git ${args.join(' ')}`);
    const out = await git(args);
    if (out.trim()) log.push(out.trim());
  };
  try {
    await step(['pull', '--rebase', '--autostash']);
    await step(['add', '--', 'gpu-queue']);
    const staged = await git(['diff', '--cached', '--name-only', '--', 'gpu-queue']);
    if (staged.trim()) {
      await step(['commit', '-m', 'gpu-queue: sync PixelForge jobs', '--', 'gpu-queue']);
      await step(['push']);
    } else {
      log.push('nothing to push');
    }
    return { ok: true, log: log.join('\n') };
  } catch (err) {
    log.push(String((err as { stderr?: string }).stderr ?? (err as Error).message).trim());
    return { ok: false, log: log.join('\n') };
  }
}

function defaultGit(cwd: string) {
  return async (args: string[]) => (await execFileP('git', args, { cwd, timeout: 120_000, maxBuffer: 1 << 20 })).stdout;
}
