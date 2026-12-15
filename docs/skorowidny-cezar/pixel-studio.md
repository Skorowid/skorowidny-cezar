# Pixel Studio — PixelForge pixel-art tools in cezar

Author: Skorowid · Version 0.7 · 2026-12-02 · Status: 0.7 tester feedback (animate body/look/motion/attachments/pose guide, palette files) on branch `feat/pixel-studio-feedback`, not deployed; 0.6: "Budynek 3D -> sciany" (PS-13, D-250) on branch `feat/pixel-studio-building3d`, Codex review findings 1-4 fixed, re-review round 2 fixes on `feat/pixel-studio-building3d-r2`, awaiting re-review, not deployed (0.4: model3d, 0.3: style profiles, 0.2: all tools)

Requirements: repo `Skorowid/PixelArt_Skorowid_Games` — `docs/BRD.md` BR-04, `docs/frd/FRD-010-cezar-pixel-studio.md`, decisions D-003, D-008, D-020, D-021, T-003, T-006.

## What it is

PixelForge (`PixelArt_Skorowid_Games/tools/pixelforge`, Python) is a local PixelLab-style toolchain: Codex built-in
`image_gen` (or the GPU cezar's open models) draws on a guide canvas; PixelForge fits the pixel grid, locks one palette,
removes the key background, aligns feet, enforces tile seams and writes sheets + Aseprite JSON + `.aseprite`.
Pixel Studio attaches it to cezar in three ways:

| Piece | Where | What |
|---|---|---|
| Private MCP server `pixelforge` | `packages/cezar/src/pixel-studio/pixel-studio.ts`, entry in `<project>/.ai/cezar/mcp.local.json` | agents get PixelForge MCP generation, editing, transformation, export, and job-management tools (the configured checkout determines the available tool set) |
| Settings → Pixel Studio | `packages/web/src/routes/settings/pixel-studio-section.tsx` | path of the PixelForge checkout, Codex/Aseprite availability, one switch per project |
| Project page `/pixel-studio` | `packages/web/src/routes/pixel-studio/` | Library (job grid, previews, sprite player, downloads, re-process and export), Generate (all 13 job pipelines, supported style controls, Codex or GPU), GPU queue (list + sync) |

The shared, unchanged-behaviour writer for `mcp.local.json` (Meshy and Pixel Studio) is `packages/cezar/src/core/private-mcp-write.ts`
(extracted from the Meshy module; Meshy tests unchanged and green).

## API

| Route | Notes |
|---|---|
| `GET /api/v1/workspace/pixel-studio` | status; `home` hidden on a hosted cockpit |
| `PUT /api/v1/workspace/pixel-studio` `{home}` | absolute path; refused unless `tools/pixelforge/mcp_launcher.py` and `.venv/bin/python` exist |
| `PUT /api/v1/workspace/pixel-studio/projects/:projectId` `{connected}` | writes/removes the `pixelforge` entry; refuses foreign entries and broken files |
| `GET /api/v1/p/:projectId/pixel-studio/jobs[/:jobId]` | `assets/jobs/*/job.json` (schema `pixelforge.job/1`) |
| `GET /api/v1/p/:projectId/pixel-studio/jobs/:jobId/file?path=` | PNG/GIF/JSON/HEX/.aseprite inside the job dir only (realpath check), `nosniff`, sandbox CSP |
| `POST /api/v1/p/:projectId/pixel-studio/jobs` | starts a job (Python worker; answers as soon as the job exists, generation continues in the background, log `assets/jobs/worker.log`) |
| `POST …/jobs/:jobId/export` `{format}` | export a completed job; returns `{paths}` relative to the job directory |
| `POST …/jobs/:jobId/process`, `…/collect` | re-run post-processing; collect a GPU job from `gpu-queue/` |
| `POST /api/v1/p/:projectId/pixel-studio/uploads` | multipart `file` (PNG/JPEG/WebP image or JSON metadata ≤ 10 MB, or a GIMP `.gpl` / Lospec `.hex` palette ≤ 256 KB — text/plain, octet-stream or untyped, decided by the file name's extension) → `{name}` in `assets/pixel-uploads/`; sketches, concepts, style references, masks, images to edit are referenced by that name |
| `GET /api/v1/p/:projectId/pixel-studio/styles` | PixelForge style profiles `{styles, errors}` from `jobcli --json styles list` (cached 15 s, failures too); never fails — no install, an old PixelForge or bad output give an empty list with the reason in `errors`; file paths are stripped |
| `GET …/styles/:styleId/references/:name` | a style reference PNG, only when `(styleId, name)` is in the current listing and its realpath is inside `<pkg>/styles/` (else 404/400), `nosniff`, sandbox CSP |
| `GET …/model3d/templates` | `{templates[{id, kind, name?, anchors[], poses[]}], errors}` from `jobcli --json model3d templates` (cached 15 s); never fails, like styles |
| `POST …/model3d/fit` `{template, style?, anchors}` | fit preview without a job: `jobcli --json model3d fit … --out <tmp>` → `{fit, mesh}` (`fit.json`, `mesh.json` `pixelforge.mesh/1`); temp dir removed; one fit at a time per project (409 while one runs); local machine only (409 hosted) |
| `GET …/buildings/specs` | bundled massing specs `{specs[{name, id, mode?, width_px, depth_px?, storey_px?, tiers[{part?, height_px?, storeys?}], parts, doc?}], errors}` read from `<pkg>/pixelforge/building/specs/*.json`; never fails |
| `GET …/buildings`, `GET …/buildings/:building` | work directories `assets/buildings/<name>/building.json`: last guide/faces/export answer per step and the paint jobs with their current status |
| `POST …/buildings/guide` `{building, spec, part?, facade?, yaw, depthPx?, mode?, compare?}` | `jobcli --json building-guide` into `<name>/guide/` (guide, labels, lines, composite/paint-mask with a facade, compare); `ok` = roof visible (exit 1 is a QA verdict, not an error); yaw only without a facade |
| `POST …/buildings/faces` `{building, spec, part?, facade?}` | `building-faces` into `<name>/faces/` (faces.png, labels, paint-mask, `masks/<face>.png`, faces.json); drops a stale face paint |
| `POST …/buildings/export` `{building, spec, facades[], id?, whole?, usePainted, paintMask?, facesMask?}` | `building-export` into `<name>/export/` (`<id>.json` brinkrunners.building3d/0.1, `<id>.png` atlas, reference, `<id>.paint-mask.png`, render, qa); finished paint jobs are composed first and passed as `--faces`/`--reference`, the reference with its production mask as `--paint-mask` (PS-19; `paintMask`/`facesMask` override, `--faces-mask`); `sources[].path` rewritten project-relative; `ok` = QA §4.3 ok and no contract errors |
| `POST …/buildings/paint` `{building, target: faces\|reference, style, faces?, instruction?}` | one Codex `edit` job per face tile (≤ 256 px, PixelForge's edit limit; tiles and masks are uploads) with the style profile (default `brinkrunners-city-v0`); 201 with the tiles `pending`; a background queue runs the jobs one at a time and holds the project's building slot until the last worker exits |
| `GET …/buildings/:building/file?path=` | PNG/JSON inside the building directory only (realpath check), `nosniff`, sandbox CSP |
| `GET …/gpu-queue`, `POST …/gpu-queue/sync` | sync = `git pull --rebase --autostash`, `git add gpu-queue`, commit, push — only that folder |

Writes and process starts need the local-machine capability (hosted cockpit: 409), like Meshy. The styles listing and
reference images are read-only and also served on a hosted cockpit.

## Style profiles (project "Style" select)

PixelForge style profiles (`tools/pixelforge/styles/*`, e.g. `brinkrunners-city-v0`, `brinkrunners-trimetric`) bundle a
camera, reference images, palette, processing and QA for one project look. Pixel Studio reads them with
`jobcli --json styles list` through the configured install (`listPixelStyles` in `pixel-studio.ts`); nothing about a
style is hard-coded in cezar.

- **Form.** Generate (and the forms of the other tools) has a **Style** select right after Tool: "None (today's
  behaviour)" plus every listed style (label = name, value = id). Choosing a style pre-fills the fields the form has —
  View, Palette, Colors, Quality, Outline, Shading, Detail, and Width/Height for scenes — from
  `styles[i].tools[<tool>].defaults` (`image`, `image:map`, `image:object` for the image kinds), falling back to the
  style's own `defaults`; other keys (processing, pitch, downscale, palette mode, …) are ignored. It shows the
  reference thumbnails PixelForge attaches (`tools[<tool>].references`, captions `name · role`). The Style reference
  upload stays an optional extra reference image. Changing the tool or image kind re-applies that tool's defaults.
- **What is sent.** With a style the request carries `style: <id>` and, of the style-settable fields (`view`,
  `palette`, `colors`, `quality`, `outline`, `shading`, `detail`, `width`, `height`, `size`, `tileSize`), only those the
  user changed after the pre-fill — so the style's own values and processing apply. A style number outside the form's
  range (e.g. `colors: 128`, `width: 768`) is shown read-only as `128 (style)` with a Change button and is not sent
  unless changed. The server also drops schema defaults the browser did not send when the style names that key
  (`styleExplicitInput`), so `colors: 16` / `quality: hd` defaults never override a style. "None" sends no `style`
  key and nothing changes from before.
- **Server checks.** A job with a style id not in the listing is refused (400) before PixelForge runs — an older
  PixelForge would otherwise read the id as a reference image path. The worker maps `style` generically to
  `jobcli create --style=<id>`; uploaded style reference images still go as `--style=<path>`.
- **Contract.** Every image-tool branch of `createPixelJobInputSchema` has optional `style` (`/^[a-z0-9][a-z0-9-]{0,63}$/`);
  there are no audio tools in Pixel Studio. `palette` accepts the Lospec presets, or any preset name (same pattern)
  only together with `style` (e.g. `brinkrunners-v0`); PixelForge validates the name. The listing is
  `pixelStyleListSchema` (`styles[]` with `id, name, project, status, use_for, palette, key_color, camera, defaults,
  references[{name, role, description, default}], tools{<tool>: {role, defaults, references}}`, `errors[]`).
- **Library.** Job cards and the viewer show `params.style.id`; after processing the viewer shows `qa.style.ok` or
  the failed style checks.

## Model 3D -> klatki (`model3d`, D-205, D-206, D-207)

Owner decision D-206: the model-3D-to-frames technology (method C + T5) and all its generation functions are in the
Pixel Studio panel. The PixelForge side is the contract `PixelArt_Skorowid_Games/tools/pixelforge/docs/model3d.md`
(job tool `model3d`, anchors `pixelforge.anchors/1`, mesh `pixelforge.mesh/1`, QA gate); cezar follows it verbatim.

- **Generate → Tool "Model 3D -> klatki"** (`packages/web/src/routes/pixel-studio/pixel-studio-model3d-form.tsx`):
  Style (camera az/el shown from `styles[i].camera`), Template (from the templates route, label `name (kind)`), heroes
  (1–8 tabs; each from the library — any finished frame/sheet — or uploaded; heading yaw °, optional elevation and px
  per metre), the hero image with the template's anchor list: the highlighted anchor is placed by clicking the image
  (natural-pixel coordinates, then the next unset anchor is selected; `×` clears one; markers drawn over the image),
  Headings (Auto = 8 for characters, 32 otherwise — PixelForge decides when not sent; 8/16/32), Density (`game`
  38.576 px/m, `fine` x2), Paint-over (Codex, default on) and Frames per canvas (1, 2, 4, 6, 8 — the
  `make --per-canvas` choices; default 4), Animations (character templates: the template's poses with frame counts). The form lists what is missing (no image, fewer than 3 anchors).
- **Fit 3D preview** calls the fit route and shows a live three.js view of `mesh.json`
  (`pixel-studio-model3d-viewer.tsx`, three `0.187.0` pinned exactly — the version of PixelForge's renderer3d —,
  loaded on demand): orthographic style camera (az/el; drag to orbit, "Style camera" resets), heading slider in
  steps of 360/headings (0 = east, 90 = toward the viewer, as PixelForge's yaw), pose + frame for characters,
  anchor points, flat material colours (paint, tyre, rim, glass, lamp, skin). **Preview 4 headings** renders the
  hero heading and +90/+180/+270 at the style camera client-side (no job, no generation). Without WebGL the panel
  says so; the job always renders headless in PixelForge.
- **Start job** sends `{tool: 'model3d', template, style?, headings?, poses?, density, paintOver, perCanvas,
  anchors}`. The server checks the template, the anchor names and poses against the templates listing (400 with the
  available ones — an old PixelForge without model3d is refused before it runs) and the style like other tools,
  resolves every hero (`upload:<name>` or `<jobId>/<path>`, realpath-guarded, PNG/JPEG/WebP), writes the anchors file
  with absolute image paths to a temp `cez-pixel-anchors-*/anchors-<stamp>.json` (PixelForge copies it into the job's
  `inputs/` before printing the job id; the temp dir is removed when the request ends) and starts the usual worker:
  `create model3d --template= --style= --headings= --poses=idle,walk --density= --paint-over|--no-paint-over
  --per-canvas= --key-color= --anchors=<file> --backend=codex --hero=<path>…` (booleans become `--x`/`--no-x`, `hero`
  repeats in anchors order). The worker waits up to 300 s for the job id (create fits and renders every frame); on
  timeout the worker is stopped and the 409 asks to refresh the Library (a partly created job may show as failed).
  model3d runs on this machine only (`backend: codex`); the GPU queue is unchanged.
- **Library** (`Model3dJobPanel`): `outputs.turn` (turn GIF; GIF is now a served job file type), `outputs.hero_compare`
  (hero | render | final), QA badges — `passed`, `part_drift_max_px` vs `drift_limit_px` (default 2),
  `size_drift_max` vs `size_limit` (0.05), `lamp_flipped`, `fringe_px`, `binary_alpha`, `scaling_ok`, paint-over
  accepted/rejected — the part drift table (`qa.part_drift`
  rows, worst first, rows over the limit in red) and the per-frame paint-over table. `job.outputs` also carries
  `mesh` and `fit` (job-relative).
- **Contract** (`packages/contract/src/pixel-studio.ts`): `model3d` in `pixelJobToolSchema`; the `model3d` branch of
  `createPixelJobInputSchema`; `pixelModelAnchorsSchema` (`schema: 'pixelforge.anchors/1'`, optional `template`
  equal to the job's, 1–8 heroes, `image` = upload or job file ref, `yaw_deg` -360..360, `el` 0..90, `ppm` > 0 or
  null, `fit_elevation`, ≥ 3 named anchors `[x, y]`); `pixelModelTemplateListSchema`, `pixelModelFitInputSchema`,
  `pixelMeshSchema` (passthrough), `pixelModelFitResultSchema`; `outputs.turn|hero_compare|mesh|fit`; style
  `camera.az|el`.
- **Shapes where the PixelForge contract doc is silent**, checked against the PixelForge implementation
  (PixelArt_Skorowid_Games `d16c61eb5`): templates output `{templates: [{id, kind, anchors, poses: {name: frames},
  source}], densities, headings}` (a plain `poses` list, a bare list and `anchor_names` are read too); `fit --out <dir>`
  writes `<dir>/fit.json` (`error_px {rms, max}`) and `<dir>/mesh.json` (`hero_pose: [pose, frame]`, vehicles have a
  `rest` pose); `qa.paintover` is `{frames: {<frame>: row}, rejected, painted, accepted}` (a list of rows is read too);
  `qa.part_drift[].max_px` may be null (shown as —); the size limit is `qa.size_limit` (default 0.05).

## Budynek 3D -> sciany (PS-13, owner decision D-250, technology C)

So agents and the owner on PC and VM run the same building pipeline: PixelForge PS-10 `building-guide` and PS-12
`building-faces` / `building-export` (`brinkrunners.building3d/0.1`, PC contract DRAFT), contract docs in the PixelForge
repo (`docs/building-guide.md`, `docs/building-faces.md`, `docs/plan-render3d-c.md`). cezar runs the CLI verbatim and
adds no building rules of its own.

- **Server** (`packages/cezar/src/pixel-studio/pixel-studio-building.ts`): one work directory per building,
  `assets/buildings/<name>/{guide,faces,export,paint,painted}` + `building.json` (`cezar.pixel-building/1`). Each step
  runs `jobcli --json building-* <spec> <tmp>/out …` through `execTree` (process-tree stop on timeout: guide/faces
  120 s, export 300 s), then swaps the new directory in. One building run per project at a time (409), paint queues
  included. Writes never follow a symlink (review #1): `assets`, `assets/buildings`, `<name>` and every written child
  (step dirs, `building.json`, `paint/`, `painted/`, the upload dir) must be real directories/files resolving inside the
  real project; the file route serves only `<real project>/assets/buildings/<name>`. Specs: a listed
  bundled name or an uploaded JSON (`upload:<name>.json`); images: uploads or Library job files (PNG/JPEG/WebP, no
  commas — jobcli joins lists with commas).
- **Paint** (technical decision): PixelForge's `edit` tool takes images up to 256 px, so `paint` cuts every face with
  paint pixels into ≤ 256 px tiles, always inside the PRODUCTION paint mask PixelForge wrote — faces: the faces step's
  `paint-mask.png` ∩ face rect; reference: the export's `<id>.paint-mask.png` (the edit layout's paint area, approved
  facade excluded; copied to `paint/reference-mask.png`). The mask is never rebuilt from guide colours, which an
  approved facade may contain (review #3); an older PixelForge whose export writes no such mask is refused (409).
  Tile + mask become uploads; ONE ordinary `edit` job per tile runs at a time (review #2): `paint` answers with the
  tiles `pending`, a background queue starts the next job only after the previous worker process exited
  (`startJobTracked`), stops one that runs longer than 20 min (tile `failed`, "stopped after …"), records a refused
  start as `failed` and goes on; a restart leaves unstarted tiles `cancelled`. Jobs land in the Library like any
  other. The next export composes finished tiles inside their masks (`painted/faces/` = the faces directory with the
  painted sheet; `painted/reference.png`) and passes them as `--faces` / `--reference` + `--paint-mask`; PixelForge sets
  `provenance: approved` when both pass its PS-19 painted gate. Tiling and composing run in a small Python snippet
  with the PixelForge venv (PIL + numpy).
- **PixelForge revision**: needs pixel-studio with PS-19 (`--paint-mask`, `--faces-mask`) and `<id>.paint-mask.png`
  (branch `feat/ps-13-mcp-building` from `7da2eec`, which merges main `1b227a6`); guide/faces/export work with older
  ones, reference painting and mask flags do not.
- **Web** (`pixel-studio-building3d-form.tsx`, `pixel-studio-building3d.ts`, `pixel-studio-building3d-viewer.tsx`):
  Generate → Tool "Budynek 3D -> sciany": spec (bundled or JSON upload), building name, part; 1. guide (facade,
  yaw, depth, mode; images + roof-visible QA); 2. faces (sheet, face checkboxes, paint style, extra instruction,
  "Paint N faces (Codex)", job list with status); 3. export (approved parts bottom → top, id, `static_check.whole`,
  use painted) → QA badges (roof visible, seams = QA (c)/(d), texel density = 1 texel per view px with depth × 7/8,
  contract §4.3, provenance), three.js preview of the export (tier boxes + cards textured from the atlas, nearest
  sampling, alpha test, orbit, rotate) and "Paint roof in the reference (Codex)".
- **MCP** (PS-19 masks: `paint_mask_path`, `faces_mask_path`): the tools live in PixelForge's own MCP server (`pixelforge/mcp_server.py`), which is exactly what the
  private `pixelforge` MCP entry starts, so cezar needs no change for agents: `building_guide`, `building_faces`,
  `building_export` (PixelForge PS-13, `Skorowid/pixel-studio` branch `feat/ps-13-mcp-building`; arguments and default
  `assets/buildings/<name>/<step>` layout in its `docs/building-faces.md` § MCP). Agents get them once that branch is
  merged and synced into `PixelArt_Skorowid_Games/tools/pixelforge` on the machine.
- **Known limit**: the export validates a painted faces sheet against its own fitted massing; paint the faces of the
  whole building (no part) whose tier heights equal the approved parts, else PixelForge refuses ("faces sheet does not
  match the massing") and the cockpit shows that message.

### Round 2 fixes (Codex re-review of 04cbb363, technical decisions)

- **#1 symlink inside a copied tree**: composing the faces paint no longer copies `faces/` with a recursive `cp`
  (which kept links): `copyRegularTree` refuses the whole copy (400 "symlink in a building path: …") when `faces/`
  or anything inside it is a symlink or special file, before anything is written; each file is created with
  `open` (`O_CREAT|O_EXCL|O_NOFOLLOW`) and written through the handle. The export's `<id>.reference.png` / `<id>.paint-mask.png` copies into `paint/` follow the same rule
  (regular source files only, exclusive create). Tests: an outside PNG linked as `faces/faces.png`, as
  `faces/masks/*.png` and as the whole `faces/` stays byte-identical.
- **#2 a stop that did not finish**: `execTree` and `startJobTracked` failures carry `stopped` (the stop's result) and
  `stop`. A timed-out paint worker, job start, building step or tiles/compose worker whose stop reports surviving
  processes keeps the project's building slot closed (409 "… a PixelForge/paint worker that did not stop is still
  being stopped") and retries the stop every 10 s until it confirms no process is left; only then does the queue start
  the next tile or the slot open. The tile says "stopping its worker did not finish" until then, never "stopped".

### Round 3 fixes (Codex re-review of 5118d430, technical decisions)

- **R2-3 temporary output of a surviving worker**: when a step's worker did not stop, `runStep` no longer removes its
  `.<step>-*` temporary directory in `finally`; the removal is attached to the same retried stop the slot waits for
  and runs only after it confirms no process is left. Test: a surviving writer, directory present while stop answers
  false, gone after it answers true.
- **R2-1 bounded mitigation (race NOT eliminated)**: threat model = a concurrent local process with write access to
  the project directory that swaps a checked directory or file for a symlink while the cockpit works. Node has no
  `openat`, so only a bounded mitigation is possible. Source copies: `open(O_RDONLY|O_NOFOLLOW)`, `fstat` on the
  handle (regular file), data read from the handle, so a source swapped after the lstat is refused (400). Destination
  copies: the parent's `realpath` must lie inside the building directory's real path immediately before the write; the
  file is created with `O_CREAT|O_EXCL|O_NOFOLLOW` and written through the handle; the parent's `realpath` is checked
  again afterwards and on mismatch the cockpit fails (400 "a building path leaves the building directory"), removing
  the file only when its path still is the written inode and still inside the building. The same parent check runs
  before the tiles worker (upload directory), the compose worker (output path) and a step's temporary output.
- **Round 4/5 (R3-1, R3-3, R4-1): which mutations are checked.** `assertParentConfined` (the `realpath` of the
  destination's parent must lie inside the building directory's real path, else 400 "a building path leaves the
  building directory" and the mutation is not performed) runs immediately before: the destination `rm` and, as a separate
  fresh check after the removal, the destination `open` in the copy helper (check before removal, check before open,
  parent re-check after the write), `mkdir` and old-faces removal in the tree copy, the `building.json` temporary write and `rename`, the
  export contract JSON rewrite, the `<step>/` removal and `rename`, the `paint/` and `painted/` `mkdir`, the face-sheet
  output removal, and (round 5) the `mkdtemp` of a step's temporary directory.
  The bootstrap `mkdir` of the `assets`, `assets/buildings`, `<name>` and `assets/pixel-uploads` levels is not preceded by
  `assertParentConfined`: each level gets a per-level symlink check before and the final `realpath` is verified after,
  which detects but does not prevent a creation made through a swapped ancestor.
- **Round 5 (R4-1): temporary-directory cleanup.** Both recursive removals of a step's temporary directory (the
  `finally` path and the deferred removal once a surviving worker's stop is confirmed, which keeps the R2-3 rule)
  run the same parent check first, then (awaited `lstat` and `realpath`, before the `rm`) compare the path with what `mkdtemp` created
  (remembered real path, and dev/ino, not a symlink). If the check fails or the directory is no longer the created
  one, nothing is removed and a warning is logged; a vanished directory is ignored. The check and the removal
  are still two separate steps (see below).
- **What is checked, and when**: only the state of the path at the instant of each check. The source copy additionally
  opens with `O_NOFOLLOW` (final component only) and reads from the handle.
- **What is NOT guaranteed (race not eliminated)**: a concurrent same-user local process can still win the race
  between a check and the following use: (a) swap-and-restore (a parent swapped to a symlink and back around the
  check passes it); (b) an intermediate directory of a source path swapped after its check (`O_NOFOLLOW` covers only
  the last component); (c) the Python workers' own path-based writes (tiles, compose) have no post-check at all;
  (d) the post-write re-check can only report a write that landed outside, it cannot undo it, and the cockpit removes
  a file only when it still is the written inode inside the building (the copy helper's own cleanup). Node's path-based APIs cannot close this; it
  needs directory-handle APIs (`openat`) that Node does not offer. Defence is limited to the threat model of a local
  process that is not racing the cockpit.
- **Open items**: none known beyond the race above; closing it needs `openat`-style handle APIs (redesign, not done).
- Tests (seams `buildingFsHooks`): source swapped after lstat; destination parent swapped before the check; parent
  swapped after the write; R3-1 parent swapped after the source check with an outside file that must survive; R3-3
  building directory swapped before the metadata write; export output directory swapped before the contract rewrite.
  Round 5 (R4-1): building directory swapped before the finally cleanup, and before the deferred cleanup (the outside
  directory of the same name survives); temporary directory replaced by another one (removal skipped); `mkdtemp`
  with a swapped building directory (refused, nothing created outside).

## Tester feedback: animate body/look/motion and palette files (0.7)

Source: pixel-studio `main` f0a1be4 (`pixelforge/jobcli.py`, README "Processing feedback" and body/look/motion).

- **animate** (contract `createPixelJobInputSchema`, tool `animate`) takes five optional fields, mapped by the WORKER:
  `body` → `--body` (`biped|quadruped|flyer|blob`), `look` → `--look` (the character's identity — NOT the
  plate/vehicle `painted|pixel` look, which Pixel Studio does not expose), `motion` → `--motion`, `attachments` →
  `--attachments` (`full|minimal`), `poseGuide` → `--pose-guide` (`on|off`; a string, not a boolean, so the worker
  never writes `--no-pose-guide`). `description` stays accepted as the old name (`jobcli --description` is the alias
  of `--motion`). Absent fields are not sent: PixelForge's defaults (biped, full, on) apply and an older PixelForge
  without these flags keeps working (technical decision).
- **Generate → Animate a character**: Look (identity), Motion (replaces the old Description box), Body type,
  Attachments, Pose guide checkbox. Defaults = today's behaviour; the form sends only values that differ from them
  (`animateFeedbackPayload`).
- **Palette files**: every Palette field (character8, animate, tileset, image, ui, isometric, platformer, tileset47)
  has a "Palette file" input (`.gpl`, `.hex`); the upload becomes `palette: "upload:<name>.gpl|.hex"`, valid with or
  without a style, and the worker passes its realpath-guarded absolute path as `--palette=<file>`. Lospec presets
  stay options only: with a style the form sends no palette unless the user picks one, so PixelForge uses the style's
  project palette (Brinkrunners up to 128 colours per element, D-211). Clearing the style keeps presets and uploaded
  files and drops a style-only palette name.

## Decision T-006 (technical)

Jobs started by agents in a run worktree also land in the project's main library: the MCP entry sets
`PIXELFORGE_JOBS=<project root>/assets/jobs`, so the Pixel Studio page shows them immediately. The owner commits assets
they keep.

## Setup on a machine

```bash
git clone https://github.com/Skorowid/PixelArt_Skorowid_Games ~/ai-projects/PixelArt_Skorowid_Games
cd ~/ai-projects/PixelArt_Skorowid_Games
~/.local/bin/python3.12 -m venv .venv          # any Python >= 3.11 with venv/pip
.venv/bin/pip install -r tools/pixelforge/requirements.txt
(cd tools/pixelforge && ../../.venv/bin/python -m pytest -q)   # 126 tests
```

Then Settings → Pixel Studio: set the checkout path, switch projects on. Codex must be logged in (`codex` on PATH) for
the Codex generator.

## Tests

- `packages/cezar/src/pixel-studio/pixel-studio.test.ts` — config, status, MCP entry, job listing, file guard, GPU sync
  (fake git), and an integration test with the real checkout when present (`PIXELFORGE_HOME`).
- `packages/cezar/src/server/pixel-studio-api.test.ts` — the routes, validation, path traversal, refusal without install.
- `packages/web/src/routes/pixel-studio/pixel-studio-model.test.ts` — sheet parsing, tag playback timing, forms, style
  defaults / references / payload.
- `packages/web/src/routes/pixel-studio/pixel-studio-route.test.tsx` — forms, export, the Style select (options,
  pre-fill, sent fields, read-only style values, None), job style display.
- `packages/cezar/src/pixel-studio/pixel-studio-contract.test.ts` — the job contract incl. `style` and style palettes.
- Style tests: listing parse/cache/failure, reference guard (unlisted names, paths outside `styles/`, symlinks), style
  checks on `POST …/jobs`, and with `PIXELFORGE_TEST_PKG` a real `styles list` + `create --style=<id>` (`params.style.id`).
- model3d: `packages/cezar/src/pixel-studio/pixel-studio-model3d.test.ts` (contract, template parsing/cache/failure,
  request checks, anchors file, fit with a stand-in jobcli, and the worker's flag mapping run by real Python against a
  stand-in `pixelforge` package; with `PIXELFORGE_TEST_PKG` pointing at a checkout with `pixelforge/model3d`, the real
  template list and a real fit of the sedan example heroes from uploads); `pixel-studio-api.test.ts` (templates, fit, job checks, anchors file, GIF);
  `packages/web/src/routes/pixel-studio/pixel-studio-model3d.test.ts` (click → pixel, payload, camera, mesh buffers,
  poses, QA parsing) and `pixel-studio-model3d-form.test.tsx` (form flow, poses, fit, heroes, Library panel).
- building3d (PS-13): `packages/cezar/src/pixel-studio/pixel-studio-building.test.ts` (contract, spec listing, spec
  argument, path rewriting, every CLI flag, exit 1 kept as QA, exit 2 → 409, one run per project, file guard incl.
  symlinks, paint → edit jobs → compose → `--faces`, stale paint dropped, reference refused without the production
  mask, `--paint-mask`/`--faces-mask` forwarding, one worker at a time with the slot held and the time-limit stop,
  symlinked building / buildings root / paint dir refused with outside files unchanged; real Python tiling ≤ 256 px +
  compose inside masks; a real reference paint with a facade containing a guide colour (its pixels survive a careless
  whole-tile edit); with `PIXELFORGE_TEST_PKG` = a checkout with `pixelforge/building/export3d.py`, the real guide → faces →
  tiles → compose → export of a synthetic two-part tower); `pixel-studio-api.test.ts` (routes, validation, file
  headers, traversal, unknown style, hosted 409); `packages/web/src/routes/pixel-studio/pixel-studio-building3d.test.ts`
  (quads and §2 orientation, UVs, bounds, texel density, QA badges, helpers) and `pixel-studio-building3d-form.test.tsx`
  (guide → faces → paint → export payloads, yaw off with a facade, badges, links, no-spec message).
- Tester feedback (0.7): `packages/cezar/src/pixel-studio/pixel-studio-feedback.test.ts` (contract for the animate
  fields and palette uploads, `uploadExtension`/`saveUpload` for `.gpl`/`.hex`, and the WORKER run by real Python
  against a stand-in `pixelforge` package: `--body/--look/--motion/--attachments/--pose-guide`, no new flags by default,
  `--palette=<absolute upload path>`); `pixel-studio-api.test.ts` (palette uploads, animate validation);
  `pixel-studio-model.test.ts` (`animateFeedbackPayload`, palette helpers); `pixel-studio-route.test.tsx` (animate
  fields' defaults and payload, palette file upload, palette file input on the terrain tools).
- Nav/settings expectation lists updated (`nav-items.test.ts`, `app-shell.test.tsx`, `settings.test.tsx`).

## All PixelForge tools (D-021)

Generate supports `character8`, `animate`, `tileset`, `image`, `ui`, `edit`, `isometric`, `platformer`, `interpolate`, `rotate`, `resize`, `vfx`, and `tileset47`. The library recognizes all 13 types and falls back to the sheet or first frame when no preview is available. Interpolation accepts two uploaded or library frames, or a sheet and its JSON from uploads or a finished library job. Rotate and resize accept an uploaded image or library frame. Style controls expose quality (HD by default), outline, shading and detail for pipelines that support them; isometric and platformer also expose edge outline. The edit pipeline has no native style parameters, so the worker updates its generation prompt with PixelForge’s resolved style wording while retaining the edit instruction. PixelForge's UI pipeline internally assumes HD, so the worker resolves the standard-quality style before passing it to that pipeline.

The create worker maps validated inputs to `pixelforge.jobcli`'s parser and `create` function. Files are resolved through upload names or job-relative references, with realpath checks; arbitrary client paths are refused. The configured PixelForge checkout must contain the current 13-tool CLI and export modules.

Finished jobs offer Export to web, Godot or Unity; tileset, platformer and tileset47 also offer Tiled. The fixed output directory is `<job>/export/<format>`, and the API returns job-relative paths. The server rejects unfinished jobs, unsupported Tiled inputs and symlinks in the export directory.

Verification: contract, server/API and web tests cover each added tool, styles, file references and export. Set `PIXELFORGE_TEST_PKG` to the current checkout's `tools/pixelforge` directory to enable the real-CLI integration tests, which use the PixelForge venv at `~/ai-projects/PixelArt_Skorowid_Games/.venv`.

Verification evidence and limitations: [pixel-studio-verification.md](pixel-studio-verification.md).


## HERO80 — 2026-12-05
Autor: Skorowid. Owner-approved efficient production: one active art worker, source/model pilot before series, shared clips with individual proportions/equipment; optional final render after visual validation. Pixel Studio home now supports the standalone engine checkout (mcp_launcher.py + pixelforge/) as well as the legacy game tools/pixelforge layout, both using home/.venv/bin/python. Existing project job locations remain unchanged. The automatic autonomous reminder explicitly identifies itself and cannot revoke an owner pause relayed by a supervisor. This wording is not an engine-level pause detector; use cockpit cancellation after checkpoint to end an active paused session.
Validation: autonomous-nudge.test.ts 23 passed; pixel-studio.test.ts with standalone PIXELFORGE_HOME: 12 passed, 4 skipped. The default legacy checkout failed because pixelforge/jobs.py is absent; standalone integration passed with the real CLI (no generation). Engine render-cache tests in Pixel Studio: 49 passed, 7 renderer-dependent skipped. No production graphics accepted by these tests.

### Bramka eksportu — 2026-12-05
Autor: Skorowid. Decyzja właściciela HERO80: poprawić proces przed dalszą produkcją. `done` nie dowodzi zaliczenia QA: jeśli job.qa zawiera passed, eksport wymaga dokładnie true. Brak pola w starszych narzędziach zachowuje zgodność. Schemat biblioteki nie obsługuje jeszcze model3d; nie jest to wdrożenie jego eksportu. Test pixel-studio.test.ts:13pass4skip; nowy test działa bez instalacji Pythona i potwierdza brak utworzenia eksportu dla false/string/null. Generowanie postaci kontroluje polityka projektu w PixelForge; pozostaje paused.

## Forma production (FORMA-02, 2026-12-04)

Owner: Skorowid. Approved request: add Forma as another production choice and test the integration.
Generate → **Model 3D — Forma** accepts a model name and an editable Forma-Pipe project (a working example is supplied).
Agents can prepare the script; this form does not translate natural language into a model.
It produces a complete named GLB scene, a 512 px isometric PNG preview, the original `.forma` source and geometry JSON
in the existing library. These are 3D assets, not finished pixel-art strips. The existing model3d/paint-over tool is unchanged;
a GLB-to-PixelForge semantic adapter is not provided by this option.

Technical decision TD-FORMA-02: use `forma-3d@0.4.5` (pinned runtime WASM dependency, no runtime downloads) through a
separate Node process, rather than a daemon or a global native executable. This keeps the established TypeScript stack,
works without a Rust toolchain, and does not add a renderer to the browser. The process has a 60 s timeout (SIGKILL),
256 MiB JS heap and 512 MiB maximum WASM memory; one Forma job at a time per cockpit process. Other tools keep their
existing lifecycle. A completed Forma request returns 201 with its terminal status; malformed geometry becomes a failed
library job with the source preserved. Concurrent requests return 409. Invalid input returns 400. The normal local-machine
capability guard and configured Pixel Studio requirement remain in force.

The shared contract adds tool/backend `forma` and optional outputs `model`/`source`. Job input: `code` 1–32000 characters,
`description` 1–200 (default `Forma model`), `size` 256/512/1024 (default 512), `view` quad/front/back/right/left/top/iso
(default iso). Extra controls are rejected. WASM has no host filesystem import bridge. GLB/source downloads use the
existing confined job-file endpoint, with `model/gltf-binary` and `text/plain` MIME. Sprite reprocessing/export are refused
for Forma on the server and hidden in its viewer. Geometry QA is not pixel-art acceptance.

Implementation: `packages/cezar/src/pixel-studio/forma.ts`, shared `pixel-studio.ts` contract, and
`packages/web/src/routes/pixel-studio/pixel-studio-forma-form.tsx`.
Tests: `npm test -- packages/cezar/src/pixel-studio packages/cezar/src/server/pixel-studio-api.test.ts packages/web/src/routes/pixel-studio --maxWorkers=2`.
Real engine checks cover multi-part GLB, PNG dimensions, source preservation, invalid/empty/file-import scripts,
timeout, contention, library parsing, downloads, HTTP integration, remote refusal and form submission.

## Standalone MCP recognition — 2026-12-15
Author: Skorowid. The `106b123e-mob23b` release-only patch is now preserved in source: standalone `<home>/mcp_launcher.py` is managed only when launched with `<home>/.venv/bin/python`, exactly `-I <launcher>`, and stdio type. Legacy tools/pixelforge entries remain supported; unrelated launchers are not adopted.
