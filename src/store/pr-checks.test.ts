import { createRoot } from 'solid-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';

const { mockFireAndForget, mockInvoke, mockSaveState } = vi.hoisted(() => ({
  mockFireAndForget: vi.fn(),
  mockInvoke: vi.fn(),
  mockSaveState: vi.fn(),
}));

vi.mock('../lib/ipc', () => ({
  fireAndForget: mockFireAndForget,
  invoke: mockInvoke,
}));

vi.mock('./persistence', () => ({
  saveState: mockSaveState,
}));

import { setStore, store } from './core';
import { getMergedTasksTodayCount } from './completion';
import {
  getPrChecks,
  searchTaskPrs,
  startPrChecksSubscription,
  taskPrsKnown,
  taskPrsProbed,
} from './pr-checks';
import { taskLeadPr, taskLeadWatchId, taskLinkedPrUrl } from './task-prs';
import {
  extraPrWatchId,
  getTaskExtraPrs,
  markPrimaryPrClosed,
  removePrChecks,
  setPrChecks,
  setTaskExtraPrs,
  type PrChecksState,
} from './pr-checks-state';
import type { Task } from './types';

const flushPromises = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const mockOn = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  setStore({ completedTaskCount: 0, countedMergedPrs: [] });
  setStore('taskOrder', []);
  setStore('collapsedTaskOrder', []);
  setStore('tasks', {});
  mockSaveState.mockResolvedValue(undefined);
  // Tasks are probed for further PRs even when they already have one.
  mockInvoke.mockResolvedValue({ url: null });
  mockOn.mockReturnValue(vi.fn());
  vi.stubGlobal('window', {
    electron: {
      ipcRenderer: {
        on: mockOn,
      },
    },
    setInterval: vi.fn(() => 1),
  });
});

describe('startPrChecksSubscription updates', () => {
  it('stores draft and review-decision metadata from the watcher', () => {
    setStore('taskOrder', ['task-1']);
    setStore('tasks', {
      'task-1': {
        id: 'task-1',
        name: 'Task',
        projectId: 'project-1',
        branchName: 'task/task-1',
        worktreePath: '/repo/.worktrees/task-1',
        agentIds: [],
        shellAgentIds: [],
        notes: '',
        lastPrompt: '',
        gitIsolation: 'worktree',
        prUrl: 'https://github.com/acme/app/pull/12',
      },
    });

    let disposeRoot: (() => void) | undefined;
    createRoot((dispose) => {
      disposeRoot = dispose;
      startPrChecksSubscription();
    });
    const updateHandler = mockOn.mock.calls.find(
      ([channel]) => channel === IPC.PrChecksUpdate,
    )?.[1] as ((data: unknown) => void) | undefined;

    updateHandler?.({
      taskId: 'task-1',
      watchId: 'task-1',
      overall: 'success',
      passing: 2,
      pending: 0,
      failing: 0,
      checks: [],
      isDraft: false,
      reviewDecision: 'APPROVED',
      checkedAt: '2026-08-04T10:00:00.000Z',
      cleared: false,
    });

    expect(getPrChecks('task-1')).toMatchObject({
      isDraft: false,
      reviewDecision: 'APPROVED',
    });
    disposeRoot?.();
  });

  it('keeps a merged PR state after the watcher clears', () => {
    setStore('taskOrder', ['task-1']);
    setStore('tasks', {
      'task-1': {
        id: 'task-1',
        name: 'Task',
        projectId: 'project-1',
        branchName: 'task/task-1',
        worktreePath: '/repo/.worktrees/task-1',
        agentIds: [],
        shellAgentIds: [],
        notes: '',
        lastPrompt: '',
        gitIsolation: 'worktree',
        prUrl: 'https://github.com/acme/app/pull/12',
      },
    });

    let disposeRoot: (() => void) | undefined;
    createRoot((dispose) => {
      disposeRoot = dispose;
      startPrChecksSubscription();
    });
    const updateHandler = mockOn.mock.calls.find(
      ([channel]) => channel === IPC.PrChecksUpdate,
    )?.[1] as ((data: unknown) => void) | undefined;
    const cleared = {
      taskId: 'task-1',
      watchId: 'task-1',
      overall: 'none',
      passing: 0,
      pending: 0,
      failing: 0,
      checks: [],
      checkedAt: '2026-08-04T10:00:00.000Z',
      cleared: true,
    };

    const merge = {
      ...cleared,
      merged: true,
      prUrl: 'https://github.com/acme/app/pull/12',
      mergedAt: new Date().toISOString(),
      headRefName: 'task/feature',
    };
    updateHandler?.(merge);
    updateHandler?.(merge);
    expect(getMergedTasksTodayCount()).toBe(1);
    expect(mockSaveState).toHaveBeenCalledTimes(1);
    expect(getPrChecks('task-1')).toMatchObject({
      overall: 'none',
      merged: true,
      mergedAt: merge.mergedAt,
      headRefName: 'task/feature',
    });
    // The board compares the merged head with the worktree's HEAD.
    updateHandler?.({ ...merge, headSha: 'merged-sha' });
    expect(getPrChecks('task-1')?.headSha).toBe('merged-sha');

    updateHandler?.({ ...cleared, merged: false });
    expect(getPrChecks('task-1')).toBeUndefined();

    // A later open PR on the same task must not inherit the merged flag.
    updateHandler?.({ ...cleared, merged: true });
    updateHandler?.({ ...cleared, overall: 'success', passing: 1, cleared: false });
    expect(getPrChecks('task-1')).toMatchObject({ overall: 'success', merged: false });
    disposeRoot?.();
  });

  it('leaves Babysit on when the primary PR closes, for its other PRs found later', () => {
    const prUrl = 'https://github.com/acme/app/pull/12';
    setStore('taskOrder', ['task-1']);
    setStore('tasks', {
      'task-1': {
        id: 'task-1',
        name: 'Task',
        projectId: 'project-1',
        branchName: 'task/task-1',
        worktreePath: '/repo/.worktrees/task-1',
        agentIds: [],
        shellAgentIds: [],
        notes: '',
        lastPrompt: '',
        gitIsolation: 'worktree',
        prUrl,
        prBabysit: { attempts: 1, lastSentSha: 'abc' },
      },
    });
    let disposeRoot: (() => void) | undefined;
    createRoot((dispose) => {
      disposeRoot = dispose;
      startPrChecksSubscription();
    });
    const updateHandler = mockOn.mock.calls.find(
      ([channel]) => channel === IPC.PrChecksUpdate,
    )?.[1] as ((data: unknown) => void) | undefined;

    updateHandler?.({
      taskId: 'task-1',
      watchId: 'task-1',
      prUrl,
      overall: 'none',
      passing: 0,
      pending: 0,
      failing: 0,
      checks: [],
      checkedAt: '2026-08-04T10:00:00.000Z',
      cleared: true,
      merged: false,
    });

    // After a restart the task's other PRs are not listed yet; once they are,
    // the Babysit watcher stops it if none is open.
    expect(store.tasks['task-1']?.prBabysit).toEqual({ attempts: 1, lastSentSha: 'abc' });
    disposeRoot?.();
  });
});

describe('startPrChecksSubscription branch PR detection', () => {
  it('persists a detected branch PR and starts watching it', async () => {
    setStore('taskOrder', ['task-1']);
    setStore('tasks', {
      'task-1': {
        id: 'task-1',
        name: 'Task',
        projectId: 'project-1',
        branchName: 'task/task-1',
        worktreePath: '/repo/.worktrees/task-1',
        agentIds: [],
        shellAgentIds: [],
        notes: '',
        lastPrompt: '',
        gitIsolation: 'worktree',
      },
    });
    mockInvoke.mockResolvedValueOnce({ url: 'https://github.com/acme/app/pull/12' });

    let disposeRoot: (() => void) | undefined;
    createRoot((dispose) => {
      disposeRoot = dispose;
      startPrChecksSubscription();
    });
    await flushPromises();
    await flushPromises();

    expect(mockInvoke).toHaveBeenCalledWith(IPC.DetectPrForBranch, {
      worktreePath: '/repo/.worktrees/task-1',
      branchName: 'task/task-1',
    });
    expect(store.tasks['task-1'].prUrl).toBe('https://github.com/acme/app/pull/12');
    expect(mockSaveState).toHaveBeenCalledTimes(1);
    expect(mockFireAndForget).toHaveBeenCalledWith(IPC.StartPrChecksWatcher, {
      taskId: 'task-1',
      watchId: 'task-1',
      prUrl: 'https://github.com/acme/app/pull/12',
      taskName: 'Task',
      babysit: false,
      branch: { worktreePath: '/repo/.worktrees/task-1', branchName: 'task/task-1' },
    });
    disposeRoot?.();
  });

  it("does not count a task's PRs as known while a repository could not be listed", async () => {
    setStore('taskOrder', ['task-1']);
    setStore('tasks', {
      'task-1': {
        id: 'task-1',
        name: 'Task',
        projectId: 'project-1',
        branchName: 'task/task-1',
        worktreePath: '/repo/.worktrees/task-1',
        agentIds: [],
        shellAgentIds: [],
        notes: '',
        lastPrompt: '',
        gitIsolation: 'worktree',
      },
    });
    mockInvoke.mockResolvedValueOnce({ url: null, extras: [], failedRepos: ['lib'] });
    let disposeRoot: (() => void) | undefined;
    createRoot((dispose) => {
      disposeRoot = dispose;
      startPrChecksSubscription();
    });
    await flushPromises();
    const task = store.tasks['task-1'];
    // An open PR in `lib` may be missing from the list.
    expect(task && taskPrsKnown(task)).toBe(false);
    // The other repositories were listed, so a PR found in them later is a new one.
    expect(task && taskPrsProbed(task)).toBe(true);
    disposeRoot?.();
  });

  it("counts a task's PRs as known once branch probing is unavailable", async () => {
    setStore('taskOrder', ['task-1']);
    setStore('tasks', {
      'task-1': {
        id: 'task-1',
        name: 'Task',
        projectId: 'project-1',
        branchName: 'task/task-1',
        worktreePath: '/repo/.worktrees/task-1',
        agentIds: [],
        shellAgentIds: [],
        notes: '',
        lastPrompt: '',
        gitIsolation: 'worktree',
      },
    });
    mockInvoke.mockResolvedValueOnce({ url: null, unavailable: 'missing' });
    let disposeRoot: (() => void) | undefined;
    createRoot((dispose) => {
      disposeRoot = dispose;
      startPrChecksSubscription();
    });
    const task = store.tasks['task-1'];
    expect(task && taskPrsKnown(task)).toBe(false);
    await flushPromises();
    // No probe will list its other PRs, so a merged primary PR must still count.
    expect(task && taskPrsKnown(task)).toBe(true);
    disposeRoot?.();
    expect(task && taskPrsKnown(task)).toBe(false);
  });

  it('does not keep probing branches after gh is unavailable', async () => {
    setStore('taskOrder', ['task-1']);
    setStore('tasks', {
      'task-1': {
        id: 'task-1',
        name: 'Task',
        projectId: 'project-1',
        branchName: 'task/task-1',
        worktreePath: '/repo/.worktrees/task-1',
        agentIds: [],
        shellAgentIds: [],
        notes: '',
        lastPrompt: '',
        gitIsolation: 'worktree',
      },
    });
    mockInvoke.mockResolvedValueOnce({ url: null, unavailable: 'missing' });

    let disposeRoot: (() => void) | undefined;
    createRoot((dispose) => {
      disposeRoot = dispose;
      startPrChecksSubscription();
    });
    await flushPromises();

    setStore('taskOrder', ['task-1', 'task-2']);
    setStore('tasks', 'task-2', {
      id: 'task-2',
      name: 'Task 2',
      projectId: 'project-1',
      branchName: 'task/task-2',
      worktreePath: '/repo/.worktrees/task-2',
      agentIds: [],
      shellAgentIds: [],
      notes: '',
      lastPrompt: '',
      gitIsolation: 'worktree',
    });
    await flushPromises();

    expect(mockInvoke).toHaveBeenCalledTimes(1);
    expect(store.tasks['task-1'].prUrl).toBeUndefined();
    expect(store.tasks['task-2'].prUrl).toBeUndefined();
    disposeRoot?.();
  });

  it('limits concurrent branch probes and probes the rest as slots free up', async () => {
    const ids = Array.from({ length: 10 }, (_, i) => `task-${i}`);
    setStore('taskOrder', ids);
    setStore(
      'tasks',
      Object.fromEntries(
        ids.map((id) => [
          id,
          {
            id,
            name: id,
            projectId: 'project-1',
            branchName: `task/${id}`,
            worktreePath: `/repo/.worktrees/${id}`,
            agentIds: [],
            shellAgentIds: [],
            notes: '',
            lastPrompt: '',
            gitIsolation: 'worktree' as const,
          },
        ]),
      ),
    );
    const pending: Array<(value: { url: null }) => void> = [];
    mockInvoke.mockImplementation(
      () => new Promise<{ url: null }>((resolve) => pending.push(resolve)),
    );
    const probedPaths = () =>
      mockInvoke.mock.calls
        .filter(([channel]) => channel === IPC.DetectPrForBranch)
        .map(([, args]) => (args as { worktreePath: string }).worktreePath);

    let disposeRoot: (() => void) | undefined;
    createRoot((dispose) => {
      disposeRoot = dispose;
      startPrChecksSubscription();
    });
    await flushPromises();
    expect(probedPaths()).toHaveLength(4);

    pending.shift()?.({ url: null });
    await flushPromises();
    expect(probedPaths()).toHaveLength(5);

    while (pending.length > 0) {
      pending.shift()?.({ url: null });
      await flushPromises();
    }
    expect([...probedPaths()].sort()).toEqual(ids.map((id) => `/repo/.worktrees/${id}`).sort());
    disposeRoot?.();
  });
});

describe('startPrChecksSubscription additional PRs', () => {
  const primaryUrl = 'https://github.com/acme/app/pull/12';
  const apiUrl = 'https://github.com/acme/api/pull/7';
  const apiWatchId = extraPrWatchId('task-1', apiUrl);

  // Both stores are module state and outlive a disposed subscription.
  beforeEach(() => {
    setTaskExtraPrs('task-1', []);
    removePrChecks('task-1');
    removePrChecks(apiWatchId);
  });

  function setupTaskWithExtraPr(): { dispose: () => void; update: (data: unknown) => void } {
    setStore('taskOrder', ['task-1']);
    setStore('tasks', {
      'task-1': {
        id: 'task-1',
        name: 'Task',
        projectId: 'project-1',
        branchName: 'task/task-1',
        worktreePath: '/repo/.worktrees/task-1',
        agentIds: [],
        shellAgentIds: [],
        notes: '',
        lastPrompt: '',
        gitIsolation: 'worktree',
        prUrl: primaryUrl,
      },
    });
    mockInvoke.mockResolvedValueOnce({
      url: primaryUrl,
      extras: [{ url: apiUrl, repo: 'api' }],
    });
    let dispose = (): void => {};
    createRoot((d) => {
      dispose = d;
      startPrChecksSubscription();
    });
    const update = mockOn.mock.calls.find(([channel]) => channel === IPC.PrChecksUpdate)?.[1] as (
      data: unknown,
    ) => void;
    return { dispose, update };
  }

  // Runs the periodic scan after the retry window, so the task is probed again.
  let rescans = 0;
  async function rescan(result: unknown): Promise<void> {
    mockInvoke.mockResolvedValueOnce(result);
    const scanTimer = vi.mocked(window.setInterval).mock.calls[0]?.[0] as () => void;
    rescans += 1;
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + rescans * 10 * 60_000);
    try {
      scanTimer();
      await flushPromises();
      await flushPromises();
    } finally {
      now.mockRestore();
    }
  }

  const stopApiWatcher = { watchId: apiWatchId };

  it('does not list the primary PR again when the task links it decorated', async () => {
    const { dispose } = setupTaskWithExtraPr();
    await flushPromises();
    await flushPromises();
    setStore('tasks', 'task-1', 'prUrl', `${primaryUrl}/files`);

    await rescan({ url: primaryUrl, extras: [{ url: apiUrl, repo: 'api' }] });

    expect(getTaskExtraPrs('task-1')).toEqual([{ url: apiUrl, repo: 'api' }]);
    dispose();
  });

  it('watches PRs of nested repositories beside the primary PR', async () => {
    const { dispose } = setupTaskWithExtraPr();
    await flushPromises();
    await flushPromises();

    expect(getTaskExtraPrs('task-1')).toEqual([{ url: apiUrl, repo: 'api' }]);
    expect(mockFireAndForget).toHaveBeenCalledWith(IPC.StartPrChecksWatcher, {
      taskId: 'task-1',
      watchId: 'task-1',
      prUrl: primaryUrl,
      taskName: 'Task',
      babysit: false,
      branch: { worktreePath: '/repo/.worktrees/task-1', branchName: 'task/task-1' },
    });
    expect(mockFireAndForget).toHaveBeenCalledWith(IPC.StartPrChecksWatcher, {
      taskId: 'task-1',
      watchId: apiWatchId,
      prUrl: apiUrl,
      taskName: 'Task · api #7',
      babysit: false,
      branch: null,
    });
    dispose();
  });

  it('stores an additional PR’s checks apart from the primary PR', async () => {
    const { dispose, update } = setupTaskWithExtraPr();
    await flushPromises();
    await flushPromises();

    update({
      taskId: 'task-1',
      watchId: 'task-1',
      prUrl: primaryUrl,
      overall: 'success',
      passing: 3,
      pending: 0,
      failing: 0,
      checks: [],
      checkedAt: '2026-10-22T10:00:00.000Z',
      cleared: false,
    });
    update({
      taskId: 'task-1',
      watchId: apiWatchId,
      prUrl: apiUrl,
      overall: 'failure',
      passing: 1,
      pending: 0,
      failing: 1,
      checks: [],
      checkedAt: '2026-10-22T10:00:00.000Z',
      cleared: false,
    });

    expect(getPrChecks(apiWatchId)).toMatchObject({ overall: 'failure', failing: 1 });
    expect(getPrChecks('task-1')).toMatchObject({ overall: 'success', passing: 3 });
    dispose();
  });

  it('stops watching an additional PR once it is no longer open', async () => {
    const { dispose } = setupTaskWithExtraPr();
    await flushPromises();
    await flushPromises();
    await rescan({ url: primaryUrl, extras: [] });

    expect(getTaskExtraPrs('task-1')).toEqual([]);
    expect(mockFireAndForget).toHaveBeenCalledWith(IPC.StopPrChecksWatcher, stopApiWatcher);
    expect(mockFireAndForget).not.toHaveBeenCalledWith(IPC.StopPrChecksWatcher, {
      watchId: 'task-1',
    });
    dispose();
  });

  it('keeps a merged additional PR after it drops out of the open PRs', async () => {
    const { dispose, update } = setupTaskWithExtraPr();
    await flushPromises();
    await flushPromises();
    update({
      taskId: 'task-1',
      watchId: apiWatchId,
      prUrl: apiUrl,
      overall: 'none',
      cleared: true,
      merged: true,
      mergedAt: '2026-10-22T10:00:00.000Z',
    });

    await rescan({ url: primaryUrl, extras: [] });

    expect(getTaskExtraPrs('task-1')).toEqual([{ url: apiUrl, repo: 'api' }]);
    expect(getPrChecks(apiWatchId)).toMatchObject({ merged: true });
    expect(mockFireAndForget).not.toHaveBeenCalledWith(IPC.StopPrChecksWatcher, stopApiWatcher);
    dispose();
  });

  it('keeps additional PRs when a probe could not list them', async () => {
    const { dispose } = setupTaskWithExtraPr();
    await flushPromises();
    await flushPromises();

    await rescan({ url: primaryUrl });

    expect(getTaskExtraPrs('task-1')).toEqual([{ url: apiUrl, repo: 'api' }]);
    expect(mockFireAndForget).not.toHaveBeenCalledWith(IPC.StopPrChecksWatcher, stopApiWatcher);
    dispose();
  });

  it('ignores a late update for an additional PR it stopped watching', async () => {
    const { dispose, update } = setupTaskWithExtraPr();
    await flushPromises();
    await flushPromises();
    await rescan({ url: primaryUrl, extras: [] });

    update({
      taskId: 'task-1',
      watchId: apiWatchId,
      prUrl: apiUrl,
      overall: 'failure',
      failing: 1,
      cleared: false,
    });

    expect(getPrChecks(apiWatchId)).toBeUndefined();
    dispose();
  });

  it('drops a closed additional PR at once instead of watching it again', async () => {
    const { dispose, update } = setupTaskWithExtraPr();
    await flushPromises();
    await flushPromises();
    update({
      taskId: 'task-1',
      watchId: apiWatchId,
      prUrl: apiUrl,
      overall: 'none',
      cleared: true,
      merged: false,
    });
    expect(getTaskExtraPrs('task-1')).toEqual([]);
    mockFireAndForget.mockClear();

    // A probe that could not list extras re-syncs watchers without changing the list.
    await rescan({ url: primaryUrl });

    expect(mockFireAndForget).not.toHaveBeenCalledWith(
      IPC.StartPrChecksWatcher,
      expect.objectContaining({ watchId: apiWatchId }),
    );
    dispose();
  });

  it('keeps the PRs of a repository whose probe failed', async () => {
    const webUrl = 'https://github.com/acme/web/pull/8';
    const { dispose } = setupTaskWithExtraPr();
    await flushPromises();
    await flushPromises();

    await rescan({ url: primaryUrl, extras: [{ url: webUrl, repo: 'web' }], failedRepos: ['api'] });

    expect(getTaskExtraPrs('task-1')).toEqual([
      { url: apiUrl, repo: 'api' },
      { url: webUrl, repo: 'web' },
    ]);
    expect(mockFireAndForget).not.toHaveBeenCalledWith(IPC.StopPrChecksWatcher, stopApiWatcher);
    dispose();
  });

  it('stops polling a closed primary PR and adopts the next open PR of the branch', async () => {
    const nextUrl = 'https://github.com/acme/app/pull/13';
    const { dispose, update } = setupTaskWithExtraPr();
    await flushPromises();
    await flushPromises();
    update({
      taskId: 'task-1',
      watchId: 'task-1',
      prUrl: primaryUrl,
      overall: 'none',
      cleared: true,
      merged: false,
    });
    mockFireAndForget.mockClear();

    await rescan({ url: null, extras: [] });
    expect(mockFireAndForget).not.toHaveBeenCalledWith(
      IPC.StartPrChecksWatcher,
      expect.objectContaining({ watchId: 'task-1' }),
    );

    await rescan({ url: nextUrl, extras: [] });
    expect(store.tasks['task-1']?.prUrl).toBe(nextUrl);
    expect(mockFireAndForget).toHaveBeenCalledWith(IPC.StartPrChecksWatcher, {
      taskId: 'task-1',
      watchId: 'task-1',
      prUrl: nextUrl,
      taskName: 'Task',
      babysit: false,
      branch: { worktreePath: '/repo/.worktrees/task-1', branchName: 'task/task-1' },
    });
    dispose();
  });

  it('watches a closed primary PR again once it is reopened', async () => {
    const { dispose, update } = setupTaskWithExtraPr();
    await flushPromises();
    await flushPromises();
    update({
      taskId: 'task-1',
      watchId: 'task-1',
      prUrl: primaryUrl,
      overall: 'none',
      cleared: true,
      merged: false,
    });
    mockFireAndForget.mockClear();

    await rescan({ url: primaryUrl, extras: [] });

    expect(mockFireAndForget).toHaveBeenCalledWith(
      IPC.StartPrChecksWatcher,
      expect.objectContaining({ watchId: 'task-1', prUrl: primaryUrl }),
    );
    dispose();
  });

  it('shows an additional PR as merged when a probe notices before its watcher', async () => {
    const { dispose } = setupTaskWithExtraPr();
    await flushPromises();
    await flushPromises();
    mockInvoke.mockImplementation((channel: string) =>
      Promise.resolve(channel === IPC.GetPullRequestDetails ? { state: 'MERGED' } : { url: null }),
    );
    mockFireAndForget.mockClear();

    await rescan({ url: primaryUrl, extras: [] });

    expect(mockInvoke).toHaveBeenCalledWith(IPC.GetPullRequestDetails, { prUrl: apiUrl });
    expect(getTaskExtraPrs('task-1')).toEqual([{ url: apiUrl, repo: 'api' }]);
    expect(getPrChecks(apiWatchId)).toMatchObject({ merged: true });
    // Listed until GitHub answers, so the chip and its watcher never drop out.
    expect(mockFireAndForget).not.toHaveBeenCalledWith(IPC.StopPrChecksWatcher, stopApiWatcher);
    dispose();
  });
});

describe('taskLeadPr', () => {
  const primary = 'https://github.com/acme/app/pull/12';
  const extra = 'https://github.com/acme/lib/pull/3';
  const extraId = extraPrWatchId('lead', extra);
  const lead = { id: 'lead', prUrl: primary } as Task;
  const checks = (overall: PrChecksState['overall'], more: Partial<PrChecksState> = {}) =>
    ({
      overall,
      passing: 0,
      pending: 0,
      failing: 0,
      checks: [],
      checkedAt: '',
      ...more,
    }) as PrChecksState;
  // A fresh object each time: the store merges later writes into the one it was given.
  const ready = () =>
    checks('success', {
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      reviewDecision: 'APPROVED',
    });

  beforeEach(() => {
    removePrChecks('lead');
    removePrChecks(extraId);
    markPrimaryPrClosed('lead', undefined);
    setTaskExtraPrs('lead', [{ url: extra, repo: 'lib' }]);
  });

  it('describes the open PR that most needs attention', () => {
    setPrChecks('lead', ready());
    setPrChecks(extraId, checks('failure', { failing: 1 }));
    expect(taskLeadPr(lead)).toEqual({ url: extra, watchId: extraId });
    setPrChecks(extraId, checks('pending', { pending: 1 }));
    expect(taskLeadPr(lead)?.url).toBe(extra);
    setPrChecks(extraId, ready());
    setPrChecks('lead', checks('pending', { pending: 1 }));
    expect(taskLeadPr(lead)?.url).toBe(primary);
  });

  it('describes an open PR over a merged one, and a merged one once all merged', () => {
    setPrChecks('lead', checks('none', { merged: true }));
    expect(taskLeadPr(lead)?.url).toBe(extra);
    setPrChecks(extraId, checks('none', { merged: true }));
    expect(taskLeadPr(lead)?.url).toBe(primary);
  });

  it('names the watcher of the PR the status describes, for status glyphs and labels', () => {
    setStore('tasks', { lead: { ...lead } as Task });
    setPrChecks('lead', ready());
    setPrChecks(extraId, checks('pending', { pending: 1 }));
    expect(taskLeadWatchId('lead')).toBe(extraId);
    // Without PRs, checks would sit under the task ID.
    setStore('tasks', { lead: { id: 'lead' } as Task });
    setTaskExtraPrs('lead', []);
    expect(taskLeadWatchId('lead')).toBe('lead');
  });

  it('describes a PR in a nested repository when the task has no own PR', () => {
    expect(taskLeadPr({ id: 'lead' } as Task)).toEqual({ url: extra, watchId: extraId });
    setTaskExtraPrs('lead', []);
    expect(taskLeadPr({ id: 'lead' } as Task)).toBeUndefined();
  });

  it('links the own PR of a task that came from it once that closed unmerged', () => {
    setTaskExtraPrs('lead', []);
    const fromPr = { id: 'lead', githubUrl: primary } as Task;
    markPrimaryPrClosed('lead', primary);
    expect(taskLeadPr(fromPr)).toBeUndefined();
    expect(taskLinkedPrUrl(fromPr)).toBe(primary);
  });
});

describe('searchTaskPrs', () => {
  const PR = 'https://github.com/acme/app/pull/12';
  const worktreeTask = (): Task => ({
    id: 'task-1',
    name: 'Task',
    projectId: 'project-1',
    branchName: 'task/task-1',
    worktreePath: '/repo/.worktrees/task-1',
    agentIds: [],
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
    gitIsolation: 'worktree',
  });
  const detectCalls = () =>
    mockInvoke.mock.calls.filter(([channel]) => channel === IPC.DetectPrForBranch).length;

  /** Runs `body` with PR watching started and its startup probe settled. */
  async function withSubscription(body: () => Promise<void>): Promise<void> {
    setStore('taskOrder', ['task-1']);
    setStore('tasks', { 'task-1': worktreeTask() });
    let disposeRoot: (() => void) | undefined;
    createRoot((dispose) => {
      disposeRoot = dispose;
      startPrChecksSubscription();
    });
    await flushPromises();
    try {
      await body();
    } finally {
      disposeRoot?.();
    }
  }

  it('probes again within the retry window and links the PR it finds', async () => {
    await withSubscription(async () => {
      expect(detectCalls()).toBe(1);
      mockInvoke.mockResolvedValueOnce({ url: PR });
      await expect(searchTaskPrs('task-1')).resolves.toBe('done');
      expect(detectCalls()).toBe(2);
      expect(store.tasks['task-1'].prUrl).toBe(PR);
    });
  });

  it('fails when the task repository could not be listed or the probe throws', async () => {
    await withSubscription(async () => {
      mockInvoke.mockResolvedValueOnce({ url: null, extras: [], failedRepos: ['.'] });
      await expect(searchTaskPrs('task-1')).resolves.toBe('failed');
      mockInvoke.mockRejectedValueOnce(new Error('offline'));
      await expect(searchTaskPrs('task-1')).resolves.toBe('failed');
    });
  });

  it('is done without gh, but fails while gh is logged out and asks again later', async () => {
    await withSubscription(async () => {
      mockInvoke.mockResolvedValueOnce({ url: null, unavailable: 'missing' });
      await expect(searchTaskPrs('task-1')).resolves.toBe('done');
      mockInvoke.mockResolvedValueOnce({ url: null, unavailable: 'auth' });
      await expect(searchTaskPrs('task-1')).resolves.toBe('logged-out');
      // Logged in since: Finish still asks, though background probing stopped.
      mockInvoke.mockResolvedValueOnce({ url: PR });
      await expect(searchTaskPrs('task-1')).resolves.toBe('done');
      expect(store.tasks['task-1'].prUrl).toBe(PR);
    });
  });

  it('probes afresh after a probe that was already running', async () => {
    await withSubscription(async () => {
      let answer: (value: unknown) => void = () => {};
      mockInvoke.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      const first = searchTaskPrs('task-1');
      // The running probe may have started before the PR was opened.
      mockInvoke.mockResolvedValueOnce({ url: PR });
      const second = searchTaskPrs('task-1');
      answer({ url: null, extras: [] });
      await expect(first).resolves.toBe('done');
      await expect(second).resolves.toBe('done');
      expect(detectCalls()).toBe(3);
      expect(store.tasks['task-1'].prUrl).toBe(PR);
    });
  });

  it('is done without PR watching', async () => {
    await expect(searchTaskPrs('task-1')).resolves.toBe('done');
    expect(detectCalls()).toBe(0);
  });
});
