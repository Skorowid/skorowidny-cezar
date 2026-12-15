import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildContextMap, CONTEXT_LIMITS, renderContextMap } from './context-map.ts';

let root: string;
let outside: string;
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, timeout: 5000, stdio: 'pipe' });
async function file(path: string, content: string | Buffer) {
  await mkdir(join(root, path, '..'), { recursive: true });
  await writeFile(join(root, path), content);
}
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'context-map-'));
  outside = await mkdtemp(join(tmpdir(), 'context-map-outside-'));
  git('init');
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

describe('local context map', () => {
  it('ranks exported symbols and resolves literal relative imports/importers with lines', async () => {
    await file('src/alpha.ts', '// export const Fake = 0\nexport async function Alpha() {}\nexport { Alpha as PublicAlpha };\n');
    await file('src/beta.ts', 'import { Alpha }\n from "./alpha.js";\nexport const Beta = Alpha;\n');
    await file('src/dynamic.js', 'const alpha = require("./alpha");\nimport("./alpha.js");');
    git('add', '.');
    const result = await buildContextMap('Alpha', join(root, 'src'));
    expect(result.status).toBe('ok');
    expect(result.files[0]?.path).toBe('src/alpha.ts');
    expect(result.files[0]?.exports).toEqual([{ name: 'Alpha', line: 2 }, { name: 'PublicAlpha', line: 3 }]);
    expect(result.files[0]?.importers).toEqual([{ path: 'src/beta.ts', line: 2 }, { path: 'src/dynamic.js', line: 1 }, { path: 'src/dynamic.js', line: 2 }]);
    expect(result.files.find(f => f.path === 'src/beta.ts')?.imports).toEqual([{ name: './alpha.js', line: 2 }]);
  });
  it('uses modified tracked content, omits untracked and removed files', async () => {
    await file('live.ts', 'export const Old = 1;');
    await file('gone.ts', 'export const Old = 1;');
    git('add', '.');
    await file('live.ts', '\nexport const New = 2;');
    await file('untracked.ts', 'export const Old = 1;');
    await rm(join(root, 'gone.ts'));
    expect((await buildContextMap('New', root)).files[0]?.exports).toEqual([{ name: 'New', line: 2 }]);
    expect((await buildContextMap('Old', root)).status).toBe('no-match');
  });
  it('skips file and directory symlink escapes, binary and generated files', async () => {
    await file('safe/escape.ts', 'export const Secret = 1;');
    await file('link.ts', 'export const Secret = 1;');
    await file('binary.ts', Buffer.from('export const Secret=1;\0'));
    await file('dist/generated.ts', 'export const Secret=1;');
    git('add', '.');
    await writeFile(join(outside, 'escape.ts'), 'export const Secret = 100;');
    await rm(join(root, 'safe'), { recursive: true });
    await rm(join(root, 'link.ts'));
    await symlink(outside, join(root, 'safe'));
    await symlink(join(outside, 'escape.ts'), join(root, 'link.ts'));
    const result = await buildContextMap('Secret', root);
    expect(result.status).toBe('no-match');
    expect(result.scannedFiles).toBe(0);
    expect(result.skippedFiles).toBe(3);
  });
  it('enforces file count, per-file and total byte bounds', async () => {
    for (let i = 0; i < 1002; i++) await file(`small/${String(i).padStart(4, '0')}.ts`, 'export const Small=1;');
    git('add', '.');
    const many = await buildContextMap('Small', root);
    expect(many.scannedFiles).toBe(CONTEXT_LIMITS.files);
    expect(many.scanLimited).toBe(true);
    // A filename query still reaches a path beyond the otherwise lexical cap.
    const targeted = await buildContextMap('1001.ts', root);
    expect(targeted.files[0]?.path).toBe('small/1001.ts');
    await rm(join(root, 'small'), { recursive: true });
    git('rm', '-r', '--cached', 'small');
    await file('oversized.ts', 'x'.repeat(CONTEXT_LIMITS.fileBytes + 1));
    for (let i = 0; i < 34; i++) await file(`large/${i}.ts`, '//'+ ' '.repeat(CONTEXT_LIMITS.fileBytes - 2));
    git('add', '.');
    const large = await buildContextMap('anything', root);
    expect(large.scannedBytes).toBe(CONTEXT_LIMITS.totalBytes);
    expect(large.scanLimited).toBe(true);
    await rm(join(root, 'large'), { recursive: true });
    const oversized = await buildContextMap('oversized', root);
    expect(oversized.scannedFiles).toBe(0);
  });
  it('reports a partial byte-budget skip and still scans later small files', async () => {
    for (let i = 0; i < 33; i++) await file(`a${String(i).padStart(2, '0')}.ts`, '//'+ ' '.repeat(250 * 1024 - 2));
    await file('z.ts', 'export const Target = 1;');
    git('add', '.');
    const result = await buildContextMap('Target', root);
    expect(result.scannedBytes).toBeLessThan(CONTEXT_LIMITS.totalBytes);
    expect(result.skippedFiles).toBe(1);
    expect(result.scanLimited).toBe(true);
    expect(result.files[0]?.path).toBe('z.ts');
  });
  it('handles type export lists and const enums', async () => {
    await file('types.ts', 'type X = string;\nexport type { X };\nexport const enum Color { Red }');
    git('add', '.');
    const result = await buildContextMap('types', root);
    expect(result.files[0]?.exports).toEqual([{ name: 'X', line: 2 }, { name: 'Color', line: 3 }]);
  });
  it('bounds scanning of malformed escaped quotes without inventing exports', async () => {
    await file('malformed.ts', '\\"'.repeat(100000) + 'export const Ghost = 1;');
    git('add', '.');
    const result = await buildContextMap('Ghost', root);
    expect(result.status).toBe('no-match');
    expect(result.scannedFiles).toBe(1);
  }, 3000);
  it('does not rescan or duplicate malformed nested export lists', async () => {
    await file('broken.ts', 'export{'.repeat(30000) + '\nexport const Found = 1;');
    git('add', '.');
    const result = await buildContextMap('broken', root);
    expect(result.files[0]?.exports).toEqual([{ name: 'Found', line: 2 }]);
  }, 3000);
  it('has stable ranking, literal queries, explicit misses and unavailable results', async () => {
    await file('b.ts', 'export const Match = 1;');
    await file('a.ts', 'export const Match = 1;');
    git('add', '.');
    expect((await buildContextMap('Match', root)).files.map(f => f.path)).toEqual(['a.ts', 'b.ts']);
    const miss = await buildContextMap('.* $(touch injected)', root);
    expect(miss.status).toBe('no-match');
    expect(renderContextMap(miss)).toContain('No match');
    expect((await buildContextMap('Match', outside)).status).toBe('unavailable');
    await expect(buildContextMap('', root)).rejects.toThrow('Query');
  });
  it('bounds complete rendered output and reports exact character and rough token counts', async () => {
    await file('many.ts', Array.from({ length: 800 }, (_, i) => `export const Symbol${i} = 1;`).join('\n'));
    git('add', '.');
    const map = await buildContextMap('many', root);
    for (const budget of [1000, 8000, 16000]) {
      const output = renderContextMap(map, budget);
      expect(output.length).toBeLessThanOrEqual(budget);
      expect(output).toContain(`emitted characters: ${output.length};`);
      expect(output).toContain(`characters/4): ${Math.ceil(output.length / 4)}`);
      expect(output).toContain('Output truncated: true');
    }
    expect(() => renderContextMap(map, 999)).toThrow('--max-chars');
  });
});
