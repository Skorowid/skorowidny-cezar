import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { runContextCli } from './context-map-cli.ts';

afterEach(() => vi.restoreAllMocks());
it.each([[], [''], ['x', 'y'], ['--unknown'], ['x', '--max-chars'], ['x', '--max-chars', '999'], ['x', '--max-chars', '16001'], ['x', '--max-chars', '1e3'], ['x', '--max-chars', '1000', '--max-chars', '2000'], ['x'.repeat(1001)]])('rejects invalid arguments %j', async (...args) => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const output = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  expect(await runContextCli(args)).toBe(2);
  expect(error).toHaveBeenCalled();
  expect(output).not.toHaveBeenCalled();
});
it('prints bounded current context, treats a miss as success and unavailable Git as failure', async () => {
  const root = await mkdtemp(join(tmpdir(), 'context-cli-'));
  const output = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  try {
    expect(await runContextCli(['name'], root)).toBe(1);
    execFileSync('git', ['init'], { cwd: root, timeout: 5000, stdio: 'pipe' });
    await writeFile(join(root, 'name.ts'), 'export const Name=1;');
    execFileSync('git', ['add', '.'], { cwd: root, timeout: 5000 });
    expect(await runContextCli(['Name', '--max-chars', '1000'], root)).toBe(0);
    const text = output.mock.calls.at(-1)?.[0] as string;
    expect(text).toContain('name.ts');
    expect(text.length).toBeLessThanOrEqual(1000);
    expect(await runContextCli(['--max-chars', '8000', 'missing'], root)).toBe(0);
    expect(output.mock.calls.at(-1)?.[0]).toContain('No match');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('shows command help without scanning a repository', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  expect(await runContextCli(['--help'], '/nonexistent/context-help')).toBe(0);
  expect(log).toHaveBeenCalledWith(expect.stringContaining('Usage: cezar context'));
});
