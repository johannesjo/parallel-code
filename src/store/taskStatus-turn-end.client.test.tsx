import { afterEach, expect, it, vi } from 'vitest';

// Client suite: the turn-end watcher is a Solid effect, which only re-runs
// under the browser build.
const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('../lib/ipc', () => ({ invoke: invokeMock }));

import { IPC } from '../../electron/ipc/channels';
import { applyAgentHookEvent } from './agentHookStatus';
import { setStore } from './core';
import { clearAgentActivity, startTaskStatusPolling, stopTaskStatusPolling } from './taskStatus';
import type { AgentDef } from '../ipc/types';
import type { Agent, Task } from './types';

const flush = () => new Promise((resolve) => setTimeout(resolve, 2));

function hookEvent(state: 'working' | 'done', event: string): void {
  applyAgentHookEvent({ agentId: 'agent', taskId: 'task', state, event, at: Date.now() });
}

function worktreeStatusCalls(): unknown[] {
  return invokeMock.mock.calls.filter(([channel]) => channel === IPC.GetWorktreeStatus);
}

afterEach(() => {
  stopTaskStatusPolling();
  clearAgentActivity('agent');
  invokeMock.mockReset();
  setStore('taskOrder', []);
  setStore('agents', 'agent', undefined as unknown as Agent);
  setStore('tasks', 'task', undefined as unknown as Task);
});

it('refreshes git status as soon as the agent finishes a turn', async () => {
  setStore('tasks', 'task', {
    id: 'task',
    name: 'task',
    projectId: 'project',
    branchName: 'task/task',
    worktreePath: '/tmp/worktrees/task',
    agentIds: ['agent'],
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
    gitIsolation: 'worktree',
    baseBranch: 'main',
  });
  setStore('agents', 'agent', {
    id: 'agent',
    taskId: 'task',
    def: { name: 'Claude' } as AgentDef,
    resumed: false,
    status: 'running',
    exitCode: null,
    signal: null,
    lastOutput: [],
    generation: 0,
  });
  setStore('taskOrder', ['task']);
  invokeMock.mockResolvedValue({
    has_committed_changes: true,
    has_uncommitted_changes: false,
    current_branch: 'task/task',
    base_branch: 'main',
  });
  hookEvent('working', 'UserPromptSubmit');
  startTaskStatusPolling();
  await flush();
  // The working task is skipped by the initial sweep.
  expect(worktreeStatusCalls()).toHaveLength(0);

  hookEvent('done', 'Stop');
  await flush();

  expect(worktreeStatusCalls()).toHaveLength(1);
});

it('refreshes at most four tasks at once when restored agents stop one after another', async () => {
  const ids = ['t0', 't1', 't2', 't3', 't4', 't5'];
  const pending: Array<() => void> = [];
  invokeMock.mockImplementation(
    (channel: string) =>
      new Promise((resolve) => {
        if (channel !== IPC.GetWorktreeStatus) return resolve(undefined);
        pending.push(() =>
          resolve({ has_committed_changes: false, has_uncommitted_changes: false }),
        );
      }),
  );
  for (const id of ids) {
    setStore('tasks', id, {
      id,
      name: id,
      projectId: 'project',
      branchName: `task/${id}`,
      worktreePath: `/tmp/worktrees/${id}`,
      agentIds: [`agent-${id}`],
      shellAgentIds: [],
      notes: '',
      lastPrompt: '',
      gitIsolation: 'worktree',
      baseBranch: 'main',
    });
    setStore('agents', `agent-${id}`, {
      id: `agent-${id}`,
      taskId: id,
      def: { name: 'Claude' } as AgentDef,
      resumed: true,
      status: 'running',
      exitCode: null,
      signal: null,
      lastOutput: [],
      generation: 0,
    });
    applyAgentHookEvent({
      agentId: `agent-${id}`,
      taskId: id,
      state: 'working',
      event: 'UserPromptSubmit',
      at: Date.now(),
    });
  }
  setStore('taskOrder', ids);
  startTaskStatusPolling();
  await flush();

  try {
    for (const id of ids) {
      applyAgentHookEvent({
        agentId: `agent-${id}`,
        taskId: id,
        state: 'done',
        event: 'Stop',
        at: Date.now(),
      });
      await flush();
    }
    expect(worktreeStatusCalls()).toHaveLength(4);

    pending.shift()?.();
    await flush();
    expect(worktreeStatusCalls()).toHaveLength(5);

    while (pending.length > 0) {
      pending.shift()?.();
      await flush();
    }
    expect(worktreeStatusCalls()).toHaveLength(6);
  } finally {
    for (const resolve of pending) resolve();
    for (const id of ids) {
      clearAgentActivity(`agent-${id}`);
      setStore('agents', `agent-${id}`, undefined as unknown as Agent);
      setStore('tasks', id, undefined as unknown as Task);
    }
  }
});
