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
- B: the pinned commit was exported to a temporary directory. `timeout 900 python3 -m pytest -q tests/test_mcp_server.py tests/test_mcp_building.py tests/test_building_export.py tests/test_building_faces.py tests/test_building_guide.py` could not run: system Python has no pytest. `python` is absent. No software was installed for the review. B's tests remain unverified.
- Static inspection: building POST routes check `localHandoff`; file responses set `nosniff` and sandbox CSP. File resolution checks real paths against the resolved building directory, subject to the buildings-root caveat above. The preview sets both texture filters to `NearestFilter` and disables mipmaps. MCP calls `check_arguments` for unknown keys, required fields and declared type/range checks. These observations do not establish end-to-end security or cover every validation edge.
- No installation, restart, or change to either implementation was performed. Resolve the findings and rerun the skipped/blocked integration and MCP tests before installation.
