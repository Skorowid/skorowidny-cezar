import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createWorktreeWithOutcome, branchFor, WORKTREES_DIR } from './git-worktree.ts';
let repo: string;
const id = '12345678-1234-4234-8234-123456789012';
const git = (args: string[], cwd = repo) => execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 10000 });
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'cez-sparse-'));
  git(['init', '-q', '-b', 'main']);
  for (const dir of ['keep', 'big']) { mkdirSync(join(repo, dir)); writeFileSync(join(repo, dir, 'a.txt'), dir); }
  writeFileSync(join(repo, 'root.txt'), 'root');
  git(['add', '.']); git(['-c', 'user.name=Test', '-c', 'user.email=test@local', 'commit', '-qm', 'fixture']);
});
afterEach(() => rmSync(repo, { recursive: true, force: true, maxRetries: 3 }));
function expectSparse(path: string) {
  expect(existsSync(join(path, 'keep/a.txt'))).toBe(true);
  expect(existsSync(join(path, 'root.txt'))).toBe(true);
  expect(existsSync(join(path, 'big/a.txt'))).toBe(false);
  expect(git(['status', '--porcelain'], path)).toBe('');
}
it('preserves configured sparse checkout for new and reattached branches', async () => {
  git(['config', '--local', '--add', 'cezar.worktreeSparsePath', 'keep']);
  const first = await createWorktreeWithOutcome(repo, id, 'main');
  expectSparse(first.path); expect(first.materialized).toBe(true);
  expect((await createWorktreeWithOutcome(repo, id, 'main')).materialized).toBe(false);
  git(['worktree', 'remove', first.path]);
  const next = await createWorktreeWithOutcome(repo, id, 'main');
  expectSparse(next.path); expect(next.materialized).toBe(true);
  expect(existsSync(join(repo, 'big/a.txt'))).toBe(true);
});
it('keeps the full checkout default', async () => {
  const result = await createWorktreeWithOutcome(repo, id, 'main');
  expect(existsSync(join(result.path, 'big/a.txt'))).toBe(true);
  expect(existsSync(join(result.path, 'keep/a.txt'))).toBe(true);
});
it.each(['../outside', '/absolute', '-option', 'keep/*', 'keep//child', ''])('refuses invalid configured path %j before creating a worktree', async value => {
  git(['config', '--local', 'cezar.worktreeSparsePath', value]);
  await expect(createWorktreeWithOutcome(repo, id, 'main')).rejects.toThrow('invalid worktree sparse path');
  expect(existsSync(join(repo, WORKTREES_DIR, id))).toBe(false);
});
it('completes a pending checkout after interruption, even if repo settings changed', async () => {
  const path = join(repo, WORKTREES_DIR, id);
  git(['worktree', 'add', '--no-checkout', '-b', branchFor(id), path, 'main']);
  const marker = join(git(['rev-parse', '--absolute-git-dir'], path).trim(), 'cezar-sparse-pending.json');
  writeFileSync(marker, JSON.stringify(['keep']));
  const result = await createWorktreeWithOutcome(repo, id, 'main');
  expectSparse(path); expect(result.materialized).toBe(true); expect(existsSync(marker)).toBe(false);
  writeFileSync(join(path, 'keep/a.txt'), 'local edit');
  expect((await createWorktreeWithOutcome(repo, id, 'main')).materialized).toBe(false);
  expect(readFileSync(join(path, 'keep/a.txt'), 'utf8')).toBe('local edit');
});
it('refuses malformed pending state without changing the checkout', async () => {
  const path = join(repo, WORKTREES_DIR, id);
  git(['worktree', 'add', '--no-checkout', '-b', branchFor(id), path, 'main']);
  const marker = join(git(['rev-parse', '--absolute-git-dir'], path).trim(), 'cezar-sparse-pending.json');
  writeFileSync(marker, JSON.stringify(['../outside']));
  await expect(createWorktreeWithOutcome(repo, id, 'main')).rejects.toThrow('invalid worktree sparse path');
  expect(existsSync(marker)).toBe(true);
});
