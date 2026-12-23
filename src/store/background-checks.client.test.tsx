import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockNotify, verify } = vi.hoisted(() => ({
  mockNotify: vi.fn(),
  verify: { enabled: vi.fn(), run: vi.fn(), cancel: vi.fn() },
}));

vi.mock('./verification', () => ({
  backgroundVerifyEnabled: verify.enabled,
  runBackgroundVerify: verify.run,
  cancelBackgroundVerify: verify.cancel,
}));
vi.mock('./notification', () => ({ showNotification: mockNotify, NOTIFICATION_ERROR_MS: 10_000 }));

import { applyAgentHookEvent, clearAgentHookStatus } from './agentHookStatus';
import { setStore } from './core';
import { AUTO_BUILD_SETTLE_MS, startBackgroundChecks } from './background-checks';
import type { Project, Task } from './types';

let stop: (() => void) | undefined;
function report(taskId: string, state: 'working' | 'waiting' | 'done'): void {
  const events = { working: 'UserPromptSubmit', waiting: 'PermissionRequest', done: 'Stop' };
  applyAgentHookEvent({
    taskId,
    agentId: taskId + '-agent',
    state,
    event: events[state],
    at: Date.now(),
  });
}

function task(id: string): Task {
  return {
    id,
    name: `Task ${id}`,
    projectId: 'p1',
    branchName: `task/${id}`,
    worktreePath: `/repo/.worktrees/${id}`,
    agentIds: [id + '-agent'],
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
    gitIsolation: 'worktree',
  };
}

async function finishTurn(...ids: string[]) {
  for (const id of ids) report(id, 'working');
  for (const id of ids) report(id, 'done');
  await vi.advanceTimersByTimeAsync(AUTO_BUILD_SETTLE_MS);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  verify.enabled.mockReturnValue(true);
  verify.run.mockResolvedValue(undefined);
  for (const id of ['t1', 't2']) {
    const agentId = id + '-agent';
    clearAgentHookStatus(agentId);
    setStore('agents', agentId, { id: agentId, taskId: id, status: 'running' });
  }
  setStore('projects', [{ id: 'p1', name: 'Repo', path: '/repo', color: '' } as Project]);
  setStore('tasks', { t1: task('t1'), t2: task('t2') });
  stop = startBackgroundChecks();
});

afterEach(() => {
  stop?.();
  vi.useRealTimers();
});

describe('startBackgroundChecks', () => {
  it('verifies once a task has stayed idle after a turn', async () => {
    report('t1', 'working');
    report('t1', 'done');
    await vi.advanceTimersByTimeAsync(AUTO_BUILD_SETTLE_MS - 1);
    expect(verify.run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(verify.run).toHaveBeenCalledWith('t1', expect.any(Function));
    // The run asks again once its scan is back; a busy agent stops it.
    const stillIdle = verify.run.mock.calls[0]?.[1] as () => boolean;
    expect(stillIdle()).toBe(true);
    report('t1', 'working');
    expect(stillIdle()).toBe(false);
  });

  it('waits through an approval and checks readiness again before running verify', async () => {
    report('t1', 'working');
    report('t1', 'waiting');
    await vi.advanceTimersByTimeAsync(AUTO_BUILD_SETTLE_MS);
    expect(verify.run).not.toHaveBeenCalled();

    report('t1', 'done');
    await vi.advanceTimersByTimeAsync(AUTO_BUILD_SETTLE_MS);
    expect(verify.run).toHaveBeenCalledOnce();
    const stillIdle = verify.run.mock.calls[0]?.[1] as () => boolean;
    report('t1', 'waiting');
    expect(stillIdle()).toBe(false);
  });

  it('waits again when the agent picks work back up', async () => {
    report('t1', 'working');
    report('t1', 'done');
    await vi.advanceTimersByTimeAsync(AUTO_BUILD_SETTLE_MS / 2);
    report('t1', 'working');
    await vi.advanceTimersByTimeAsync(AUTO_BUILD_SETTLE_MS);
    expect(verify.run).not.toHaveBeenCalled();
  });

  it('does nothing unless the project turned it on', async () => {
    verify.enabled.mockReturnValue(false);
    await finishTurn('t1');
    expect(verify.run).not.toHaveBeenCalled();
  });

  it('runs one background verify at a time across tasks', async () => {
    let release: (() => void) | undefined;
    verify.run.mockImplementationOnce(() => new Promise<void>((resolve) => (release = resolve)));
    await finishTurn('t1', 't2');
    expect(verify.run.mock.calls.map(([id]) => id)).toEqual(['t1']);
    release?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(verify.run.mock.calls.map(([id]) => id)).toEqual(['t1', 't2']);
  });

  it('removes queued work when an agent resumes and waits for a new idle period', async () => {
    let release: (() => void) | undefined;
    verify.run.mockImplementationOnce(() => new Promise<void>((resolve) => (release = resolve)));
    await finishTurn('t1', 't2');
    report('t2', 'working');
    report('t2', 'done');
    release?.();
    await vi.advanceTimersByTimeAsync(AUTO_BUILD_SETTLE_MS - 1);
    expect(verify.run.mock.calls.map(([id]) => id)).toEqual(['t1']);
    await vi.advanceTimersByTimeAsync(1);
    expect(verify.run.mock.calls.map(([id]) => id)).toEqual(['t1', 't2']);
  });

  it('stops a background verify when the agent starts working again', async () => {
    report('t1', 'working');
    expect(verify.cancel).toHaveBeenCalledWith('t1');
  });

  it('notifies when a background verify fails', async () => {
    verify.run.mockResolvedValueOnce({ status: 'passed' });
    await finishTurn('t1');
    expect(mockNotify).not.toHaveBeenCalled();
    verify.run.mockResolvedValueOnce({ status: 'failed' });
    await finishTurn('t1');
    expect(mockNotify).toHaveBeenCalledWith(
      expect.stringContaining('Task t1: verify failed'),
      expect.anything(),
    );
  });
});
