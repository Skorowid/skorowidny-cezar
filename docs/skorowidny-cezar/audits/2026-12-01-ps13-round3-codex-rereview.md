# PS-13 round 3 re-review

Author: Skorowid · 2026-12-01 · final review · baseline ec7b8fab, parent 5118d430

## Verdict: changes

| ID | Severity | Location | Evidence | Required fix |
|---|---|---|---|---|
| R3-1 | High | `packages/cezar/src/pixel-studio/pixel-studio-building.ts:355` | `rm(to)` precedes the destination-parent check. A scratch integration test swaps `paint` to an outside directory from `afterSourceCheck`: the outside `reference-base.png` is deleted, then the check returns 400. The claim that the cockpit never deletes outside is false. | Confine before destination removal and address and document the remaining race; do not claim outside deletion is impossible. |
| R3-2 | Medium | `docs/skorowidny-cezar/pixel-studio.md:209` | The post-check observes only the path at that instant: a parent swapped out during open and restored before re-check passes despite an outside write. Worker writes have no corresponding post-check. `O_NOFOLLOW` protects the final source component, not an intermediate source directory swapped after the earlier checks. | Correct the description to cover transient swaps, intermediate source components and worker paths; do not promise detection or confinement that is not provided. |
| R3-3 | Medium | `packages/cezar/src/pixel-studio/pixel-studio-building.ts:165` | Metadata `writeFile`/rename and export `relativeSources` at line 477 use path-based writes without the new confinement/open flags; the building root or temp parent can be swapped after its initial validation. Documentation omits these mutations. | Account for these paths in the threat model and apply bounded checks where applicable, or obtain an explicit scope decision. |

## Checks

- **(a) R2-3: pass.** Lines 505–512 defer removal until the retried stop promise resolves; 537–540 skip finally cleanup. The added test passed on round 3. Running it with parent source failed at line 516: expected one temporary directory, received zero (also an unrelated teardown error because the parent lacks the new hook export). It checks presence while stop is false and absence after confirmation.
- **(b) R2-1: changes.** Reference base and mask copies (725–726), and each file of faces tree (836, 404–407), use source lstat, final-component `O_NOFOLLOW`, fstat/read from handle; destination parent realpath before creation, exclusive/no-follow open and post-check. The pre-check is *after* destination removal (R3-1). Tree mkdirs and removal of old faces are path-based; `writeMeta`, export `relativeSources`, and step rename are additional mutations outside this helper. Step worker output has a parent check (499); compose output has one (843); tiles upload directory has a check against project assets (730), not the building directory, because uploads are elsewhere. Workers write by path and have no post-check. The new test swapping the destination parent before the check passed by refusing; the independent scratch integration reproduction proved outside deletion before that check. No atomic check binds a directory to later operations: a swap-and-restore can defeat checks, source ancestor swaps can redirect reads, and path-based removals/writes and workers have analogous windows.
- **(c) Documentation: fail**, R3-1 and R3-2. It correctly says the race is not eliminated and identifies a concurrent local writer, but says the post-check detects a redirected write and never deletes outside, neither universally true. It also omits other mutations and source ancestor swaps.
- **(d) Residual risk:** see owner statement below. R3-1 and inaccurate documentation are defects in the ordered mitigation; the remaining inherent race alone is not the reason for this verdict.
- **(e) Regression: partial.** Full Pixel Studio Vitest run: **4 files, 73 tests passed**, including paint queue and worker tests. `npm run typecheck`: **failed**, web typecheck cannot resolve `three` and type declarations; two consequent implicit-any errors. Existing linked node_modules lacks that package, so this is an environment limitation, not evidence that the branch typechecks. Contract, client and server typecheck stages ran before web; release did not run.

## Residual risk for the owner

I still rate the broader race **High**: a concurrent local process already able to write in the project directory can redirect cockpit operations outside it, potentially damaging or disclosing files accessible to the cockpit user. This is a local same-user threat, not a remote boundary. The ordered bounded mitigation reduces opportunities but cannot guarantee confinement with path-based APIs. Standard Node lacks `openat`/`openat2` directory-relative operations; a complete adversarial race-free fix requires native support or an external isolation boundary. Installation is an owner risk decision after the defects above are resolved.

## Commands and evidence

- `git fetch origin`; detached worktree at `ec7b8fab`; `git diff 5118d430 ec7b8fab`: three ordered files.
- PixelForge test package exported with `git archive 7da2eec`; linked existing dependencies and workspace packages to reviewed checkout; no installation.
- `PIXELFORGE_TEST_PKG=<archive> flock /tmp/brinkrunners-heavy.lock timeout 2400 node_modules/.bin/vitest run packages/cezar/src/pixel-studio --maxWorkers=2`: 73/73 passed. Scratch test using `afterSourceCheck` to swap `paint` and assert deletion outside: 1 passed, 24 skipped. Scratch test removed.
- Parent-source scratch regression: 1 failed, 23 skipped, expected directory count 1 versus 0; extra teardown error from absent `buildingFsHooks` does not explain the assertion. Scratch test removed.
- `flock /tmp/brinkrunners-heavy.lock timeout 2400 npm run typecheck`: failed at web, missing `three`; see check (e). No install or restart performed.
