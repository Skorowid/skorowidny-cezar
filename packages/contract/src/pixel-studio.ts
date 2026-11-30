import { z } from 'zod';

// ---- Pixel Studio (fork feature; docs/skorowidny-cezar/pixel-studio.md) ------------------------
// PixelForge — a local PixelLab-style pixel-art toolchain (repo Skorowid/PixelArt_Skorowid_Games,
// tools/pixelforge) — attached to cezar: an MCP server per project, a job library with sprite /
// animation / tileset previews, a generation panel and the queue for the GPU cezar.
// Workspace:  GET/PUT /workspace/pixel-studio, PUT /workspace/pixel-studio/projects/:projectId
// Project:    /p/:projectId/pixel-studio/{jobs,jobs/:jobId,jobs/:jobId/file,jobs/:jobId/process,
//             jobs/:jobId/collect,gpu-queue,gpu-queue/sync,styles,styles/:styleId/references/:name,
//             model3d/templates,model3d/fit}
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

export const pixelJobToolSchema = z.enum(['character8', 'animate', 'tileset', 'image', 'ui', 'edit', 'isometric', 'platformer', 'interpolate', 'rotate', 'resize', 'vfx', 'tileset47', 'model3d']);
export type PixelJobTool = z.infer<typeof pixelJobToolSchema>;
export const pixelJobStatusSchema = z.enum(['queued', 'generating', 'generated', 'processing', 'done', 'failed']);
export type PixelJobStatus = z.infer<typeof pixelJobStatusSchema>;

/** job.json (schema pixelforge.job/1), the fields the cockpit shows. Paths are job-relative. */
export const pixelJobSchema = z.object({
  id: z.string(),
  tool: pixelJobToolSchema,
  backend: z.enum(['codex', 'gpu']),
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
const colors = z.number().int().min(4).max(64);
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
const paletteName = z.union([pixelPalettePresetSchema, z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, 'must be a palette name')]);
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
    description: z.string().max(500).optional(),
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
  z.object({ tool: z.literal('vfx'), description: z.string().min(3).max(2000), frames: z.number().int().min(4).max(16).default(8), size: z.number().int().min(8).max(128).default(48), colors: z.number().int().min(2).max(64).default(16), ...newCommon }).strict(),
  z.object({ tool: z.literal('interpolate'), start: fileRef.optional(), end: fileRef.optional(), sheet: fileRef.optional(), sheetJson: fileRef.optional(), instruction: z.string().max(2000).optional(), inbetweens: z.number().int().min(1).max(14).default(1), ...newCommon }).strict().refine((x) => Boolean((x.start && x.end && !x.sheet && !x.sheetJson) || (!x.start && !x.end && x.sheet && x.sheetJson && x.instruction?.trim())), 'provide start and end or a sheet, its JSON and an instruction'),
  model3dJob,

]).superRefine((input, ctx) => {
  const palette = (input as { palette?: string }).palette;
  if (palette !== undefined && !input.style && !pixelPalettePresetSchema.safeParse(palette).success) {
    ctx.addIssue({ code: 'custom', path: ['palette'], message: `palette must be one of ${pixelPalettePresetSchema.options.join(', ')} unless a style is set` });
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
