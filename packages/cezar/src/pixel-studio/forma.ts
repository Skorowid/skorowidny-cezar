import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createPixelJobInputSchema, type CreatePixelJobInput } from '@open-mercato/cezar-contract';

// Author: Skorowid. WASM runs in a disposable process: a bad model cannot stall the cockpit.
const run = promisify(execFile);
const WORKER = `
import { loadForma } from ${JSON.stringify(import.meta.resolve('forma-3d'))};
let input = '';
for await (const chunk of process.stdin) input += chunk;
const {code, size, view} = JSON.parse(input);
const session = (await loadForma()).createSession();
try {
  const qa = session.eval(code, {strict:true, unit:'m'});
  if (!qa.ok || !Object.keys(qa.parts).length) throw new Error(qa.text || 'Model has no parts');
  const model = session.exportSceneBytes('glb');
  const preview = session.exportScenePngBytes(size, view);
  if (model.length > 8*1024*1024 || preview.length > 4*1024*1024) throw new Error('Model exceeds output limit');
  process.stdout.write(JSON.stringify({qa, model:Buffer.from(model).toString('base64'), preview:Buffer.from(preview).toString('base64')}));
} finally { session.free(); }
`;
let running = false;

/** Produce a library job with the pinned, offline Forma engine; no host file imports or shell. */
export async function createFormaJob(root: string, value: CreatePixelJobInput, timeoutMs = 60_000): Promise<{jobId: string; status: 'done' | 'failed'}> {
  const input = createPixelJobInputSchema.parse(value);
  if (input.tool !== 'forma') throw new Error('Expected Forma input');
  if (running) throw new Error('Forma is busy; wait for the current model');
  running = true;
  try {
    const id = `forma-${randomUUID()}`;
    const dir = join(root, id);
    await mkdir(join(dir, 'out'), {recursive:true});
    const now = new Date().toISOString();
    const job = {schema:'pixelforge.job/1', id, tool:'forma', backend:'forma', status:'processing', created:now, updated:now,
      params:{description:input.description, engine:'forma-3d@0.4.5', size:input.size, view:input.view},
      generation:[], outputs:{} as Record<string,string>, qa:{} as Record<string,unknown>, error:null as string|null};
    const save = async () => {
      job.updated = new Date().toISOString();
      await writeFile(join(dir,'job.json.tmp'), JSON.stringify(job,null,2));
      await rename(join(dir,'job.json.tmp'),join(dir,'job.json'));
    };
    await writeFile(join(dir,'out','source.forma'),input.code);
    job.outputs.source = 'out/source.forma';
    await save();
    try {
      const task = run(process.execPath, ['--max-old-space-size=256', '--wasm-max-mem-pages=8192', '--input-type=module', '-e', WORKER], {timeout:timeoutMs, maxBuffer:18*1024*1024, killSignal:'SIGKILL'});
      task.child.stdin?.end(JSON.stringify(input));
      const {stdout} = await task;
      const result = JSON.parse(stdout);
      await writeFile(join(dir,'out','model.glb'),Buffer.from(result.model,'base64'));
      await writeFile(join(dir,'out','preview.png'),Buffer.from(result.preview,'base64'));
      await writeFile(join(dir,'out','geometry.json'),JSON.stringify(result.qa,null,2));
      Object.assign(job.outputs,{model:'out/model.glb',preview:'out/preview.png',json:'out/geometry.json'});
      job.qa = {parts:Object.keys(result.qa.parts).length, elapsed_ms:result.qa.elapsed_ms, engine:'forma-3d@0.4.5', geometry:result.qa, passed:true};
      job.status = 'done';
    } catch (error) {
      const e = error as Error & {stderr?:string; killed?:boolean};
      // Do not persist the execFile error's command (it contains internal installation paths).
      job.error = e.killed ? `Forma exceeded the ${timeoutMs} ms time limit.` : (e.stderr?.split('\n').find(l=>l.startsWith('Error:')) ?? 'Forma could not produce this model. Check the script and model complexity.').slice(0,2000);
      job.status = 'failed';
    }
    await save();
    return {jobId:id,status:job.status as 'done'|'failed'};
  } finally { running = false; }
}
