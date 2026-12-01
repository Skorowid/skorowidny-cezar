# PS-13 round 4 re-review

Author: Skorowid · Version 1.0 · 2026-12-01 · Status: final review

Baseline: 48f9ed5bc2cd389586f2c953da2842e41aaa74ef; parent ec7b8fab; round 3 audit: `origin/review/pixel-studio-building3d-r3:docs/skorowidny-cezar/audits/2026-12-01-ps13-round3-codex-rereview.md`.

## Verdict: changes

| Item | Status and evidence |
|---|---|
| R3-1 | Fixed for the tested copy: `packages/cezar/src/pixel-studio/pixel-studio-building.ts:363` checks before removal at 364. The new integration test at `pixel-studio-building.test.ts:573` swaps the parent after the source check, expects refusal and verifies the outside file survives; passes on r4, fails with ENOENT on parent source. The original round 3 scratch test was removed in that review and was not available for a separate rerun; this new test reproduces its scenario and assertions. |
| R3-2 | Partially fixed: `docs/skorowidny-cezar/pixel-studio.md:218`–229 names swap-and-restore, intermediate source swaps and worker writes. However lines 212–217 claim every mutation and every destination removal is checked, contradicting the explicit cleanup exception at 228–229 and the code below. Line 224's statement that the cockpit removes a file only after inode/inside checks is also too broad given recursive cleanup. Correct these claims. |
| R3-3 | Bounded checks added for metadata at `pixel-studio-building.ts:165`, 167 and export rewrite at 488; tree mkdirs, step replacement, paint/painted mkdir and old-faces removal also have guards. The two new seam tests pass on r4 and fail on parent source, but parent lacks the new hook call sites, so their parent failures alone do not demonstrate an actual swapped-parent mutation. The inherent check-to-use windows remain. |
| R4-1: declared open item | **Defect before install**, not an acceptable residual of the ordered bounded mitigation. `pixel-studio-building.ts:507` creates a temporary directory without a fresh parent check; lines 524 and 554 recursively remove it without a fresh parent check. If the building directory is swapped to an outside symlink while the worker runs or before its delayed stop resolves, an outside directory with the observed temporary basename can be recursively removed, without requiring a swap in the narrow interval after a fresh check. Add bounded checks and regression coverage for both cleanup paths and creation, while retaining deferred cleanup until stop confirmation. |
| R2-3 | No regression observed: `pixel-studio-building.ts:521`–525 sets `keepTmp` and waits for `stopped`; line 554 skips immediate removal. The test at `pixel-studio-building.test.ts:505` verifies presence before and absence after confirmed stop and passed in the full suite. |

## Tests and method

- Inspected `git diff ec7b8fab 48f9ed5b` and the round 3 audit; three changed files, no implementation fixes.
- Detached worktree at the requested SHA, local workspace dependency links pointed into that worktree. PixelForge fixture exported from `~/ai-projects/pixel-studio` commit `7da2eec`; no install or restart.
- `PIXELFORGE_TEST_PKG=<fixture> flock /tmp/brinkrunners-heavy.lock timeout 2400 node_modules/.bin/vitest run packages/cezar/src/pixel-studio --maxWorkers=2`: **4 files, 76 tests passed**.
- With only the module source temporarily replaced by `ec7b8fab` in the detached worktree, the three r4 tests selected by `-t 'R3-1:|R3-3:'` produced **3 failed, 24 skipped**; r4 source restored immediately afterwards. See distinction above regarding absent parent hook calls.
- An initial run against the older main-project PixelForge fixture produced 75 passed, 1 failed (missing production mask); the matching fixture resolved it. Initial incorrectly mapped workspace links produced four import failures before any tests. Neither is counted as a branch regression.
- R4-1 is a code-path finding; no destructive outside-directory reproduction was performed. No full typecheck was requested or run.

## Residual risk for the owner

A same-user process able to modify project directories can race the cockpit and redirect file operations outside the intended building. The checks reduce exposure but Node's path-based APIs cannot make the check and subsequent operation atomic. A swap-and-restore, source ancestor swap, or worker write may still escape detection even after the bounded defects are fixed. Installation after those fixes remains an owner risk decision; this verdict does not demand elimination of that inherent race.
