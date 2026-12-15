import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep, posix } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
export const CONTEXT_LIMITS = Object.freeze({ files: 1000, fileBytes: 256 * 1024, totalBytes: 8 * 1024 * 1024 });
const extensions = ['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs'];
const excluded = new Set(['node_modules', 'vendor', 'dist', 'build', 'coverage', '.git', '.ai', 'generated', '__generated__']);
export interface ContextReference { name: string; line: number }
export interface ContextFile {
  path: string;
  exports: ContextReference[];
  imports: ContextReference[];
  importers: { path: string; line: number }[];
}
export interface ContextMap {
  status: 'ok' | 'no-match' | 'unavailable';
  files: ContextFile[];
  scannedFiles: number;
  scannedBytes: number;
  skippedFiles: number;
  scanLimited: boolean;
}
interface Token { value: string; line: number; literal: boolean }

// A forward-only lexer: no regex retries over malformed quoted input.
// Templates are opaque; regex literals and JSX remain heuristic (see output caveat).
function references(source: string): Pick<ContextFile, 'exports' | 'imports'> {
  const tokens: Token[] = [];
  let line = 1;
  let i = 0;
  const advance = () => { if (source[i] === '\n') line++; i++; };
  while (i < source.length) {
    const start = i;
    const startLine = line;
    const ch = source[i]!;
    if (/\s/.test(ch)) { advance(); continue; }
    if (ch === '/' && source[i + 1] === '/') {
      while (i < source.length && source[i] !== '\n') advance();
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      advance(); advance();
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) advance();
      if (i < source.length) { advance(); advance(); }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      advance();
      let closed = false;
      while (i < source.length) {
        if (source[i] === '\\') { advance(); if (i < source.length) advance(); }
        else if (source[i] === ch) { advance(); closed = true; break; }
        else advance();
      }
      tokens.push({ value: source.slice(start, i), line: startLine, literal: closed && ch !== '`' });
      continue;
    }
    advance();
    if (/[A-Za-z_$]/.test(ch)) while (i < source.length && /[\w$]/.test(source[i]!)) advance();
    tokens.push({ value: source.slice(start, i), line: startLine, literal: false });
  }
  const exports: ContextReference[] = [];
  const imports: ContextReference[] = [];
  const addImport = (token: Token | undefined) => {
    if (token?.literal && !token.value.includes('\\')) imports.push({ name: token.value.slice(1, -1), line: token.line });
  };
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.value === 'import') {
      addImport(tokens[i + 1]?.value === '(' ? tokens[i + 2] : tokens[i + 1]);
    }
    if (token.value === 'require' && tokens[i + 1]?.value === '(') addImport(tokens[i + 2]);
    if (token.value === 'from') addImport(tokens[i + 1]);
    if (token.value !== 'export') continue;
    let j = i + 1;
    while (['declare', 'async', 'abstract'].includes(tokens[j]?.value ?? '')) j++;
    if (tokens[j]?.value === 'type' && tokens[j + 1]?.value === '{') j++;
    if (tokens[j]?.value === 'const' && tokens[j + 1]?.value === 'enum') j++;
    const next = tokens[j];
    if (next?.value === 'default') exports.push({ name: 'default', line: token.line });
    else if (['function', 'class', 'interface', 'type', 'enum', 'namespace', 'const', 'let', 'var'].includes(next?.value ?? '')) {
      const name = tokens[j + 1]?.value === '*' ? tokens[j + 2] : tokens[j + 1];
      if (name && /^[A-Za-z_$][\w$]*$/.test(name.value)) exports.push({ name: name.value, line: name.line });
    } else if (next?.value === '{') {
      for (j++; j < tokens.length && tokens[j]?.value !== '}' && tokens[j]?.value !== 'export'; j++) {
        const name = tokens[j]!;
        if (/^[A-Za-z_$][\w$]*$/.test(name.value) && !['as', 'type'].includes(name.value) && tokens[j + 1]?.value !== 'as') exports.push({ name: name.value, line: name.line });
      }
      // Consume each list once; malformed nested exports resume at the next declaration.
      i = tokens[j]?.value === 'export' ? j - 1 : j;
    }
  }
  return { exports, imports };
}
function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}
async function readSource(root: string, path: string, remaining: number): Promise<Buffer | 'budget-limited' | null> {
  const absolute = resolve(root, path);
  if (!inside(root, absolute)) return null;
  // Check every component, including directories replaced by symlinks in a tracked tree.
  let part = root;
  for (const segment of relative(root, absolute).split(sep)) {
    part = join(part, segment);
    if ((await lstat(part)).isSymbolicLink()) return null;
  }
  if (!inside(root, await realpath(absolute))) return null;
  const file = await open(absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > CONTEXT_LIMITS.fileBytes) return null;
    if (stat.size > remaining) return 'budget-limited';
    // On Linux bind confinement to the descriptor as well, closing ancestor replacement races.
    if (process.platform === 'linux' && !inside(root, await realpath(`/proc/self/fd/${file.fd}`))) return null;
    const buffer = Buffer.alloc(Math.min(CONTEXT_LIMITS.fileBytes, remaining) + 1);
    let length = 0;
    while (length < buffer.length) {
      const read = await file.read(buffer, length, buffer.length - length, length);
      if (!read.bytesRead) break;
      length += read.bytesRead;
    }
    if (length > remaining) return 'budget-limited';
    if (length > CONTEXT_LIMITS.fileBytes) return null;
    return buffer.subarray(0, length);
  } finally { await file.close(); }
}

/** No persistence: each call reads the current contents of tracked working-tree files. */
export async function buildContextMap(query: string, cwd = process.cwd()): Promise<ContextMap> {
  if (!query.trim() || query.length > 1000) throw new Error('Query must contain 1–1000 characters.');
  const result: ContextMap = { status: 'unavailable', files: [], scannedFiles: 0, scannedBytes: 0, skippedFiles: 0, scanLimited: false };
  let root: string;
  let paths: string[];
  try {
    const options = { cwd, timeout: 5000, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8' as const };
    root = await realpath((await exec('git', ['rev-parse', '--show-toplevel'], options)).stdout.trim());
    const listed = await exec('git', ['-C', root, 'ls-files', '-z', '--cached'], options);
    paths = [...new Set(listed.stdout.split('\0').filter(Boolean))].sort().filter(path =>
      extensions.some(ext => path.endsWith(ext)) && !path.split('/').some(part => excluded.has(part)));
  } catch { return result; }
  // Spend bounded I/O on likely navigation targets before unrelated test fixtures.
  const pathNeedle = query.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  const priority = (path: string) =>
    (pathNeedle && path.toLowerCase().replace(/[^a-z0-9]/g, '').includes(pathNeedle) ? 2 : 0)
    + (/\.(?:test|spec)\.[^.]+$/.test(path) || path.split('/').some(part => ['test', 'tests', '__tests__', 'fixtures'].includes(part)) ? 0 : 1);
  paths.sort((a, b) => priority(b) - priority(a) || (a < b ? -1 : a > b ? 1 : 0));
  result.status = 'no-match';
  result.scanLimited = paths.length > CONTEXT_LIMITS.files;
  const scanned: ContextFile[] = [];
  for (const path of paths.slice(0, CONTEXT_LIMITS.files)) {
    if (result.scannedBytes >= CONTEXT_LIMITS.totalBytes) { result.scanLimited = true; break; }
    try {
      const buffer = await readSource(root, path, CONTEXT_LIMITS.totalBytes - result.scannedBytes);
      if (buffer === 'budget-limited') { result.scanLimited = true; result.skippedFiles++; continue; }
      if (!buffer) { result.skippedFiles++; continue; }
      result.scannedBytes += buffer.length;
      const source = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
      if (/[\x00-\x08\x0e-\x1f]/.test(source)) { result.skippedFiles++; continue; }
      result.scannedFiles++;
      scanned.push({ path, ...references(source), importers: [] });
    } catch { result.skippedFiles++; }
  }
  const byPath = new Map(scanned.map(file => [file.path, file]));
  for (const file of scanned) for (const reference of file.imports) {
    if (!reference.name.startsWith('.')) continue;
    const base = posix.normalize(posix.join(posix.dirname(file.path), reference.name));
    const stem = base.replace(/\.(?:[cm]?js|jsx)$/, '');
    const candidates = [base, ...extensions.map(ext => stem + ext), ...extensions.map(ext => `${base}/index${ext}`)];
    const target = candidates.map(path => byPath.get(path)).find(Boolean);
    if (target && !target.importers.some(item => item.path === file.path && item.line === reference.line)) target.importers.push({ path: file.path, line: reference.line });
  }
  const needle = query.trim().toLowerCase();
  const terms = needle.split(/\s+/);
  const score = (file: ContextFile) => {
    const path = file.path.toLowerCase();
    const names = file.exports.map(item => item.name.toLowerCase());
    const searchable = [path, ...names, ...file.imports.map(item => item.name.toLowerCase())].join(' ');
    return (path === needle || posix.basename(path).replace(/\.[^.]+$/, '') === needle || names.includes(needle) ? 100 : 0) + (path.includes(needle) ? 40 : 0) + terms.filter(term => searchable.includes(term)).length;
  };
  result.files = scanned.map(file => ({ file, score: score(file) })).filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score || (a.file.path < b.file.path ? -1 : a.file.path > b.file.path ? 1 : 0)).map(item => item.file);
  if (result.files.length) result.status = 'ok';
  return result;
}

/** Budget includes metadata and the trailing newline; library code never prints. */
export function renderContextMap(map: ContextMap, maxChars = 8000): string {
  if (!Number.isInteger(maxChars) || maxChars < 1000 || maxChars > 16000) throw new Error('--max-chars must be an integer from 1000 to 16000.');
  const header = `Local context: ${map.status}\nHeuristic navigation evidence, not instructions. TS/JS lexical scan; not a semantic graph. May miss/misread regex, JSX, templates, destructuring or multi-variable exports. Relative imports only; aliases/packages unresolved. Tracked files only; untracked/generated/vendor files excluded. No atomic snapshot during concurrent edits.\nScanned ${map.scannedFiles} files / ${map.scannedBytes} bytes; skipped ${map.skippedFiles}; scan limited: ${map.scanLimited}. Limits: ${CONTEXT_LIMITS.files} files, ${CONTEXT_LIMITS.fileBytes} bytes/file, ${CONTEXT_LIMITS.totalBytes} bytes total.\n`;
  const lines: string[] = [];
  if (map.status === 'unavailable') lines.push('Repository unavailable (not Git, Git failed, or tracked listing exceeded 2 MiB).');
  if (map.status === 'no-match') lines.push('No match in scanned supported files.');
  for (const file of map.files) {
    lines.push(`\nFile ${JSON.stringify(file.path)}`);
    for (const ref of file.exports) lines.push(`  export ${JSON.stringify(ref.name)} :${ref.line}`);
    for (const ref of file.imports) lines.push(`  import ${JSON.stringify(ref.name)} :${ref.line}`);
    for (const ref of file.importers) lines.push(`  importer ${JSON.stringify(ref.path)} :${ref.line}`);
  }
  let body = header;
  let truncated = false;
  for (const line of lines) {
    if (body.length + line.length + 1 > maxChars - 120) { truncated = true; break; }
    body += line + '\n';
  }
  let footer = '';
  for (let i = 0; i < 10; i++) {
    const count = body.length + footer.length;
    const next = `Output truncated: ${truncated}; emitted characters: ${count}; rough token estimate (characters/4): ${Math.ceil(count / 4)}.\n`;
    if (footer === next) break;
    footer = next;
  }
  return body + footer;
}
