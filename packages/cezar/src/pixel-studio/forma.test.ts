import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createPixelJobInputSchema, pixelJobSchema } from '@open-mercato/cezar-contract';
import { startJob, readJob, resolveJobFile, installFor, listJobs, runWorker, exportPixelJob } from './pixel-studio.ts';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(p=>rm(p,{recursive:true,force:true}))); });
async function root() { const p=await mkdtemp(join(tmpdir(),'forma-test-')); roots.push(p); return p; }
const input = {tool:'forma' as const, description:'Two parts', code:'base = box(2, 1, 1)\ncap = box(1, 1, 0.1) | translate(0, 0, 0.6)',size:256 as const,view:'iso' as const};

it('produces a real named GLB scene, PNG, source and geometry QA through the Studio job path', async () => {
  const p=await root();
  const result=await startJob(installFor('/missing-python'),p,input);
  expect(result.status).toBe('done');
  const job=await readJob(join(p,'assets/jobs',result.jobId));
  expect(pixelJobSchema.parse(job)).toMatchObject({tool:'forma',backend:'forma',status:'done'});
  expect((await listJobs(p)).jobs).toHaveLength(1);
  const model=await resolveJobFile(p,job.id,job.outputs.model!);
  const bytes=await readFile(model.path);
  expect(bytes.subarray(0,4).toString()).toBe('glTF');
  const json=JSON.parse(bytes.subarray(20,20+bytes.readUInt32LE(12)).toString());
  expect(json.nodes.map((n:{name:string})=>n.name).sort()).toEqual(['base','cap']);
  const png=await readFile((await resolveJobFile(p,job.id,job.outputs.preview!)).path);
  expect(png.subarray(0,8).toString('hex')).toBe('89504e470d0a1a0a');
  expect(png.readUInt32BE(16)).toBe(256);
  expect(await readFile((await resolveJobFile(p,job.id,job.outputs.source!)).path,'utf8')).toBe(input.code);
  expect(job.qa.passed).toBe(true);
  await expect(runWorker(installFor('/missing'),p,'process',job.id)).rejects.toThrow('Forma');
  await expect(exportPixelJob(installFor('/missing'),p,job.id,'web')).rejects.toThrow('Forma');
  await expect(resolveJobFile(p,job.id,'../../secret.glb')).rejects.toThrow();
},20_000);

it('persists invalid and empty models as failed jobs with their source, then accepts a fresh model',async()=>{
 const p=await root();
 for (const code of ['not_a_model()', 'x = 2', 'secret = load("/etc/passwd")']) {
  const result=await startJob(installFor('/missing'),p,{...input,code});
  expect(result.status).toBe('failed');
  const job=await readJob(join(p,'assets/jobs',result.jobId));
  expect(job.error).toBeTruthy(); expect(job.outputs.model).toBeUndefined();
  expect(job.qa.passed).not.toBe(true);
 }
 expect((await startJob(installFor('/missing'),p,input)).status).toBe('done');
},20_000);

it('rejects invalid limits, unrelated controls and executable paths at the API boundary',()=>{
 for(const extra of [{code:''},{code:'x'.repeat(32001)},{size:4096},{view:'../../x'},{backend:'gpu'},{command:'sh'},{description:' '}])
  expect(createPixelJobInputSchema.safeParse({...input,...extra}).success).toBe(false);
 expect(createPixelJobInputSchema.parse({tool:'forma',code:input.code})).toMatchObject({size:512,view:'iso'});
});

it('kills a timed-out worker, persists failure and releases the single-worker slot',async()=>{
 const p=await root();
 const first=startJob(installFor('/missing'),p,input,1);
 await expect(startJob(installFor('/missing'),p,input)).rejects.toThrow('busy');
 const result=await first;
 expect(result.status).toBe('failed');
 expect((await readJob(join(p,'assets/jobs',result.jobId))).error).toContain('time limit');
 expect((await startJob(installFor('/missing'),p,input)).status).toBe('done');
},20_000);
