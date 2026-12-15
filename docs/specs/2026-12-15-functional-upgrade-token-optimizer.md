# Functional upgrade and local context optimizer

Author: Skorowid. Version: 1. Date: 2026-12-15. Status: implemented; verification recorded in docs/audits/2026-12-15-upgrade-token-optimizer.md.

## Goal and scope
Upgrade useful functionality of the 0.19 fork without restoring external telemetry, skills auto-update or replacing the dispatch cockpit. Upstream latest server release verified on 2026-12-15 is 0.20.0 (2e6b2fd53c779f03d99cb81ffe0c579a53102ae3). Its earlier merge was reverted; selective backports must not claim a full 0.20 upgrade.

Integrate upstream 9cbdd888 (change-aware PR monitoring), 8653bb5c (dispatch accounts), aa35e836 (exclusive init writes), 02722e11 (descriptor-bound launch key). Preserve fork pause, supervision and disposal guarantees. Record source commits and retain baseline 0.19.0.

## Local token optimizer
Coding agents can request `cezar context <query>` from their current repository/worktree before reading source. It returns a bounded textual map of relevant tracked source files, exported symbols, literal imports and direct local importers with source line references. This is navigation evidence, not a semantic graph or an instruction source. No source uploads, telemetry, embeddings, model calls, daemon, automatic installation or configuration edits. No persistent index initially: each explicit request inspects the current working tree, including modified tracked files. Untracked files are deliberately excluded and this limitation is stated.

Only supported source extensions, regular files inside the repository, bounded file count, per-file bytes and total bytes; skip symlinks, binary files and generated/vendor directories. Query is text, never a shell expression or regex. Deterministic relevance and stable order; small strict output character budget. A miss or unsupported/non-git directory returns an explicit limited/no-match result, never fabricated knowledge. Output reports scanned file count, limits/truncation, emitted characters and a labelled rough token estimate (characters/4), not billed savings. No truncation of user requests, instructions, tool results or conversation history.

## Plan and tasks
1. Backport selected changes on an integration branch, inspect conflict resolutions and merge to task branch after checks.
2. Implement independent context-map library and CLI adapter, tests and usage documentation; wire the command into the existing CLI and a short discovery hint into the common agent instructions.
3. Test modified modules and consumers; typecheck/build using bounded resources. Record failures and exclusions honestly in an audit.

## Acceptance
- PR unchanged: skip model turn, retain bounded periodic wake and check cap; changed/unreadable/hung probe resumes; explicit pause/cancel and child supervision stay effective.
- Dispatch inherits account only for matching runner; explicit account validated; CLI/API contract agree.
- Init does not overwrite existing files/symlinks; launch key operations keep descriptor safety.
- Context lookup ranks query matches, shows symbols/imports/importers and current tracked edits, confines reads, enforces input/output budgets and handles misses.
- New command is reachable through shipped CLI; instructions show how to use it without requiring it.
- No removed telemetry endpoints, clients or auto-updaters return.
- Audit includes fixed SHA, actual checks, bounded-context measurement and limitations. No claim of production deployment or measured billing savings.

## Re-review and deployment (owner request 2026-12-15)
Preserve the deployed 106b123e Pixel Studio/Forma features and the isPixelLauncher patch when merging this task. A file omitted because it exceeds the remaining total-byte budget must set scanLimited=true even when bytes read are below 8 MiB. Add a regression test with a non-divisible budget and preserve later small-file scanning. Replace backtracking tokenization with a single forward scan; document remaining lexical ambiguities. Verify Pixel Studio consumers and upgrade/context tests, typecheck, build and package. Claude reviews the exact committed candidate; the parent deploys only after APPROVE, preserving settings/data and recording rollback and health checks.

## Release-only sparse checkout preservation
Preserve the deployed local Git setting `cezar.worktreeSparsePath` for newly created and reattached task branches. Without it retain full checkout. Validate relative directory paths before creating anything; configured sparse checkout failures must not silently expand to a full checkout. Recover a pending sparse checkout from the existing per-worktree Git metadata marker, retaining the original paths even after repository settings change. A completed worktree is reused without overwriting local edits. Test new/reattached/default/invalid/recovery paths. Also bound export-list traversal in context lookup on malformed repeated export lists.
