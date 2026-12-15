import { z } from 'zod';

// ---- Pixel Studio (fork feature; docs/skorowidny-cezar/pixel-studio.md) ------------------------
// PixelForge — a local PixelLab-style pixel-art toolchain (repo Skorowid/PixelArt_Skorowid_Games,
// tools/pixelforge) — attached to cezar: an MCP server per project, a job library with sprite /
// animation / tileset previews, a generation panel and the queue for the GPU cezar.
// Workspace:  GET/PUT /workspace/pixel-studio, PUT /workspace/pixel-studio/projects/:projectId
// Project:    /p/:projectId/pixel-studio/{jobs,jobs/:jobId,jobs/:jobId/file,jobs/:jobId/process,
//             jobs/:jobId/collect,gpu-queue,gpu-queue/sync,styles,styles/:styleId/references/:name,
//             model3d/templates,model3d/fit,buildings,buildings/specs,buildings/{guide,faces,export,paint},
//             buildings/:building,buildings/:building/file}
// Author: Skorowid

export const pixelStudioProjectStatusSchema = z.enum(['connected', 'disconnected', 'foreign', 'broken', 'missing']);
export type PixelStudioProjectStatus = z.infer<typeof pixelStudioProjectStatusSchema>;

export const pixelStudioProjectSchema = z.object({
  id: z.string(),
  name: z.string(),
  status: pixelStudioProjectStatusSchema,
  problem: z.string().optional(),
});
export type PixelStudioProject = z.infer<typeof pixelStudioProjectSchema>;

export const pixelStudioStatusSchema = z.object({
  /** The PixelForge checkout (launcher + its .venv python) exists at `home`. */
  installed: z.boolean(),
  /** Absolute path of the PixelForge checkout; hidden on a hosted cockpit. */
  home: z.string().optional(),
  /** `codex` on PATH — the default image generator (built-in image_gen). */
  codex: z.boolean(),
  /** `aseprite` on PATH — optional, for manual retouching. */
  aseprite: z.boolean(),
  writable: z.boolean(),
  problems: z.array(z.string()),
  projects: z.array(pixelStudioProjectSchema),
});
export type PixelStudioStatus = z.infer<typeof pixelStudioStatusSchema>;

export const setPixelStudioHomeInputSchema = z.object({ home: z.string().min(1).refine((p) => p.startsWith('/'), 'home must be an absolute path') }).strict();
export type SetPixelStudioHomeInput = z.infer<typeof setPixelStudioHomeInputSchema>;

export const setPixelStudioProjectInputSchema = z.object({ connected: z.boolean() }).strict();
export type SetPixelStudioProjectInput = z.infer<typeof setPixelStudioProjectInputSchema>;

export const pixelJobToolSchema = z.enum(['character8', 'animate', 'tileset', 'image', 'ui', 'edit', 'isometric', 'platformer', 'interpolate', 'rotate', 'resize', 'vfx', 'tileset47', 'model3d', 'forma']);
export type PixelJobTool = z.infer<typeof pixelJobToolSchema>;
export const pixelJobStatusSchema = z.enum(['queued', 'generating', 'generated', 'processing', 'done', 'failed']);
export type PixelJobStatus = z.infer<typeof pixelJobStatusSchema>;

/** job.json (schema pixelforge.job/1), the fields the cockpit shows. Paths are job-relative. */
export const pixelJobSchema = z.object({
  id: z.string(),
  tool: pixelJobToolSchema,
  backend: z.enum(['codex', 'gpu', 'forma']),
  status: pixelJobStatusSchema,
  created: z.string(),
  updated: z.string(),
  params: z.record(z.string(), z.unknown()),
  outputs: z.object({
    sheet: z.string().optional(),
    json: z.string().optional(),
    aseprite: z.string().optional(),
    frames: z.array(z.string()).optional(),
    palette: z.string().optional(),
    preview: z.string().optional(),
    /** model3d (D-206): `out/turn.gif`, `out/hero-compare.png`, `inputs/mesh.json`, `inputs/fit.json`. */
    turn: z.string().optional(),
    hero_compare: z.string().optional(),
    mesh: z.string().optional(),
    fit: z.string().optional(),
    model: z.string().optional(),
    source: z.string().optional(),
  }),
  qa: z.record(z.string(), z.unknown()),
  error: z.string().nullable(),
  /** Raw generator images, job-relative. */
  raw: z.array(z.string()),
});
export type PixelJob = z.infer<typeof pixelJobSchema>;

export const pixelJobListSchema = z.object({ jobs: z.array(pixelJobSchema), problems: z.array(z.string()) });
export type PixelJobList = z.infer<typeof pixelJobListSchema>;

const size = z.number().int().min(16).max(168);
/** D-211 (Brinkrunners): up to 128 colours per element; PixelForge accepts 2..128 */
const colors = z.number().int().min(4).max(128);
const backend = z.enum(['codex', 'gpu']);
/** Lospec presets shipped with PixelForge (tools/pixelforge/pixelforge/palettes). */
export const pixelPalettePresetSchema = z.enum(['endesga-32', 'resurrect-64', 'sweetie-16', 'pico-8', 'apollo']);
/** A PixelForge style profile id (`jobcli styles list`), e.g. `brinkrunners-city-v0`. */
export const pixelStyleIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, 'must be a style id');
/**
 * A palette name: one of the Lospec presets, or — only together with `style` (checked on the whole
 * input below) — any preset name such as a style's project palette (`brinkrunners-v0`); PixelForge
 * validates the name.
 */
const paletteName = z.union([
  pixelPalettePresetSchema,
  z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, 'must be a palette name'),
  /** A palette file uploaded through …/pixel-studio/uploads (GIMP `.gpl` or Lospec `.hex`); allowed with or without a style. */
  z.string().regex(/^upload:[A-Za-z0-9][A-Za-z0-9_.-]{0,115}\.(gpl|hex)$/, 'must be upload:<name>.gpl or upload:<name>.hex'),
]);
/** `upload:<name>.gpl|.hex` — a palette file rather than a preset name. */
export function isPixelPaletteUpload(palette: string): boolean {
  return /^upload:[A-Za-z0-9][A-Za-z0-9_.-]{0,115}\.(gpl|hex)$/.test(palette);
}
/** animate `--body` (pixel-studio README "Processing feedback"): the skeleton of the pose guide; PixelForge default biped. */
export const pixelAnimateBodySchema = z.enum(['biped', 'quadruped', 'flyer', 'blob']);
export type PixelAnimateBody = z.infer<typeof pixelAnimateBodySchema>;
const quality = z.enum(['standard', 'hd']);
/** A file uploaded through POST …/pixel-studio/uploads (name only, never a path). */
const uploadName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,120}$/);
/** A file of a finished job: `<jobId>/<job-relative path>`. */
const jobFileRef = z.string().max(500).regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,120}\/[A-Za-z0-9_./-]+$/, 'must be <jobId>/<file>');

const fileRef = z.union([jobFileRef, z.string().regex(/^upload:[A-Za-z0-9][A-Za-z0-9_.-]{0,120}$/)]);
const look = {
  /** PixelForge style profile (`jobcli create --style=<id>`): camera, references, palette, processing, QA. */
  style: pixelStyleIdSchema.optional(),
  quality: quality.default('hd'),
  outline: z.enum(['black', 'colored', 'selective', 'lineless']).optional(),
  shading: z.enum(['flat', 'basic', 'medium', 'detailed', 'highly-detailed']).optional(),
  detail: z.enum(['low', 'medium', 'high']).optional(),
};
const newCommon = { backend: backend.default('codex'), ...look };
const terrain = { lower: z.string().min(2).max(500), upper: z.string().min(2).max(500), tileSize: z.number().int().min(16).max(64).multipleOf(2).default(32), colors: colors.default(16), palette: paletteName.optional() };


// ---- model3d: model 3D -> frames (D-205, D-206, D-207; PixelForge tools/pixelforge/docs/model3d.md) ----

/** A model3d template id from `jobcli model3d templates` (`sedan`, `van`, `prop-rotating`, `character-humanoid`, …). */
export const pixelModelTemplateIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, 'must be a template id');
const anchorName = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/, 'must be an anchor name');
const finite = z.number().finite();
/** One painted hero: its image (upload or library file), heading in the style camera and clicked anchors (hero px). */
export const pixelModelHeroSchema = z.object({
  image: fileRef,
  /** 0 = facing screen-right/east, 90 = facing the viewer/south. */
  yaw_deg: finite.min(-360).max(360),
  /** Camera elevation; default = the style camera's. */
  el: finite.min(0).max(90).optional(),
  /** Hero pixels per metre; with it the template is scaled per axis. */
  ppm: finite.positive().max(10_000).nullable().optional(),
  fit_elevation: z.boolean().optional(),
  anchors: z.record(anchorName, z.tuple([finite.min(-10_000).max(100_000), finite.min(-10_000).max(100_000)]))
    .refine((a) => Object.keys(a).length >= 3, 'at least 3 anchors per hero')
    .refine((a) => Object.keys(a).length <= 64, 'at most 64 anchors per hero'),
}).strict();
export type PixelModelHero = z.infer<typeof pixelModelHeroSchema>;
/** Anchors file `pixelforge.anchors/1`; the server resolves `image` and writes it with absolute paths. */
export const pixelModelAnchorsSchema = z.object({
  schema: z.literal('pixelforge.anchors/1'),
  template: pixelModelTemplateIdSchema.optional(),
  heroes: z.array(pixelModelHeroSchema).min(1).max(8),
}).strict();
export type PixelModelAnchors = z.infer<typeof pixelModelAnchorsSchema>;
export const pixelModelPoseSchema = z.enum(['idle', 'walk', 'run', 'shoot']);
const keyColor = z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'must be #RRGGBB');

const model3dJob = z.object({
  tool: z.literal('model3d'),
  template: pixelModelTemplateIdSchema,
  style: pixelStyleIdSchema.optional(),
  /** Vehicles/props default 32 (D-194), characters 8: PixelForge decides when absent. */
  headings: z.union([z.literal(8), z.literal(16), z.literal(32)]).optional(),
  /** Characters only. */
  poses: z.array(pixelModelPoseSchema).min(1).max(4).optional(),
  /** D-207: `game` = 38.576 px/m, `fine` = x2 (provisional). */
  density: z.enum(['game', 'fine']).default('game'),
  /** D-205 T5: Codex paints over the renders; off = render only, no image_gen. */
  paintOver: z.boolean().default(true),
  /** `jobcli make model3d --per-canvas` choices. */
  perCanvas: z.union([z.literal(1), z.literal(2), z.literal(4), z.literal(6), z.literal(8)]).default(4),
  keyColor: keyColor.optional(),
  anchors: pixelModelAnchorsSchema,
  /** GPU queue unchanged: model3d runs on this machine. */
  backend: z.literal('codex').default('codex'),
}).strict();

export const createPixelJobInputSchema = z.discriminatedUnion('tool', [
  z.object({ tool: z.literal('forma'), code: z.string().trim().min(1).max(32000), description: z.string().trim().min(1).max(200).default('Forma model'), size: z.union([z.literal(256), z.literal(512), z.literal(1024)]).default(512), view: z.enum(['quad', 'front', 'back', 'right', 'left', 'top', 'iso']).default('iso') }).strict(),
  z.object({
    tool: z.literal('character8'),
    description: z.string().min(3).max(2000),
    size: size.default(48),
    colors: colors.default(16),
    view: z.enum(['side', 'low top-down', 'high top-down']).default('low top-down'),
    palette: paletteName.optional(),
    /** Concept art or a sketch (upload name): the character is redrawn from it. */
    concept: uploadName.optional(),
    /** Style reference images (upload names). */
    styles: z.array(uploadName).max(4).optional(),
    backend: backend.default('codex'),
    ...look,
  }).strict(),
  z.object({
    tool: z.literal('animate'),
    /** Job-relative frame of an earlier job, e.g. `<jobId>/out/frames/006.png`. */
    reference: fileRef,
    action: z.string().min(2).max(200).default('walk'),
    frames: z.union([z.literal(4), z.literal(6), z.literal(8)]).default(8),
    direction: z.string().min(2).max(20).default('east'),
    size: size.optional(),
    weapon: z.enum(['sword', 'staff', 'bow']).optional(),
    /** Old name of `motion` (`jobcli --description` is its alias for animate). */
    description: z.string().max(500).optional(),
    /**
     * pixel-studio feedback options, all optional: absent = PixelForge's default (biped, full, on), so an older
     * PixelForge without these flags keeps working. `look` is the character's identity (`--look`), NOT the
     * plate/vehicle painted|pixel look; `motion` describes the movement (`--motion`).
     */
    body: pixelAnimateBodySchema.optional(),
    look: z.string().min(1).max(500).optional(),
    motion: z.string().min(1).max(500).optional(),
    attachments: z.enum(['full', 'minimal']).optional(),
    poseGuide: z.enum(['on', 'off']).optional(),
    colors: colors.default(16),
    palette: paletteName.optional(),
    backend: backend.default('codex'),
    ...look,
  }).strict(),
  z.object({
    tool: z.literal('tileset'),
    lower: z.string().min(2).max(500),
    upper: z.string().min(2).max(500),
    tileSize: z.union([z.literal(16), z.literal(24), z.literal(32), z.literal(48), z.literal(64)]).default(32),
    colors: colors.default(16),
    palette: paletteName.optional(),
    backend: backend.default('codex'),
    ...look,
  }).strict(),
  z.object({
    tool: z.literal('image'),
    description: z.string().min(3).max(2000),
    kind: z.enum(['scene', 'map', 'object']).default('scene'),
    width: z.number().int().min(16).max(512).default(256),
    height: z.number().int().min(16).max(512).default(144),
    colors: colors.default(32),
    palette: paletteName.optional(),
    backend: backend.default('codex'),
    ...look,
  }).strict(),
  z.object({
    tool: z.literal('ui'),
    items: z.array(z.string().min(2).max(200)).min(1).max(16),
    theme: z.string().max(300).default(''),
    size: z.number().int().min(16).max(128).default(48),
    colors: colors.default(24),
    palette: paletteName.optional(),
    styles: z.array(uploadName).max(4).optional(),
    backend: backend.default('codex'),
    ...look,
  }).strict(),
  z.object({
    tool: z.literal('edit'),
    /** The pixel-art image to edit: a finished job's file or an upload (`upload:<name>`). */
    source: z.union([jobFileRef, z.string().regex(/^upload:[A-Za-z0-9][A-Za-z0-9_.-]{0,120}$/)]),
    instruction: z.string().min(3).max(2000),
    /** Optional mask upload name (white = may change). */
    mask: uploadName.optional(),
    backend: backend.default('codex'),
    ...look,
  }).strict(),

  z.object({ tool: z.literal('isometric'), description: z.string().min(3).max(2000), tileSize: z.number().int().min(16).max(64).default(32), blockHeight: z.number().int().min(0).max(128).default(0), colors: colors.default(16), palette: paletteName.optional(), edgeOutline: z.enum(['all', 'outer']).default('all'), ...newCommon }).strict(),
  z.object({ tool: z.literal('platformer'), material: z.string().min(2).max(500), decoration: z.string().max(500).optional(), tileSize: z.number().int().min(16).max(32).default(32), colors: colors.default(16), palette: paletteName.optional(), edgeOutline: z.enum(['all', 'outer']).default('all'), ...newCommon }).strict(),
  z.object({ tool: z.literal('tileset47'), ...terrain, ...newCommon }).strict(),
  z.object({ tool: z.literal('rotate'), reference: fileRef, direction: z.enum(['south','south-west','west','north-west','north','north-east','east','south-east','all']).default('east'), ...newCommon }).strict(),
  z.object({ tool: z.literal('resize'), reference: fileRef, size: z.number().int().min(1).max(512).default(48), ...newCommon }).strict(),
  z.object({ tool: z.literal('vfx'), description: z.string().min(3).max(2000), frames: z.number().int().min(4).max(16).default(8), size: z.number().int().min(8).max(128).default(48), colors: z.number().int().min(2).max(128).default(16), ...newCommon }).strict(),
  z.object({ tool: z.literal('interpolate'), start: fileRef.optional(), end: fileRef.optional(), sheet: fileRef.optional(), sheetJson: fileRef.optional(), instruction: z.string().max(2000).optional(), inbetweens: z.number().int().min(1).max(14).default(1), ...newCommon }).strict().refine((x) => Boolean((x.start && x.end && !x.sheet && !x.sheetJson) || (!x.start && !x.end && x.sheet && x.sheetJson && x.instruction?.trim())), 'provide start and end or a sheet, its JSON and an instruction'),
  model3dJob,

]).superRefine((input, ctx) => {
  const palette = (input as { palette?: string }).palette;
  if (palette !== undefined && !("style" in input && input.style) && !isPixelPaletteUpload(palette) && !pixelPalettePresetSchema.safeParse(palette).success) {
    ctx.addIssue({ code: 'custom', path: ['palette'], message: `palette must be one of ${pixelPalettePresetSchema.options.join(', ')} or an uploaded .gpl/.hex file unless a style is set` });
  }
  if (input.tool === 'model3d' && input.anchors.template !== undefined && input.anchors.template !== input.template) {
    ctx.addIssue({ code: 'custom', path: ['anchors', 'template'], message: 'anchors.template must match template' });
  }
});
export type CreatePixelJobInput = z.input<typeof createPixelJobInputSchema>;

export const createPixelJobResultSchema = z.object({ jobId: z.string(), status: pixelJobStatusSchema });
export type CreatePixelJobResult = z.infer<typeof createPixelJobResultSchema>;

export const pixelGpuQueueSchema = z.object({
  entries: z.array(z.object({ id: z.string(), tool: pixelJobToolSchema, status: pixelJobStatusSchema, error: z.string().nullable() })),
});
export type PixelGpuQueue = z.infer<typeof pixelGpuQueueSchema>;

export const pixelGpuSyncResultSchema = z.object({ ok: z.boolean(), log: z.string() });
export type PixelGpuSyncResult = z.infer<typeof pixelGpuSyncResultSchema>;

export const pixelUploadResultSchema = z.object({ name: z.string() });
export type PixelUploadResult = z.infer<typeof pixelUploadResultSchema>;

/**
 * `GET /p/:projectId/pixel-studio/styles` — PixelForge `jobcli --json styles list`, without file
 * paths (reference images are served by `styles/:styleId/references/:name`). `tools` is keyed by
 * PixelForge tool name, plus `image` (kind scene), `image:map` and `image:object`.
 */
export const pixelStyleReferenceSchema = z.object({
  name: z.string(),
  role: z.string(),
  description: z.string().optional(),
  default: z.boolean().optional(),
});
export type PixelStyleReference = z.infer<typeof pixelStyleReferenceSchema>;
export const pixelStyleToolSchema = z.object({
  role: z.string(),
  defaults: z.record(z.string(), z.unknown()),
  references: z.array(z.string()),
});
export type PixelStyleTool = z.infer<typeof pixelStyleToolSchema>;
export const pixelStyleSchema = z.object({
  id: pixelStyleIdSchema,
  name: z.string(),
  project: z.string().nullable().optional(),
  status: z.string().optional(),
  use_for: z.string().optional(),
  palette: z.string().nullable().optional(),
  key_color: z.string().nullable().optional(),
  /** `az`/`el` (degrees): the style camera, also used by the model3d 3D preview. */
  camera: z.object({ name: z.string().optional(), sentence: z.string().optional(), az: z.number().optional(), el: z.number().optional() }).nullable().optional(),
  defaults: z.record(z.string(), z.unknown()),
  references: z.array(pixelStyleReferenceSchema),
  tools: z.record(z.string(), pixelStyleToolSchema),
});
export type PixelStyle = z.infer<typeof pixelStyleSchema>;
export const pixelStyleListSchema = z.object({
  styles: z.array(pixelStyleSchema),
  /** Style files PixelForge could not load, or why the listing failed (`id` absent then). */
  errors: z.array(z.object({ id: z.string().optional(), error: z.string() })),
});
export type PixelStyleList = z.infer<typeof pixelStyleListSchema>;

export const pixelExportInputSchema = z.object({ format: z.enum(['web', 'tiled', 'godot', 'unity']) }).strict();
export const pixelExportResultSchema = z.object({ paths: z.record(z.string(), z.string()) });

/**
 * `GET /p/:projectId/pixel-studio/model3d/templates` — `jobcli --json model3d templates` (cached 15 s).
 * Never fails: an install without model3d gives an empty list with the reason in `errors`.
 */
export const pixelModelTemplateSchema = z.object({
  id: pixelModelTemplateIdSchema,
  /** `vehicle`, `prop`, `character`, … */
  kind: z.string(),
  name: z.string().optional(),
  /** Anchor names to click on a hero, in display order. */
  anchors: z.array(z.string()),
  /** Animations (characters); empty for vehicles and props. */
  poses: z.array(z.string()),
  /** Frames per animation when PixelForge lists them (`poses: {idle: 4, …}`). */
  poseFrames: z.record(z.string(), z.number()).optional(),
});
export type PixelModelTemplate = z.infer<typeof pixelModelTemplateSchema>;
export const pixelModelTemplateListSchema = z.object({
  templates: z.array(pixelModelTemplateSchema),
  errors: z.array(z.object({ id: z.string().optional(), error: z.string() })),
});
export type PixelModelTemplateList = z.infer<typeof pixelModelTemplateListSchema>;

/** `POST …/model3d/fit` — fit the template to the heroes without creating a job (live 3D preview). */
export const pixelModelFitInputSchema = z.object({
  template: pixelModelTemplateIdSchema,
  style: pixelStyleIdSchema.optional(),
  anchors: pixelModelAnchorsSchema,
}).strict();
export type PixelModelFitInput = z.infer<typeof pixelModelFitInputSchema>;

/** `pixelforge.mesh/1`: metres, x forward, y up, z right; node i drawn with `poses[pose][frame][i]` (column-major). */
export const pixelMeshSchema = z.object({
  schema: z.literal('pixelforge.mesh/1'),
  template: z.string(),
  kind: z.string(),
  units: z.string().optional(),
  parts: z.record(z.string(), z.object({ name: z.string().optional(), class: z.string().optional() }).passthrough()).default({}),
  nodes: z.array(z.object({
    name: z.string(),
    parent: z.union([z.string(), z.number(), z.null()]).optional(),
    positions: z.array(z.number()),
    normals: z.array(z.number()).optional(),
    part: z.array(z.union([z.number(), z.string()])).optional(),
    /** Per vertex: 0 paint, 1 tyre, 2 rim, 3 glass, 4 lamp, 5 skin. */
    material: z.array(z.number()).optional(),
  }).passthrough()),
  anchors: z.record(z.string(), z.object({ node: z.union([z.string(), z.number()]).optional(), p: z.array(z.number()) }).passthrough()).optional(),
  poses: z.record(z.string(), z.array(z.array(z.array(z.number())))).optional(),
  hero_pose: z.unknown().optional(),
}).passthrough();
export type PixelMesh = z.infer<typeof pixelMeshSchema>;
export const pixelModelFitResultSchema = z.object({
  /** `fit.json` as PixelForge wrote it (anchor fit error, scale, per-hero camera). */
  fit: z.record(z.string(), z.unknown()),
  mesh: pixelMeshSchema,
});
export type PixelModelFitResult = z.infer<typeof pixelModelFitResultSchema>;

// ---- building3d (PS-13, D-250): "Budynek 3D -> sciany", technology C ------------------------------
// PixelForge `jobcli building-guide | building-faces | building-export` (pixel-studio docs/building-guide.md,
// docs/building-faces.md). One work directory per building: `assets/buildings/<building>/{guide,faces,export,
// paint,painted}`; files are served by `buildings/:building/file`. Local machine only (like the model3d fit).

/** A work directory name under `assets/buildings/`. */
export const pixelBuildingNameSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, 'must be a building name').refine((n) => n !== 'specs', '"specs" is reserved');
/** A bundled massing spec (`pixelforge/building/specs/<name>.json`) or an uploaded spec JSON (`upload:<name>.json`). */
export const pixelBuildingSpecRefSchema = z.union([
  z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, 'must be a spec name'),
  z.string().regex(/^upload:[A-Za-z0-9][A-Za-z0-9_.-]{0,115}\.json$/, 'must be upload:<name>.json'),
]);
const buildingPart = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/, 'must be a tier part name or index');

export const pixelBuildingSpecSchema = z.object({
  /** Bundled file name without `.json` (what `spec` takes). */
  name: z.string(),
  /** The spec's own `id` (building id in the export). */
  id: z.string(),
  mode: z.string().optional(),
  width_px: z.number(),
  depth_px: z.number().optional(),
  storey_px: z.number().optional(),
  /** Bottom to top; a tier gives `height_px` or `storeys` (× `storey_px`). */
  tiers: z.array(z.object({ part: z.string().optional(), height_px: z.number().optional(), storeys: z.number().optional() })).min(1),
  /** Tier part → approved sprite id; parts without an approved sprite are left out. */
  parts: z.record(z.string(), z.string()),
  doc: z.string().optional(),
});
export type PixelBuildingSpec = z.infer<typeof pixelBuildingSpecSchema>;
export const pixelBuildingSpecListSchema = z.object({
  specs: z.array(pixelBuildingSpecSchema),
  errors: z.array(z.object({ name: z.string().optional(), error: z.string() })),
});
export type PixelBuildingSpecList = z.infer<typeof pixelBuildingSpecListSchema>;

/** `POST …/buildings/guide` — PS-10 guide (massing) or edit layout (with `facade`) + roof-visible QA. */
export const pixelBuildingGuideInputSchema = z.object({
  building: pixelBuildingNameSchema,
  spec: pixelBuildingSpecRefSchema,
  part: buildingPart.optional(),
  /** Approved facade of that part (upload or job file): edit layout, pasted 1:1. */
  facade: fileRef.optional(),
  /** Side-wall fragment (model3d azimuth, degrees); 0 = T-371 canon. */
  yaw: finite.min(-45).max(45).default(0),
  /** Footprint depth override in world px (multiples of 8 keep whole rows). */
  depthPx: z.number().int().min(8).max(1024).multipleOf(8).optional(),
  mode: z.enum(['tower', 'low']).optional(),
  /** Reference images for a side-by-side `compare.png`. */
  compare: z.array(fileRef).max(4).optional(),
}).strict().refine((x) => !(x.facade && x.yaw), { path: ['yaw'], message: 'yaw applies to massing guides only (PixelForge keeps an edit layout at yaw 0)' });
export type PixelBuildingGuideInput = z.input<typeof pixelBuildingGuideInputSchema>;

/** `POST …/buildings/faces` — PS-12 per-face paint guides + masks. */
export const pixelBuildingFacesInputSchema = z.object({
  building: pixelBuildingNameSchema,
  spec: pixelBuildingSpecRefSchema,
  part: buildingPart.optional(),
  facade: fileRef.optional(),
}).strict();
export type PixelBuildingFacesInput = z.input<typeof pixelBuildingFacesInputSchema>;

/** `POST …/buildings/export` — `brinkrunners.building3d/0.1` json + atlas + QA §4.3. */
export const pixelBuildingExportInputSchema = z.object({
  building: pixelBuildingNameSchema,
  spec: pixelBuildingSpecRefSchema,
  /** Approved sprite(s), bottom to top (one tier per part). */
  facades: z.array(fileRef).min(1).max(8),
  /** Building id in the export (default: the spec id). */
  id: pixelBuildingNameSchema.optional(),
  /** `static_check.whole` written into the JSON, e.g. `whole/SM-7-B.png`. */
  whole: z.string().max(200).regex(/^[A-Za-z0-9_][A-Za-z0-9_./-]*$/).refine((p) => !p.split('/').includes('..'), 'no ..').optional(),
  /** Use the composed Codex paint (`painted/faces`, `painted/reference.png`) when there is one. */
  usePainted: z.boolean().default(true),
  /** PS-19 production paint mask of the reference (`--paint-mask`); default: the mask the reference was painted in. */
  paintMask: fileRef.optional(),
  /** PS-19 production paint mask of the faces sheet (`--faces-mask`); default: PixelForge's `<faces>/paint-mask.png`. */
  facesMask: fileRef.optional(),
}).strict();
export type PixelBuildingExportInput = z.input<typeof pixelBuildingExportInputSchema>;

/**
 * `POST …/buildings/paint` — one Codex `edit` job per paintable face tile (≤ 256 px, the edit limit) with a style
 * profile: `faces` paints the faces sheet (walls, roof, crown), `reference` the roof of the export's reference image.
 */
export const pixelBuildingPaintInputSchema = z.object({
  building: pixelBuildingNameSchema,
  target: z.enum(['faces', 'reference']),
  style: pixelStyleIdSchema.default('brinkrunners-city-v0'),
  /** Face ids to paint (default: every face with paint pixels). */
  faces: z.array(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/)).max(64).optional(),
  /** Extra instruction appended to the per-face prompt. */
  instruction: z.string().max(1000).optional(),
}).strict();
export type PixelBuildingPaintInput = z.input<typeof pixelBuildingPaintInputSchema>;

export const pixelBuildingStepSchema = z.enum(['guide', 'faces', 'export']);
export type PixelBuildingStep = z.infer<typeof pixelBuildingStepSchema>;
/** One step run: the PixelForge JSON answer (paths made step-relative), its files and when it ran. */
export const pixelBuildingStepResultSchema = z.object({
  step: pixelBuildingStepSchema,
  /** guide: roof visible; faces: always true; export: QA §4.3 ok and no contract errors. */
  ok: z.boolean(),
  result: z.record(z.string(), z.unknown()),
  /** Step-relative files (`masks/t0-roof.png`, `TW-B.json`, …). */
  files: z.array(z.string()),
  input: z.record(z.string(), z.unknown()),
  at: z.string(),
});
export type PixelBuildingStepResult = z.infer<typeof pixelBuildingStepResultSchema>;

export const pixelBuildingPaintTileSchema = z.object({
  face: z.string(),
  kind: z.string(),
  /** Tile rectangle in the painted image: x, y, w, h. */
  rect: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  /** Upload names of the tile image and its mask (the edit job's source and mask). */
  source: z.string(),
  mask: z.string(),
  /** Absent until the queue starts the tile's job (one worker per project at a time). */
  jobId: z.string().optional(),
  /** The job's status; `pending` = waiting in the queue, `cancelled` = the queue ended (restart) before it started. */
  status: z.union([pixelJobStatusSchema, z.enum(['pending', 'cancelled'])]).optional(),
  /** Why the tile failed when its job did not say (start refused, stopped after the time limit). */
  error: z.string().optional(),
});
export const pixelBuildingPaintSchema = z.object({
  target: z.enum(['faces', 'reference']),
  style: z.string(),
  at: z.string(),
  tiles: z.array(pixelBuildingPaintTileSchema),
  /** Tiles whose job finished and were composed into `painted/`. */
  composed: z.number().optional(),
});
export type PixelBuildingPaint = z.infer<typeof pixelBuildingPaintSchema>;

export const pixelBuildingSchema = z.object({
  name: z.string(),
  spec: z.string().optional(),
  updated: z.string(),
  steps: z.object({ guide: pixelBuildingStepResultSchema.optional(), faces: pixelBuildingStepResultSchema.optional(), export: pixelBuildingStepResultSchema.optional() }),
  paint: z.object({ faces: pixelBuildingPaintSchema.optional(), reference: pixelBuildingPaintSchema.optional() }),
});
export type PixelBuilding = z.infer<typeof pixelBuildingSchema>;
export const pixelBuildingListSchema = z.object({ buildings: z.array(pixelBuildingSchema), problems: z.array(z.string()) });
export type PixelBuildingList = z.infer<typeof pixelBuildingListSchema>;

/** `brinkrunners.building3d/0.1` (PC contract, DRAFT): what the cockpit's 3D preview reads. Rects are x, y, w, h. */
const atlasRect = z.tuple([z.number(), z.number(), z.number(), z.number()]);
const range = z.tuple([z.number(), z.number()]);
export const pixelBuilding3dSchema = z.object({
  schema: z.literal('brinkrunners.building3d/0.1'),
  id: z.string(),
  provenance: z.string(),
  atlas: z.object({ image: z.string(), size: z.tuple([z.number(), z.number()]), pad: z.number() }).passthrough(),
  footprint: z.object({ w: z.number(), d: z.number() }).passthrough(),
  tiers: z.array(z.object({
    id: z.string(),
    x: range,
    z: range,
    h: range,
    faces: z.object({ front: atlasRect, top: atlasRect, left: atlasRect.optional(), right: atlasRect.optional() }).passthrough(),
  }).passthrough()),
  cards: z.array(z.object({ id: z.string(), x: range, z: z.number(), h: range, face: atlasRect }).passthrough()).default([]),
}).passthrough();
export type PixelBuilding3d = z.infer<typeof pixelBuilding3dSchema>;
