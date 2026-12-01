import { lstat, mkdir, mkdtemp, open, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { constants, existsSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { z } from 'zod';
import type {
  PixelBuilding,
  PixelBuildingExportInput,
  PixelBuildingFacesInput,
  PixelBuildingGuideInput,
  PixelBuildingList,
  PixelBuildingPaint,
  PixelBuildingPaintInput,
  PixelBuildingSpecList,
  PixelBuildingStep,
  PixelBuildingStepResult,
  PixelStyle,
} from '@open-mercato/cezar-contract';
import {
  createPixelJobInputSchema,
  pixelBuildingExportInputSchema,
  pixelBuildingGuideInputSchema,
  pixelBuildingNameSchema,
  pixelBuildingPaintSchema,
  pixelBuildingSpecSchema,
  pixelBuildingStepResultSchema,
} from '@open-mercato/cezar-contract';
import {
  JOBCLI,
  PixelStudioRefusal,
  execTree,
  fileRefPath,
  jobsDir,
  readJob,
  resolveJobFile,
  safeUploadPath,
  startJobTracked,
  styleExplicitInput,
  uploadsDir,
  type PixelForgeInstall,
  type TrackedJob,
} from './pixel-studio.ts';

/**
 * Pixel Studio "Budynek 3D -> sciany" (PS-13, owner decision D-250; docs/skorowidny-cezar/pixel-studio.md): the
 * technology-C building pipeline of PixelForge from the cockpit. One work directory per building,
 * `assets/buildings/<name>/`: `guide/` (PS-10 `building-guide`), `faces/` (PS-12 `building-faces`), `export/`
 * (`building-export`, brinkrunners.building3d/0.1), `paint/` + `painted/` (Codex `edit` jobs per face tile and
 * their composition), `building.json` (what ran, with which input, and the paint jobs). Every PixelForge call
 * goes through `execTree` (process-tree stop on timeout); one run per project at a time.
 *
 * Author: Skorowid
 */

export const BUILDING_GUIDE_MS = 120_000;
export const BUILDING_FACES_MS = 120_000;
export const BUILDING_EXPORT_MS = 300_000;
/** PixelForge's edit tool works on images up to 256 px: larger faces are split into tiles. */
export const PAINT_TILE_MAX = 256;
export const DEFAULT_BUILDING_STYLE = 'brinkrunners-city-v0';

export function buildingsDir(projectRoot: string): string {
  return join(projectRoot, 'assets', 'buildings');
}

export function buildingDir(projectRoot: string, name: string): string {
  if (!pixelBuildingNameSchema.safeParse(name).success) throw new PixelStudioRefusal('invalid building name', 400);
  return join(buildingsDir(projectRoot), name);
}

// ---- bundled massing specs ----------------------------------------------------------------------

export function buildingSpecsDir(install: PixelForgeInstall): string {
  return join(install.pkg, 'pixelforge', 'building', 'specs');
}

/** The bundled specs (`pixelforge/building/specs/*.json`), read directly; never throws. */
export async function listBuildingSpecs(install: PixelForgeInstall | null, problem?: string): Promise<PixelBuildingSpecList> {
  const out: PixelBuildingSpecList = { specs: [], errors: [] };
  if (!install) {
    out.errors.push({ error: problem ?? 'PixelForge is not configured' });
    return out;
  }
  let names: string[];
  try {
    names = (await readdir(buildingSpecsDir(install))).filter((n) => /^[a-z0-9][a-z0-9-]{0,63}\.json$/.test(n)).sort();
  } catch {
    out.errors.push({ error: 'this PixelForge has no building specs (PS-10 building-guide is missing)' });
    return out;
  }
  for (const file of names) {
    const name = file.slice(0, -'.json'.length);
    try {
      const raw = JSON.parse(await readFile(join(buildingSpecsDir(install), file), 'utf8')) as Record<string, unknown>;
      const tiers = Array.isArray(raw.tiers) ? raw.tiers : [];
      const spec = pixelBuildingSpecSchema.safeParse({
        name,
        id: typeof raw.id === 'string' ? raw.id : name,
        ...(typeof raw.mode === 'string' ? { mode: raw.mode } : {}),
        width_px: raw.width_px,
        ...(typeof raw.depth_px === 'number' ? { depth_px: raw.depth_px } : {}),
        ...(typeof raw.storey_px === 'number' ? { storey_px: raw.storey_px } : {}),
        tiers: tiers.map((t: { part?: unknown; height_px?: unknown; storeys?: unknown }) => ({
          ...(typeof t?.part === 'string' ? { part: t.part } : {}),
          ...(t?.height_px !== undefined ? { height_px: t.height_px } : {}),
          ...(t?.storeys !== undefined ? { storeys: t.storeys } : {}),
        })),
        parts: raw.parts && typeof raw.parts === 'object' ? Object.fromEntries(Object.entries(raw.parts).filter((kv): kv is [string, string] => typeof kv[1] === 'string')) : {},
        ...(typeof raw._doc === 'string' ? { doc: raw._doc } : {}),
      });
      if (spec.success) out.specs.push(spec.data);
      else out.errors.push({ name, error: 'spec is not valid' });
    } catch {
      out.errors.push({ name, error: 'spec is not valid JSON' });
    }
  }
  return out;
}

/** A spec argument for jobcli: a listed bundled name (PixelForge resolves it) or an uploaded JSON as a path. */
export async function buildingSpecArg(install: PixelForgeInstall, projectRoot: string, ref: string): Promise<string> {
  if (ref.startsWith('upload:')) {
    const path = await safeUploadPath(projectRoot, ref.slice('upload:'.length));
    if (!path.toLowerCase().endsWith('.json')) throw new PixelStudioRefusal('an uploaded spec must be JSON', 400);
    return path;
  }
  const listing = await listBuildingSpecs(install);
  if (!listing.specs.some((s) => s.name === ref)) {
    const why = listing.specs.length === 0 && listing.errors[0] ? ` (${listing.errors[0].error})` : '';
    throw new PixelStudioRefusal(`unknown building spec ${ref} (available: ${listing.specs.map((s) => s.name).join(', ') || 'none'})${why}`, 400);
  }
  return ref;
}

async function imageArg(projectRoot: string, ref: string): Promise<string> {
  const path = await fileRefPath(projectRoot, ref);
  if (!/\.(png|jpe?g|webp)$/i.test(path)) throw new PixelStudioRefusal('a facade or reference must be a PNG, JPEG or WebP image', 400);
  // jobcli takes comma-separated lists (--facade, --compare)
  if (path.includes(',')) throw new PixelStudioRefusal('image paths with a comma are not supported', 400);
  return path;
}

// ---- building.json ------------------------------------------------------------------------------

const metaSchema = z.object({
  schema: z.literal('cezar.pixel-building/1'),
  name: z.string(),
  spec: z.string().optional(),
  updated: z.string(),
  steps: z.object({ guide: pixelBuildingStepResultSchema.optional(), faces: pixelBuildingStepResultSchema.optional(), export: pixelBuildingStepResultSchema.optional() }).default({}),
  paint: z.object({ faces: pixelBuildingPaintSchema.optional(), reference: pixelBuildingPaintSchema.optional() }).default({}),
});
type Meta = z.infer<typeof metaSchema>;

async function readMeta(dir: string, name: string): Promise<Meta> {
  try {
    return metaSchema.parse(JSON.parse(await readFile(join(dir, 'building.json'), 'utf8')));
  } catch {
    return { schema: 'cezar.pixel-building/1', name, updated: new Date().toISOString(), steps: {}, paint: {} };
  }
}

async function writeMeta(dir: string, meta: Meta): Promise<void> {
  meta.updated = new Date().toISOString();
  const tmp = join(dir, `.building.json.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`);
  await guardMutation(dir, tmp);
  await writeFile(tmp, `${JSON.stringify(meta, null, 2)}\n`);
  await guardMutation(dir, join(dir, 'building.json'));
  await rename(tmp, join(dir, 'building.json'));
}

/** Paint tiles with the current status of their jobs (a missing job reads as failed). */
async function withJobStatus(projectRoot: string, paint: PixelBuildingPaint | undefined): Promise<PixelBuildingPaint | undefined> {
  if (!paint) return undefined;
  const queued = paintQueues.has(resolve(projectRoot));
  const tiles = await Promise.all(paint.tiles.map(async (t) => {
    if (t.error) return { ...t, status: 'failed' as const };
    // a tile the queue never started: still waiting, or the queue is gone (cezar restarted)
    if (!t.jobId) return { ...t, status: queued ? ('pending' as const) : ('cancelled' as const) };
    try {
      return { ...t, status: (await readJob(join(jobsDir(projectRoot), t.jobId))).status };
    } catch {
      return { ...t, status: 'failed' as const };
    }
  }));
  return { ...paint, tiles };
}

async function toBuilding(projectRoot: string, meta: Meta): Promise<PixelBuilding> {
  const faces = await withJobStatus(projectRoot, meta.paint.faces);
  const reference = await withJobStatus(projectRoot, meta.paint.reference);
  return {
    name: meta.name,
    ...(meta.spec ? { spec: meta.spec } : {}),
    updated: meta.updated,
    steps: meta.steps,
    paint: { ...(faces ? { faces } : {}), ...(reference ? { reference } : {}) },
  };
}

export async function readBuilding(projectRoot: string, name: string): Promise<PixelBuilding> {
  const dir = buildingDir(projectRoot, name);
  if (!existsSync(join(dir, 'building.json'))) throw new PixelStudioRefusal(`unknown building ${name}`, 404);
  return toBuilding(projectRoot, await readMeta(dir, name));
}

export async function listBuildings(projectRoot: string): Promise<PixelBuildingList> {
  const problems: string[] = [];
  let names: string[] = [];
  try {
    names = (await readdir(buildingsDir(projectRoot), { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') problems.push('cannot read assets/buildings');
  }
  const buildings: PixelBuilding[] = [];
  for (const name of names.sort()) {
    if (!pixelBuildingNameSchema.safeParse(name).success || !existsSync(join(buildingsDir(projectRoot), name, 'building.json'))) continue;
    try {
      buildings.push(await readBuilding(projectRoot, name));
    } catch {
      problems.push(`building ${name}: building.json is not valid`);
    }
  }
  return { buildings, problems };
}

const BUILDING_FILE_TYPES: Record<string, string> = { '.png': 'image/png', '.json': 'application/json' };

/** A building file for the browser: inside the building directory (symlinks resolved), PNG or JSON only. */
export async function resolveBuildingFile(projectRoot: string, name: string, rel: string): Promise<{ path: string; type: string }> {
  const dirPath = buildingDir(projectRoot, name);
  if (!existsSync(dirPath)) throw new PixelStudioRefusal(`unknown building ${name}`, 404);
  const dir = await realpath(dirPath);
  // the building must really be <project>/assets/buildings/<name>: a symlinked root or building is not served (review #1)
  if (dir !== join(await realpath(projectRoot), 'assets', 'buildings', name)) throw new PixelStudioRefusal('building outside the buildings directory', 400);
  if (!rel || rel.includes('\0') || isAbsolute(rel)) throw new PixelStudioRefusal('invalid path', 400);
  let path: string;
  try {
    path = await realpath(resolve(dir, rel));
  } catch {
    throw new PixelStudioRefusal('file not found', 404);
  }
  if (!path.startsWith(dir + sep)) throw new PixelStudioRefusal('path outside the building', 400);
  const type = BUILDING_FILE_TYPES[path.slice(path.lastIndexOf('.')).toLowerCase()];
  if (!type) throw new PixelStudioRefusal('file type not served', 400);
  return { path, type };
}

// ---- one run per project ------------------------------------------------------------------------

/** Project → what holds its building slot (a step, or a paint queue until its last worker exits; review #2). */
const running = new Map<string, string>();
const paintQueues = new Map<string, Promise<void>>();

function acquire(projectRoot: string, what: string): () => void {
  const key = resolve(projectRoot);
  const holder = running.get(key);
  if (holder) throw new PixelStudioRefusal(`a building run is already in progress for this project (${holder}); try again when it finishes`, 409);
  running.set(key, what);
  return () => running.delete(key);
}

/** How long the slot waits between stop attempts on a worker tree that survived a stop (round 2, review #2). */
export const STOP_RETRY_MS = 10_000;

/**
 * A PixelForge worker that timed out and whose process tree a stop did not end: `stopped` settles only once a later
 * stop confirms no process is left. Whoever holds the building slot keeps it until then (round 2, review #2).
 */
export class WorkerStillRunning extends PixelStudioRefusal {
  constructor(message: string, readonly stopped: Promise<void>) {
    super(message, 409);
  }
}

/** Repeats `stop` until it reports no process left (a throwing stop counts as not stopped). */
export async function untilStopped(stop: () => Promise<boolean>, retryMs = STOP_RETRY_MS): Promise<void> {
  for (;;) {
    if (await stop().catch(() => false)) return;
    await new Promise((r) => setTimeout(r, retryMs));
  }
}

/** A failed run's error as the slot sees it: an execTree/startJobTracked failure whose stop left processes alive. */
function survivingWorker(err: unknown, message: string): WorkerStillRunning | null {
  if (err instanceof WorkerStillRunning) return err;
  const e = err as { stopped?: unknown; stop?: unknown } | null;
  if (e?.stopped !== false || typeof e.stop !== 'function') return null;
  return new WorkerStillRunning(`${message}; stopping its worker did not finish, the building slot stays closed until it has stopped`, untilStopped(e.stop as () => Promise<boolean>));
}

/** Release the slot now, or — after a worker that did not stop — only once it has stopped, saying so meanwhile. */
function releaseAfter(projectRoot: string, what: string, release: () => void, err: unknown): void {
  if (!(err instanceof WorkerStillRunning)) return release();
  running.set(resolve(projectRoot), `${what}: a PixelForge worker that did not stop is still being stopped`);
  void err.stopped.then(release);
}

async function exclusive<T>(projectRoot: string, what: string, run: () => Promise<T>): Promise<T> {
  const release = acquire(projectRoot, what);
  let result: T;
  try {
    result = await run();
  } catch (err) {
    releaseAfter(projectRoot, what, release, err);
    throw err;
  }
  release();
  return result;
}

/** Resolves when the project's paint queue (if any) has finished; for tests and shutdown. */
export function paintQueueIdle(projectRoot: string): Promise<void> {
  return paintQueues.get(resolve(projectRoot)) ?? Promise.resolve();
}

/** Refuse a symlink at any of `paths` (lstat; absent is fine), so a write never follows one (review #1). */
async function assertNoSymlink(projectRoot: string, ...paths: string[]): Promise<void> {
  for (const path of paths) {
    try {
      if ((await lstat(path)).isSymbolicLink()) throw new PixelStudioRefusal(`symlink in a building path: ${path.slice(resolve(projectRoot).length + 1)}`, 400);
    } catch (err) {
      if (err instanceof PixelStudioRefusal) throw err;
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }
}

/** Test seams: run at the exact points of the check-then-use windows of `copyRegularFile` (round 3, R2-1). */
export const buildingFsHooks: { afterSourceCheck?: (from: string) => Promise<void> | void; beforeDestCheck?: (to: string) => Promise<void> | void; afterWrite?: (to: string) => Promise<void> | void; afterDestRemoval?: (to: string) => Promise<void> | void } = {};

/** Refuse when the real path of `path`'s parent directory is not inside `confine` (a real directory path). */
export async function assertParentConfined(confine: string, path: string): Promise<void> {
  const parent = await realpath(dirname(path));
  if (parent !== confine && !parent.startsWith(confine + sep)) throw new PixelStudioRefusal('a building path leaves the building directory', 400);
}

/** Run the test seam, then the parent confinement check: call this immediately before every path-based mutation (create, write, rename, remove). */
async function guardMutation(confine: string, path: string): Promise<void> {
  await buildingFsHooks.beforeDestCheck?.(path);
  await assertParentConfined(confine, path);
}

/**
 * Copy a regular file to `to` without following a symlink at the source (O_NOFOLLOW, fstat on the handle, data read from
 * the handle) or at the destination (parent's realpath checked inside `confine` right before the write, file created
 * with O_CREAT|O_EXCL|O_NOFOLLOW and written through the handle, parent re-checked after). Node has no openat, so a
 * window remains between the parent's realpath check and the open of `to` (round 3, R2-1; docs/skorowidny-cezar/pixel-studio.md).
 */
async function copyRegularFile(projectRoot: string, confine: string, from: string, to: string): Promise<void> {
  const rel = (path: string) => path.slice(resolve(projectRoot).length + 1);
  if (!(await lstat(from)).isFile()) throw new PixelStudioRefusal(`not a regular file in a building path: ${rel(from)}`, 400);
  await buildingFsHooks.afterSourceCheck?.(from);
  let src;
  try {
    src = await open(from, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ELOOP') throw new PixelStudioRefusal(`symlink in a building path: ${rel(from)}`, 400);
    throw err;
  }
  try {
    if (!(await src.stat()).isFile()) throw new PixelStudioRefusal(`not a regular file in a building path: ${rel(from)}`, 400);
    const data = await src.readFile();
    await guardMutation(confine, to);
    await rm(to, { force: true });
    await buildingFsHooks.afterDestRemoval?.(to);
    await guardMutation(confine, to);
    let dst;
    try {
      dst = await open(to, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644);
    } catch (err) {
      if (['ELOOP', 'EEXIST'].includes((err as NodeJS.ErrnoException).code ?? '')) throw new PixelStudioRefusal(`symlink in a building path: ${rel(to)}`, 400);
      throw err;
    }
    let written;
    try {
      await dst.writeFile(data);
      written = await dst.stat();
    } finally {
      await dst.close();
    }
    await buildingFsHooks.afterWrite?.(to);
    try {
      await assertParentConfined(confine, to);
    } catch (err) {
      // the parent was swapped during the write: remove the file only if `to` still is the inode written, inside the building
      const now = await lstat(to).catch(() => null);
      const inside = await assertParentConfined(confine, to).then(() => true, () => false);
      if (inside && now && now.ino === written.ino && now.dev === written.dev) await rm(to, { force: true });
      throw err;
    }
  } finally {
    await src.close();
  }
}

/**
 * Copy a directory tree into a fresh `to` with real directories and regular files only: a symlink (or any other
 * special file) anywhere inside `from` is refused before anything is written, so no copy keeps a link a later write
 * could follow out of the project (round 2, review #1).
 */
async function copyRegularTree(projectRoot: string, confine: string, from: string, to: string): Promise<void> {
  const rel = (path: string) => path.slice(resolve(projectRoot).length + 1);
  const dirs: string[] = [];
  const files: string[] = [];
  const walk = async (sub: string) => {
    for (const entry of await readdir(join(from, sub), { withFileTypes: true })) {
      const path = sub ? join(sub, entry.name) : entry.name;
      if (entry.isDirectory()) { dirs.push(path); await walk(path); } else if (entry.isFile()) files.push(path);
      else throw new PixelStudioRefusal(`${entry.isSymbolicLink() ? 'symlink' : 'special file'} in a building path: ${rel(join(from, path))}`, 400);
    }
  };
  await assertNoSymlink(projectRoot, from);
  await walk('');
  await guardMutation(confine, to);
  await mkdir(to);
  for (const d of dirs) {
    await guardMutation(confine, join(to, d));
    await mkdir(join(to, d));
  }
  for (const f of files) await copyRegularFile(projectRoot, confine, join(from, f), join(to, f));
}

/**
 * The building directory for writing: `assets`, `assets/buildings` and `<name>` are real directories (no symlink) and
 * resolve to `<real project>/assets/buildings/<name>`; returns that real path (review #1).
 */
export async function writableBuildingDir(projectRoot: string, name: string): Promise<string> {
  buildingDir(projectRoot, name);
  const levels = [join(projectRoot, 'assets'), buildingsDir(projectRoot), join(buildingsDir(projectRoot), name)];
  for (const level of levels) {
    await assertNoSymlink(projectRoot, level);
    await mkdir(level).catch((err: NodeJS.ErrnoException) => { if (err.code !== 'EEXIST') throw err; });
  }
  const real = await realpath(levels[2]!);
  if (real !== join(await realpath(projectRoot), 'assets', 'buildings', name)) throw new PixelStudioRefusal('building directory outside the project', 400);
  return real;
}

/** The upload directory for tile writes, under the same rules (the tiles are written by Python). */
async function writableUploadsDir(projectRoot: string): Promise<string> {
  for (const level of [join(projectRoot, 'assets'), uploadsDir(projectRoot)]) {
    await assertNoSymlink(projectRoot, level);
    await mkdir(level).catch((err: NodeJS.ErrnoException) => { if (err.code !== 'EEXIST') throw err; });
  }
  const real = await realpath(uploadsDir(projectRoot));
  if (real !== join(await realpath(projectRoot), 'assets', 'pixel-uploads')) throw new PixelStudioRefusal('upload directory outside the project', 400);
  return real;
}

// ---- steps --------------------------------------------------------------------------------------

/** Absolute paths under `from` in a PixelForge answer, rewritten as step-relative ones. */
export function relativize(value: unknown, from: string): unknown {
  if (typeof value === 'string') {
    if (value === from) return '.';
    return value.startsWith(from + sep) ? value.slice(from.length + 1) : value;
  }
  if (Array.isArray(value)) return value.map((v) => relativize(v, from));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, relativize(v, from)]));
  return value;
}

async function listFiles(dir: string, limit = 500): Promise<string[]> {
  const out: string[] = [];
  const walk = async (sub: string) => {
    for (const entry of await readdir(join(dir, sub), { withFileTypes: true })) {
      if (out.length >= limit) return;
      const rel = sub ? `${sub}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(rel);
      else if (entry.isFile()) out.push(rel);
    }
  };
  await walk('');
  return out.sort();
}

/** The contract JSON names its sources: project-relative paths, never this machine's absolute ones. */
async function relativeSources(file: string, projectRoot: string, confine: string): Promise<void> {
  let doc: { sources?: Array<{ path?: unknown }> };
  try {
    doc = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return;
  }
  if (!Array.isArray(doc.sources)) return;
  const root = resolve(projectRoot);
  for (const s of doc.sources) {
    if (typeof s?.path === 'string' && s.path.startsWith(root + sep)) s.path = s.path.slice(root.length + 1);
  }
  await guardMutation(confine, file);
  await writeFile(file, `${JSON.stringify(doc, null, 1)}\n`);
}

const COMMANDS: Record<PixelBuildingStep, string> = { guide: 'building-guide', faces: 'building-faces', export: 'building-export' };

function stepOk(step: PixelBuildingStep, result: Record<string, unknown>): boolean {
  if (step === 'guide') return (result.qa as { pass?: unknown } | undefined)?.pass === true;
  if (step === 'faces') return (result.roof_visible as { pass?: unknown } | undefined)?.pass !== false && result.facade_colours_ok !== false;
  return result.ok === true;
}

/**
 * Make a step's temporary directory: the parent check runs immediately before `mkdtemp`, then the directory's real path
 * and dev/ino are remembered so the later recursive removal can prove it removes the directory it created (round 5, R4-1).
 */
async function makeStepTmp(dir: string, step: string): Promise<{ path: string; real: string; dev: number; ino: number }> {
  const prefix = join(dir, `.${step}-`);
  await guardMutation(dir, prefix);
  const path = await mkdtemp(prefix);
  const st = await lstat(path);
  return { path, real: await realpath(path), dev: st.dev, ino: st.ino };
}

/**
 * Recursively remove a step's temporary directory only when the parent is still inside the building and the path is
 * still the created directory (same real path, dev and ino); otherwise skip with a warning and remove nothing.
 * The check-then-use window of a concurrent same-user process is not closed (Node has no openat).
 */
async function removeStepTmp(dir: string, tmp: { path: string; real: string; dev: number; ino: number }): Promise<void> {
  try {
    await guardMutation(dir, tmp.path);
    const st = await lstat(tmp.path);
    if (st.isSymbolicLink() || st.dev !== tmp.dev || st.ino !== tmp.ino || (await realpath(tmp.path)) !== tmp.real) throw new Error('is no longer the directory that was created');
  } catch (err) {
    if ((err as { code?: unknown }).code === 'ENOENT') return;
    console.warn(`[pixel-studio] temporary step directory ${tmp.path} not removed: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  await rm(tmp.path, { recursive: true, force: true });
}

/**
 * Run one jobcli building command into a fresh directory and swap it in as `<building>/<step>/`. Exit 1 is a QA
 * verdict (roof not visible, export QA failed), not an error: its JSON is kept with `ok: false`.
 */
async function runStep(install: PixelForgeInstall, projectRoot: string, name: string, step: PixelBuildingStep, spec: string, args: string[], input: Record<string, unknown>, timeoutMs: number): Promise<{ meta: Meta; dir: string }> {
  const dir = await writableBuildingDir(projectRoot, name);
  await assertNoSymlink(projectRoot, join(dir, step), join(dir, 'building.json'));
  const tmp = await makeStepTmp(dir, step);
  const out = join(tmp.path, 'out');
  let keepTmp = false;
  try {
    await assertParentConfined(dir, out);
    let stdout: string;
    try {
      stdout = (await execTree(install.python, ['-I', '-c', JOBCLI, install.pkg, '--json', COMMANDS[step], spec, out, ...args], { cwd: projectRoot, timeout: timeoutMs, maxBuffer: 4 << 20 })).stdout;
    } catch (err) {
      const e = err as { code?: unknown; stdout?: string; stderr?: string; message?: string };
      if (e.code === 1 && e.stdout?.trim()) stdout = e.stdout;
      else {
        const message = `PixelForge ${COMMANDS[step]} failed: ${String(e.stderr ?? '').trim().split('\n').slice(-1)[0] || e.message}`;
        const surviving = survivingWorker(err, message);
        if (surviving) {
          // the worker may still write there: the temporary output goes only once a stop is confirmed (round 3, R2-3)
          keepTmp = true;
          void surviving.stopped.then(() => removeStepTmp(dir, tmp)).catch(() => {});
          throw surviving;
        }
        throw new PixelStudioRefusal(message, 409);
      }
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(stdout.trim().split('\n').slice(-1)[0] ?? '');
    } catch {
      throw new PixelStudioRefusal(`PixelForge ${COMMANDS[step]} answered no JSON`, 409);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new PixelStudioRefusal(`PixelForge ${COMMANDS[step]} answered an unexpected shape`, 409);
    if (!existsSync(out)) throw new PixelStudioRefusal(`PixelForge ${COMMANDS[step]} wrote no files`, 409);
    const result = relativize(parsed, out) as Record<string, unknown>;
    if (step === 'export' && typeof result.id === 'string') await relativeSources(join(out, `${result.id}.json`), projectRoot, dir);
    const files = await listFiles(out);
    const target = join(dir, step);
    await guardMutation(dir, target);
    await rm(target, { recursive: true, force: true });
    await guardMutation(dir, target);
    await rename(out, target);
    const meta = await readMeta(dir, name);
    meta.steps[step] = { step, ok: stepOk(step, result), result, files, input, at: new Date().toISOString() };
    meta.spec = String(input.spec ?? meta.spec ?? '');
    // a new faces sheet makes its paint jobs stale (their tiles no longer match)
    if (step === 'faces') delete meta.paint.faces;
    await writeMeta(dir, meta);
    return { meta, dir };
  } finally {
    if (!keepTmp) await removeStepTmp(dir, tmp);
  }
}

export async function runBuildingGuide(install: PixelForgeInstall, projectRoot: string, raw: PixelBuildingGuideInput): Promise<PixelBuildingStepResult> {
  const input = pixelBuildingGuideInputSchema.parse(raw);
  return exclusive(projectRoot, 'guide', async () => {
    const spec = await buildingSpecArg(install, projectRoot, input.spec);
    const args: string[] = [];
    if (input.part) args.push('--part', input.part);
    if (input.facade) args.push('--facade', await imageArg(projectRoot, input.facade));
    if (input.yaw) args.push(`--yaw=${input.yaw}`); // one token: a negative value is not read as a flag
    if (input.depthPx !== undefined) args.push('--depth-px', String(input.depthPx));
    if (input.mode) args.push('--mode', input.mode);
    if (input.compare?.length) args.push('--compare', (await Promise.all(input.compare.map((r) => imageArg(projectRoot, r)))).join(','));
    const { meta } = await runStep(install, projectRoot, input.building, 'guide', spec, args, input, BUILDING_GUIDE_MS);
    return meta.steps.guide!;
  });
}

export async function runBuildingFaces(install: PixelForgeInstall, projectRoot: string, input: PixelBuildingFacesInput): Promise<PixelBuildingStepResult> {
  return exclusive(projectRoot, 'faces', async () => {
    const spec = await buildingSpecArg(install, projectRoot, input.spec);
    const args: string[] = [];
    if (input.part) args.push('--part', input.part);
    if (input.facade) args.push('--facade', await imageArg(projectRoot, input.facade));
    const { meta } = await runStep(install, projectRoot, input.building, 'faces', spec, args, { ...input }, BUILDING_FACES_MS);
    return meta.steps.faces!;
  });
}

export async function runBuildingExport(install: PixelForgeInstall, projectRoot: string, raw: PixelBuildingExportInput): Promise<PixelBuildingStepResult> {
  const input = pixelBuildingExportInputSchema.parse(raw);
  return exclusive(projectRoot, 'export', async () => {
    const spec = await buildingSpecArg(install, projectRoot, input.spec);
    const facades = await Promise.all(input.facades.map((r) => imageArg(projectRoot, r)));
    const args = ['--facade', facades.join(',')];
    if (input.id) args.push('--id', input.id);
    if (input.whole) args.push('--whole', input.whole);
    const dir = await writableBuildingDir(projectRoot, input.building);
    let painted: { faces?: string; reference?: string; referenceMask?: string } = {};
    if (input.usePainted && existsSync(join(dir, 'building.json'))) painted = await composePaint(install, projectRoot, input.building);
    if (painted.faces) args.push('--faces', painted.faces);
    if (painted.reference) args.push('--reference', painted.reference);
    // PS-19 painted gate on production masks (review #4): the user's mask, else the one the reference was painted in
    const paintMask = input.paintMask ? await imageArg(projectRoot, input.paintMask) : painted.referenceMask;
    if (paintMask) args.push('--paint-mask', paintMask);
    if (input.facesMask) args.push('--faces-mask', await imageArg(projectRoot, input.facesMask));
    const { meta } = await runStep(install, projectRoot, input.building, 'export', spec, args, { ...input, painted: Object.keys(painted).filter((k) => k !== 'referenceMask') }, BUILDING_EXPORT_MS);
    return meta.steps.export!;
  });
}

// ---- Codex paint per face tile --------------------------------------------------------------------

/**
 * Python run by the cockpit with the PixelForge venv (PIL + numpy): `tiles` cuts the paint regions of a faces sheet
 * (per face) or of the export's reference image into ≤ 256 px tiles + masks in the upload directory, always inside
 * the PRODUCTION paint mask PixelForge wrote (faces `paint-mask.png`, export `<id>.paint-mask.png`) — never a mask
 * rebuilt from guide colours, which an approved facade may contain (review #3); `compose` pastes finished edit
 * results back inside their masks.
 */
export const BUILDING_WORKER = [
  'import sys, json, math',
  'sys.path.insert(0, sys.argv[1])',
  'import numpy as np',
  'from PIL import Image',
  'mode, arg = sys.argv[2], json.loads(sys.argv[3])',
  'def rgba(p): return np.array(Image.open(p).convert("RGBA"))',
  'def white(p): return np.array(Image.open(p).convert("RGBA"))[..., :3].max(axis=2) >= 128',
  'if mode == "tiles":',
  '    base = rgba(arg["base"])',
  '    paint = np.array(Image.open(arg["paintMask"]).convert("L")) >= 128',
  '    if paint.shape != base.shape[:2]:',
  '        sys.exit("paint mask %dx%d does not match the image %dx%d" % (paint.shape[1], paint.shape[0], base.shape[1], base.shape[0]))',
  '    if arg["target"] == "faces":',
  '        faces = json.load(open(arg["facesJson"]))["faces"]',
  '        regions = [(f["id"], f.get("kind", ""), f["rect"]) for f in faces if not arg.get("only") or f["id"] in arg["only"]]',
  '    else:',
  '        ys, xs = np.nonzero(paint)',
  '        regions = [("roof", "reference", [int(xs.min()), int(ys.min()), int(xs.max() - xs.min() + 1), int(ys.max() - ys.min() + 1)])] if len(xs) else []',
  '    out, n, tiles = arg["outDir"], arg["max"], []',
  '    for face, kind, (x, y, w, h) in regions:',
  '        nx, ny = math.ceil(w / n), math.ceil(h / n)',
  '        xs_ = [x + round(i * w / nx) for i in range(nx + 1)]',
  '        ys_ = [y + round(j * h / ny) for j in range(ny + 1)]',
  '        k = 0',
  '        for j in range(ny):',
  '            for i in range(nx):',
  '                x0, x1, y0, y1 = xs_[i], xs_[i + 1], ys_[j], ys_[j + 1]',
  '                m = paint[y0:y1, x0:x1]',
  '                if not m.any(): continue',
  '                src = "%s-%s-%d.png" % (arg["prefix"], face, k)',
  '                msk = "%s-%s-%d-mask.png" % (arg["prefix"], face, k)',
  '                Image.fromarray(base[y0:y1, x0:x1], "RGBA").save(out + "/" + src)',
  '                mm = np.zeros(m.shape + (4,), np.uint8); mm[..., 3] = 255; mm[m] = (255, 255, 255, 255)',
  '                Image.fromarray(mm, "RGBA").save(out + "/" + msk)',
  '                tiles.append({"face": face, "kind": kind, "rect": [x0, y0, x1 - x0, y1 - y0], "source": src, "mask": msk})',
  '                k += 1',
  '    print(json.dumps(tiles))',
  'elif mode == "compose":',
  '    base, done, skipped = rgba(arg["base"]), 0, []',
  '    for t in arg["tiles"]:',
  '        x, y, w, h = t["rect"]',
  '        img, m = rgba(t["image"]), white(t["mask"])',
  '        if img.shape[:2] != (h, w) or m.shape != (h, w):',
  '            skipped.append(t["jobId"]); continue',
  '        region = base[y:y + h, x:x + w]',
  '        region[m] = img[m]',
  '        done += 1',
  '    Image.fromarray(base, "RGBA").save(arg["out"])',
  '    print(json.dumps({"composed": done, "skipped": skipped}))',
].join('\n');

async function worker(install: PixelForgeInstall, projectRoot: string, mode: 'tiles' | 'compose', arg: Record<string, unknown>): Promise<unknown> {
  try {
    const { stdout } = await execTree(install.python, ['-I', '-c', BUILDING_WORKER, install.pkg, mode, JSON.stringify(arg)], { cwd: projectRoot, timeout: 120_000, maxBuffer: 4 << 20 });
    return JSON.parse(stdout.trim().split('\n').slice(-1)[0] ?? '');
  } catch (err) {
    const stderr = String((err as { stderr?: string }).stderr ?? '').trim().split('\n').slice(-1)[0];
    const message = `PixelForge building ${mode} failed: ${stderr || (err as Error).message}`;
    throw survivingWorker(err, message) ?? new PixelStudioRefusal(message, 409);
  }
}

const tilesSchema = z.array(z.object({ face: z.string(), kind: z.string(), rect: z.tuple([z.number(), z.number(), z.number(), z.number()]), source: z.string(), mask: z.string() }));

const FACE_PROMPTS: Array<[RegExp, string]> = [
  [/^roof$|deck/, 'the flat roof deck seen from above: roof membrane, vents, AC units on the equipment slots, parapet tops along the edges'],
  [/^side/, 'a side wall of the building in perspective, continuing the materials, windows and storey lines of the approved front'],
  [/^front$/, 'the front facade of this tier, continuing the materials, windows and storey lines of the approved parts'],
  [/crown/, 'the sloped crown / pyramid roof surface'],
  [/^reference$/, 'the roof, setback decks and crown seen from above, matching the approved facade below them'],
];

/** The edit instruction for one face tile: what the region is, plus the user's extra words. */
export function paintPrompt(kind: string, extra?: string): string {
  const what = FACE_PROMPTS.find(([re]) => re.test(kind))?.[1] ?? 'this building surface';
  const base = `Paint the masked flat guide region as ${what}. Keep the pixel-art grid and the palette of the unmasked approved pixels; no outline across the mask edge; no text.`;
  return extra?.trim() ? `${base} ${extra.trim()}` : base;
}

/** How long one paint tile's worker may run (Codex edit + processing) before the queue stops it and moves on. */
export const PAINT_JOB_MAX_MS = 20 * 60_000;

export interface PaintOptions {
  /** Starts one job and tracks its worker; tests inject a stand-in. */
  start?: (input: Parameters<typeof startJobTracked>[2] & Record<string, unknown>) => Promise<TrackedJob>;
  jobMaxMs?: number;
  /** Pause between stop attempts on a worker that survived a stop (default `STOP_RETRY_MS`). */
  stopRetryMs?: number;
}

/**
 * Paint a target with one Codex `edit` job per tile (style profile, default brinkrunners-city-v0) through the
 * ordinary job machinery: tiles and masks become uploads, each job lands in the Library. The jobs run ONE AT A TIME:
 * the request answers once the tiles are queued; a background queue starts the next job only after the previous
 * worker exited (or was stopped after `PAINT_JOB_MAX_MS`), and holds the project's building slot until the last one
 * ends, so no other building run or paint overlaps it (review #2). Replaces an earlier paint of the same target.
 */
export async function paintBuilding(install: PixelForgeInstall, projectRoot: string, input: PixelBuildingPaintInput, style: PixelStyle, opts: PaintOptions = {}): Promise<PixelBuilding> {
  const what = `painting ${input.building}`;
  const release = acquire(projectRoot, what);
  let meta: Meta;
  let dir: string;
  let tiles: z.infer<typeof tilesSchema>;
  try {
    const path = buildingDir(projectRoot, input.building);
    if (!existsSync(join(path, 'building.json'))) throw new PixelStudioRefusal(`unknown building ${input.building}`, 404);
    dir = await writableBuildingDir(projectRoot, input.building);
    await assertNoSymlink(projectRoot, join(dir, 'building.json'), join(dir, 'paint'), join(dir, 'paint', 'reference-base.png'), join(dir, 'paint', 'reference-mask.png'));
    meta = await readMeta(dir, input.building);
    const target = input.target;
    let arg: Record<string, unknown>;
    if (target === 'faces') {
      if (!meta.steps.faces) throw new PixelStudioRefusal('run the faces step first', 409);
      arg = { target, base: join(dir, 'faces', 'faces.png'), paintMask: join(dir, 'faces', 'paint-mask.png'), facesJson: join(dir, 'faces', 'faces.json'), only: input.faces ?? null };
    } else {
      const id = meta.steps.export?.result.id;
      if (typeof id !== 'string' || !existsSync(join(dir, 'export', `${id}.reference.png`))) throw new PixelStudioRefusal('run the export step first (its reference image is what gets painted)', 409);
      // the production mask PixelForge's export wrote; without it there is nothing safe to paint in (review #3)
      if (!existsSync(join(dir, 'export', `${id}.paint-mask.png`))) {
        throw new PixelStudioRefusal(`this PixelForge export wrote no production paint mask (${id}.paint-mask.png); update PixelForge (pixel-studio PS-13) — the cockpit never rebuilds the mask from guide colours`, 409);
      }
      await guardMutation(dir, join(dir, 'paint'));
      await mkdir(join(dir, 'paint')).catch((err: NodeJS.ErrnoException) => { if (err.code !== 'EEXIST') throw err; });
      await copyRegularFile(projectRoot, dir, join(dir, 'export', `${id}.reference.png`), join(dir, 'paint', 'reference-base.png'));
      await copyRegularFile(projectRoot, dir, join(dir, 'export', `${id}.paint-mask.png`), join(dir, 'paint', 'reference-mask.png'));
      arg = { target, base: join(dir, 'paint', 'reference-base.png'), paintMask: join(dir, 'paint', 'reference-mask.png') };
    }
    const uploads = await writableUploadsDir(projectRoot);
    await assertParentConfined(join(await realpath(projectRoot), 'assets'), join(uploads, 'x'));
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '');
    const prefix = `b${stamp}${Math.random().toString(36).slice(2, 6)}`;
    const parsed = tilesSchema.safeParse(await worker(install, projectRoot, 'tiles', { ...arg, outDir: uploads, max: PAINT_TILE_MAX, prefix }));
    if (!parsed.success) throw new PixelStudioRefusal('PixelForge building tiles answered an unexpected shape', 409);
    if (parsed.data.length === 0) throw new PixelStudioRefusal('nothing to paint: no paint pixels in the chosen faces', 409);
    tiles = parsed.data;
    meta.paint[target] = { target, style: style.id, at: new Date().toISOString(), tiles: tiles.map((t) => ({ ...t, status: 'pending' as const })) };
    await writeMeta(dir, meta);
  } catch (err) {
    releaseAfter(projectRoot, what, release, err);
    throw err;
  }
  const key = resolve(projectRoot);
  const queue = runPaintQueue(install, projectRoot, dir, input, style, opts).finally(() => {
    paintQueues.delete(key);
    release();
  });
  paintQueues.set(key, queue);
  return toBuilding(projectRoot, meta);
}

async function runPaintQueue(install: PixelForgeInstall, projectRoot: string, dir: string, input: PixelBuildingPaintInput, style: PixelStyle, opts: PaintOptions): Promise<void> {
  const start = opts.start ?? ((job: Parameters<typeof startJobTracked>[2]) => startJobTracked(install, projectRoot, job));
  const maxMs = opts.jobMaxMs ?? PAINT_JOB_MAX_MS;
  const key = resolve(projectRoot);
  const holder = running.get(key);
  // a worker tree a stop did not end: the queue (and so the slot) waits until a retried stop confirms it is gone,
  // and says so in the slot and in the tile — never "stopped" before it is (round 2, review #2)
  const holdUntilStopped = async (i: number, stop: () => Promise<boolean>, what: string) => {
    running.set(key, `${holder}: a paint worker that did not stop is still being stopped`);
    await update(i, { error: `${what}; stopping its worker did not finish - the building slot stays closed until it has stopped` }).catch(() => {});
    await untilStopped(stop, opts.stopRetryMs);
    if (holder) running.set(key, holder);
  };
  const update = async (i: number, patch: Partial<PixelBuildingPaint['tiles'][number]>) => {
    const meta = await readMeta(dir, input.building);
    const tile = meta.paint[input.target]?.tiles[i];
    if (!tile) return;
    Object.assign(tile, patch);
    await writeMeta(dir, meta);
  };
  const tiles = (await readMeta(dir, input.building)).paint[input.target]?.tiles ?? [];
  for (const [i, tile] of tiles.entries()) {
    let job: TrackedJob;
    try {
      const raw = { tool: 'edit', source: `upload:${tile.source}`, mask: tile.mask, instruction: paintPrompt(tile.kind, input.instruction), style: style.id, backend: 'codex' };
      job = await start(styleExplicitInput(createPixelJobInputSchema.parse(raw), raw, style));
    } catch (err) {
      await update(i, { status: 'failed', error: (err as Error).message.slice(0, 300) }).catch(() => {});
      const e = err as { stopped?: unknown; stop?: unknown };
      if (e.stopped === false && typeof e.stop === 'function') {
        await holdUntilStopped(i, e.stop as () => Promise<boolean>, (err as Error).message.slice(0, 200));
        await update(i, { error: `${(err as Error).message.slice(0, 200)}; its worker has now stopped` }).catch(() => {});
      }
      continue;
    }
    await update(i, { jobId: job.jobId, status: job.status }).catch(() => {});
    let timer: NodeJS.Timeout | undefined;
    const late = await Promise.race([
      job.exited.then(() => false),
      new Promise<boolean>((r) => { timer = setTimeout(() => r(true), maxMs); }),
    ]);
    clearTimeout(timer);
    if (late) {
      const limit = `${Math.round(maxMs / 60_000)} min`;
      if (!(await job.stop().catch(() => false))) await holdUntilStopped(i, job.stop, `ran longer than ${limit}`);
      await update(i, { error: `stopped after ${limit}` }).catch(() => {});
    }
  }
}

/**
 * Compose the finished paint jobs into `painted/faces/` (a faces directory with the painted sheet) and
 * `painted/reference.png`. Tiles whose job is not done are left as guide; returns the paths for building-export,
 * with the production mask the reference was painted in.
 */
async function composePaint(install: PixelForgeInstall, projectRoot: string, name: string): Promise<{ faces?: string; reference?: string; referenceMask?: string }> {
  const dir = await writableBuildingDir(projectRoot, name);
  const painted = join(dir, 'painted');
  await assertNoSymlink(projectRoot, join(dir, 'building.json'), painted, join(painted, 'faces'), join(painted, 'reference.png'));
  const meta = await readMeta(dir, name);
  const out: { faces?: string; reference?: string; referenceMask?: string } = {};
  for (const target of ['faces', 'reference'] as const) {
    const paint = meta.paint[target];
    if (!paint) continue;
    const tiles: Array<Record<string, unknown>> = [];
    for (const t of paint.tiles) {
      if (!t.jobId || t.error) continue;
      try {
        if ((await readJob(join(jobsDir(projectRoot), t.jobId))).status !== 'done') continue;
        tiles.push({ jobId: t.jobId, rect: t.rect, image: (await resolveJobFile(projectRoot, t.jobId, 'out/edited.png')).path, mask: await safeUploadPath(projectRoot, t.mask) });
      } catch {
        // job gone or its output missing: that tile stays guide
      }
    }
    paint.composed = 0;
    if (!tiles.length) continue;
    await guardMutation(dir, painted);
    await mkdir(painted).catch((err: NodeJS.ErrnoException) => { if (err.code !== 'EEXIST') throw err; });
    let base: string;
    let file: string;
    if (target === 'faces') {
      if (!existsSync(join(dir, 'faces', 'faces.json'))) continue;
      const facesOut = join(painted, 'faces');
      await guardMutation(dir, facesOut);
      await rm(facesOut, { recursive: true, force: true });
      // no symlink survives into painted/faces: the compose worker writes faces.png there (round 2, review #1)
      await copyRegularTree(projectRoot, dir, join(dir, 'faces'), facesOut);
      base = join(dir, 'faces', 'faces.png');
      file = join(facesOut, 'faces.png');
    } else {
      base = join(dir, 'paint', 'reference-base.png');
      file = join(painted, 'reference.png');
    }
    await assertParentConfined(dir, file);
    const result = z.object({ composed: z.number() }).passthrough().parse(await worker(install, projectRoot, 'compose', { base, tiles, out: file }));
    paint.composed = result.composed;
    if (result.composed > 0) {
      if (target === 'faces') out.faces = join(painted, 'faces');
      else {
        out.reference = file;
        out.referenceMask = join(dir, 'paint', 'reference-mask.png');
      }
    }
  }
  await writeMeta(dir, meta);
  return out;
}
