# PS-13 round 2 Codex re-review

Author: Skorowid  
Reviewer: Codex  
Date: 2026-12-01  
Status: review, CHANGES  
Sources: cezar `5118d430` (parent `04cbb363`); previous review `origin/review/pixel-studio-building3d:docs/skorowidny-cezar/pixel-studio-building3d-codex-review.md`; PixelForge `7da2eec`.

## Verdict: CHANGES

| ID | Severity | Evidence | Required fix |
| --- | --- | --- | --- |
| R2-1 / prior High #1 | High, open | `packages/cezar/src/pixel-studio/pixel-studio-building.ts:315-320,331-357,651,664-667,750-776`: static symlinks and special entries in faces are rejected, but checks and later pathname operations are separate. A concurrent actor can replace `paint` or `painted/faces` with a symlink after the checks/creation and before `copyFile`; `COPYFILE_EXCL` protects only the final component, so a fresh outside file is created. The worker's subsequent path-based write has the same exposure. Source `lstat` followed by `copyFile` can also follow a source swapped to a symlink. The new tests exercise pre-existing links, not replacement during the operation. A local isolated Node reproduction swapped a checked parent for a symlink and `copyFile(..., COPYFILE_EXCL)` printed `outside write: data`. | Make all source and destination traversal and worker output race-safe, using confined directory handles/no-follow primitives or another design that prevents replacement through the complete write, and add adversarial race tests. |
| R2-2 / prior High #2 | Closed for reported paths | `pixel-studio-building.ts:264-305,692-704,717-737`; `pixel-studio.ts:536-541,619-627`: failed stop attaches a retry, and the building slot and queue remain held until stop returns true; stopped metadata and the next tile follow confirmation. Tests cover timeout, failed start, and step/tiles failures. | None for the specific reported false-return paths. |
| R2-3 | Medium | `pixel-studio-building.ts:450-457,480-481`: even when `execTree` reports a surviving worker, `finally` recursively removes its temporary output before the stop retry settles. The worker can fail, recreate files or leave orphaned partial output; the slot remains held, so this is not by itself the original concurrent-worker High. | Defer cleanup until stop is confirmed and test a surviving writer. |

Non-building `execTree` callers were inspected at `pixel-studio.ts:660,698,772,877,934`. Its failure now adds properties but retains rejection and stdout/stderr; no direct API regression established. Existing callers, including model fit, discard `stopped` and may release their own locks or clean temporary output on an unsuccessful stop (`:907-920,927-955`); this pre-existing limitation is not newly introduced by this diff.

## Verification

- `git fetch origin`; verified `5118d430` parent is `04cbb363`. PixelForge `7da2eec` was exported with `git archive` into a temporary directory. Existing dependencies were linked into the temporary worktree; no software installed. Workspace package links were directed at the reviewed worktree.
- Isolated Node filesystem reproduction printed `outside write: data` after replacing the destination parent with a link and performing an exclusive copy. This demonstrates the underlying race, not a fully orchestrated end-to-end attack.
- `PIXELFORGE_TEST_PKG=<export> timeout 900 flock /tmp/brinkrunners-heavy.lock ./node_modules/.bin/vitest run packages/cezar/src/pixel-studio --maxWorkers=2`: exit 0; printed `Test Files  4 passed (4)` and `Tests  69 passed (69)`.
- With only the two source files restored from `04cbb363`, the same suite under `timeout 2400 flock` exited 1; printed `Test Files  2 failed | 2 passed (4)` and `Tests  7 failed | 62 passed (69)`. The five new building tests covering symlinks and unsuccessful stops all failed, as did two changed model3d tests checking stop metadata. Both sources were restored immediately afterwards.
- `timeout 2400 flock /tmp/brinkrunners-heavy.lock npm run typecheck`: exit 0, including contract, client, server, web and release typechecks. The first attempt exited 1 because the existing dependency tree lacked `three` and `@types/three`; their already-installed copies at the declared `0.187.0` version were linked into the temporary worktree before the successful rerun.
- An initial vitest attempt using the original repository's linked workspace packages produced `Test Files  4 failed (4)`, `Tests  19 failed | 30 passed (49)`, and `Errors  1 error`, due to stale workspace schemas. The successful run above used links to the reviewed worktree. Earlier lock waits did not run tests; no other task's process was stopped.

## Open questions

None.
