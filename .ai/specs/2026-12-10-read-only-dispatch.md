# Read-only dispatch alongside an active non-Git parent

Author: Skorowid · Version: 1 · Date: 2026-12-10 · Status: implemented

## Goal and evidence

A parent can request an independent file-reading review without parking first. On
2026-12-10, child 62c41c34 queued at 14:25:35.683Z and started at 14:27:12.678Z,
51 ms after parent b46fa392 released its repository lease. The workspace cap was 16;
`pump()` imposed an additional one-task cap on all non-Git projects (spec 006).
The child then required the shared-root lease. This was not a Claude process limit.

The original order also requested a write into the parent's artifacts. `scope` is
prose, not a filesystem permission. Neither that string nor `kind=review` proves
isolation; reviews may execute tests and write files. Those orders remain serialized.

## Behavior

Add `cez task create --read-only` / dispatch JSON `read_only: true`. This explicit
mode uses Claude's read/search tools only, in place, without a shared-root write
lease. It may start alongside an active parent in a non-Git project, subject to the
existing workspace/project capacity, account, budget and memory gates. No new setting.
Default dispatch guidance recommends it for file-reading investigations; the parent
must collect the child's final answer rather than request a separate file write.

Only Claude is supported initially. Other runners and graph workflow overrides are
refused for this mode, rather than silently dropping the constraint. Every fresh or
resumed child session carries the restriction; provider fallback cannot bypass it: after a usage
limit only another Claude account may take over, otherwise the child waits for its reset.
The runner exposes only Read/Grep/Glob, uses Claude safe mode to disable customizations (including hooks), disables skills and MCP, and does not inherit
an approval mode that permits edits. The engine writes the ordinary settle report
from the final answer (up to 4000 characters, with an optional CEZ:VERDICT marker); the child must not execute the reporting/handoff CLI. The
parent can subsequently save that report. Existing read-only Ask behavior is separate.

In a Git project the reader also runs in the project root, not in the parent's worktree,
so orders must name absolute input paths. A reader observes live files, not a snapshot. The parent should finish the input
before dispatch and avoid modifying it until the review finishes. An order needing
shell commands, test execution or output-file writes must use normal isolated Git
worktrees, or keep the existing shared-root serialization outside Git.

## Plan and tasks

1. Add the additive strict dispatch request field and CLI flag, with early refusals.
2. Carry read-only execution into fresh/resumed runner specs and enforce it at spawn.
3. Narrowly exempt those children from the non-Git scheduling cap; retain root leases.
4. Test active-parent overlap, writer exclusion, resource caps, CLI transport,
   persistence and runner restrictions. Demonstrate the regression test red before fix.

## Acceptance criteria

- A non-Git parent remains in an active turn while its explicitly read-only Claude
  child starts; neither monitoring nor a global lock override is needed.
- An ordinary child stays queued in the same fixture, including `kind=review` alone.
- The read-only child does not exceed maxParallel/project limits or bypass budget checks.
- The run record preserves readOnly across reload; fresh and continued sessions receive
  the same restriction. Unsupported runners cannot launch such a session.
- Claude arguments expose no Bash/Edit/Write/MCP/skills, even with conflicting tool,
  MCP and approval settings; the child's final answer reaches the parent report.
- No running cockpit settings, deployment, restart or shared files are modified.
