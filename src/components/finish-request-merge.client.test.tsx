import { createRoot } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import { setStore } from '../store/core';
import { finishRequest, finishRuntime } from '../store/finish-request-state';
import { mergeFinishRequest } from './finish-request-merge';
import { startFinishRequestWatcher } from './finish-request-watcher';

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), mergeTask: vi.fn() }));
vi.mock('../lib/ipc', async (original) => ({
  ...(await original<typeof import('../lib/ipc')>()),
  invoke: mocks.invoke,
}));
vi.mock('../store/pr-checks', async (original) => ({
  ...(await original<typeof import('../store/pr-checks')>()),
  searchTaskPrs: async () => 'done',
}));
vi.mock('../store/tasks', async (original) => ({
  ...(await original<typeof import('../store/tasks')>()),
  mergeTask: mocks.mergeTask,
}));

const SHA = 'abc1234def5678';
let dispose: (() => void) | undefined;
afterEach(() => dispose?.());

// The watcher and the merge together: the merge's own store writes re-run the watcher.
it('tries an approved merge that fails only once, and leaves the click to the user', async () => {
  mocks.invoke.mockImplementation(async (channel: string) =>
    channel === IPC.GetChangeScan
      ? { headSha: SHA, dirty: false, files: [], flags: [] }
      : undefined,
  );
  mocks.mergeTask.mockRejectedValue(new Error('Merge conflict'));
  setStore({
    projects: [{ id: 'p1', name: 'App', path: '/repo', color: 'red' }],
    taskOrder: ['t1'],
    collapsedTaskOrder: [],
    taskGitStatus: {},
    tasks: {
      t1: {
        id: 't1',
        projectId: 'p1',
        name: 'Thing',
        branchName: 'task/t1',
        baseBranch: 'main',
        worktreePath: '/repo/.worktrees/task/t1',
        gitIsolation: 'worktree',
        agentIds: [],
        finishRequest: {
          closes: [],
          followUps: [],
          userApproved: true,
          headSha: SHA,
          requestedAt: 1,
        },
      },
    },
  } as never);
  createRoot((d) => {
    dispose = d;
    startFinishRequestWatcher(() => true);
  });

  await vi.waitFor(() => expect(finishRuntime('t1').note).toBeDefined());
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(mocks.mergeTask).toHaveBeenCalledTimes(1);
  expect(finishRuntime('t1')).toEqual({
    note: 'Automatic merge stopped: Merge conflict',
    failed: true,
  });
  expect(finishRequest('t1')?.userApproved).toBe(false);
});

it('says plainly that a merge stopped on conflicts, without the IPC wrapper', async () => {
  mocks.invoke.mockImplementation(async (channel: string) =>
    channel === IPC.GetChangeScan
      ? { headSha: SHA, dirty: false, files: [], flags: [] }
      : undefined,
  );
  mocks.mergeTask.mockRejectedValue(
    new Error(
      "Error invoking remote method 'merge_task': Error: Merge stopped on conflicts in a.ts; nothing was merged.",
    ),
  );
  setStore({
    projects: [{ id: 'p1', name: 'App', path: '/repo', color: 'red' }],
    taskOrder: ['t1'],
    collapsedTaskOrder: [],
    taskGitStatus: {},
    tasks: {
      t1: {
        id: 't1',
        projectId: 'p1',
        name: 'Thing',
        branchName: 'task/t1',
        baseBranch: 'main',
        worktreePath: '/repo/.worktrees/task/t1',
        gitIsolation: 'worktree',
        agentIds: [],
        finishRequest: { closes: [], followUps: [], headSha: SHA, requestedAt: 1 },
      },
    },
  } as never);

  await mergeFinishRequest('t1');

  expect(finishRuntime('t1')).toEqual({
    note: 'Merge stopped on conflicts in a.ts; nothing was merged.',
    failed: true,
    conflicts: true,
  });
});

it('flags a PR GitHub reports as conflicting, with the approval taken back', async () => {
  mocks.invoke.mockImplementation(async (channel: string) =>
    channel === IPC.GetChangeScan
      ? { headSha: SHA, dirty: false, files: [], flags: [] }
      : undefined,
  );
  // prMergeBlocker's wording; the same note path as a local merge.
  mocks.mergeTask.mockRejectedValue(new Error('The branch has conflicts with its base branch.'));
  setStore({
    projects: [{ id: 'p1', name: 'App', path: '/repo', color: 'red' }],
    taskOrder: ['t1'],
    collapsedTaskOrder: [],
    taskGitStatus: {},
    tasks: {
      t1: {
        id: 't1',
        projectId: 'p1',
        name: 'Thing',
        branchName: 'task/t1',
        baseBranch: 'main',
        worktreePath: '/repo/.worktrees/task/t1',
        gitIsolation: 'worktree',
        agentIds: [],
        finishRequest: {
          closes: [],
          followUps: [],
          userApproved: true,
          headSha: SHA,
          requestedAt: 1,
        },
      },
    },
  } as never);

  await mergeFinishRequest('t1', { unattended: true });

  expect(finishRuntime('t1')).toEqual({
    note: 'Automatic merge stopped: The branch has conflicts with its base branch.',
    failed: true,
    conflicts: true,
  });
  expect(finishRequest('t1')?.userApproved).toBe(false);
});
