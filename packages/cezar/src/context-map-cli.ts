import { buildContextMap, renderContextMap } from './context-map.ts';

/** Adapter for `cezar context`; the caller owns process.exitCode. */
export async function runContextCli(args: string[], cwd = process.cwd()): Promise<number> {
  const usage = 'Usage: cezar context <query> [--max-chars N] (1000..16000; default 8000)';
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) { console.log(usage); return 0; }
  let query: string | undefined;
  let maxChars = 8000;
  let hasBudget = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--max-chars' && !hasBudget) {
      const value = args[++i];
      if (!value || !/^\d+$/.test(value)) { console.error(usage); return 2; }
      maxChars = Number(value);
      hasBudget = true;
    } else if (!arg.startsWith('-') && query === undefined) query = arg;
    else { console.error(usage); return 2; }
  }
  if (!query?.trim() || query.length > 1000 || !Number.isInteger(maxChars) || maxChars < 1000 || maxChars > 16000) {
    console.error(usage);
    return 2;
  }
  try {
    const result = await buildContextMap(query, cwd);
    process.stdout.write(renderContextMap(result, maxChars));
    return result.status === 'unavailable' ? 1 : 0;
  } catch {
    console.error('Local context unavailable.');
    return 1;
  }
}
