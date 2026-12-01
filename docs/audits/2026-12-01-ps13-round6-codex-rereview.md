# PS-13 round 6 re-review

Author: Skorowid · Version 1.0 · 2026-12-01 · Status: final review  
Sources: revision `ad1d58e7e89a9652217a2f7a124517f9475c6c1f`, parent `5e0c10e1`; series base `04cbb363`; round 5 audit `origin/review/pixel-studio-building3d-r5:docs/audits/2026-12-01-ps13-round5-codex-rereview.md`.

## Verdict: changes

| Finding | Status and evidence |
|---|---|
| R5-1 | Addressed: `packages/cezar/src/pixel-studio/pixel-studio-building.ts:363`–369 checks before removal, invokes the new seam after removal, then checks again before exclusive `open`; the regression at `pixel-studio-building.test.ts:559` swaps the parent in that interval and asserts refusal and an empty outside directory. It passed in all four full runs. The author's claim that the test fails with the guard removed was not independently tested. |
| R6-1 | Documentation mismatch: `docs/skorowidny-cezar/pixel-studio.md:188` says files are copied with `COPYFILE_EXCL`. The current helper uses `open` with `O_CREAT | O_EXCL | O_NOFOLLOW` at `packages/cezar/src/pixel-studio/pixel-studio-building.ts:369`, followed by handle writes. Update the description to match. |
| R6-2 | Documentation mismatch: `docs/skorowidny-cezar/pixel-studio.md:224` says the parent check runs immediately before temporary-directory recursive removal. `pixel-studio-building.ts:521`–529 checks the parent, then awaits `lstat` and `realpath` identity checks before `rm`. Describe that order accurately. This finding is documentation accuracy, not a demand to eliminate the accepted race. |

## Whole-series review

`git diff --name-status 04cbb363 ad1d58e7` lists only `docs/skorowidny-cezar/pixel-studio.md`, `pixel-studio-building.ts`, `pixel-studio-building.test.ts`, `pixel-studio-model3d.test.ts`, and `pixel-studio.ts`, all under `packages/cezar/src/pixel-studio` except the documentation. The shared `pixel-studio.ts` changes add stop-result and retry metadata to process failures for the building workflow; the model3d tests cover that shared change. No unrelated files are changed.

The round 6 descriptions at `pixel-studio.md:214`–221 match the copy check sequence and bootstrap mkdir checks in `pixel-studio-building.ts:363`–383, 427–446. The mutation checks listed at documentation lines 212–218 correspond to their code sites; temporary cleanup has the ordering mismatch R6-2 above. The other check descriptions at lines 203–211 and 228–237 reflect the bounded behavior, subject to R6-1 in the earlier copy description. The assertions at lines 146–148 are qualified by the explicit concurrent-race limitations at lines 203–237.

## Commands and results

Detached worktree at the requested revision; workspace links point into that checkout, with dependencies from the existing installation. Fixture exported with `git -C ~/ai-projects/pixel-studio archive 7da2eec` and `PIXELFORGE_TEST_PKG` set to the extracted package. No install or cezar restart.

Under `flock /tmp/brinkrunners-heavy.lock timeout 2400`, `node_modules/.bin/vitest run packages/cezar/src/pixel-studio` produced:

| Run | Workers | Result |
|---|---:|---|
| 1 | 2 | 4 files, 81/81 passed |
| 2 | 1 | 4 files, 81/81 passed |
| 3 | 1 | 4 files, 81/81 passed |
| 4 | 1 | 4 files, 81/81 passed |

The reported stop-retry failure did not recur; therefore no base comparison was triggered. `npm run typecheck` completed the prebuild and contract, client and server stages, then failed at web: missing `three` / declarations (TS2307) and two callback implicit-any diagnostics (TS7006, building3d viewer line 100 and model3d viewer line 109). Missing types plausibly cause the latter, but that was not verified by installing the dependency. The separately run `npm run typecheck:release` passed. Full typecheck remains unverified with complete dependencies.

## Owner residual risk

A same-user process with write access to project directories can change a path between a check and its use. The checks reduce exposure but cannot make these path-based operations atomic. Worker writes and swap-and-restore can still escape detection, and a post-write check cannot undo an outside write. The owner has accepted this inherent race as a risk decision; the findings above concern inaccurate descriptions of the implemented checks.

install readiness: no, subject to the owner risk decision
