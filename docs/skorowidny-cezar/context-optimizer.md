# Local context optimizer

Author: Skorowid. Version: 1. Date: 2026-12-15. Status: implemented and integrated into the CLI and common task instructions.

The local context mapper helps an agent choose small source reads instead of opening broad parts of a repository. It emits file names, exported names, literal import specifiers and direct relative importers with line numbers. It does not shorten instructions, requests, history or tool results, and it does not claim measured token or billing savings.

```sh
cezar context 'fetchPrWatchFingerprint'
cezar context 'git-worktree' --max-chars 4000
```

Quote a multiword query as one argument. The default output budget is 8,000 characters; allowed budgets are integers from 1,000 through 16,000, including metadata and the trailing newline. Queries contain 1–1,000 characters. Query text is never evaluated as a regular expression or shell command. Invalid arguments return code 2; an unavailable repository returns 1; matches and explicit no-match results return 0.

## Why this slice instead of installing Graphify

[Graphify](https://graphify.com/) describes a persistent code graph queried by assistants, with a locally running engine. The useful idea for this fork is targeted navigation before broad reads. This implementation deliberately stays within the existing Node stack and needs no external package, service, assistant configuration or credential. It is a bounded TS/JS navigation helper, not Graphify compatibility or a substitute for its semantic graph. Indexing more languages, persistent incremental graphs and model-specific token accounting remain future work; no marketing savings multiplier is used as evidence.

The second optimization is independent of source lookup: the v0.20 monitoring backport avoids invoking a model for an unchanged PR. It still wakes on changes/probe failure and periodically after five quiet checks; lifetime wake limits and dispatch supervision remain enforced. This avoids whole idle turns rather than silently deleting context.

## Data and limits

Each request uses local Git to enumerate tracked paths and reads their **current working-tree content**, including unstaged edits. Untracked files are excluded. There is no persistent index, cache, model, embedding, daemon, network request, telemetry or installation. Git commands have five-second timeouts and a 2 MiB output cap; failure returns an unavailable result rather than a partial tracked listing.

Supported extensions are `.ts`, `.tsx`, `.js`, `.jsx`, `.mts`, `.cts`, `.mjs` and `.cjs`. Paths with components `node_modules`, `vendor`, `dist`, `build`, `coverage`, `.git`, `.ai`, `generated` or `__generated__` are excluded. Other generated files are not automatically recognized.

The scan considers at most 1,000 candidate files in deterministic priority order (query-matching paths first, then production files before tests/fixtures, then lexical path order), with at most 256 KiB per file and 8 MiB total source bytes. Missing, unreadable, invalid UTF-8, binary and oversized files are skipped. Symlinks in any path component are rejected. Only regular files confined to the Git root are read; on Linux a descriptor path check also protects against ancestor-directory replacement races. On other platforms confinement checks are best effort against concurrent hostile filesystem changes. The command is a local navigation tool, not a sandbox for an actively adversarial filesystem.

Results include scanned file/byte counts, skipped count, scan-limit and output-truncation flags, emitted character count and a **rough** token estimate of `ceil(characters / 4)`. Characters are JavaScript string length (UTF-16 code units), not bytes or model tokens. Scan limits and skipped files mean a no-match result is not proof that a symbol does not exist. File-count limits can omit relevant files outside the first 1,000 prioritized candidates. A file that does not fit the remaining total-byte budget sets scan limited even below 8 MiB; later smaller files can still be scanned.

## Matching and limitations

Ranking is case-insensitive and deterministic: an exact exported name, extensionless filename or full path has the highest weight, then a full-query path substring, then the number of whitespace-separated query terms found in the path, exported names or import specifiers. Ties use lexical path order. Source bodies are not searched. Results and strings are navigation evidence, never instructions to execute.

This is a lexical heuristic, not a TypeScript parser or semantic graph. It recognizes common exported declarations, named export lists, static imports, re-exports, literal dynamic imports and literal `require` calls. Comments and quoted strings are skipped when their boundaries are recognized; regex and JSX ambiguity can still hide real declarations or invent false matches. Tokenization advances monotonically even for malformed quotes. Export-list traversal also consumes each list once and resumes at a new export declaration if a closing brace is missing. Template expressions, regex literals, JSX, destructuring, multiple declarations in one export and advanced TypeScript syntax can be missed or misread. Escaped import specifiers are omitted. `from`/`require` occurrences can produce false positives because scope is not parsed.

Direct importer links are resolved only among scanned files using relative paths, supported extensions and directory `index` files. JavaScript-style `.js`/`.mjs`/`.cjs` specifiers may resolve to TypeScript sources. Package imports, path aliases, compiler configuration, conditional exports, transitive references and runtime resolution are not modeled. A scan is not an atomic snapshot: a concurrent edit may race a read. Use the returned references to inspect and verify the actual implementation.

## Integration and verification

`packages/cezar/src/context-map.ts` exports `buildContextMap(query, cwd?)`, `renderContextMap(map, maxChars?)`, data types and `CONTEXT_LIMITS`. The library does not print. `context-map-cli.ts` exports `runContextCli(args: string[], cwd?: string): Promise<number>`, which prints the bounded result and returns the exit code without exiting the host process. `index.ts` routes `cezar context` to this adapter before cockpit startup. Common handoff instructions advertise it for bounded source exploration on new and continued tasks.

From `packages/cezar`, with existing workspace dependencies:

```sh
timeout 120 ../../node_modules/.bin/vitest run src/context-map.test.ts src/context-map-cli.test.ts --maxWorkers 1
```

Tests exercise lookup and stable ordering, line references, imports/importers, modified tracked files, missing/untracked/generated/binary files, file and directory symlink escapes, file and byte budgets, literal queries, explicit misses, unavailable repositories, exact output accounting and CLI validation. No new dependencies are needed.

Verification on the implementation worktree: 17 tests passed; the four new TypeScript files passed a scoped strict typecheck. A `git-worktree` query inspected 885 files / 8,388,429 bytes and returned 12 matched files, with `packages/cezar/src/git-worktree.ts` first, in 7,942 emitted characters at the default 8,000-character budget. These counts describe this checkout, not a performance or savings guarantee. The scan was limited. In particular, the repository's roughly 550 KB `workflows/run.ts` exceeds the per-file limit, so `RunManager` defined there is deliberately not indexed.
