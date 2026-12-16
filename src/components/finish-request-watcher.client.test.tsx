import { createRoot } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setStore } from '../store/core';
import { finishRequest, setFinishRuntime } from '../store/finish-request-state';
import { setPrChecks, type PrChecksState } from '../store/pr-checks-state';
import { startFinishRequestWatcher } from './finish-request-watcher';

const mocks = vi.hoisted(() => ({
  mergeFinishRequest: vi.fn(),
  showNotification: vi.fn(),
  fireAndForget: vi.fn(),
  refreshPrChecks: vi.fn(),
}));
vi.mock('./finish-request-merge', () => ({ mergeFinishRequest: mocks.mergeFinishRequest }));
vi.mock('../store/notification', () => ({
  NOTIFICATION_ERROR_MS: 10_000,
  showNotification: mocks.showNotification,
}));
vi.mock('../lib/ipc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/ipc')>()),
  fireAndForget: mocks.fireAndForget,
}));
vi.mock('../store/github', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../store/github')>()),
  refreshPrChecks: mocks.refreshPrChecks,
}));

const SHA = 'abc1234def5678';
const verifyRun = (status: 'running' | 'passed') =>
  ({
    command: 'npm test',
    status,
    startedAt: '2026-12-04T10:00:00.000Z',
    finishedAt: status === 'running' ? undefined : '2026-12-04T10:01:00.000Z',
    headSha: SHA,
    dirty: false,
  }) as never;

const PR_URL = 'https://github.com/o/r/pull/7';
const prReport = (over: Partial<PrChecksState>): PrChecksState => ({
  overall: 'success',
  merged: false,
  isDraft: false,
  reviewDecision: null,
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  passing: 0,
  pending: 0,
  failing: 0,
  checks: [],
  headSha: SHA,
  headRefName: 'task/t1',
  checkedAt: '2026-12-04T10:00:00.000Z',
  ...over,
});
/** A report where every one of `names` passed. */
const greenReport = (names: string[], checkedAt: string): PrChecksState =>
  prReport({
    passing: names.length,
    checks: names.map((name) => ({ name, bucket: 'pass' })),
    checkedAt,
  });

let dispose: (() => void) | undefined;
let focused = true;

function start(userApproved: boolean, verify: 'running' | 'passed', prUrl?: string): void {
  setStore({
    projects: [{ id: 'p1', name: 'App', path: '/repo', color: 'red', verifyCommand: 'npm test' }],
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
        prUrl,
        verificationRun: verifyRun(verify),
        finishRequest: { closes: [], followUps: [], userApproved, headSha: SHA, requestedAt: 1 },
      },
    },
  } as never);
  createRoot((d) => {
    dispose = d;
    startFinishRequestWatcher(() => focused);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  focused = true;
  // A new request starts with fresh runtime state, as `requestFinish` gives it.
  setFinishRuntime('t1', {});
});
afterEach(() => {
  dispose?.();
  vi.useRealTimers();
});

it('never merges without the user’s approval, and tells the user when Merge unlocks', () => {
  start(false, 'running');
  expect(mocks.showNotification).not.toHaveBeenCalled();
  setStore('tasks', 't1', 'verificationRun', verifyRun('passed'));
  expect(mocks.showNotification).toHaveBeenCalledWith('Thing can be merged now');
  expect(mocks.mergeFinishRequest).not.toHaveBeenCalled();
});

it('tells the user when Merge unlocks after being held back, but only once', () => {
  start(false, 'passed');
  setStore('tasks', 't1', 'verificationRun', undefined);
  expect(mocks.showNotification).not.toHaveBeenCalled();
  setStore('tasks', 't1', 'verificationRun', verifyRun('passed'));
  // A later run that finds the card still ready says nothing new.
  setStore('taskGitStatus', 't1', { head_sha: SHA, refreshedAt: 2 } as never);
  expect(mocks.showNotification).toHaveBeenCalledTimes(1);
  expect(mocks.showNotification).toHaveBeenCalledWith('Thing can be merged now');
});

it('says Merge unlocked once per request, not again after a brief wait', () => {
  start(false, 'running');
  setStore('tasks', 't1', 'verificationRun', verifyRun('passed'));
  setStore('tasks', 't1', 'verificationRun', verifyRun('running'));
  setStore('tasks', 't1', 'verificationRun', verifyRun('passed'));
  expect(mocks.showNotification).toHaveBeenCalledTimes(1);
});

it('does not notify about a request already ready at startup', () => {
  start(false, 'passed');
  expect(mocks.showNotification).not.toHaveBeenCalled();
});

it('tells the user when the agent asks with everything already green', () => {
  start(false, 'passed');
  setStore('tasks', 't1', 'finishRequest', undefined);
  setStore('tasks', 't1', 'finishRequest', {
    closes: [],
    followUps: [],
    userApproved: false,
    headSha: SHA,
    requestedAt: 2,
  });
  expect(mocks.showNotification).toHaveBeenCalledWith('Thing can be merged now');
});

it('merges by itself once ready only when the user approved in the chat', () => {
  start(true, 'running');
  expect(mocks.mergeFinishRequest).not.toHaveBeenCalled();
  setStore('tasks', 't1', 'verificationRun', verifyRun('passed'));
  expect(mocks.mergeFinishRequest).toHaveBeenCalledWith('t1', true);
  expect(finishRequest('t1')?.userApproved).toBe(true);
});

it('leaves a pull request without CI checks to the user’s click, even when approved', () => {
  setPrChecks('t1', prReport({ overall: 'pending', pending: 1 }));
  start(true, 'passed', PR_URL);
  setPrChecks('t1', prReport({ overall: 'none' }));
  expect(mocks.mergeFinishRequest).not.toHaveBeenCalled();
  expect(mocks.showNotification).toHaveBeenCalledWith('Thing can be merged now');
});

it('merges an approved pull request only once a later report still shows every check passed', () => {
  setPrChecks('t1', prReport({ overall: 'pending', pending: 1 }));
  start(true, 'passed', PR_URL);
  setPrChecks('t1', greenReport(['lint', 'unit'], '2026-12-04T10:00:00.000Z'));
  expect(mocks.mergeFinishRequest).not.toHaveBeenCalled();

  // A slower workflow registers after the fast checks passed.
  setPrChecks(
    't1',
    prReport({
      overall: 'pending',
      passing: 2,
      pending: 1,
      checks: [
        { name: 'lint', bucket: 'pass' },
        { name: 'unit', bucket: 'pass' },
        { name: 'e2e', bucket: 'pending' },
      ],
      checkedAt: '2026-12-04T10:00:30.000Z',
    }),
  );
  expect(mocks.mergeFinishRequest).not.toHaveBeenCalled();

  setPrChecks('t1', greenReport(['lint', 'unit', 'e2e'], '2026-12-04T10:02:00.000Z'));
  expect(mocks.mergeFinishRequest).toHaveBeenCalledWith('t1', true);
  expect(mocks.showNotification).not.toHaveBeenCalled();
});

it('asks GitHub again once the first green report of an approved pull request is a minute old', () => {
  vi.useFakeTimers({ now: Date.parse('2026-12-04T10:00:00.000Z') });
  setPrChecks('t1', prReport({ overall: 'pending', pending: 1 }));
  start(true, 'passed', PR_URL);
  setPrChecks('t1', greenReport(['lint'], '2026-12-04T10:00:00.000Z'));

  vi.advanceTimersByTime(45_000);
  expect(mocks.refreshPrChecks).not.toHaveBeenCalled();
  vi.advanceTimersByTime(15_000);
  expect(mocks.refreshPrChecks).toHaveBeenCalledTimes(1);
  expect(mocks.refreshPrChecks).toHaveBeenCalledWith('t1');
  expect(mocks.mergeFinishRequest).not.toHaveBeenCalled();

  // The answer: unchanged, but fetched a minute later.
  setPrChecks('t1', greenReport(['lint'], '2026-12-04T10:01:02.000Z'));
  expect(mocks.mergeFinishRequest).toHaveBeenCalledWith('t1', true);
});

it('tells the user, who may have walked away, when an automatic merge stops', async () => {
  mocks.mergeFinishRequest.mockImplementationOnce(async (taskId: string) =>
    setFinishRuntime(taskId, { note: 'Automatic merge stopped: Merge conflict' }),
  );
  start(true, 'running');
  setStore('tasks', 't1', 'verificationRun', verifyRun('passed'));
  await vi.waitFor(() =>
    expect(mocks.showNotification).toHaveBeenCalledWith(
      'Thing — Automatic merge stopped: Merge conflict',
      { durationMs: 10_000 },
    ),
  );
});

it('tells a user away from the window that the automatic merge went through', async () => {
  mocks.mergeFinishRequest.mockImplementationOnce(async () =>
    setStore('tasks', 't1', 'finishRequest', undefined),
  );
  focused = false;
  start(true, 'running');
  setStore('desktopNotificationsEnabled', true);
  setStore('tasks', 't1', 'verificationRun', verifyRun('passed'));
  await vi.waitFor(() =>
    expect(mocks.fireAndForget).toHaveBeenCalledWith('show_notification', {
      title: 'Automatic merge',
      body: 'Merged Thing',
      taskIds: ['t1'],
    }),
  );
  expect(mocks.showNotification).not.toHaveBeenCalled();
});
