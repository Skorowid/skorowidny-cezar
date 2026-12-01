# PS-13 building pipeline code review

Author: Skorowid  
Reviewer: Codex  
Date: 2026-12-01  
Status: review, CHANGES  
Sources: D-250; cezar `0a944b6c` against `5301e48e`; PixelForge `a1731fe` against `170de77`; PixelForge main `148c887a7c31b57316df45292f13e030a7b36205` (PS-19 CLI).

## Verdict: CHANGES

1. **High — building writes can escape the project through symlinks.** A: `packages/cezar/src/pixel-studio/pixel-studio-building.ts:311-314`, `:336-344`, `:489-503`, `:553-568`. The building name is checked but the write path is not resolved and confined: an existing `assets/buildings/<name>` symlink to another directory makes the guide/faces/export step create temporary output, remove its `<step>` directory, replace it and write `building.json` there. The paint paths likewise follow symlinks. The separate read-side check at `:222-235` does not protect writes, and even it treats a symlinked `assets/buildings` as its root. Refuse symlink escapes for all write ancestors and verify the resolved root is inside the project; add tests including a symlinked building and buildings root, and assert outside files remain unchanged.

2. **High — painting launches multiple heavy workers concurrently.** A: `packages/cezar/src/pixel-studio/pixel-studio-building.ts:513-518`, `:245-253`; `packages/cezar/src/pixel-studio/pixel-studio.ts:562-565,589-595`. `startJob` returns once each job exists while its worker continues generating, so the loop starts every tile without waiting for the preceding worker. `exclusive` protects only the request and is released while those jobs still run; another building run can then start too. This breaks the requested one heavy run per project and can exhaust the shared machine. Schedule or serialize actual worker lifetimes project-wide and test overlapping requests and multiple tiles.

3. **High — the reference paint mask can include approved facade pixels.** A: `packages/cezar/src/pixel-studio/pixel-studio-building.ts:417-423`, `:499-504`. The worker reconstructs the mask by selecting every pixel matching a guide colour in the entire exported reference. An approved facade pixel with that same colour is selected too, so a paint job can change it during composition, contrary to the production mask's exclusion of the approved facade. Use the actual corresponding production paint mask, preserving its geometry and provenance, and test a facade containing a guide colour.

4. **Medium — PS-19 production masks cannot be supplied to export.** A: `packages/cezar/src/pixel-studio/pixel-studio-building.ts:378-391`; B: `pixelforge/mcp_server.py:353-366,667-679` at `a1731fe`. Neither interface offers or forwards `--paint-mask` or `--faces-mask`, which PixelForge main exposes at `pixelforge/jobcli.py:699-702`. The CLI falls back to generated masks (and, for faces, the mask in the supplied faces directory); this does not let a caller provide the production masks used by the painted gate. Expose and confine the mask inputs and test forwarding against PS-19; establish the required PixelForge revision because B's pinned baseline predates these flags.

## Verification and coverage limits

- A: `timeout 900 npm ci` succeeded; `timeout 900 npm run typecheck` passed after installation. An earlier run against stale workspace build artifacts failed; it is not evidence of a source failure.
- A: `timeout 900 npx vitest run src/pixel-studio` in `packages/cezar`: 4 files passed, 54 tests passed, 7 skipped. Skips mean real PixelForge integration was not established by this run. No exhaustive per-function coverage claim is made.
- B: the pinned commit was exported to a temporary directory. The five requested MCP and building test files passed (55 tests) using the existing `PixelArt_Skorowid_Games/.venv/bin/python -m pytest` under `timeout 900`. System Python lacks pytest; no software was installed for the review.
- Static inspection: building POST routes check `localHandoff`; file responses set `nosniff` and sandbox CSP. File resolution checks real paths against the resolved building directory, subject to the buildings-root caveat above. The preview sets both texture filters to `NearestFilter` and disables mipmaps. MCP calls `check_arguments` for unknown keys, required fields and declared type/range checks. These observations do not establish end-to-end security or cover every validation edge.
- No installation, restart, or change to either implementation was performed. Resolve the findings and rerun the skipped integration tests before installation.

## Re-review 04cbb363 / 7da2eec

**Verdict: CHANGES**

1. **High — #1 remains exploitable through a copied faces image symlink.** In cezar `04cbb363`, `pixel-studio-building.ts:650-653,674-685` checks `painted/faces` but recursively copies the existing `faces` tree without refusing symlinks inside it. If `faces/faces.png` points to an outside PNG, `cp` preserves the symlink in `painted/faces/faces.png`; the compose worker saves its result through that link and overwrites the outside file. This requires a completed faces paint tile. A local isolated Node reproduction confirmed `cp(..., { recursive: true })` preserves the link and writing the copied path overwrites its target. The new symlink test covers building, root and paint-directory links, not this case. Reject or safely materialize nested symlinks before writing, and add an end-to-end regression asserting the outside PNG is unchanged.

2. **High — #2 remains open if stopping a timed-out worker fails.** `pixel-studio-building.ts:632-642` ignores the boolean from `job.stop()` and starts the next tile or releases the project slot even when `stopProcessTree` (`pixel-studio.ts:502-521`) reports surviving processes. The metadata also says it was stopped. Thus a still-running heavy worker can overlap another run. The new queue test's stop stub always returns true. Keep the slot closed and report the failure until the worker tree is confirmed stopped; test a `false` stop result with a still-pending worker and an overlapping request.

3. **#3 fixed in the reviewed path.** PixelForge `export3d.py` writes the production `ref_paint` mask, and the cockpit copies and uses that mask for reference tiling and composition, refusing a missing mask. The real integration test includes 300 facade pixels in a guide colour, repaints whole tiles, and verifies those pixels survive. It ran against `7da2eec` in the 64-test server suite below.

4. **#4 fixed.** Cockpit export accepts and forwards confined `paintMask` and `facesMask`; PixelForge MCP accepts and forwards `paint_mask_path` and `faces_mask_path`. The changed tests cover forwarding, mask validation and path confinement. PixelForge `7da2eec` contains the PS-19 CLI flags from its merged main `1b227a6`.

Verification: `PIXELFORGE_TEST_PKG=/tmp/ps13-pixelforge-review timeout 300 ./node_modules/.bin/vitest run packages/cezar/src/pixel-studio --maxWorkers=2` on cezar `04cbb363`: **64 passed**, no skips; PixelForge was exported from `7da2eec`. `timeout 300 .../python -m pytest -q tests/test_building_export.py tests/test_building_export_gate.py tests/test_mcp_building.py tests/test_building_guide.py tests/test_building_faces.py` on that export: **68 passed**. The design-guardian test at `04cbb363` and baseline `5301e48e` each has the same four failures and same offending model3d tokens/locations, with the form's line numbers shifted by one; 7 other checks pass at each revision. The reported full typecheck/build/check:pack and 460-test pytest run were not independently repeated. The first server test attempt pointed to a stale deleted checkout and failed setup-dependent tests; the clean rerun above used the pinned export.
