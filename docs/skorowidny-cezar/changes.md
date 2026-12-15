# skorowidny-cezar changes

## 2026-12-15 — Preserve release-only sparse worktrees

The deployed `106b123e-mob23b` also contained an uncommitted `git-worktree.js` patch, omitted from SOURCE_SHA. It is now preserved in source and tested. Existing multi-valued local Git setting `cezar.worktreeSparsePath` selects repository-relative directories for new/reattached task worktrees; no setting keeps a full checkout. Cone mode includes root and ancestor files. Invalid paths are refused. `cezar-sparse-pending.json` in per-worktree Git metadata records incomplete sparse checkout; recovery completes it without silently falling back to full checkout. Completed worktrees and local edits are reused unchanged. No project configuration is changed by this update.

Context lookup consumes export lists once, preventing quadratic memory growth on repeated unterminated `export{` sequences. The 2 MiB Git listing cap remains: very large repositories may return unavailable.

## 2026-12-15 — Reintegrated deployment candidate

- Merge the deployed `106b123e` line to preserve Pixel Studio model3d, building3d, motion/palettes and Forma. Resolve documentation and test conflicts by retaining both sides.
- Preserve the deployed `106b123e-mob23b` standalone MCP recognition patch in source with a regression test; its earlier `714f71cc` commit documented it but did not contain the source implementation.
- Correct partial context byte-budget reporting; keep scanning smaller later files. Use a forward-only lexer for malformed quotes and recognize type export lists/const enums. Document JSX/regex ambiguity honestly.
- Deployment requires a fresh Claude review of the exact candidate and successful package/smoke checks. No external telemetry is restored.

## 2026-12-15 — Functional 0.20 backports and local token optimization

- Retain the 0.19 baseline and dispatch cockpit; selectively integrate v0.20 PR monitoring, dispatch accounts, exclusive `init` writes and descriptor-bound launch-key I/O. Source commits are recorded in `fork/upstream.json`. No telemetry, star-count or skills auto-update was restored.
- An unchanged monitored PR spends a bounded check without invoking a model. Changes, probe failures and periodic fallback still wake the task; existing pause and child-supervision behavior is preserved.
- `cezar context "query" --max-chars 4000` provides bounded local TS/JS navigation (tracked files, exported names, imports, direct importers and lines). Common task instructions advertise the command. No uploads, new dependencies or silent removal of conversation context. This is a lexical helper, not a full semantic graph or a measured billing-savings claim.
- [Usage and limitations](context-optimizer.md), [specification](../specs/2026-12-15-functional-upgrade-token-optimizer.md), [verification audit](../audits/2026-12-15-upgrade-token-optimizer.md).

## 2026-12-01 — Pixel Studio building3d: Codex review fixes (PS-13 #1-#4)

- #1: building writes never follow a symlink: `writableBuildingDir` refuses a symlinked `assets`, `assets/buildings`,
  `<name>` and written children (`paint/`, `painted/`, step dirs, `building.json`, upload dir) and checks the real path
  is `<real project>/assets/buildings/<name>`; the file route serves only that real directory.
- #2: paint jobs run one at a time: a background queue starts the next `edit` job only after the previous worker
  exited (`startJobTracked`), stops one after 20 min, and holds the project's building slot until the last ends.
- #3: the reference is painted only inside the export's production paint mask `<id>.paint-mask.png` (PixelForge
  PS-13 `7da2eec`), never a mask rebuilt from guide colours; tested with a facade containing a guide colour.
- #4: export forwards PS-19 `--paint-mask` (the mask the reference was painted in, or `paintMask`) and `--faces-mask`
  (`facesMask`); MCP `building_export` gains `paint_mask_path` / `faces_mask_path`.

## 2026-12-01 — Pixel Studio: "Budynek 3D -> sciany" (PS-13, D-250, technology C)

- New Generate tool and API (`/pixel-studio/buildings/{specs,guide,faces,export,paint}`, `buildings/:building[/file]`):
  PixelForge PS-10 `building-guide` and PS-12 `building-faces` / `building-export` (brinkrunners.building3d/0.1) on one
  work directory `assets/buildings/<name>/`, local machine only, one run per project, every call through `execTree`.
- Faces are painted by ordinary Codex `edit` jobs per ≤ 256 px tile (style `brinkrunners-city-v0` by default); the next
  export composes the finished tiles and passes them to PixelForge (`--faces`, `--reference`).
- QA badges (roof visible, seams, texel density, contract §4.3, provenance) and a three.js preview of the export.
- MCP tools `building_guide`, `building_faces`, `building_export` are added to PixelForge's own MCP server (pixel-studio
  branch `feat/ps-13-mcp-building`), which the private `pixelforge` entry already starts.
- Contract: `pixelBuilding*` schemas in `packages/contract/src/pixel-studio.ts`; BACKWARD_COMPATIBILITY.md lists the routes.

## 2026-12-01 — Pixel Studio: Codex re-review B1/B2 (late orphans, late success)

- Every PixelForge run gets `CEZ_PIXEL_TREE=<uuid>` in its environment; `treePids` finds descendants of the run and every
  process carrying that marker, so a process started after the first scan that leaves the group and is orphaned is still
  found. `stopProcessTree` keeps every PID it has seen, re-sends SIGTERM to newcomers on each 50 ms rescan, then SIGKILLs
  on every rescan until nothing is left (re-review B1).
- `startJob` ignores worker output once the timeout has fired: a job id printed while the worker is being stopped no
  longer turns the 409 into a success; the anchors temp dir goes only after the stop finished (re-review B2).
- Tests: orphaned late grandchild (new session, ignores SIGTERM, parent exits at once) is dead after the 409; late
  job-id line still gives 409. Mutation check: without the marker the orphan test fails, without the guard the late
  success test fails.
- Verification: `npm run typecheck` PASS; `vitest run src/pixel-studio` 49 passed with `PIXELFORGE_TEST_PKG` = PixelArt
  `main` `216ab9d01` `tools/pixelforge` (adds model3d character-chunky template and occlusion QA on top of `e4bbfce87`).

## 2026-12-01 — Pixel Studio: timeouts stop the whole PixelForge process tree (Codex review B1)

- `startJob` spawns the worker in its own process group; on the create timeout `stopProcessTree` sends SIGTERM to the
  group and to every descendant found in `/proc` (also ones in another session, like Chromium), waits 5 s, then SIGKILL,
  and only then answers 409. The message says whether the tree was confirmed stopped.
- The other PixelForge calls (`process`/`collect`, export, `styles list`, `model3d templates`, `model3d fit`) use
  `execTree`, the same group + tree stop on timeout, with execFile-like `stdout`/`stderr` on errors. Only `git` still uses
  execFile.
- Tests (`pixel-studio-model3d.test.ts`): a worker that ignores SIGTERM and starts a grandchild plus a `setsid` grandchild;
  after the 409 / execTree timeout none of the three PIDs is alive; anchors temp files are gone.
- Verification: `npm run typecheck` PASS; `vitest run src/pixel-studio` 47 passed with `PIXELFORGE_TEST_PKG` = a clean
  `git archive` of PixelArt `main` `e4bbfce87` `tools/pixelforge` (model3d + style profiles; this is the PixelForge
  version to install against; `8f6667f9f` below was the pre-merge candidate with the same PixelForge files for model3d).

## 2026-12-01 — Pixel Studio: Style + "Model 3D -> klatki", review fixes N1–N5 (D-206)

Branch `feat/pixel-studio-model3d` (Style select `68709e5a`, model3d tool `0e66b680`, these fixes on top). Review:
`docs/skorowidny-cezar/pixel-studio-install-review.md` (branch `review/pixel-studio-install`); feature: [pixel-studio.md](pixel-studio.md).

- N1: the model3d anchors file (absolute paths of this machine) is written to a temp `cez-pixel-anchors-*` dir, not
  `assets/pixel-uploads/`; PixelForge copies it into the job's `inputs/` before printing the job id, and the temp dir is
  removed when `POST jobs` returns.
- N2: when PixelForge does not create the job in time (300 s model3d, 30 s otherwise) the worker is stopped and the 409
  asks to refresh the Library, so no job appears after the error.
- N3: a failed `styles list` / `model3d templates` is cached for 15 s like a listing: no new Python per refresh.
- N4: one `model3d/fit` at a time per project; a second gets 409 until the first ends.
- Tests (`pixel-studio-model3d.test.ts`, `pixel-studio-api.test.ts`): new N1–N4 cases fail on `0e66b680` and pass here.

### Verification (2026-12-01, fresh `npm ci` in the task worktree, Node 24, WSL)

| Gate | Result |
|---|---|
| `npm run typecheck` (contract, client, server, web with `three`, release) | PASS |
| `npm test` (full, `--maxWorkers=8`) | 876/906 files, 14225 passed, 70 failed, 27 skipped (406 s). The 26 files unrelated to Pixel Studio rerun alone (`--maxWorkers=4`): 22 PASS, 6 failures left in `git`, `git-changes`, `checkout`, `open-in-app` — machine git config (`insteadOf git@github.com:`, `/usr/bin/gh` helper) and WSL path; files not touched by this branch. The 1 Pixel Studio failure (API test still expecting `pixel-uploads`) fixed; Pixel Studio suites 48 passed / 7 skipped |
| `npm run test:unit` | PASS — 50 |
| `npm run build` incl. `check:pack` | PASS — 1304 files, 186 under `web/dist` (`three` in its own lazy chunk) |
| `npm run test:package` | PASS — 34 |
| Real PixelForge (`PIXELFORGE_TEST_PKG` = PixelArt `origin/pc/line-candidate` `8f6667f9f` `tools/pixelforge`, `.venv`, renderer3d `node_modules` linked; `renderer_ready()` → `None`) | PASS — 8 files, 103 passed, 0 skipped (Pixel Studio server + web suites) |

## 2026-11-27 — Runner tests used the real CLIs; a restart could resume a task twice

- `packages/cezar/vitest.setup.ts` imported the usage-limit monitor at the top (0192afa4). A module the setup file imports loads before a test file's `vi.mock`, so every runner it pulled in kept the real `node:child_process`: the claude/junie SIGTERM-escalation, EPIPE, provider-list, config and fallback suites spawned real CLIs instead of their fakes and failed on CI and here alike (11 of the 13 red files). The import now happens in `beforeEach`.
- A disposed `RunManager` could still pump (a late store event or await) and re-arm a usage-limit resume, so after a restart the old and the new manager both resumed the task. `armAutoResume()` now does nothing once disposed (a guard on the whole `pump()` made the fallback suite flakier and was dropped). The `auto-resume` retry-budget cases failed about every second run before and passed 5/5 after.
- **Tests started real agents.** With the setup bug, and wherever a runner suite's spawn mock fell through, `npm test` started the real CLIs with `do it` in the repository: on 2026-11-27 an `opencode serve` from a test run edited two test files in the task worktree for 17 minutes (its edits were reverted). `vitest.setup.ts` now refuses to spawn any agent CLI (claude, codex, opencode, pi, omp, junie, cursor-agent, gemini, kimi, agy, copilot) by name or existing path; a missing path still fails as ENOENT, and `CEZ_*SMOKE*=1` opts out. Guard test: `src/test-guards/real-agent-cli-guard.test.ts`.
- `agent-fallback-run.test.ts`: the teardown hook gets 30 s, since it waits up to 20 s for runs to stop. The suite is still occasionally flaky ("runs to stop" timing out after cancel); not fixed yet.
- `usage-identity.test.ts` follows the fork's design (every Codex stream feeds the limit monitor) and still pins #1340: no identity probe, nothing stored.

## 2026-11-27 — Issues #1–#4 (review by Marcin Biszczanik)

Owner's decisions (2026-11-27): `maxParallel` stays 16, but a new task waits until there is room; the 0.19.0 merge is a full integration and the 0.20.0 merge was reverted because of errors; Codex full access for `pixelart-skorowid-games` is approved; `ai-projects` stays registered, because tasks must be able to use the other repositories; CI is enabled after the inherited publishing workflows are gone.

- **#1 memory.** A queued task starts only when the tightest memory budget (host or cezar's cgroup) has `CEZ_ADMIT_MEMORY_GB` (default 4) GB for it and for every task admitted in the last 30 s; otherwise it waits as "Waiting for memory" (new `queueWaitReason` kind `memory`) and is re-checked every 15 s. With nothing running it always starts. Agents and check steps get `oom_score_adj` 500 (`core/oom-preference.ts`), so the kernel prefers them to the cockpit. [agent-resource-discipline.md](agent-resource-discipline.md) no longer promises that `OOMPolicy=continue` isolates tasks. The service gets `MemoryHigh=28G`, `MemoryMax=32G`, `OOMPolicy=continue` (drop-in `memory.conf`).
- **#2 upstream baseline.** `fork/upstream.json` is on the verified v0.19.0 tag (`7225a3db`) with a `deviations` list (telemetry removal `5f1ffab4`; v0.20.0 merged in `e7ce920c` and reverted in `90c72ca9`, whose commits are still ancestors, so the next integration must revert the revert or pick the range). `upstream_report.py` compares from the merge-base, so release tags on separate branches work, and says to fetch tags when one is missing. Procedure: [upstream-maintenance.md](upstream-maintenance.md).
- **#3 CI.** Only `ci.yml` (PR and push on `skorowidny/main`, `contents: read`, no secrets, no publishing), `codeql.yml` and `skorowidny-foundation.yml` (fork tools only; the removed Scrum example is gone) remain. The tests of the deleted release workflows are removed.
- **#4 isolation.** [security-model.md](security-model.md) records that nothing separates projects on this machine, for any runner, and what real isolation would take.

Verification: see the commit messages; memory admission and OOM tests fail on the previous code.

## 2026-11-24 — Animation reference size and weapon

Animation defaults to the reference frame size when size is omitted, and accepts an optional weapon and description (D-023/D-024). Pixel Studio exposes these fields; the worker forwards them to PixelForge.

## 2026-11-24 — testy ustawień i archiwizacji

Zaktualizowano oczekiwania testów do usunięcia telemetrii: sekcja Privacy oraz pole `surface` nie są już częścią interfejsu. Test archiwizacji nadal sprawdza projekt właściwy dla wiersza.

## 2026-11-24 — Edit keeps the original style unless style controls are given

Review of the all-tools panel: the worker rewrote every edit prompt, dropping "Match the original style perfectly" (against PixelArt_Skorowid_Games FRD-011). The override is removed; PixelForge (`2083ad6`) now restyles an edit only when outline/shading/detail are sent explicitly. New test: an edit without style controls keeps the original-style instruction. Verification: pixel-studio, pixel-studio-api, web pixel-studio, dispatch, meshy 108 PASS; with `PIXELFORGE_TEST_PKG` the real-PixelForge suite 15/15 PASS; `npm run build` with `check:pack` PASS.

## 2026-11-24 — Pixel Studio: all PixelForge tools (D-021)

Pixel Studio can create jobs for all 13 PixelForge pipelines, with style controls, safe file references, previews and finished-job exports for web, Tiled, Godot and Unity. The worker uses the PixelForge job CLI as the source of truth. Tiled export is limited to tilesets. Requires a PixelForge checkout with the current 13-tool CLI. Details and test setup: [pixel-studio.md](pixel-studio.md); [verification](pixel-studio-verification.md).

## 2026-11-23 — Children in flight per task: 4 → 8

Owner's decision (2026-11-23, PixelArt_Skorowid_Games D-015, Q-010): `DISPATCH_MAX_IN_FLIGHT` is 8. The composer's per-task `inFlight` picker follows the constant (1..8) and may still lower it; children parked in `waiting` still count.

Verification: `dispatch/engine.test.ts`, `dispatch/prompts.test.ts`, `workflows/dispatch-engine.test.ts` (ninth child refused) 62 PASS; web `prompt-templates`, `new-task*` 279 PASS.

## 2026-11-23 — Pixel Studio (PixelForge pixel-art tools)

Owner's decision (2026-11-23, PixelArt_Skorowid_Games D-003/D-008): cezar gets every function the local PixelLab-style workflow needs. New: Settings → Pixel Studio (PixelForge checkout path, per-project `pixelforge` private MCP server), project page `/pixel-studio` (job library with a pixel-exact sprite/animation player, generation panel for 8-direction characters, animations and tilesets on Codex or the GPU cezar, GPU queue sync), API under `/workspace/pixel-studio` and `/p/:projectId/pixel-studio`. The Meshy `mcp.local.json` writer moved unchanged to `core/private-mcp-write.ts` and is shared. Details: [pixel-studio.md](pixel-studio.md).

Verification: see pixel-studio.md "Tests"; the 2 `agents-section` and 5 `settings` failures exist on `skorowidny/main` before this change (fork removed the privacy section; branch-naming test), none new.

## 2026-11-18 — Skill excludes on git older than 2.31; deploy notes match this machine

`excludeFromGit` (`skills-remote.ts`) asked `git rev-parse --path-format=absolute --git-common-dir`. git 2.30.2 (this machine) has no `--path-format` and echoes it back, so the exclude for a provisioned skill was written to `<process cwd>/--path-format=absolute⏎.git/info/exclude` instead of the repository. It now asks `--git-common-dir` and resolves the answer against the repository root. The deploy and rollback sections of [telemetry-removal.md](telemetry-removal.md) now describe the real layout here (`cezar-local` → `releases/<sha>`, one drop-in), and step 1 cleans `dist` before the build.

Verification: new `excludeFromGit` case (main checkout + linked worktree) fails on the previous code, which recreated the stray directory, and passes with the fix.

## 2026-11-18 — Tests never inherit another cezar's CEZ_* variables

Owner's decision (2026-11-18): every cezar keeps its own `CEZ_*` variables, so nothing leaks between instances. `packages/cezar/vitest.setup.ts` now removes EVERY inherited `CEZ_*` (the hand-kept list missed `CEZ_ARTIFACTS_DIR`, server config like `CEZ_CODEX_FULL_ACCESS_PROJECTS` reaching agents through `process.env`, …); only real-CLI smoke opt-ins (`CEZ_*SMOKE*`) stay. A `TMPDIR` inside `~/.cezar` (a cockpit's agent temp) is moved to `/tmp` like one inside a git work tree, so the sandbox home no longer trips the write guard.

Verification, run as an agent of the live cockpit with its env as is: full `npm test` 80 → 26 failing files (10 workers); the 26 rerun on 3 workers: 15 fail with the change, 17 without (`agent-fallback-run`, `auto-resume` fixed), none new. The 15 left are this machine (git 2.30.2 has no `--path-format`, WSL interop, SIGTERM escalation, installed Junie). `typecheck`, `build` with `check:pack`, `test:unit` 50/50 PASS.

## 2026-11-18 — Telemetry, star count and skills auto-update removed; fork stays on 0.19

Owner's decision (2026-11-18): the fork stays on the 0.19 line, and nothing in it may send data to Open Mercato or fetch and run code from them on its own. The code is removed, not switched off. Details, verification and the deploy hand-off: [telemetry-removal.md](telemetry-removal.md).

| Removed | Where |
|---|---|
| Opt-in telemetry to `stats.openmercato.cloud`: usage events, error reports, daily ping, consent bar, Settings → Privacy, `cezar telemetry`, the `x-cezar-sid` device id, `/api/v1/telemetry/*`, `CEZ_TELEMETRY*`, `DO_NOT_TRACK` handling | server, CLI, contract, cockpit, CI release workflows |
| Desktop shell error reports (`telemetry.rs`, "Send error report") | `packages/desktop` |
| GitHub star count (`/api/v1/star-count`, ⭐ chip, star-ask banner line) | server, contract, cockpit |
| Open Mercato skills auto-update (`npx skills` run on its own, `/api/v1/workspace/skills-update*`, the Skills setting, `CEZ_SKILLS_AUTO_UPDATE`) | server, contract, cockpit |

The upstream 0.20 merge was reverted on `skorowidny/main`, not rewritten: the owner keeps 0.19 in production. `webhooks/transport.ts` no longer passes `maxRedirections`, so it typechecks against undici 6 and 7; redirects are still never followed.

## 2026-11-18 — Codex without sandbox per project

Owner's decision (2026-11-18): Codex in project RobocraftWars works without the quarantine sandbox and without write blocks. New server variable `CEZ_CODEX_FULL_ACCESS_PROJECTS` (comma-separated project ids, matched against the run's `CEZ_PROJECT_ID`): a listed project's Codex runs get `danger-full-access` + approval `never` (upstream's policy), no `auto_review`. Other projects keep the reviewed `workspace-write` policy.

Verification: `codex-app-server-runner.test.ts` 39 PASS (2 new). `typecheck:server` reports the same 209 errors with and without the change (other files).

## 2026-11-11 — Upstream 0.19.0 merged

Merged `v0.19.0` from open-mercato/cezar. Fork priorities kept where the two meet:

| Area | Resolution |
|---|---|
| Codex sandbox | Upstream's `codexThreadOverrides` now applies the fork's reviewed-execution policy; the run's artifacts directory (HTML artifacts) is always a `workspace-write` writable root, since the fork always runs in that sandbox. |
| OpenCode 2.x | Upstream's runner (#1826) replaces the fork's own 2.x driver; the fork's version only served the removed Scrum module. |
| Task index | Upstream's per-record salvage of `runs.json` reads through the fork's external prompt files (`systemPromptRef`). |
| Transcripts | Upstream's agent fallback checks a failed step's output with a bounded backwards read (`findLastEventSync`) instead of reading the whole transcript. |
| Agent instructions | Upstream text plus the fork's `## Resources (cezar)` rules. |
| Settings | Meshy AI and upstream's Transfer section both in Global settings. |

Verification: `npm run typecheck`, `npm run build` PASS; Meshy, Codex/OpenCode runners, run store, memory guard, settings and contract-parity suites 828 PASS.

## 2026-11-08 — Codex reviewed execution moved from a hand patch into source

Owner-approved (2026-11-08). The fork's Codex execution policy, previously applied as a manual patch to the built runner, now lives in source as `codexExecutionPolicy` (`packages/cezar/src/core/codex-app-server-runner.ts`), applied on `thread/start`, `thread/resume` and `thread/fork`:

| Setting | Upstream | This fork |
|---|---|---|
| `sandbox` | `danger-full-access` (`workspace-write` with `CEZ_CODEX_NETWORK=0`) | `workspace-write` |
| `approvalPolicy` | `never` | `on-request` |
| `approvals_reviewer` | — | `auto_review` |
| sandbox network | — (off with `CEZ_CODEX_NETWORK=0`) | on; `CEZ_CODEX_NETWORK=0` turns it off |

With `CEZ_CODEX_NETWORK` unset (or anything but `0`) the runner keeps sandbox network on; `0` turns it off.

**Before deploying a release built from this:** an environment that sets `CEZ_CODEX_NETWORK=0` now really turns the sandbox network off. `.env.example`, `docs/reference.md` and the agent-runners docs page describe the new default.

Verification: `npm run typecheck`, `npm run build` PASS; Codex runner suites 121 PASS, 25 of them fail against the previous runner (the mock now rejects any other policy); in the wider suites the same 11 tests fail with and without this change (provider gating, dispatch, run overrides).

## 2026-11-07 — Meshy AI in the cockpit's global settings

Owner's request: connect Meshy from the cockpit, in the global settings, like the other tools. New section Settings → General → **Meshy AI**: machine state (server, key file present and private, download directory, problems with their fix) and one switch per registered project that adds or removes the private `meshy` MCP entry (the same entry as `meshy_mcp.py register`). The key stays terminal-only. New workspace-level routes `GET /api/v1/workspace/meshy` and `PUT /api/v1/workspace/meshy/projects/:projectId` (`{ connected }` only), contract `packages/contract/src/meshy.ts`, inventoried in BACKWARD_COMPATIBILITY.md §2; writes refused on a hosted cockpit. Details: [meshy-integration.md](meshy-integration.md#in-the-cockpit-settings--general--meshy-ai).

### Verification

| Check | Result |
|---|---|
| `npm run typecheck` (all workspaces), `npm run build` with `check:pack` | PASS |
| `npm test -- packages/cezar/src/meshy packages/cezar/src/server/meshy-api.test.ts packages/web/src/routes/settings/meshy-section.test.tsx packages/web/src/routes/settings/settings.test.tsx` | 67 PASS; every audit regression case fails on the code before its fix |
| Route inventory, versioned surface, typed bodies, route parity, data gitignore, `contract-parity.workspace` (type-level, both directions) | PASS |
| `npm test -- packages/web/src/routes/settings` | all PASS except 2 in `agents-section.test.tsx`, which fail identically on the commit before this change |
| Built server on a sandbox `CEZ_HOME` (port 47999, `CEZ_DRY_RUN=1`), headless Chromium | section rendered with the real machine state, no console errors; switching a project on in the browser wrote the entry (`0600`, git-ignored) and `meshy_mcp.py check --project` accepted it (28-tool handshake) |

Not run: the full `npm test`, `test:unit`, `test:package`, `test:e2e`.

Codex audit (read-only), verdict `changes` (no CRITICAL/HIGH), all fixed: a hosted cockpit no longer sees local paths (download directory, paths in diagnostics); writes go through a symlinked `mcp.local.json` to its target; an entry with a malformed `env` counts as custom and is never deleted; `"mcpServers": null` counts as broken; first creation is an exclusive link; `python3` lookup matches `shutil.which` (executable file, absolute PATH entries); one switch acts at a time; the copy names the runners that get the tools.

Second Codex audit of these fixes, verdict `changes`, fixed: hosted diagnostics now use fixed wordings instead of regex redaction (a path with spaces leaked a fragment; a JSON parse error could quote the file); first creation falls back to check-then-rename on filesystems without hard links; the temp file stays in the project's ignored `.ai/cezar/` even for a symlink elsewhere, and a symlink target on another filesystem is refused untouched (third audit: an in-place write could leave it half-written). 67 tests PASS; the 4 new regression cases fail on the previous code.

## 2026-11-07 — Meshy downloads go to ~/ai-projects/mesh_outputs

Owner's decision (M-3): Meshy downloads are saved in `~/ai-projects/mesh_outputs/`. New `set-output --dir` makes the server's `work/meshy_output` a symlink to it; the server's cwd stays the private `work/`, so no `.env` from the output directory is loaded. Codex audit (verdict `changes`, fixed): a damaged `output.json` no longer blocks runs, and a refused `set-output` no longer saves the setting; the link is swapped atomically. Verified: 37 tests PASS (5 new); a Node write to `<work>/meshy_output/…` from the real `work/` landed in `~/ai-projects/mesh_outputs/`; `check` reports the target and still completes the 28-tool handshake.

## 2026-11-07 — Meshy AI 3D generation as a private MCP server

Meshy is a 3D generation API, not a coding agent, so it cannot be a runner. It is attached as a private MCP server of a project (`.ai/cezar/mcp.local.json`), which every runner with an MCP channel already receives. Meshy's official server `@meshy-ai/meshy-mcp-server` is installed at a pinned version, with the key in one `0600` file outside every project, and a launcher that pins the API host so a repository `.env` cannot redirect the key. Setup, costs, safety and open decisions: [meshy-integration.md](meshy-integration.md). No cezar runtime code changed; no project is registered by this change.

### Verification

| Check | Result |
|---|---|
| `python3 -m unittest test_meshy_mcp test_upstream_report` (in `fork/tools`) | 32 tests PASS; the regression cases for the first audit's fixes fail against the first commit |
| `install` of 0.6.9 into a sandbox `HOME` and into the real one | installed; after the audit, `npm ci` from the reviewed lockfile |
| Repository `.env` with `https_proxy`, `MESHY_API_HOST` at a dead port and `NODE_TLS_REJECT_UNAUTHORIZED=0`, Claude run | request still reached Meshy (401): the `.env` is not loaded |
| `check` (MCP handshake over stdio, no credits) | 28 tools |
| `check --balance` with an invalid key | Meshy 401, reported without the key |
| Claude Code `--mcp-config` + `--allowedTools mcp__meshy` in `dontAsk` | the agent called `meshy_check_balance`; Meshy answered 401 |
| OpenCode 2.2.5 `opencode serve` with `OPENCODE_CONFIG_CONTENT` | `GET /api/mcp`: `meshy` `connected` |
| Codex `mcp_servers.meshy` override | `enabled` |
| `npm run typecheck`, `npm run build` with `check:pack` | PASS |

Codex audit (`codex exec`, read-only), verdict `changes`, all fixed: a repository `.env` could intercept the key through a proxy with TLS checks off (HIGH; the server now never runs in the worktree); transitive dependencies were unpinned (lockfile + `npm ci`); temp file name escaped cezar's ignore pattern; `install` from the installed launcher failed half-way; lost updates on concurrent edits (stale-write check); `check` reported a broken entry as registered; unhandled errors and an undrained stderr in the handshake.

Second Codex audit (of the fixes), verdict `changes`, all fixed: `--output-dir` removed, because a `.env` written into that directory after the check would still be loaded (the server now always starts in its private `work/`, re-checked as a real `0700` directory of the user); each install goes to a fresh directory, so a failed reinstall cannot break the one in use; first registration is an atomic create-if-absent; `check` validates `env` like cezar and passes it to the handshake; malformed JSON-RPC replies are reported instead of raising.

Not exercised: a real key and a real paid task (no key bought yet), `junie` and `copilot` (not installed), the cockpit editor for the file.

## 2026-11-03 — Codex takes over when OpenCode cannot do the work

By the owner's decision, Codex now takes the role of OpenCode in Scrum: the coordinator's thread and the agents, before starting and after a real failure. Rules and open choices: [scrum-coordinator.md](scrum-coordinator.md#codex-takes-over-when-opencode-cannot-do-the-work). Unchanged: no automatic retry of a failed attempt, human approval, no automatic Done.

Also: read-only OpenCode 2.x runs now refuse reads outside their directory; the author's message is no longer shown twice after a hand-over; `origin/upstream-main` moved to `v0.18.0`.

### Verification

Test suites stay paused: `npm test`, `test:unit`, `test:package`, `test:e2e` NOT run, no tests added, `scrum.test.tsx` still stale.

| Check | Result |
|---|---|
| `npm run typecheck`, `npm run build` with `check:pack` | PASS |
| Sandbox with a simulated broken OpenCode and real Codex | OpenCode thread failed at start; Codex answered the same message; the conversation continued on Codex through a restart with BRD and FRD, approval by chat, item and Sprint |
| Same sandbox, implementer configured for OpenCode | Attempt failed and was NOT retried; the coordinator asked; "try again" ran on Codex |
| Change sent while that attempt ran | `forward-pending`, then `forwarded`, and the committed code reflects the change |
| Real OpenCode 2.2.5, read-only rules | Read outside the directory refused, no write or shell tool available |
| Real OpenCode 2.2.5, `permission.asked` | Observed; the shape matches the runner's reading; reply accepted (204) |
| Real OpenCode in a directory without git | Coordinator answered |

Not exercised: a real usage limit on OpenCode (simulated failure was a server that would not start; `session.retry.scheduled` never seen), a real lost login, and the return to OpenCode after the hour. The takeover UI text was not viewed in a browser.

## 2026-11-03 — decision Q3

The owner decided that a cited quote is sufficient to approve a backlog item. This confirms existing behaviour; no code changed.

## 2026-11-03 — upgrade to upstream v0.18.0, OpenCode 2.x runner, coordinator verified live (OC-1)

**Upstream:** merged the verified release tag `v0.18.0` of `open-mercato/cezar`, commit `0d801132ecc4a628e650c4cc1b5072e5d256ff15`. Verified with `gh release view` (published, not draft or prerelease), the GitHub tag ref API and `git ls-remote`; the commit's `packages/cezar/package.json` says `0.18.0`. Its parent line is 13 commits over the fork's earlier base `eb157816`. No file conflicted and no fork file needed adaptation; `fork/upstream.json` records the new baseline. Behaviour to know from upstream: onboarding for first-run users, OpenCode native question cards, and vault key changes (new keychain keys are unreadable by older binaries).

**OC-1 resolved without changing OpenCode:** the runner now also drives the OpenCode 2.x server API (`opencode-v2-events.ts`, `opencode-server-runner.ts`). It detects 2.x from `GET /api/location`; 1.x keeps its path. Each server gets a random Basic-auth password that stays between cezar and that child. Continue resumes the persisted 2.x session when it is still in the same directory. On 2.x, read-only runs get session rules that remove edit, write and shell, so the coordinator and consultants are read-only by enforcement rather than instruction alone (reading outside the project is not blocked by these rules).

**Found by a real conversation and fixed:**
- A document cited by its code (`BRD-1`) was refused; it now resolves by code as well as id.
- A model can report success for an operation cezar refused. Refusals now appear in the conversation as cezar notices, and `INDEX.md` lists what the last turn had refused. The coordinator is told to word operations as requested, but wording is the model's; the notice is the guarantee.
- After a restart the engine's own resume prompt was shown as the author's message and could have backed a quote. Engine resume prompts are now internal, like agent results.
- Coordinator messages rendered as raw Markdown; they now use the cockpit's Markdown renderer.

### Verification

Test suites stay paused at the user's request: `npm test`, `npm run test:unit`, `npm run test:package`, `npm run test:e2e` were NOT run, and no tests were added. One expectation in `opencode-server-runner.test.ts` was reworded to the new message, unrun. `scrum.test.tsx` was already stale.

| Check | Result |
|---|---|
| `npm run typecheck`, `npm run build` with `check:pack` | PASS |
| Runner against real OpenCode 2.2.5 and the configured Gemini model | Two turns in one session, shell tool, usage and cost events, question form with its answer returned, unknown model reported as an error |
| Built server, sandbox `CEZ_HOME` and repository, real OpenCode and Gemini, no dry run | Initial questions asked, nothing invented; BRD and FRD drafted; first split refused until approved; approval by chat; ×3 estimate stored; Sprint planned inside constraints; consultation, implementation and review ran as real runs and their results returned to the coordinator; screenshot verified with hash; preview link probed, cockpit self-link refused; `.py` file rejected with its reason; stale revision 409; no item reached Done on its own |
| Restart with an implementation running (same sandbox) | `cezar restarted — resuming the interrupted task`, same OpenCode session id, work finished |
| Headless Chromium on the new views | Readiness, Documents with one opened, Agents and results, Backlog, Sprints and Product settings rendered with no page or console errors; coordinator Markdown (lists, bold, inline code) rendered, with no raw `**` in its messages |

Not exercised: retry instructed through chat after a real failure, a forwarded change delivered to a live OpenCode run, a usage-limit hold on 2.x (`session.retry.scheduled` shape read from the binary, never seen), a real permission prompt on 2.x (none appeared), subtask rendering (child sessions are not shown). The run stack on other runners (Claude, Codex) received only the upstream merge, no live check here.

## 2026-11-03 — product coordinator on OpenCode (SCRUM-COORD-01)

The project's Scrum chat becomes one persistent OpenCode coordinator that assists the human Product Owner. Specification, DoR per slice, the Scrum/extension split and limits: [scrum-coordinator.md](scrum-coordinator.md).

- **Coordinator:** the thread runs on OpenCode, with the model resolved from the project's configured OpenCode choice; no model name is hardcoded. An older Codex thread stays readable. A missing OpenCode is reported up front.
- **Initial readiness gate:** on a new project cezar refuses the first decomposition until the initial questions are handled, and the author has approved a minimum BRD and FRD in Markdown. Existing backlogs keep working without it.
- **Documents as memory:** versioned, hashed Markdown (BRD, FRD, stories, decisions, context packets, agent results), approval of one exact version, item traces that block on a changed baseline, a compact `INDEX.md` and per-item cards.
- **Planning:** Sprint Goals and dates may be planned by the coordinator only inside constraints the author agreed. This supersedes the earlier manual-only Sprint rule. Estimates keep a base and a deterministic ×3 buffered value, shown as uncertain.
- **Agents:** consultations, implementation attempts and reviews are real runs on configurable runners and models. Their persisted results return through a durable inbox into the coordinator's thread and leave it only once the coordinator answered. Agent output can never be quoted as the author's decision.
- **Results:** declared screenshots and files are verified and copied with a hash; preview links must be local and are only probed or linked. Anything else is recorded as rejected with the reason.
- **Cockpit:** new Readiness, Documents, and Agents and results views; estimates on items and Sprints; coordinator and agent settings under Product settings.

Unchanged: business approval by the human, no automatic Done, retry only on the author's explicit chat instruction, durable forwarding to active runs, dependencies, the revision guard.

Code: `packages/contract/src/scrum.ts`, `packages/cezar/src/scrum/` (`coordinator-state.ts`, `documents.ts`, `context.ts`, `artifacts.ts`, `work.ts` are new), `packages/cezar/src/server/scrum.ts`, `server.ts`, `packages/web/src/routes/scrum/`, `packages/web/src/api/scrum.ts`.

The first entry above records the blocker this commit left (OC-1) and its resolution.

### Verification

Test suites remain paused at the user's request: `npm test`, `npm run test:unit`, `npm run test:package` and `npm run test:e2e` were NOT run, and no tests were added or updated. The existing `scrum.test.tsx` is stale (it clicks the removed "Add PBI" button and mocks only part of `@/api/scrum`). Contract-parity and route-inventory tests were not run against the new routes.

| Check | Result |
|---|---|
| `npm run typecheck` (contract, client, server, web, release) | PASS |
| `npm run build`, including `check:pack` | PASS — 1151 files, 176 under web/dist |
| Throwaway script on synthetic data with a fake run store (not committed) | 54/54 as expected: gate refusals and passage, code fences inside a document, version-exact approval, exact ×3, Sprint planning inside and outside constraints, one queued run, artifact verification (real image accepted; fake image, traversal, symlink, missing file, `file:`, remote URL refused), one report per result, one automatic review, consultation cap, inbox held, handed over, kept when the session dies, resent after the author spoke, removed once answered, agent text refused as the author's quote, changed baseline blocks an item, server-owned fields kept, legacy state unaffected |
| Built server, sandbox `HOME`/`CEZ_HOME`, temporary repository, `CEZ_DRY_RUN=1` (mock agents through the real RunManager) | Boot sweep queued a ready item; the attempt's result was captured from its transcript into `RESULT-1`; finishing that run started one `REVIEW-1` run in its own worktree; the results waited in the inbox; config save, stale revision 409, foreign model 400, document and artifact 404, Scrum page 200 |
| Built server, sandbox `HOME`/`CEZ_HOME`, no dry-run | The installed OpenCode 2.2.5 is reported in `GET /scrum/coordinator` and `POST /scrum/chat/messages` answers 409 with the reason; no run is started |

Not exercised: **any real coordinator conversation on OpenCode**, because the host's version is unsupported, so the instructions' effect on a real model, reading the memory files, and emitting operations are unverified; real consultation and review agents returning a structured block; delivery of the inbox into a live OpenCode session and through Continue; the cockpit's new views in a browser; artifact serving and the preview probe against real files and servers; restart recovery with open work.

## 2026-10-30 — durable delivery of forwarded Scrum changes (SCRUM-CHAT-01 POL-1, technical correction)

Fixes the delivery gaps the POL-1 implementation documented; the approved policies (forward to active agents, ask before retrying, active Sprint by default) and the run retry policy are unchanged.

- An accepted change is written to a durable outbox (`chat.forwards` in `scrum/state.json`) in the same save as the chat turn, before any delivery; a separate pass delivers it after the save, at boot and when the target run moves, so a restart resumes it.
- Delivery uses only the engine's durable rungs: the live session (transcript row) or the still-queued run's prompt, checked against the same `queuedStackRefusal` bounds as the run message route. The in-memory start-up buffer and Continue are no longer used for forwards. A message over the 100 000-character one-message limit is refused and reported, never shortened.
- Outcomes are separated: `forward-pending` (recorded or queued, NOT received), `forwarded` (change id confirmed in the run's transcript or the prompt the run started with), `forward-failed` (run ended or gone, too long, outbox full). A run with no open session, a provider refusal or an unanswered question of its own holds the change instead of failing it.
- The replay guard checks the transcript and queued prompt before every hand-over, so reconciliation after a crash does not deliver twice. Exact-once is not claimed; the remaining windows are listed in [scrum-chat.md § Forwarding semantics](scrum-chat.md#forwarding-semantics-pol-1-delivery).

Code: `packages/cezar/src/scrum/forward.ts` (new), `packages/cezar/src/server/scrum.ts`, `packages/cezar/src/scrum/chat.ts` (assistant instructions), `packages/contract/src/scrum.ts`, `packages/web/src/routes/scrum/scrum-chat.tsx` (labels).

### Verification

Test suites remain paused at the user's request: `npm test`, `npm run test:unit`, `npm run test:package` and `npm run test:e2e` were NOT run, and no tests were added or updated. No live model run.

| Check | Result |
|---|---|
| `npm run typecheck` (contract, client, server, web, release) | PASS |
| `npm run build`, including `check:pack` | PASS — 1135 files, 175 under web/dist |
| Throwaway script on synthetic data driving `planForwards`/`deliverForwards` with a fake run store and manager in a temporary dir (not committed) | 12/12 as expected: recorded `pending` without any send; a replayed turn not recorded twice; no open session holds it and sends nothing; an unchanged hold writes nothing; an open session delivers it once; a pass replayed on the pre-delivery state (crash before save) records `forwarded` without resending; a queued run stacks it and still reports NOT received; once that run starts it is `forwarded`; a run that ended first gives `forward-failed`; a run waiting for an answer holds it; an over-limit message is refused, not recorded or shortened; a state with an outbox entry passes the contract schema |

Not exercised: delivery against the real RunManager (live session, queued prompt, dequeue fold), the run/event listeners inside a running server, a real restart with a pending entry, and the cockpit rendering of the new notice.

## 2026-10-30 — Scrum chat follow-up policies (SCRUM-CHAT-01 POL-1, POL-2, POL-4)

Implements the user's answers to the open questions Q1, Q2 and Q4 of [scrum-chat.md](scrum-chat.md):

- **Changing a task with an active run** (POL-1): the chat may change an item whose run is queued, running or waiting; cezar forwards the updated item to that run through the engine's existing message ladder (live, queued prompt, start-up buffer, Continue) behind the run's provider gate, never cancels or restarts it, and logs the real outcome per run (`forwarded` / `forward-failed`). A change id in the message prevents a second delivery when a reconcile is replayed. Approval withdrawal on changed requirements stays as before.
- **Retries** (POL-2): a failed automatic attempt is reported once in the conversation and never retried by itself. A new chat operation `retryItem`, accepted only for a user instruction given after the last attempt, allows exactly one further attempt through the automatic queue.
- **Sprint** (POL-4): a chat item that becomes READY with no Sprint named is planned into the single active Sprint; with none, cezar asks in the chat and creates nothing. Explicit Sprint choices are respected.
- The conversation now shows cezar's own notices (role `system`) for these outcomes; the item panel shows a pending retry.

Code: `packages/cezar/src/scrum/policy.ts` (new), `chat.ts`, `autoqueue.ts`, `prompt.ts`, `validate.ts`, `packages/cezar/src/server/scrum.ts`, `packages/contract/src/scrum.ts`, `packages/web/src/routes/scrum/`. `ScrumServices.threadBlocked` is renamed `runBlocked`, since it now also gates item runs.

### Verification

Test suites remain paused at the user's request: `npm test`, `npm run test:unit`, `npm run test:package` and `npm run test:e2e` were NOT run, and no tests were added or updated. The stale `packages/web/src/routes/scrum/scrum.test.tsx` (it clicks the removed "Add PBI" button) is still expected to fail.

| Check | Result |
|---|---|
| `npm run typecheck` (contract, client, server, web, release) | PASS |
| `npm run build`, including `check:pack` | PASS — 1132 files, 175 under web/dist |
| Throwaway script on synthetic data, pure functions with a fake run store (not committed) | 15/15 as expected: auto-plan into the active Sprint; explicit plan op tracked; no active Sprint gives a question and creates nothing; one automatic run; busy item editable with approval withdrawn and forwarding tracked; change message carries the change id and approval state but not the PBI marker; failure reported once; no automatic retry; retry quoting an older message refused; later explicit retry starts exactly one run and is consumed; server-owned fields survive a client save |
| Throwaway script driving `reconcileScrumChat` with a fake store and RunManager in a temporary data dir (not committed) | 7/7 as expected: busy item updated; change delivered into the live session once; `forwarded` logged with the rung; replay after a reset cursor does not deliver again; a closed session logs `forward-failed` "NOT sent"; a provider gate refusal logs `forward-failed` and sends nothing; a failed automatic run logs `run-failed` |

Not exercised: a live Codex conversation (the assistant actually asking about a retry or a Sprint, and emitting `retryItem`), delivery into a real Claude/Codex session, the queued-prompt and start-up-buffer rungs against the real RunManager, the run-status listener inside a running server, and the cockpit rendering of the new notices. These need a sandboxed cezar with a provider login, which this increment did not use.

## 2026-10-30 — conversational Scrum and automatic queue (SCRUM-CHAT-01)

The Add PBI form is replaced by an embedded "Scrum assistant" chat bound to one persistent, project-scoped Codex thread (a real cezar run resumed through Continue). The assistant records problems, work, acceptance criteria, Sprints and guidelines as backlog operations that cite the user's words; cezar applies them under the Scrum lock, keeps provenance and a change log, and queues every chat-made item that becomes executable through the existing launcher and `maxParallel` queue. Done is never set automatically. Design, CHANGE REQUEST/DoR assessment and open questions: [scrum-chat.md](scrum-chat.md).

### Verification

Test suites remain paused at the user's request: `npm test`, `npm run test:unit`, `npm run test:package` and `npm run test:e2e` were NOT run, and no tests were added or updated. The existing `packages/web/src/routes/scrum/scrum.test.tsx` still clicks "Add PBI", which no longer exists, so it is expected to fail until it is updated.

| Check | Result |
|---|---|
| `npm run typecheck` (contract, client, server, web, release) | PASS |
| `npm run build`, including `check:pack` | PASS — 1129 files, 175 under web/dist |
| Throwaway script on synthetic data (not committed): op parsing across split text events, quote refusal, readiness after chat ops, server-owned field protection | as expected |

Not exercised: a live Codex conversation, thread resumption after idle close, and automatic queueing against a running server. These need a sandboxed cezar with a Codex login, which this increment did not use.

## 2026-10-30 — native Scrum module in the cockpit (SCRUM-LOCAL-01)

Added a project-local Scrum page to the cockpit (`/p/:projectId/scrum`, "Scrum" in the navigation) backed by a native API: `GET/PUT /api/v1/scrum` and `POST /api/v1/scrum/items/:id/launch`, also under `/api/v1/p/:projectId`. Contract: `packages/contract/src/scrum.ts`. Service: `packages/cezar/src/scrum/` (validation, locked atomic store, prompt) and `packages/cezar/src/server/scrum.ts`. UI: `packages/web/src/routes/scrum/`, `packages/web/src/api/scrum.ts`. Data stays private in `.ai/cezar/scrum/state.json`. Scope and limitations: [scrum-integration.md](scrum-integration.md). The cockpit's Scrum text is English.

Launches reuse the existing engine (`quick-task`, the provider gate, `RunManager.startRun`): implementation in an isolated worktree, refinement read-only. Screenshots of the real page on synthetic data replaced the earlier prototype images: [screenshots](screenshots/README.md).

### Verification

The user asked to stop running test suites for this increment. `npm test`, `npm run test:unit`, `npm run test:package`, `npm run test:e2e` were NOT run after the Scrum code was added, and no new automated Scrum tests were written; the existing `scrum.test.tsx` and `nav-items.test.ts` were updated to the English text but not re-run.

| Check | Result |
|---|---|
| `npm run typecheck` (contract, client, server, web, release) | PASS |
| `npm run build`, including `check:pack` | PASS — 1122 files, 174 under web/dist |
| Manual API scenarios against the built server (sandbox `CEZ_HOME`, `CEZ_DRY_RUN=1`, synthetic data) | 23 of 24 PASS at first run; the one FAIL was the check reading a still-queued run, re-checked a few seconds later: the implementation run had worktree branch `cez/<id8>` and the refinement run `readOnly: true` without a worktree |

Scenarios covered manually: empty state, save, stale revision 409, dangling dependency, dependency cycle, duplicate id, two active Sprints, Sprint over one month, invalid calendar date, Done without evidence, client-edited `runIds`, unknown field, implementation of a not-ready PBI 409, unknown PBI 404, two concurrent launches of one PBI (one 200, one 409), run linked to the PBI, implementation of a ready PBI, duplicate launch while the run is active 409, second project with independent state, corrupt file 503 on GET and PUT with the file left byte-identical, state surviving a server restart. Not covered: a refused agent start (the provider gate cannot refuse under `CEZ_DRY_RUN=1`); the code path writes nothing when the callback throws.

## 2026-10-30 — własne README i aktualne screeny

Zastąpiono skopiowaną stronę główną upstreamu opisem skorowidny-cezar: zakresem gotowych dodatków, ich statusem, uruchamianiem z checkoutu forka i planem niezależnego rozwoju UI. Usunięto z głównego README oryginalne materiały promocyjne, nagranie, odznaki npm i odziedziczoną galerię screenów. Pochodzenie projektu i odnośnik do bazowej dokumentacji pozostają jawne.

Dodano trzy własne screeny: rzeczywisty cockpit z izolowanej sesji dry-run oraz widoki dokumentacyjne rzeczywistych wyników backendu i porównania upstreamu. Podpisy rozróżniają istniejące UI od przykładów, które nie są jeszcze ekranami aplikacji. Obok obrazów zapisano źródłowe JSON-y i opis ich pochodzenia. Nie użyto danych ani sesji użytkownika.

Ta aktualizacja dotyczy dokumentacji i obrazów; nie zmienia kodu aplikacji, domyślnego brandingu ani działającej usługi. Samodzielne uruchomienie repozytorium nadal pokazuje odziedziczony cockpit, a nazwę jak na screenie można ustawić funkcją brandingu profilu.

## 2026-10-30 — fundament publicznego forka

Baza: `open-mercato/cezar`, commit `eb157816aac7e0d4676c007e2f7d14b397588784`, wersja pakietu `0.17.0` na `main`.

Dodano dokumentację kierunku Scrum + AI, notatkę projektową, procedurę utrzymania upstreamu i narzędzie raportujące różnice. Przykłady backendu pokazują lokalne mechanizmy na danych syntetycznych. README odróżnia ten przyrost od gotowej aplikacji Scrum i od oryginalnej dystrybucji npm.

Core backendu, klienta API, kontraktów, UI i desktopu pozostaje bez zmian względem bazy. W tym przyroście nie wprowadzamy własnego updatera, nowej nazwy pakietu npm ani wdrożenia na serwerze. Przyszłe zmiany wyglądu oraz produkcyjny moduł backlogu będą osobnymi przyrostami.

### Weryfikacja

Weryfikacja lokalna: Linux, Node 24.21.0, Python 3.14.4. Claude przygotował przykłady backendu, Codex przejrzał kod i powtórzył testy; po przeglądzie dodano 11 testów regresji i poprawki.

| Sprawdzenie | Wynik |
|---|---|
| `npm ci` | PASS |
| `npm run typecheck` | PASS |
| Przykłady backendu, `unittest` | PASS — 54 testy |
| Narzędzie porównania upstreamu, `unittest` | PASS — 8 testów |
| Demo backendu | PASS — JSON obejmujący 12 kroków |
| `npm run test:unit` | PASS — 48 testów |
| `npm run build`, w tym `check:pack` | PASS — 1102 pliki w paczce, 167 plików web |
| `npm run test:package` | PASS — 33 testy |
| Pełny Vitest w odziedziczonym środowisku cockpit | FAIL — 12798 passed, 68 failed, 4 skipped; część błędów dotyczy `CEZ_AGENT_MODELS_LOCKED=1` |
| Pełny Vitest po usunięciu zmiennych sesji, `--maxWorkers=4` | TIMEOUT po 600 s; nie uznajemy tej próby za zakończony lub zielony suite |
| Osobne powtórzenie 4 plików UI, `--maxWorkers=1` | 76 passed, 2 failed — oczekiwanie na załadowanie diffu |

Pozostałe błędy w osobnym uruchomieniu dotyczą `packages/web/src/components/diff/line-comments.test.tsx` (przypadek bez komentarzy) i `packages/web/src/routes/task-git/task-commits.test.tsx` (kolumna diffu commita). W tej maszynie testy czekały na treść diffu zbyt krótko; pliki testów i kod UI są identyczne z bazą upstream. Nie rozstrzygamy tu, czy to problem czasu środowiska czy usterka upstreamu. Nie zmieniano testów ani core, aby ukryć wynik. Pełna walidacja upstreamu pozostaje niezielona.

Przykłady są samodzielną referencją, nie produkcyjnym backendem Scrum. SQLite jest testowane lokalnie, bez pracy wielohostowej; nie ma uprawnień, migracji ani heartbeat. Kontekst nie ma limitu rozmiaru/FTS i nie jest podpisany kryptograficznie. Kalkulator jawnie ujawnia precyzję 50 cyfr i utratę precyzji; nie deklaruje dowolnej dokładności.

GitHub Actions w forku są wyłączone. Własny workflow testów jest przygotowany, ale nie ogłaszamy zdalnego CI jako wykonanego. Przed jego włączeniem trzeba ograniczyć odziedziczone mechanizmy publikacji upstreamu.
