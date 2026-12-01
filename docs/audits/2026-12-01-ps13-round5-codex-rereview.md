# PS-13 round 5 re-review

Author: Skorowid · Version 1.0 · 2026-12-01 · Status: final review  
Sources: revision `5e0c10e1fff62a668d8cb9ca2c1cf25a3209b87c`, parent `48f9ed5bc2cd389586f2c953da2842e41aaa74ef`; round 4 audit `origin/review/pixel-studio-building3d-r4:docs/audits/2026-12-01-ps13-round4-codex-rereview.md`.

## Verdict: changes

| Item | Status and evidence |
|---|---|
| R4-1 | Addressed within the ordered bounded mitigation. `packages/cezar/src/pixel-studio/pixel-studio-building.ts:504`–510 checks the parent before `mkdtemp` and records realpath and dev/ino. Lines 517–527 check the parent and identity before recursive removal; failures warn and skip, ENOENT is ignored. Lines 554 and 584 use it for deferred and finally cleanup. Four tests at `pixel-studio-building.test.ts:618`–687 pass on r5 and fail with the r4 source; their parent failures include missing new hook call sites, so alone do not prove destructive behavior on the parent. |
| R2-3 | Preserved: `pixel-studio-building.ts:552`–555 waits for `stopped` and sets `keepTmp`; line 584 skips immediate cleanup. Existing stop test and new deferred cleanup test pass. |
| R3-2 remainder / R5-1 | **Still open: inaccurate documentation.** `docs/skorowidny-cezar/pixel-studio.md:214` claims a confinement check runs immediately before the copy helper's `open`. The check is at `pixel-studio-building.ts:363`; an awaited `rm` at 364 intervenes before `open` at 367, with no fresh confinement check. Correct the statement to describe the actual check and operations, or add the check if authorized. This finding concerns the requested accurate account, not the accepted unavoidable check-to-use race. |
| Other creation/removal sites | Recursive removals at `pixel-studio-building.ts:527`, 573, 881 have confinement checks. Directory creation at lines 430 and 441 has no `guardMutation`: these bootstrap building/upload ancestors, first check each level for symlinks, and verify the resulting realpath afterward at 432–433 and 443–444. They are outside the building-root guard's direct scope; post-check is not prevention of an earlier side effect. Other mkdir/mkdtemp sites are guarded at 412–416, 506–507, 768–769 and 873–874. |
| Timing failures | Not reproduced: r5 passed both worker settings; parent passed the complete two-worker suite including the queue test and its teardown. The queue test already has fixed 50 ms waits in `pixel-studio-building.test.ts:286,293`, unchanged in r5, and the shared `afterEach` at 97–100 is unchanged. R5 adds filesystem awaits and a new test with `tick()` but no new shared hook or delay in that queue test. Load sensitivity is plausible, not proven; the original failed run's detailed output and precise afterEach test identity were not provided, so its root cause remains unverified. |

## Method and results

Detached worktree at the requested revision; workspace package links resolved into that checkout. PixelForge fixture was exported with `git archive 7da2eec` from `~/ai-projects/pixel-studio`, with `PIXELFORGE_TEST_PKG` set. No install or restart. Commands used `flock /tmp/brinkrunners-heavy.lock timeout 2400` followed by the worktree's `node_modules/.bin/vitest run`:

- `packages/cezar/src/pixel-studio --maxWorkers=2`: **4 files, 80/80 passed**.
- Same with `--maxWorkers=1`: **4 files, 80/80 passed**.
- Full suite at parent `48f9ed5b`, `--maxWorkers=2`: **4 files, 76/76 passed**.
- R5 test file with the parent module source temporarily substituted, `--maxWorkers=1 -t 'R4-1:'`: **4 failed, 27 skipped**; r5 source restored. The four tests pass in both r5 full runs.
- An initial aborted attempt used incorrectly resolved workspace links; it is excluded from counts. Links were corrected before all reported runs. No typecheck was requested or run.

## Owner residual risk

A same-user process able to modify project directories can race the cockpit between a path check and the operation it checks. Node's path-based APIs cannot make those operations atomic. Source ancestor swaps, worker writes, and swap-and-restore can still escape detection. The owner has accepted this inherent race as a risk decision; the documentation finding above is separate from demanding that the race be eliminated.

install readiness: no, subject to the owner risk decision
