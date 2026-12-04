import { createRoot } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setStore } from '../store/core';
import { finishRequest } from '../store/finish-request-state';
import { setPrChecks, type PrChecksState } from '../store/pr-checks-state';
import { startFinishRequestWatcher } from './finish-request-watcher';

const mocks = vi.hoisted(() => ({ mergeFinishRequest: vi.fn(), showNotification: vi.fn() }));
vi.mock('./finish-request-merge', () => ({ mergeFinishRequest: mocks.mergeFinishRequest }));
vi.mock('../store/notification', () => ({ showNotification: mocks.showNotification }));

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

let dispose: (() => void) | undefined;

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
    startFinishRequestWatcher(() => true);
  });
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => dispose?.());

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
  const prChecks = (overall: 'pending' | 'none'): PrChecksState => ({
    overall,
    merged: false,
    isDraft: false,
    reviewDecision: null,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    passing: 0,
    pending: overall === 'pending' ? 1 : 0,
    failing: 0,
    checks: [],
    headSha: SHA,
    headRefName: 'task/t1',
    checkedAt: '2026-12-04T10:00:00.000Z',
  });
  setPrChecks('t1', prChecks('pending'));
  start(true, 'passed', 'https://github.com/o/r/pull/7');
  setPrChecks('t1', prChecks('none'));
  expect(mocks.mergeFinishRequest).not.toHaveBeenCalled();
  expect(mocks.showNotification).toHaveBeenCalledWith('Thing can be merged now');
});
