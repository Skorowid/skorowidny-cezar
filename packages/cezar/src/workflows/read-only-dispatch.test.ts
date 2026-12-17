import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunSpec } from '../core/agent-runner.ts';
import * as runners from '../core/runner-factory.ts';
import { RunStore, runRecordSchema } from '../runs/store.ts';
import { WorkspaceSemaphore } from '../workspace/semaphore.ts';
import { RunManager } from './run.ts';
import type { WorkflowDef } from './types.ts';

const workflow: WorkflowDef = { name: '(planned)', source: 'built-in', steps: [{ id: 'task', name: 'Task', prompt: '{{task}}' }] };

describe('read-only dispatch in a non-Git project', () => {
  let root: string;
  let store: RunStore;
  let manager: RunManager;
  let semaphore: WorkspaceSemaphore;
  let sessions: AgentRunSpec[];

  const waitFor = async (condition: () => boolean, ms = 5000) => {
    const deadline = Date.now() + ms;
    while (!condition()) {
      if (Date.now() > deadline) throw new Error('condition not met');
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  };

  beforeEach(() => {
    vi.stubEnv('CEZ_DRY_RUN', '1');
    vi.stubEnv('CEZ_DISPATCH', '1');
    vi.stubEnv('CEZ_API_URL', 'http://127.0.0.1:1');
    root = mkdtempSync(join(tmpdir(), 'cez-read-only-dispatch-'));
    writeFileSync(join(root, 'input.md'), 'Finished input\n');
    store = RunStore.open(join(root, '.ai/cezar'));
    semaphore = new WorkspaceSemaphore({ initial: { maxParallel: 3 } });
    manager = new RunManager(store, root, { semaphore });
    sessions = [];
    const createRunner = runners.createRunner;
    vi.spyOn(runners, 'createRunner').mockImplementation(backend => {
      const runner = createRunner(backend);
      const start = runner.startSession.bind(runner);
      vi.spyOn(runner, 'startSession').mockImplementation((spec, event, opts) => {
        sessions.push(spec);
        return start(spec, event, opts);
      });
      return runner;
    });
  });

  afterEach(async () => {
    for (const { id } of store.listRuns()) manager.cancel(id);
    await waitFor(() => store.listRuns().every(({ id }) => !manager.isActive(id)), 10000);
    manager.dispose();
    store.flush();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });

  const parent = async () => {
    const run = manager.startRun(workflow, { task: 'mock:slow still working', runner: 'claude', worktree: false });
    await waitFor(() => sessions.some(s => s.env?.CEZ_TASK_ID === run.id));
    return run;
  };

  it('starts a reader before the parent parks, leaves a writing review queued, and preserves restrictions on Continue', async () => {
    const active = await parent();
    const writer = manager.dispatch(active.id, { objective: 'Write a review file', kind: 'review', runner: 'claude' });
    const reader = manager.dispatch(active.id, { objective: 'mock:done Read input.md and return findings', kind: 'review', runner: 'claude', read_only: true });
    if ('refused' in writer || 'refused' in reader) throw new Error('dispatch refused');
    await waitFor(() => store.getRun(reader.id)?.status === 'done');
    expect(store.getRun(active.id)).toMatchObject({ status: 'running', activity: undefined });
    expect(store.getRun(writer.id)?.status).toBe('queued');
    expect(store.readEventsSync(active.id).some(e => e.type === 'note' && String(e.message).startsWith('parked — released'))).toBe(false);
    const first = sessions.find(s => s.env?.CEZ_TASK_ID === reader.id)!;
    expect(first).toMatchObject({ cwd: root, readOnly: true, allowedTools: ['Read', 'Grep', 'Glob'] });
    expect(first.systemPrompt).toContain('Cezar saves and delivers that answer');
    expect(store.readEventsSync(reader.id).some(e => e.type === 'note' && String(e.message).includes('waiting for exclusive access'))).toBe(false);
    const report = readFileSync(join(root, '.ai/cezar/dispatch', active.id, 'units', reader.id.slice(0, 8), 'report.md'), 'utf8');
    expect(report).not.toContain('no structured report');
    expect(report).toContain('Read input.md');
    store.flush();
    const durable = JSON.parse(readFileSync(join(root, '.ai/cezar/runs.json'), 'utf8')) as unknown[];
    expect(durable.map(r => runRecordSchema.parse(r)).find(r => r.id === reader.id)).toMatchObject({ readOnly: true, worktree: false });
    expect(manager.continueRun(reader.id, { text: 'mock:done Check the findings again' })).toEqual({ ok: true });
    await waitFor(() => sessions.filter(s => s.env?.CEZ_TASK_ID === reader.id).length === 2);
    expect(sessions.filter(s => s.env?.CEZ_TASK_ID === reader.id)[1]).toMatchObject({ readOnly: true, cwd: root });
    await waitFor(() => store.getRun(reader.id)?.status === 'done');
    expect(store.getRun(reader.id)?.dispatch?.report?.result).toContain('Check the findings again');
    expect(readFileSync(join(root, 'input.md'), 'utf8')).toBe('Finished input\n');
  }, 20000);

  it('keeps the workspace capacity and budget gates', async () => {
    manager.dispose();
    semaphore = new WorkspaceSemaphore({ initial: { maxParallel: 1 } });
    manager = new RunManager(store, root, { semaphore });
    const active = await parent();
    store.updateRun(active.id, { dispatch: { rootRunId: active.id, budgetUsd: 1 } });
    expect(manager.dispatch(active.id, { objective: 'Read', read_only: true, runner: 'claude', max_cost: 2 })).toHaveProperty('refused');
    const child = manager.dispatch(active.id, { objective: 'mock:done Read', read_only: true, runner: 'claude' });
    if ('refused' in child) throw new Error(child.refused);
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(store.getRun(child.id)?.status).toBe('queued');
    expect(sessions).toHaveLength(1);
  });

  it('refuses unsupported runners and workflow overrides before creating a child', async () => {
    const active = await parent();
    expect(manager.dispatch(active.id, { objective: 'Read', read_only: true, runner: 'codex' })).toHaveProperty('refused');
    expect(manager.dispatch(active.id, { objective: 'Read', read_only: true, runner: 'claude' }, { workflow })).toHaveProperty('refused');
    expect(store.listRuns()).toHaveLength(1);
  });
});
