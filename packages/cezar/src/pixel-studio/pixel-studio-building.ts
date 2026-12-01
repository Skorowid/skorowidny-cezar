import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { isAbsolute, join, resolve, sep } from 'node:path';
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
  startJob,
  styleExplicitInput,
  uploadsDir,
  type PixelForgeInstall,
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
  await writeFile(tmp, `${JSON.stringify(meta, null, 2)}\n`);
  await rename(tmp, join(dir, 'building.json'));
}

/** Paint tiles with the current status of their jobs (a missing job reads as failed). */
async function withJobStatus(projectRoot: string, paint: PixelBuildingPaint | undefined): Promise<PixelBuildingPaint | undefined> {
  if (!paint) return undefined;
  const tiles = await Promise.all(paint.tiles.map(async (t) => {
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
  const root = await realpath(buildingsDir(projectRoot));
  if (!dir.startsWith(root + sep)) throw new PixelStudioRefusal('building outside the buildings directory', 400);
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

const running = new Set<string>();

async function exclusive<T>(projectRoot: string, run: () => Promise<T>): Promise<T> {
  const key = resolve(projectRoot);
  if (running.has(key)) throw new PixelStudioRefusal('a building run is already in progress for this project; try again when it finishes', 409);
  running.add(key);
  try {
    return await run();
  } finally {
    running.delete(key);
  }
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
async function relativeSources(file: string, projectRoot: string): Promise<void> {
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
  await writeFile(file, `${JSON.stringify(doc, null, 1)}\n`);
}

const COMMANDS: Record<PixelBuildingStep, string> = { guide: 'building-guide', faces: 'building-faces', export: 'building-export' };

function stepOk(step: PixelBuildingStep, result: Record<string, unknown>): boolean {
  if (step === 'guide') return (result.qa as { pass?: unknown } | undefined)?.pass === true;
  if (step === 'faces') return (result.roof_visible as { pass?: unknown } | undefined)?.pass !== false && result.facade_colours_ok !== false;
  return result.ok === true;
}

/**
 * Run one jobcli building command into a fresh directory and swap it in as `<building>/<step>/`. Exit 1 is a QA
 * verdict (roof not visible, export QA failed), not an error: its JSON is kept with `ok: false`.
 */
async function runStep(install: PixelForgeInstall, projectRoot: string, name: string, step: PixelBuildingStep, spec: string, args: string[], input: Record<string, unknown>, timeoutMs: number): Promise<{ meta: Meta; dir: string }> {
  const dir = buildingDir(projectRoot, name);
  await mkdir(dir, { recursive: true });
  const tmp = await mkdtemp(join(dir, `.${step}-`));
  const out = join(tmp, 'out');
  try {
    let stdout: string;
    try {
      stdout = (await execTree(install.python, ['-I', '-c', JOBCLI, install.pkg, '--json', COMMANDS[step], spec, out, ...args], { cwd: projectRoot, timeout: timeoutMs, maxBuffer: 4 << 20 })).stdout;
    } catch (err) {
      const e = err as { code?: unknown; stdout?: string; stderr?: string; message?: string };
      if (e.code === 1 && e.stdout?.trim()) stdout = e.stdout;
      else throw new PixelStudioRefusal(`PixelForge ${COMMANDS[step]} failed: ${String(e.stderr ?? '').trim().split('\n').slice(-1)[0] || e.message}`, 409);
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
    if (step === 'export' && typeof result.id === 'string') await relativeSources(join(out, `${result.id}.json`), projectRoot);
    const files = await listFiles(out);
    const target = join(dir, step);
    await rm(target, { recursive: true, force: true });
    await rename(out, target);
    const meta = await readMeta(dir, name);
    meta.steps[step] = { step, ok: stepOk(step, result), result, files, input, at: new Date().toISOString() };
    meta.spec = String(input.spec ?? meta.spec ?? '');
    // a new faces sheet makes its paint jobs stale (their tiles no longer match)
    if (step === 'faces') delete meta.paint.faces;
    await writeMeta(dir, meta);
    return { meta, dir };
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

export async function runBuildingGuide(install: PixelForgeInstall, projectRoot: string, raw: PixelBuildingGuideInput): Promise<PixelBuildingStepResult> {
  const input = pixelBuildingGuideInputSchema.parse(raw);
  return exclusive(projectRoot, async () => {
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
  return exclusive(projectRoot, async () => {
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
  return exclusive(projectRoot, async () => {
    const spec = await buildingSpecArg(install, projectRoot, input.spec);
    const facades = await Promise.all(input.facades.map((r) => imageArg(projectRoot, r)));
    const args = ['--facade', facades.join(',')];
    if (input.id) args.push('--id', input.id);
    if (input.whole) args.push('--whole', input.whole);
    const dir = buildingDir(projectRoot, input.building);
    let painted: { faces?: string; reference?: string } = {};
    if (input.usePainted && existsSync(join(dir, 'building.json'))) painted = await composePaint(install, projectRoot, input.building);
    if (painted.faces) args.push('--faces', painted.faces);
    if (painted.reference) args.push('--reference', painted.reference);
    const { meta } = await runStep(install, projectRoot, input.building, 'export', spec, args, { ...input, painted: Object.keys(painted) }, BUILDING_EXPORT_MS);
    return meta.steps.export!;
  });
}

// ---- Codex paint per face tile --------------------------------------------------------------------

/**
 * Python run by the cockpit with the PixelForge venv (PIL + numpy): `tiles` cuts the paint regions of a faces sheet
 * (per face, paint-mask) or of the export's reference image (guide-coloured pixels) into ≤ 256 px tiles + masks
 * in the upload directory; `compose` pastes finished edit results back inside their masks.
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
  '    if arg["target"] == "faces":',
  '        paint = np.array(Image.open(arg["paintMask"]).convert("L")) >= 128',
  '        faces = json.load(open(arg["facesJson"]))["faces"]',
  '        regions = [(f["id"], f.get("kind", ""), f["rect"]) for f in faces if not arg.get("only") or f["id"] in arg["only"]]',
  '    else:',
  '        from pixelforge.building.guide import GUIDE_COLORS',
  '        cols = {int(c.lstrip("#"), 16) for n, c in GUIDE_COLORS.items() if n != "void"}',
  '        key = (base[..., 0].astype(np.int64) << 16) | (base[..., 1].astype(np.int64) << 8) | base[..., 2]',
  '        paint = np.isin(key, list(cols)) & (base[..., 3] > 0)',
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
    throw new PixelStudioRefusal(`PixelForge building ${mode} failed: ${stderr || (err as Error).message}`, 409);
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

/**
 * Start one Codex `edit` job per paint tile (style profile `style`, default brinkrunners-city-v0) through the
 * ordinary job machinery: tiles and masks become uploads, each job lands in the Library. Replaces an earlier
 * paint of the same target.
 */
export async function paintBuilding(install: PixelForgeInstall, projectRoot: string, input: PixelBuildingPaintInput, style: PixelStyle): Promise<PixelBuilding> {
  return exclusive(projectRoot, async () => {
    const dir = buildingDir(projectRoot, input.building);
    if (!existsSync(join(dir, 'building.json'))) throw new PixelStudioRefusal(`unknown building ${input.building}`, 404);
    const meta = await readMeta(dir, input.building);
    const target = input.target;
    let arg: Record<string, unknown>;
    if (target === 'faces') {
      if (!meta.steps.faces) throw new PixelStudioRefusal('run the faces step first', 409);
      arg = { target, base: join(dir, 'faces', 'faces.png'), paintMask: join(dir, 'faces', 'paint-mask.png'), facesJson: join(dir, 'faces', 'faces.json'), only: input.faces ?? null };
    } else {
      const id = meta.steps.export?.result.id;
      if (typeof id !== 'string' || !existsSync(join(dir, 'export', `${id}.reference.png`))) throw new PixelStudioRefusal('run the export step first (its reference image is what gets painted)', 409);
      await mkdir(join(dir, 'paint'), { recursive: true });
      await cp(join(dir, 'export', `${id}.reference.png`), join(dir, 'paint', 'reference-base.png'));
      arg = { target, base: join(dir, 'paint', 'reference-base.png') };
    }
    await mkdir(uploadsDir(projectRoot), { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '');
    const prefix = `b${stamp}${Math.random().toString(36).slice(2, 6)}`;
    const parsed = tilesSchema.safeParse(await worker(install, projectRoot, 'tiles', { ...arg, outDir: uploadsDir(projectRoot), max: PAINT_TILE_MAX, prefix }));
    if (!parsed.success) throw new PixelStudioRefusal('PixelForge building tiles answered an unexpected shape', 409);
    if (parsed.data.length === 0) throw new PixelStudioRefusal('nothing to paint: no paint pixels in the chosen faces', 409);
    const paint: PixelBuildingPaint = { target, style: style.id, at: new Date().toISOString(), tiles: [] };
    try {
      for (const tile of parsed.data) {
        const raw = { tool: 'edit', source: `upload:${tile.source}`, mask: tile.mask, instruction: paintPrompt(tile.kind, input.instruction), style: style.id, backend: 'codex' };
        const job = styleExplicitInput(createPixelJobInputSchema.parse(raw), raw, style);
        const started = await startJob(install, projectRoot, job);
        paint.tiles.push({ ...tile, jobId: started.jobId, status: started.status });
      }
    } finally {
      // the jobs that did start are recorded even when a later one failed
      if (paint.tiles.length) {
        meta.paint[target] = paint;
        await writeMeta(dir, meta);
      }
    }
    return toBuilding(projectRoot, meta);
  });
}

/**
 * Compose the finished paint jobs into `painted/faces/` (a faces directory with the painted sheet) and
 * `painted/reference.png`. Tiles whose job is not done are left as guide; returns the paths for building-export.
 */
async function composePaint(install: PixelForgeInstall, projectRoot: string, name: string): Promise<{ faces?: string; reference?: string }> {
  const dir = buildingDir(projectRoot, name);
  const meta = await readMeta(dir, name);
  const out: { faces?: string; reference?: string } = {};
  for (const target of ['faces', 'reference'] as const) {
    const paint = meta.paint[target];
    if (!paint) continue;
    const tiles: Array<Record<string, unknown>> = [];
    for (const t of paint.tiles) {
      try {
        if ((await readJob(join(jobsDir(projectRoot), t.jobId))).status !== 'done') continue;
        tiles.push({ jobId: t.jobId, rect: t.rect, image: (await resolveJobFile(projectRoot, t.jobId, 'out/edited.png')).path, mask: await safeUploadPath(projectRoot, t.mask) });
      } catch {
        // job gone or its output missing: that tile stays guide
      }
    }
    paint.composed = 0;
    if (!tiles.length) continue;
    const painted = join(dir, 'painted');
    await mkdir(painted, { recursive: true });
    let base: string;
    let file: string;
    if (target === 'faces') {
      if (!existsSync(join(dir, 'faces', 'faces.json'))) continue;
      const facesOut = join(painted, 'faces');
      await rm(facesOut, { recursive: true, force: true });
      await cp(join(dir, 'faces'), facesOut, { recursive: true });
      base = join(dir, 'faces', 'faces.png');
      file = join(facesOut, 'faces.png');
    } else {
      base = join(dir, 'paint', 'reference-base.png');
      file = join(painted, 'reference.png');
    }
    const result = z.object({ composed: z.number() }).passthrough().parse(await worker(install, projectRoot, 'compose', { base, tiles, out: file }));
    paint.composed = result.composed;
    if (result.composed > 0) out[target] = target === 'faces' ? join(painted, 'faces') : file;
  }
  await writeMeta(dir, meta);
  return out;
}
