import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setStore, store } from '../store/core';
import { finishRequest } from '../store/finish-request-state';
import { setPrChecks } from '../store/pr-checks-state';
import type { Task } from '../store/types';
import { FinishRequestCard } from './FinishRequestCard';

const mocks = vi.hoisted(() => ({ mergeFinishRequest: vi.fn() }));
vi.mock('./finish-request-merge', () => ({ mergeFinishRequest: mocks.mergeFinishRequest }));

const SHA = 'abc1234def5678';
let dispose: (() => void) | undefined;
const button = (label: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === label);

const ask = (over: Record<string, unknown> = {}) =>
  setStore('tasks', 't1', 'finishRequest', {
    closes: [],
    followUps: [],
    userApproved: false,
    headSha: SHA,
    requestedAt: 1,
    ...over,
  });

beforeEach(() => {
  setStore({
    projects: [{ id: 'p1', name: 'App', path: '/repo', color: 'red' }],
    agents: { a1: { def: { name: 'Codex' } } },
    taskGitStatus: {},
    tasks: {
      t1: {
        id: 't1',
        projectId: 'p1',
        branchName: 'task/t1',
        baseBranch: 'main',
        worktreePath: '/repo/.worktrees/task/t1',
        gitIsolation: 'worktree',
        agentIds: ['a1'],
      },
    },
  } as never);
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <FinishRequestCard task={store.tasks.t1 as Task} />, host);
});

afterEach(() => {
  dispose?.();
  document.body.innerHTML = '';
  setStore('pendingAction', null);
  vi.clearAllMocks();
});

it('shows nothing until the task’s agent asks to finish', () => {
  expect(document.body.textContent).toBe('');
});

it('says who vouches for which commit, what it closes, and merges on one click', () => {
  ask({ closes: [12], followUps: [34] });
  const text = document.body.textContent;
  expect(text).toContain('Codex says commit abc1234 is ready to merge into main.');
  expect(text).toContain('Merges locally; this project has no verify command');
  expect(text).toContain('Close by hand after merging: #12 · Follow-ups: #34');
  button('Merge')?.click();
  expect(mocks.mergeFinishRequest).toHaveBeenCalledWith('t1');
});

it('never merges while verify runs on the commit; the click waits for it to pass', () => {
  setStore('projects', 0, 'verifyCommand', 'npm test');
  setStore('tasks', 't1', 'verificationRun', {
    command: 'npm test',
    status: 'running',
    startedAt: '2026-12-04T10:00:00.000Z',
    headSha: SHA,
    dirty: false,
  } as never);
  ask();
  expect(document.body.textContent).toContain('Verify running');
  expect(button('Merge')).toBeUndefined();
  button('Merge when ready')?.click();
  expect(mocks.mergeFinishRequest).not.toHaveBeenCalled();
  expect(finishRequest('t1')?.userApproved).toBe(true);
});

it('sends a request gone stale to the Finish dialog instead of merging', () => {
  ask();
  setStore('taskGitStatus', 't1', { head_sha: 'fff9999eee8888', refreshedAt: 2 } as never);
  expect(document.body.textContent).toContain('New commits since the agent asked');
  button('Open Finish')?.click();
  expect(store.pendingAction).toEqual({ type: 'finish', taskId: 't1' });
  expect(mocks.mergeFinishRequest).not.toHaveBeenCalled();
});

it('lets the user take back a chat approval, and dismiss without merging', () => {
  ask({ userApproved: true });
  expect(document.body.textContent).toContain('merges by itself once ready, as you asked');
  button('Cancel auto-merge')?.click();
  expect(button('Cancel auto-merge')).toBeUndefined();
  expect(document.body.textContent).not.toContain('as you asked');
  button('Dismiss')?.click();
  expect(document.body.textContent).toBe('');
  expect(mocks.mergeFinishRequest).not.toHaveBeenCalled();
});

it('says an approved PR without CI checks still waits for the click', () => {
  setStore('tasks', 't1', 'prUrl', 'https://github.com/o/r/pull/7');
  setPrChecks('t1', {
    overall: 'none',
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
  });
  ask({ userApproved: true });
  const text = document.body.textContent;
  expect(text).toContain('PR #7: no CI checks · no CI to wait for, so Merge needs your click');
  expect(text).not.toContain('merges by itself');
});

it('lets the user approve merging once ready while checks still run', () => {
  setStore('tasks', 't1', 'prUrl', 'https://github.com/o/r/pull/7');
  setPrChecks('t1', {
    overall: 'pending',
    merged: false,
    isDraft: false,
    reviewDecision: null,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    passing: 0,
    pending: 1,
    failing: 0,
    checks: [],
    headSha: SHA,
    headRefName: 'task/t1',
    checkedAt: '2026-12-04T10:00:00.000Z',
  });
  ask();
  expect(button('Merge')).toBeUndefined();
  button('Merge when ready')?.click();
  expect(finishRequest('t1')?.userApproved).toBe(true);
  expect(button('Merge when ready')?.disabled).toBe(true);
  expect(document.body.textContent).toContain('merges by itself once ready');
  // The watcher merges once checks pass; the click itself merges nothing.
  expect(mocks.mergeFinishRequest).not.toHaveBeenCalled();
  button('Cancel auto-merge')?.click();
  expect(finishRequest('t1')?.userApproved).toBe(false);
  expect(button('Merge when ready')?.disabled).toBe(false);
});

it('says an approved PR with green checks is confirming them, while Merge still works now', () => {
  setStore('tasks', 't1', 'prUrl', 'https://github.com/o/r/pull/7');
  setPrChecks('t1', {
    overall: 'success',
    merged: false,
    isDraft: false,
    reviewDecision: null,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    passing: 1,
    pending: 0,
    failing: 0,
    checks: [{ name: 'build', bucket: 'pass' }],
    headSha: SHA,
    headRefName: 'task/t1',
    checkedAt: '2026-12-04T10:00:00.000Z',
  });
  ask({ userApproved: true });
  const text = document.body.textContent;
  expect(text).toContain('PR #7: all checks passed · confirming before merging, as you asked');
  expect(text).not.toContain('merges by itself');
  button('Merge')?.click();
  expect(mocks.mergeFinishRequest).toHaveBeenCalledWith('t1');
});
