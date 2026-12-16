import { describe, it, expect, vi, afterEach } from 'vitest';

// Uses the REAL solid store (unlike taskStatus.test.ts, whose mock harness
// historically REPLACED objects on setStore). Solid's setStore MERGES objects
// at a path, so snapshot flags omitted from a later write survive it — the
// exact behavior the flag-lifecycle regressions cover.
const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('../lib/ipc', () => ({ invoke: invokeMock }));
const windowState = vi.hoisted(() => ({ visible: true }));
vi.mock('../lib/windowVisibility', () => ({ isWindowVisible: () => windowState.visible }));
vi.mock('../lib/log', async (importOriginal) => ({
  // Keep the real errMessage; only silence the log channels.
  ...(await importOriginal<typeof import('../lib/log')>()),
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

import { store, setStore } from './core';
import {
  refreshTaskStatus,
  refreshAllTaskGitStatus,
  clearTaskGitStatusTracking,
  getBranchDivergence,
  markAgentBusy,
  isTaskTerminalBusy,
  getTaskAttentionState,
  isAgentIdle,
  markAgentOutput,
  clearAgentActivity,
  startTaskStatusPolling,
  stopTaskStatusPolling,
} from './taskStatus';
import { undoBranchAdoption } from './task-branch';
import { IPC } from '../../electron/ipc/channels';
import type { AgentDef } from '../ipc/types';
import type { Agent, Task, TaskGitStatusSnapshot } from './types';
import type { WorktreeStatus } from '../ipc/types';

const seededTaskIds: string[] = [];

/** Seed a worktree task and register it for afterEach cleanup. */
function seedTask(taskId: string): void {
  seededTaskIds.push(taskId);
  const task: Task = {
    id: taskId,
    name: taskId,
    projectId: 'project-1',
    branchName: `task/${taskId}`,
    worktreePath: `/tmp/worktrees/${taskId}`,
    agentIds: [],
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
    gitIsolation: 'worktree',
    baseBranch: 'main',
  };
  setStore('tasks', taskId, task);
}

function worktreeStatus(currentBranch: string): WorktreeStatus {
  return {
    has_committed_changes: true,
    has_uncommitted_changes: false,
    current_branch: currentBranch,
    base_branch: 'main',
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 2));

/** Two refreshes with a Date.now() gap — enough for the two-snapshot debounce. */
async function refreshTwice(taskId: string): Promise<void> {
  refreshTaskStatus(taskId);
  await flush();
  await flush();
  refreshTaskStatus(taskId);
  await flush();
}

const seededAgentIds: string[] = [];

/** Give a seeded task a running agent and register it for cleanup. */
function seedAgent(taskId: string, agentId: string): void {
  seededAgentIds.push(agentId);
  const agent: Agent = {
    id: agentId,
    taskId,
    def: { name: 'Claude' } as AgentDef,
    resumed: false,
    status: 'running',
    exitCode: null,
    signal: null,
    lastOutput: [],
    generation: 0,
  };
  setStore('agents', agentId, agent);
  setStore('tasks', taskId, 'agentIds', [agentId]);
}

function worktreeStatusCalls(taskId: string): unknown[] {
  return invokeMock.mock.calls.filter(
    ([channel, args]) =>
      channel === IPC.GetWorktreeStatus &&
      (args as { worktreePath: string }).worktreePath === `/tmp/worktrees/${taskId}`,
  );
}

afterEach(() => {
  invokeMock.mockReset();
  windowState.visible = true;
  for (const agentId of seededAgentIds.splice(0)) {
    clearAgentActivity(agentId);
    setStore('agents', agentId, undefined as unknown as Agent);
  }
  const ids = seededTaskIds.splice(0);
  setStore('taskOrder', (order) => order.filter((id) => !ids.includes(id)));
  for (const taskId of ids) {
    clearTaskGitStatusTracking(taskId);
    setStore('tasks', taskId, undefined as unknown as Task);
    setStore('taskGitStatus', taskId, undefined as unknown as TaskGitStatusSnapshot);
  }
});

describe('refreshTaskStatus snapshot flag lifecycle', () => {
  it('clears error, refreshing and stale flags on a successful refresh', async () => {
    seedTask('t-flags');
    // Poisoned snapshot: one failed refresh (error), a 5-minute polling gap
    // (stale) and a pending invalidateExisting pass (refreshing) all merged in.
    setStore('taskGitStatus', 't-flags', {
      has_committed_changes: false,
      has_uncommitted_changes: false,
      current_branch: 'task/t-flags',
      base_branch: 'main',
      refreshedAt: 1_000,
      error: 'boom',
      stale: true,
      refreshing: true,
    });
    invokeMock.mockResolvedValue(worktreeStatus('task/t-flags'));

    refreshTaskStatus('t-flags');
    await flush();

    const snapshot = store.taskGitStatus['t-flags'];
    expect(snapshot.error).toBeUndefined();
    expect(snapshot.refreshing).toBe(false);
    expect(snapshot.stale).toBe(false);
    expect(snapshot.current_branch).toBe('task/t-flags');
    expect(snapshot.refreshedAt).toBeGreaterThan(1_000);
  });

  it('drops the commit and line counts a later refresh no longer reports', async () => {
    seedTask('t-unreadable');
    setStore('taskGitStatus', 't-unreadable', {
      ...worktreeStatus('task/t-unreadable'),
      has_commits_ahead: true,
      head_sha: 'abc123',
      lines_added: 12,
      lines_removed: 3,
      refreshedAt: 1_000,
    });
    // An unreadable worktree reports none of the optional fields.
    invokeMock.mockResolvedValue({
      has_committed_changes: false,
      has_uncommitted_changes: false,
      current_branch: null,
      base_branch: null,
    } satisfies WorktreeStatus);

    refreshTaskStatus('t-unreadable');
    await flush();

    const snapshot = store.taskGitStatus['t-unreadable'];
    expect(snapshot.has_commits_ahead).toBeUndefined();
    expect(snapshot.head_sha).toBeUndefined();
    expect(snapshot.lines_added).toBeUndefined();
    expect(snapshot.lines_removed).toBeUndefined();
  });

  it('adopts the switched branch again after the snapshot went stale', async () => {
    seedTask('t-stale');
    // A background task not polled for 5 minutes gets stale merged into its
    // snapshot. The plain background poll (no invalidateExisting, so nothing
    // clears the flag explicitly) must still recover divergence detection.
    setStore('taskOrder', [...store.taskOrder, 't-stale']);
    setStore('taskGitStatus', 't-stale', {
      has_committed_changes: false,
      has_uncommitted_changes: false,
      current_branch: 'task/t-stale',
      base_branch: 'main',
      refreshedAt: 1_000,
      stale: true,
    });
    invokeMock.mockResolvedValue(worktreeStatus('fix/issue-42'));

    await refreshAllTaskGitStatus();
    // Two-snapshot debounce: the first sighting alone must not adopt.
    expect(store.tasks['t-stale'].branchName).toBe('task/t-stale');

    await flush(); // separate Date.now() timestamps for the two snapshots
    await refreshAllTaskGitStatus();

    expect(store.tasks['t-stale'].branchName).toBe('fix/issue-42');
    expect(store.tasks['t-stale'].branchAdoptedFrom).toBe('task/t-stale');
  });

  it('adopts the switched branch again after a transient refresh error', async () => {
    seedTask('t-error');
    invokeMock.mockRejectedValueOnce(new Error('index.lock held'));
    refreshTaskStatus('t-error');
    await flush();
    expect(store.taskGitStatus['t-error'].error).toBe('index.lock held');

    invokeMock.mockResolvedValue(worktreeStatus('fix/issue-7'));
    await refreshTwice('t-error');

    expect(store.taskGitStatus['t-error'].error).toBeUndefined();
    expect(store.tasks['t-error'].branchName).toBe('fix/issue-7');
    expect(store.tasks['t-error'].branchAdoptedFrom).toBe('task/t-error');
  });
});

describe('branch auto-adoption', () => {
  it('adopts a confirmed divergent branch and clears the divergence', async () => {
    seedTask('t-adopt');
    invokeMock.mockResolvedValue(worktreeStatus('feature/agent-picked'));

    await refreshTwice('t-adopt');

    expect(store.tasks['t-adopt'].branchName).toBe('feature/agent-picked');
    expect(store.tasks['t-adopt'].branchAdoptedFrom).toBe('task/t-adopt');
    // Task now tracks the worktree branch, so nothing diverges anymore.
    expect(getBranchDivergence('t-adopt')).toBeNull();
  });

  it('does not adopt on a single sighting (transient checkouts)', async () => {
    seedTask('t-single');
    invokeMock.mockResolvedValue(worktreeStatus('feature/transient'));

    refreshTaskStatus('t-single');
    await flush();

    expect(store.tasks['t-single'].branchName).toBe('task/t-single');
    expect(store.tasks['t-single'].branchAdoptedFrom).toBeUndefined();
  });

  it('does not adopt the base branch, but keeps the divergence visible', async () => {
    seedTask('t-base');
    invokeMock.mockResolvedValue(worktreeStatus('main'));

    await refreshTwice('t-base');

    expect(store.tasks['t-base'].branchName).toBe('task/t-base');
    expect(store.tasks['t-base'].branchAdoptedFrom).toBeUndefined();
    expect(getBranchDivergence('t-base')).toEqual({
      kind: 'switched',
      branch: 'main',
      adoptable: false,
    });
  });

  it('undo restores the previous branch and blocks re-adoption', async () => {
    seedTask('t-undo');
    invokeMock.mockResolvedValue(worktreeStatus('feature/unwanted'));
    await refreshTwice('t-undo');
    expect(store.tasks['t-undo'].branchName).toBe('feature/unwanted');

    undoBranchAdoption('t-undo');

    expect(store.tasks['t-undo'].branchName).toBe('task/t-undo');
    expect(store.tasks['t-undo'].branchAdoptedFrom).toBeUndefined();
    expect(store.tasks['t-undo'].branchOfferDismissed).toBe('feature/unwanted');

    // The worktree is still on the unwanted branch — further polls must not
    // adopt it again.
    await refreshTwice('t-undo');
    expect(store.tasks['t-undo'].branchName).toBe('task/t-undo');
    expect(store.tasks['t-undo'].branchAdoptedFrom).toBeUndefined();
  });

  it('does not adopt a branch name the IPC layer would reject', async () => {
    seedTask('t-invalid');
    // git itself allows ';' in refnames, but every branch-parameterized IPC
    // call (merge, diff, close) would refuse it — adopting would wedge the task.
    invokeMock.mockResolvedValue(worktreeStatus('feature/pwn;x'));

    await refreshTwice('t-invalid');

    expect(store.tasks['t-invalid'].branchName).toBe('task/t-invalid');
    expect(store.tasks['t-invalid'].branchAdoptedFrom).toBeUndefined();
    expect(getBranchDivergence('t-invalid')).toEqual({
      kind: 'switched',
      branch: 'feature/pwn;x',
      adoptable: false,
    });
  });

  it('does not adopt while the task is closing', async () => {
    seedTask('t-closing');
    setStore('tasks', 't-closing', 'closingStatus', 'closing');
    invokeMock.mockResolvedValue(worktreeStatus('feature/too-late'));

    await refreshTwice('t-closing');

    expect(store.tasks['t-closing'].branchName).toBe('task/t-closing');
    expect(store.tasks['t-closing'].branchAdoptedFrom).toBeUndefined();
  });
});

describe('git status freshness', () => {
  it('keeps sweeping a task whose shell is busy', async () => {
    seedTask('t-shell');
    setStore('taskOrder', [...store.taskOrder, 't-shell']);
    setStore('tasks', 't-shell', 'shellAgentIds', ['s-shell']);
    seededAgentIds.push('s-shell');
    // A dev server printing in a shell is not agent work; skipping the task
    // let its snapshot go stale and drop it from ready.
    markAgentBusy('s-shell');
    invokeMock.mockResolvedValue(worktreeStatus('task/t-shell'));

    await refreshAllTaskGitStatus();

    expect(worktreeStatusCalls('t-shell')).toHaveLength(1);
  });

  it('skips a task whose agent is working', async () => {
    seedTask('t-busy');
    seedAgent('t-busy', 'a-busy');
    setStore('taskOrder', [...store.taskOrder, 't-busy']);
    markAgentBusy('a-busy');
    invokeMock.mockResolvedValue(worktreeStatus('task/t-busy'));

    await refreshAllTaskGitStatus();

    expect(worktreeStatusCalls('t-busy')).toHaveLength(0);
  });

  it('leaves the active task to its fast timer while the window is visible', async () => {
    const previousActive = store.activeTaskId;
    seedTask('t-active');
    setStore('taskOrder', [...store.taskOrder, 't-active']);
    setStore('activeTaskId', 't-active');
    invokeMock.mockResolvedValue(worktreeStatus('task/t-active'));
    try {
      await refreshAllTaskGitStatus();
      expect(worktreeStatusCalls('t-active')).toHaveLength(0);

      // The fast timer pauses while hidden; the sweep must keep the snapshot
      // from going stale and dropping the task from ready.
      windowState.visible = false;
      await refreshAllTaskGitStatus();
      expect(worktreeStatusCalls('t-active')).toHaveLength(1);
    } finally {
      setStore('activeTaskId', previousActive);
    }
  });

  it('keeps a ready task’s quiet terminal busy until the foreground job ends', async () => {
    const taskId = 'quiet-task';
    const shell = 'quiet-shell';
    seedTask(taskId);
    setStore('taskOrder', [...store.taskOrder, taskId]);
    setStore('tasks', taskId, 'shellAgentIds', [shell]);
    let jobs = [shell];
    invokeMock.mockImplementation(async (channel) =>
      channel === IPC.ListBusyShellIds ? jobs : worktreeStatus('task/quiet-task'),
    );
    vi.useFakeTimers();
    try {
      startTaskStatusPolling();
      markAgentOutput(shell, new TextEncoder().encode('running...'), taskId);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(getTaskAttentionState(taskId)).toBe('ready');
      expect(isTaskTerminalBusy(taskId)).toBe(true);
      expect(isAgentIdle(shell)).toBe(false);
      jobs = [];
      await vi.advanceTimersByTimeAsync(5_000);
      expect(isTaskTerminalBusy(taskId)).toBe(false);
      expect(isAgentIdle(shell)).toBe(true);
    } finally {
      stopTaskStatusPolling();
      clearAgentActivity(shell);
      vi.useRealTimers();
    }
  });

  it('allows one outstanding shell sample and discards it after polling stops', async () => {
    seedTask('slow-task');
    setStore('taskOrder', [...store.taskOrder, 'slow-task']);
    setStore('tasks', 'slow-task', 'shellAgentIds', ['slow-shell']);
    let finishSample: (shells: string[]) => void = () => {};
    const sample = new Promise<string[]>((resolve) => {
      finishSample = resolve;
    });
    invokeMock.mockImplementation(async (channel) =>
      channel === IPC.ListBusyShellIds ? sample : worktreeStatus('task/slow-task'),
    );
    vi.useFakeTimers();
    try {
      startTaskStatusPolling();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(
        invokeMock.mock.calls.filter(([channel]) => channel === IPC.ListBusyShellIds),
      ).toHaveLength(1);
      stopTaskStatusPolling();
      finishSample(['slow-shell']);
      await vi.advanceTimersByTimeAsync(0);
      expect(isAgentIdle('slow-shell')).toBe(true);
    } finally {
      stopTaskStatusPolling();
      vi.useRealTimers();
    }
  });

  it('pauses the 5s active-task poll while the window is hidden', async () => {
    const previousActive = store.activeTaskId;
    seedTask('t-poll');
    setStore('taskOrder', [...store.taskOrder, 't-poll']);
    setStore('activeTaskId', 't-poll');
    invokeMock.mockResolvedValue(worktreeStatus('task/t-poll'));
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      startTaskStatusPolling();
      await flush();
      expect(worktreeStatusCalls('t-poll')).toHaveLength(1);

      windowState.visible = false;
      // Three 5s ticks, all well inside the 30s+ background sweep interval.
      for (let tick = 0; tick < 3; tick++) {
        vi.advanceTimersByTime(5_000);
        await flush();
      }
      expect(worktreeStatusCalls('t-poll')).toHaveLength(1);

      windowState.visible = true;
      vi.advanceTimersByTime(5_000);
      await flush();
      expect(worktreeStatusCalls('t-poll')).toHaveLength(2);
    } finally {
      stopTaskStatusPolling();
      vi.useRealTimers();
      setStore('activeTaskId', previousActive);
    }
  });
});
