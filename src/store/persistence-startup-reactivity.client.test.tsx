import { createComputed, createRoot } from 'solid-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));

vi.mock('../lib/ipc', () => ({ invoke: mockInvoke }));

const claudeDef = {
  id: 'claude',
  name: 'Claude Code',
  command: 'claude',
  args: [],
  resume_args: ['--continue'],
  skip_permissions_args: [],
  description: '',
};

const TASKS = 30;
const ids = Array.from({ length: TASKS }, (_, i) => `t${i}`);

const savedTask = (id: string): Record<string, unknown> => ({
  id,
  name: id,
  projectId: 'project-1',
  branchName: `task/${id}`,
  worktreePath: `/repo/.worktrees/${id}`,
  notes: '',
  lastPrompt: '',
  shellCount: 0,
  gitIsolation: 'worktree',
  agentDef: claudeDef,
  agentIds: [`${id}-agent`],
});

let dispose: (() => void) | undefined;

beforeEach(() => {
  // Restored agents arm 15s idle timers; fake ones end with the test.
  vi.useFakeTimers();
  vi.resetModules();
  mockInvoke.mockReset();
  const persisted = JSON.stringify({
    projects: [{ id: 'project-1', name: 'Repo', path: '/repo', color: 'blue' }],
    tasks: Object.fromEntries(ids.map((id) => [id, savedTask(id)])),
    taskOrder: ids,
    collapsedTaskOrder: [],
    activeTaskId: null,
  });
  mockInvoke.mockImplementation(async (channel: string) =>
    channel === IPC.LoadAppState ? persisted : undefined,
  );
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  vi.useRealTimers();
});

/**
 * Watches every task's attention state the way the board's status dots do, plus
 * one reader of all tasks at once the way its lanes do, counting re-runs of each.
 */
async function watchAttention(): Promise<Record<string, number>> {
  const { getTaskAttentionState } = await import('./taskStatus');
  const runs: Record<string, number> = Object.fromEntries([...ids, 'board'].map((id) => [id, 0]));
  createRoot((done) => {
    dispose = done;
    for (const id of ids) {
      createComputed(() => {
        getTaskAttentionState(id);
        runs[id]++;
      });
    }
    createComputed(() => {
      for (const id of ids) getTaskAttentionState(id);
      runs.board++;
    });
  });
  return runs;
}

describe('restoring many tasks', () => {
  it('updates each task status a fixed number of times, not once per restored agent', async () => {
    const runs = await watchAttention();
    const { loadState } = await import('./persistence');
    await loadState();

    const { getTaskAttentionState } = await import('./taskStatus');
    expect(getTaskAttentionState('t0')).toBe('active');
    // First run, the restored task, its agent starting. Before the fix every
    // restored agent re-ran every task's status: TASKS + 2 runs each.
    expect(Math.max(...ids.map((id) => runs[id] ?? 0))).toBeLessThanOrEqual(4);
    // The restored agents start together, so a reader of every task runs once
    // for all of them rather than once per agent.
    expect(runs.board).toBeLessThanOrEqual(4);
  }, 20_000);

  it("leaves other tasks' status alone when one agent starts or goes idle", async () => {
    const runs = await watchAttention();
    const { loadState } = await import('./persistence');
    await loadState();
    const { markAgentSpawned, getTaskAttentionState } = await import('./taskStatus');
    const before = { ...runs };

    // Every restored agent goes quiet at the same time: the idle timeout.
    vi.advanceTimersByTime(20_000);
    expect(getTaskAttentionState('t0')).not.toBe('active');
    markAgentSpawned('t5-agent');
    expect(getTaskAttentionState('t5')).toBe('active');

    // t0's own agent went idle once; t5 starting again must not re-run it.
    expect(runs.t0 - before.t0).toBeLessThanOrEqual(1);
    expect(runs.t5 - before.t5).toBeLessThanOrEqual(2);
  }, 20_000);
});
