import { createRoot } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import { setStore, store } from '../store/core';
import { checkFinishConflicts } from '../store/finish-conflicts';
import { finishRequest, setFinishRuntime, tickFinishClock } from '../store/finish-request-state';
import { markPrimaryPrClosed, setPrChecks, type PrChecksState } from '../store/pr-checks-state';
import type { Task } from '../store/types';
import { FinishRequestCard } from './FinishRequestCard';
import { startFinishRequestWatcher } from './finish-request-watcher';
import { requestFinish } from '../store/finish-requests';
import * as ipc from '../lib/ipc';
import * as verification from '../store/verification';
import { clearAgentActivity, markAgentBusy } from '../store/taskStatus';

const mocks = vi.hoisted(() => ({
  cancelFinishMerge: vi.fn(),
  mergeFinishRequest: vi.fn(),
  sendPrompt: vi.fn(),
}));
vi.mock('./finish-request-merge', () => ({
  cancelFinishMerge: mocks.cancelFinishMerge,
  mergeFinishRequest: mocks.mergeFinishRequest,
}));
vi.mock('../store/tasks', async (original) => ({
  ...(await original<typeof import('../store/tasks')>()),
  sendPrompt: mocks.sendPrompt,
}));

const SHA = 'abc1234def5678';
let dispose: (() => void) | undefined;
const button = (label: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === label);

const spinner = () => document.querySelector('[role="status"] .inline-spinner');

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
  setFinishRuntime('t1', {});
  vi.clearAllMocks();
});

it('shows nothing until the task’s agent asks to finish', () => {
  expect(document.body.textContent).toBe('');
});

it('says who vouches for which commit, what it closes, and merges on one click', () => {
  ask({ closes: [12], followUps: [34] });
  const text = document.body.textContent;
  expect(document.querySelector('.task-suggestion-label')?.textContent).toBe('Ready to merge');
  expect(text).toContain('Codex asked to merge into main at commit abc1234.');
  expect(text).toContain('Merges locally; this project has no verify command');
  expect(text).toContain('Close by hand after merging: #12 · Follow-ups: #34');
  button('Merge')?.click();
  expect(mocks.mergeFinishRequest).toHaveBeenCalledWith('t1');
});

it('badges the pull request the merge goes through, and nothing when it merges locally', () => {
  const badge = () => document.querySelector<HTMLButtonElement>('.finish-request-head button');
  const invoke = vi.spyOn(ipc, 'invoke').mockResolvedValue(undefined);
  onTestFinished(() => invoke.mockRestore());
  ask();
  expect(badge()).toBeNull();
  setStore('tasks', 't1', 'prUrl', 'https://github.com/o/r/pull/7');
  expect(badge()?.textContent).toBe('PR #7');
  badge()?.click();
  expect(invoke).toHaveBeenCalledWith(IPC.ShellOpenExternal, {
    url: 'https://github.com/o/r/pull/7',
  });
  // Still named while it merges.
  setFinishRuntime('t1', { merging: true });
  expect(badge()?.textContent).toBe('PR #7');
  setFinishRuntime('t1', {});
  // Closed without merging: the merge is local again.
  onTestFinished(() => markPrimaryPrClosed('t1', undefined));
  markPrimaryPrClosed('t1', 'https://github.com/o/r/pull/7');
  expect(badge()).toBeNull();
});

it('offers to cancel a merge while git runs it, but not one GitHub was asked for', () => {
  ask({ userApproved: true });
  const dismiss = button('Dismiss');
  expect(button('Cancel auto-merge')).toBeDefined();
  setFinishRuntime('t1', { merging: true });
  // The same button, as wide as before, so nothing moves under the pointer.
  expect(button('Cancel')).toBe(dismiss);
  expect(dismiss?.querySelector<HTMLElement>('.stable-label')?.dataset.reserve).toBe('Dismiss');
  expect(button('Cancel auto-merge')).toBeUndefined();
  dismiss?.click();
  expect(mocks.cancelFinishMerge).toHaveBeenCalledWith('t1');
  expect(finishRequest('t1')).toBeDefined();
  setFinishRuntime('t1', { merging: true, cancelling: true });
  expect(button('Cancelling…')?.disabled).toBe(true);

  setStore('tasks', 't1', 'prUrl', 'https://github.com/o/r/pull/7');
  setFinishRuntime('t1', { merging: true });
  expect(button('Merging…')?.disabled).toBe(true);
  expect(button('Dismiss')?.disabled).toBe(true);
  expect(button('Cancel')).toBeUndefined();

  setFinishRuntime('t1', {});
  button('Dismiss')?.click();
  expect(finishRequest('t1')).toBeUndefined();
});

it('never heads a merge that stopped for another reason as ready', () => {
  ask();
  setFinishRuntime('t1', { note: 'GitHub accepted the merge but has not merged it yet.' });
  expect(document.querySelector('.task-suggestion-label')?.textContent).toBe('Not merged yet');
});

it('shows a failed merge as an alert, and a merge GitHub only queued as plain status', () => {
  ask();
  const failure = 'Commit failed: the pre-commit hook rejected it.';
  setFinishRuntime('t1', { note: failure, failed: true });
  const alert = document.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain(failure);
  expect(alert?.classList.contains('finish-request-failure')).toBe(true);
  setFinishRuntime('t1', { note: 'GitHub accepted the merge but has not merged it yet.' });
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(document.querySelector('.finish-request-failure')).toBeNull();
});

it('offers to set aside edits in the main checkout the merge does not touch', () => {
  ask();
  const target = { path: '/repo', files: ['notes.txt'], overlap: [] };
  setFinishRuntime('t1', { note: 'why', failed: true, target });
  expect(button('Merge')).toBeUndefined();
  button('Set aside and merge')?.click();
  expect(mocks.mergeFinishRequest.mock.calls).toEqual([['t1', { setAside: true }]]);
});

it.each([
  ['the merge touches them', { overlap: ['a.ts'] }],
  ['a Docker agent can write there', { overlap: [], blocked: 'docker' as const }],
  ['it would overwrite an ignored file', { overlap: [], ignored: ['docs/plan.md'] }],
])('offers the folder and another try, never to set edits aside, when %s', (_why, over) => {
  const invoke = vi.fn(async () => undefined);
  Object.assign(window, { electron: { ipcRenderer: { invoke } } });
  setStore('editorCommand', '');
  ask();
  setFinishRuntime('t1', {
    note: 'why',
    failed: true,
    target: { path: '/repo', files: ['a.ts'], ...over },
  });
  expect(button('Set aside and merge')).toBeUndefined();
  button('Open folder')?.click();
  expect(invoke).toHaveBeenCalledWith(IPC.ShellReveal, { filePath: '/repo' });
  button('Try again')?.click();
  expect(mocks.mergeFinishRequest.mock.calls).toEqual([['t1']]);
  // The buttons stay where they are while it tries.
  const target = { path: '/repo', files: ['a.ts'], ...over };
  setFinishRuntime('t1', { merging: true, target });
  expect(button('Merging…')?.disabled).toBe(true);
  expect(button('Open folder')).toBeDefined();
});

it('drops the offer to set edits aside once the request needs something else', () => {
  ask();
  const target = { path: '/repo', files: ['notes.txt'], overlap: [] };
  setFinishRuntime('t1', { note: 'why', failed: true, target });
  // A pull request opened since: the merge goes through it, not the main checkout.
  setStore('tasks', 't1', 'prUrl', 'https://github.com/o/r/pull/7');
  expect(button('Set aside and merge')).toBeUndefined();
  expect(button('Open folder')).toBeUndefined();
});

it('heads a request verify has not passed as a decision, and says what Finish offers', () => {
  setStore('projects', 0, 'verifyCommand', 'npm test');
  ask();
  expect(document.querySelector('.task-suggestion-label')?.textContent).toBe('Needs your decision');
  expect(document.querySelector('[role="status"]')?.textContent).toBe(
    'Verify has not run on this commit',
  );
  expect(document.body.textContent).toContain(
    'Open Finish to run it, or merge anyway. Codex asked to merge into main at commit abc1234.',
  );
  expect(button('Open Finish')).toBeDefined();
});

it('merges past a verify that has not passed on one click beside Open Finish', () => {
  setStore('projects', 0, 'verifyCommand', 'npm test');
  ask();
  expect(button('Open Finish')?.nextElementSibling).toBe(button('Merge anyway'));
  button('Merge anyway')?.click();
  expect(mocks.mergeFinishRequest.mock.calls).toEqual([['t1']]);
  // It keeps its place while merging.
  setFinishRuntime('t1', { merging: true });
  expect(button('Merging…')?.nextElementSibling).toBe(button('Merge anyway'));
  expect(button('Merge anyway')?.disabled).toBe(true);
  // Stopped on edits in the main checkout: the same help as after a plain Merge.
  mocks.mergeFinishRequest.mockClear();
  const target = { path: '/repo', files: ['notes.txt'], overlap: [] };
  setFinishRuntime('t1', { note: 'why', failed: true, target });
  expect(button('Open folder')).toBeDefined();
  button('Set aside and merge')?.click();
  expect(mocks.mergeFinishRequest.mock.calls).toEqual([['t1', { setAside: true }]]);
});

it('offers no merge beside Open Finish when it would stop or miss commits', () => {
  setStore('projects', 0, 'verifyCommand', 'npm test');
  ask();
  setFinishRuntime('t1', { note: 'Merge stopped on conflicts in a.ts.', conflicts: true });
  expect(button('Open Finish')).toBeDefined();
  expect(button('Merge anyway')).toBeUndefined();
  setFinishRuntime('t1', {});
  expect(button('Merge anyway')).toBeDefined();
  setStore('taskGitStatus', 't1', { head_sha: 'fff9999eee8888', refreshedAt: 2 } as never);
  expect(button('Open Finish')).toBeDefined();
  expect(button('Merge anyway')).toBeUndefined();
});

it('disables the merge beside Open Finish while the agent works again', () => {
  setStore('projects', 0, 'verifyCommand', 'npm test');
  setStore('agents', 'a1', 'status', 'running');
  onTestFinished(() => clearAgentActivity('a1'));
  ask({ requestedAt: Date.parse('2026-12-18T15:37:00Z') });
  expect(button('Merge anyway')?.disabled).toBe(false);
  setStore('tasks', 't1', 'lastInputAt', '2026-12-18T15:45:00Z');
  markAgentBusy('a1');
  expect(button('Merge anyway')?.disabled).toBe(true);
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

it('shows that verify is at work and since when, until it ends', () => {
  vi.useFakeTimers({ now: new Date('2026-12-04T10:03:00.000Z') });
  onTestFinished(() => {
    vi.useRealTimers();
    tickFinishClock();
  });
  tickFinishClock();
  setStore('projects', 0, 'verifyCommand', 'npm test');
  setStore('tasks', 't1', 'verificationRun', {
    command: 'npm test',
    status: 'running',
    startedAt: '2026-12-04T10:00:00.000Z',
    headSha: SHA,
    dirty: false,
  } as never);
  ask({ userApproved: true });
  expect(spinner()).not.toBeNull();
  const heading = () => document.querySelector('.task-suggestion-label')?.textContent;
  const status = () => document.querySelector('[role="status"]')?.textContent;
  expect(heading()).toBe('Waiting to merge');
  // The age stays out of the announced status, which would repeat itself every minute.
  expect(status()).toBe('Verify running · merges by itself once ready, as you asked');
  const age = () => document.querySelector('.finish-request-age')?.textContent;
  expect(age()).toBe(' · started 3m ago');
  setStore('tasks', 't1', 'verificationRun', 'status', 'passed');
  expect(spinner()).toBeNull();
  expect(heading()).toBe('Ready to merge');
  expect(age()).toBeUndefined();
});

it('shows a queued verify as queued until it starts, and merges no sooner than a running one', () => {
  setStore('projects', 0, 'verifyCommand', 'npm test');
  setStore('tasks', 't1', 'verificationRun', {
    command: 'npm test',
    status: 'running',
    queued: true,
    startedAt: '2026-12-04T10:00:00.000Z',
    headSha: null,
    dirty: false,
  } as never);
  ask();
  const heading = () => document.querySelector('.task-suggestion-label')?.textContent;
  const status = () => document.querySelector('[role="status"]')?.textContent;
  expect(status()).toBe('Verify queued');
  // Nothing is at work yet, so no spinner and no start time.
  expect(spinner()).toBeNull();
  expect(heading()).toBe('Waiting to merge');
  expect(button('Merge')).toBeUndefined();
  expect(button('Merge when ready')).toBeDefined();
  setStore('tasks', 't1', 'verificationRun', 'queued', undefined);
  expect(status()).toBe('Verify running');
  expect(document.querySelector('.finish-request-age')).not.toBeNull();
  expect(spinner()).not.toBeNull();
  expect(button('Merge when ready')).toBeDefined();
});

it('sends a request gone stale to the Finish dialog instead of merging', () => {
  ask();
  setStore('taskGitStatus', 't1', { head_sha: 'fff9999eee8888', refreshedAt: 2 } as never);
  expect(document.body.textContent).toContain('New commits since the agent asked');
  button('Open Finish')?.click();
  expect(store.pendingAction).toEqual({ type: 'finish', taskId: 't1' });
  expect(mocks.mergeFinishRequest).not.toHaveBeenCalled();
});

it('merges once after a card click and a repeated local finish request during verify', async () => {
  setStore('projects', 0, 'verifyCommand', 'npm test');
  setStore('taskOrder', ['t1']);
  // The watcher also checks the request for conflicts; this branch has none.
  vi.spyOn(ipc, 'invoke').mockImplementation(async (cmd) =>
    cmd === IPC.CheckMergeStatus
      ? { main_ahead_count: 0, conflicting_files: [], base_branch: 'main' }
      : { headSha: SHA, dirty: false, flags: [], files: [{}] },
  );
  vi.spyOn(verification, 'runTaskVerification').mockImplementation(async () => {
    setStore('tasks', 't1', 'verificationRun', {
      command: 'npm test',
      status: 'running',
      startedAt: '2026-12-04T10:00:00Z',
      headSha: SHA,
    });
    return undefined;
  });
  const stop = createRoot((dispose) => {
    startFinishRequestWatcher(() => true);
    return dispose;
  });
  try {
    await requestFinish('t1', {});
    button('Merge when ready')?.click();
    await requestFinish('t1', {});
    expect(mocks.mergeFinishRequest).not.toHaveBeenCalled();
    setStore('tasks', 't1', 'verificationRun', 'status', 'passed');
    expect(mocks.mergeFinishRequest.mock.calls).toEqual([['t1', { unattended: true }]]);
  } finally {
    stop();
    vi.restoreAllMocks();
  }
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
  expect(text).toContain('No CI checks · no CI to wait for, so Merge PR needs your click');
  expect(text).not.toContain('merges by itself');
});

it('refreshes cached CI when asked to finish and again on approval', async () => {
  vi.useFakeTimers();
  const invoke = vi.spyOn(ipc, 'invoke').mockImplementation(async (cmd) => {
    if (cmd === IPC.GetChangeScan) return { headSha: SHA, dirty: false, files: [{}], flags: [] };
    if (cmd === IPC.GetPullRequestDetails)
      return { number: 7, state: 'OPEN', headRefName: 'task/t1', headRefOid: SHA };
  });
  setStore('taskOrder', ['t1']);
  const stop = createRoot((dispose) => {
    startFinishRequestWatcher(() => true);
    return dispose;
  });
  onTestFinished(() => {
    stop();
    invoke.mockRestore();
    vi.useRealTimers();
  });
  setStore('tasks', 't1', 'prUrl', 'https://github.com/o/r/pull/7');
  const pending: PrChecksState = {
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
  };
  setPrChecks('t1', pending);
  await requestFinish('t1', {});
  expect(button('Merge PR')).toBeUndefined();
  expect(invoke).toHaveBeenCalledWith(IPC.RefreshPrChecksWatcher, { taskId: 't1', pushed: false });
  invoke.mockClear();
  vi.advanceTimersByTime(45_000);
  expect(invoke).not.toHaveBeenCalled();
  button('Merge PR when ready')?.click();
  expect(finishRequest('t1')?.userApproved).toBe(true);
  expect(invoke).toHaveBeenCalledWith(IPC.RefreshPrChecksWatcher, { taskId: 't1', pushed: false });
  vi.advanceTimersByTime(15_000);
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(button('Merge PR when ready')?.disabled).toBe(true);
  expect(document.body.textContent).toContain('merges by itself once ready');
  // The watcher merges once checks pass; the click itself merges nothing.
  expect(mocks.mergeFinishRequest).not.toHaveBeenCalled();
  button('Cancel auto-merge')?.click();
  expect(finishRequest('t1')?.userApproved).toBe(false);
  expect(button('Merge PR when ready')?.disabled).toBe(false);
  setPrChecks('t1', { ...pending, overall: 'success', pending: 0, passing: 1 });
  expect(button('Merge PR')?.disabled).toBe(false);
  expect(mocks.mergeFinishRequest).not.toHaveBeenCalled();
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
  expect(text).toContain('All checks passed · confirming before merging, as you asked');
  expect(text).not.toContain('merges by itself');
  expect(spinner()).not.toBeNull();
  button('Merge PR')?.click();
  expect(mocks.mergeFinishRequest).toHaveBeenCalledWith('t1');
});

it('after a merge stopped on conflicts, says so and offers the agent or the Finish dialog', async () => {
  ask();
  setFinishRuntime('t1', {
    note: 'Merge stopped on conflicts in a.ts; nothing was merged.',
    conflicts: true,
  });
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(
    'Merge stopped on conflicts in a.ts; nothing was merged.',
  );
  expect(document.querySelector('.task-suggestion-label')?.textContent).toBe('Not merged yet');
  // Merging again would stop the same way.
  expect(button('Merge')).toBeUndefined();
  button('Open Finish')?.click();
  expect(store.pendingAction).toEqual({ type: 'finish', taskId: 't1' });

  button('Ask Codex to fix')?.click();
  await vi.waitFor(() => expect(mocks.sendPrompt).toHaveBeenCalledTimes(1));
  const [taskId, agentId, prompt] = mocks.sendPrompt.mock.calls[0] as [string, string, string];
  expect([taskId, agentId]).toEqual(['t1', 'a1']);
  expect(prompt).toContain('Rebase this branch on main');
  expect(prompt).toContain('request_finish');
});

it('warns of conflicts with the base before any merge is tried, and offers the agent', async () => {
  ask();
  const check = async (files: string[]) => {
    vi.spyOn(ipc, 'invoke').mockResolvedValue({
      main_ahead_count: 1,
      conflicting_files: files,
      base_branch: 'main',
    });
    try {
      await checkFinishConflicts('t1');
    } finally {
      vi.restoreAllMocks();
    }
  };
  await check(['a.ts', 'b.ts']);
  // Later tests ask at the same commit.
  onTestFinished(() => check([]));
  const title = document.querySelector('.task-suggestion-title');
  expect(title?.textContent).toBe('Conflicts with main in a.ts, b.ts');
  expect(title?.classList.contains('finish-request-conflict')).toBe(true);
  expect(document.querySelector('.task-suggestion-label')?.textContent).toBe('Needs your decision');
  expect(button('Merge')).toBeUndefined();
  button('Ask Codex to fix')?.click();
  await vi.waitFor(() => expect(mocks.sendPrompt).toHaveBeenCalledTimes(1));
  const prompt = (mocks.sendPrompt.mock.calls[0] as string[])[2];
  expect(prompt).toContain('Conflicts with main in a.ts, b.ts.');
  expect(prompt).toContain('Rebase this branch on main');
  expect(prompt).toContain('request_finish');
});

it('keeps an unrelated failure note out of the conflict alert and the agent’s prompt', async () => {
  ask();
  setFinishRuntime('t1', { note: 'The main checkout has uncommitted changes.' });
  vi.spyOn(ipc, 'invoke').mockResolvedValue({
    main_ahead_count: 1,
    conflicting_files: ['a.ts'],
    base_branch: 'main',
  });
  try {
    await checkFinishConflicts('t1');
  } finally {
    vi.restoreAllMocks();
  }
  onTestFinished(async () => {
    vi.spyOn(ipc, 'invoke').mockResolvedValue({
      main_ahead_count: 0,
      conflicting_files: [],
      base_branch: 'main',
    });
    await checkFinishConflicts('t1');
    vi.restoreAllMocks();
  });
  const note = [...document.querySelectorAll('.task-suggestion-tldr')].find((p) =>
    p.textContent?.includes('uncommitted changes'),
  );
  expect(note?.classList.contains('finish-request-conflict')).toBe(false);
  expect(note?.getAttribute('role')).toBe('status');
  button('Ask Codex to fix')?.click();
  await vi.waitFor(() => expect(mocks.sendPrompt).toHaveBeenCalledTimes(1));
  const prompt = (mocks.sendPrompt.mock.calls[0] as string[])[2];
  expect(prompt).toContain('Conflicts with main in a.ts.');
  expect(prompt).not.toContain('uncommitted');
});

it('offers the agent when GitHub reports the PR conflicting, and asks for a merge, not a rebase', async () => {
  setStore('tasks', 't1', 'prUrl', 'https://github.com/o/r/pull/7');
  ask();
  setPrChecks('t1', {
    overall: 'failure',
    merged: false,
    isDraft: false,
    reviewDecision: null,
    mergeable: 'CONFLICTING',
    mergeStateStatus: 'DIRTY',
    passing: 0,
    pending: 0,
    failing: 1,
    checks: [],
    headSha: SHA,
    headRefName: 'task/t1',
    checkedAt: '2026-12-04T10:00:00.000Z',
  });
  expect(document.body.textContent).toContain('PR #7 has conflicts with its base branch');
  button('Ask Codex to fix')?.click();
  await vi.waitFor(() => expect(mocks.sendPrompt).toHaveBeenCalledTimes(1));
  const prompt = (mocks.sendPrompt.mock.calls[0] as string[])[2];
  expect(prompt).toContain('Pull request #7');
  expect(prompt).not.toContain('Rebase');
});

it('asks the agent to merge the base into a pushed PR branch, never to rebase it', async () => {
  setStore('tasks', 't1', 'prUrl', 'https://github.com/o/r/pull/7');
  ask();
  setFinishRuntime('t1', {
    note: 'The branch has conflicts with its base branch.',
    conflicts: true,
  });
  button('Ask Codex to fix')?.click();
  await vi.waitFor(() => expect(mocks.sendPrompt).toHaveBeenCalledTimes(1));
  const prompt = (mocks.sendPrompt.mock.calls[0] as string[])[2];
  expect(prompt).toContain('Pull request #7');
  expect(prompt).toContain('merge it into this branch');
  expect(prompt).not.toContain('Rebase');
  expect(prompt).toContain('request_finish');
});

const REBASE =
  'Merge stopped on conflicts in a.ts; nothing was merged. Rebase this branch on main, resolve the conflicts, run the checks, and commit.';
const KEEP_TIMES =
  'Rebase with `git rebase --merge --committer-date-is-author-date main`, which keeps the commit times.';
const AGAIN = 'Then call request_finish again.';
it.each([
  ['setting off', false, null, 1, `${REBASE} ${AGAIN}`],
  ['setting on', true, null, 1, `${REBASE} ${KEEP_TIMES} ${AGAIN}`],
  ['setting on, git too old', true, 'Needs Git 2.29.2 or later', 1, `${REBASE} ${AGAIN}`],
  // As when the note came from a pull request that was closed since.
  ['setting on, base not moved', true, null, 0, `${REBASE} ${AGAIN}`],
])('asks the agent to keep commit times: %s', async (_name, keep, unsupported, ahead, prompt) => {
  const invoke = vi.spyOn(ipc, 'invoke').mockImplementation((async (channel: string) => {
    if (channel === IPC.CheckKeepCommitTimes) return unsupported;
    if (channel === IPC.CheckMergeStatus)
      return { main_ahead_count: ahead, conflicting_files: [], base_branch: 'main' };
    return undefined;
  }) as typeof ipc.invoke);
  setStore('keepCommitTimes', keep);
  onTestFinished(() => {
    invoke.mockRestore();
    setStore('keepCommitTimes', false);
  });
  ask();
  setFinishRuntime('t1', {
    note: 'Merge stopped on conflicts in a.ts; nothing was merged.',
    conflicts: true,
  });
  button('Ask Codex to fix')?.click();
  await vi.waitFor(() => expect(mocks.sendPrompt).toHaveBeenCalledTimes(1));
  expect(mocks.sendPrompt).toHaveBeenCalledWith('t1', 'a1', prompt);
});

it('drops the ask once the agent’s new commit turns the request stale', () => {
  ask();
  setFinishRuntime('t1', { note: 'Merge stopped on conflicts in a.ts.', conflicts: true });
  expect(button('Ask Codex to fix')).toBeDefined();
  setStore('taskGitStatus', 't1', { head_sha: 'fff9999eee8888', refreshedAt: 2 } as never);
  expect(button('Ask Codex to fix')).toBeUndefined();
});

it('says the agent works again once prompted after its request, until its turn ends', () => {
  setStore('agents', 'a1', 'status', 'running');
  onTestFinished(() => clearAgentActivity('a1'));
  ask({ requestedAt: Date.parse('2026-12-18T15:37:00Z') });
  setFinishRuntime('t1', { note: 'Merge stopped on conflicts in a.ts.', conflicts: true });
  // Still in the turn that asked, started by a prompt before the request: the card stands.
  setStore('tasks', 't1', 'lastInputAt', '2026-12-18T15:30:00Z');
  markAgentBusy('a1');
  expect(document.querySelector('.task-suggestion-label')?.textContent).toBe('Not merged yet');
  expect(button('Ask Codex to fix')?.disabled).toBe(false);

  // A prompt after the request (here "Ask to fix") starts new work.
  setStore('tasks', 't1', 'lastInputAt', '2026-12-18T15:45:00Z');
  expect(document.querySelector('.task-suggestion-label')?.textContent).toBe('Working again');
  const status = document.querySelector('.task-suggestion-title');
  expect(status?.textContent).toBe(
    'Codex is working on this task again; it asks to finish again when done',
  );
  expect(status?.classList).not.toContain('finish-request-conflict');
  // The stopped merge is history the agent is fixing, not an alarm.
  const note = [...document.querySelectorAll('.task-suggestion-tldr')].find((p) =>
    p.textContent?.includes('Merge stopped'),
  );
  expect(note?.className).toBe('task-suggestion-tldr');
  expect(note?.getAttribute('role')).toBe('status');
  expect(button('Ask Codex to fix')?.disabled).toBe(true);
  // A stuck agent must not lock the user out: Finish still decides.
  expect(button('Open Finish')?.disabled).toBe(false);

  // Its turn ended without a new request: the old one is the user's to judge again.
  clearAgentActivity('a1');
  expect(document.querySelector('.task-suggestion-label')?.textContent).toBe('Not merged yet');
  expect(button('Ask Codex to fix')?.disabled).toBe(false);
});

it('offers no one-click merge of a ready request while its agent works again', () => {
  setStore('agents', 'a1', 'status', 'running');
  onTestFinished(() => clearAgentActivity('a1'));
  ask({ requestedAt: Date.parse('2026-12-18T15:37:00Z') });
  expect(button('Merge')).toBeDefined();
  expect(spinner()).toBeNull();
  setFinishRuntime('t1', { merging: true });
  expect(spinner()).not.toBeNull();
  setStore('tasks', 't1', 'lastInputAt', '2026-12-18T15:45:00Z');
  markAgentBusy('a1');
  // The status line now talks about the agent, not the merge.
  expect(spinner()).toBeNull();
  setFinishRuntime('t1', {});
  expect(button('Merge')).toBeUndefined();
  button('Open Finish')?.click();
  expect(store.pendingAction).toEqual({ type: 'finish', taskId: 't1' });
  expect(mocks.mergeFinishRequest).not.toHaveBeenCalled();
});

it('still says an approved merge goes ahead by itself while the agent works again', () => {
  setStore('agents', 'a1', 'status', 'running');
  onTestFinished(() => clearAgentActivity('a1'));
  ask({ requestedAt: Date.parse('2026-12-18T15:37:00Z'), userApproved: true });
  setStore('tasks', 't1', 'lastInputAt', '2026-12-18T15:45:00Z');
  markAgentBusy('a1');
  expect(document.querySelector('.task-suggestion-title')?.textContent).toBe(
    'Codex is working on this task again; it asks to finish again when done' +
      ' · merges by itself once ready, as you asked',
  );
});

it('keeps a running merge unclickable while the agent works again', () => {
  setStore('agents', 'a1', 'status', 'running');
  onTestFinished(() => clearAgentActivity('a1'));
  ask({ requestedAt: Date.parse('2026-12-18T15:37:00Z') });
  setFinishRuntime('t1', { merging: true });
  setStore('tasks', 't1', 'lastInputAt', '2026-12-18T15:45:00Z');
  markAgentBusy('a1');
  expect(button('Merging…')?.disabled).toBe(true);
});

it('offers a PR instead of merging, through the task panel, until the task has one', () => {
  ask();
  button('Create PR')?.click();
  expect(store.pendingAction).toEqual({ type: 'create-pr', taskId: 't1' });
  setStore('tasks', 't1', 'prUrl', 'https://github.com/o/r/pull/7');
  expect(button('Create PR')).toBeUndefined();
});

it('offers no PR for a task without its own worktree', () => {
  setStore('tasks', 't1', 'gitIsolation', 'direct' as never);
  ask();
  expect(button('Create PR')).toBeUndefined();
});

it('drops an earlier merge-when-ready approval when the user opens a PR instead', () => {
  ask({ userApproved: true });
  button('Create PR')?.click();
  expect(finishRequest('t1')?.userApproved).toBe(false);
});
