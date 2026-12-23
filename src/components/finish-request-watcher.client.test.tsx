import { createRoot } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import type { PrReviewFeedback } from '../ipc/types';
import { setStore, store } from '../store/core';
import { finishConflictsChecked } from '../store/finish-conflicts';
import { finishRequest, setFinishRuntime } from '../store/finish-request-state';
import { startPrBabysitWatcher } from '../store/pr-babysit';
import {
  forgetTaskPrsDetected,
  markTaskPrsDetected,
  setPrChecks,
  type PrChecksState,
} from '../store/pr-checks-state';
import { loadTrustedFeedback } from '../store/pr-follow-up';
import type { Task } from '../store/types';
import { FinishRequestCard } from './FinishRequestCard';
import { startFinishRequestWatcher } from './finish-request-watcher';

const mocks = vi.hoisted(() => ({
  mergeFinishRequest: vi.fn(),
  showNotification: vi.fn(),
  fireAndForget: vi.fn(),
  refreshPrChecks: vi.fn(),
  invoke: vi.fn(),
}));
vi.mock('./finish-request-merge', () => ({ mergeFinishRequest: mocks.mergeFinishRequest }));
vi.mock('../store/notification', () => ({
  NOTIFICATION_ERROR_MS: 10_000,
  showNotification: mocks.showNotification,
}));
vi.mock('../lib/ipc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/ipc')>()),
  fireAndForget: mocks.fireAndForget,
  invoke: mocks.invoke,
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
// Conflict checks are kept per request; a fresh one per test keeps them from carrying over.
let requestedAt = 0;
const mergeStatus = (conflicting_files: string[]) => ({
  main_ahead_count: conflicting_files.length ? 1 : 0,
  conflicting_files,
  base_branch: 'main',
});

/** Waits until the watcher's conflict check of the current request is back. */
const conflictsChecked = () =>
  vi.waitFor(() => {
    const request = finishRequest('t1');
    expect(request && finishConflictsChecked('t1', request)).toBe(true);
  });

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
        finishRequest: {
          closes: [],
          followUps: [],
          userApproved,
          headSha: SHA,
          requestedAt: ++requestedAt,
        },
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
  mocks.invoke.mockResolvedValue(mergeStatus([]));
  focused = true;
  // A new request starts with fresh runtime state, as `requestFinish` gives it.
  setFinishRuntime('t1', {});
});
afterEach(() => {
  dispose?.();
  vi.useRealTimers();
});

it('never merges without the user’s approval, and tells the user when Merge unlocks', async () => {
  start(false, 'running');
  await conflictsChecked();
  expect(mocks.showNotification).not.toHaveBeenCalled();
  setStore('tasks', 't1', 'verificationRun', verifyRun('passed'));
  expect(mocks.showNotification).toHaveBeenCalledWith('Thing can be merged now');
  expect(mocks.mergeFinishRequest).not.toHaveBeenCalled();
});

it('tells the user when Merge unlocks after being held back, but only once', async () => {
  start(false, 'passed');
  await conflictsChecked();
  setStore('tasks', 't1', 'verificationRun', undefined);
  expect(mocks.showNotification).not.toHaveBeenCalled();
  setStore('tasks', 't1', 'verificationRun', verifyRun('passed'));
  // A later run that finds the card still ready says nothing new.
  setStore('taskGitStatus', 't1', { head_sha: SHA, refreshedAt: 2 } as never);
  expect(mocks.showNotification).toHaveBeenCalledTimes(1);
  expect(mocks.showNotification).toHaveBeenCalledWith('Thing can be merged now');
});

it('says Merge unlocked once per request, not again after a brief wait', async () => {
  start(false, 'running');
  await conflictsChecked();
  setStore('tasks', 't1', 'verificationRun', verifyRun('passed'));
  setStore('tasks', 't1', 'verificationRun', verifyRun('running'));
  setStore('tasks', 't1', 'verificationRun', verifyRun('passed'));
  expect(mocks.showNotification).toHaveBeenCalledTimes(1);
});

it('does not notify about a request already ready at startup, nor once its check is back', async () => {
  start(false, 'passed');
  await conflictsChecked();
  expect(mocks.showNotification).not.toHaveBeenCalled();
});

it('does not announce conflicts a request saved before startup already had', async () => {
  mocks.invoke.mockResolvedValue(mergeStatus(['a.ts']));
  start(false, 'passed');
  await conflictsChecked();
  expect(mocks.showNotification).not.toHaveBeenCalled();
});

it('tells the user when the agent asks with everything already green', async () => {
  start(false, 'passed');
  setStore('tasks', 't1', 'finishRequest', undefined);
  setStore('tasks', 't1', 'finishRequest', {
    closes: [],
    followUps: [],
    userApproved: false,
    headSha: SHA,
    requestedAt: ++requestedAt,
  });
  // Not before the conflict check is back: the branch might not merge.
  expect(mocks.showNotification).not.toHaveBeenCalled();
  await vi.waitFor(() =>
    expect(mocks.showNotification).toHaveBeenCalledWith('Thing can be merged now'),
  );
});

it('says when a new local request conflicts with its base, and never merges it', async () => {
  mocks.invoke.mockResolvedValue(mergeStatus(['a.ts']));
  start(true, 'passed');
  setStore('tasks', 't1', 'finishRequest', 'requestedAt', ++requestedAt);
  // An approved merge waits for the check instead of stopping on the conflict.
  expect(mocks.mergeFinishRequest).not.toHaveBeenCalled();
  await vi.waitFor(() =>
    expect(mocks.showNotification).toHaveBeenCalledWith('Thing: Conflicts with main in a.ts', {
      tone: 'error',
    }),
  );
  expect(mocks.invoke).toHaveBeenCalledWith(IPC.CheckMergeStatus, {
    worktreePath: '/repo/.worktrees/task/t1',
    baseBranch: 'main',
  });
  expect(mocks.mergeFinishRequest).not.toHaveBeenCalled();
  expect(mocks.showNotification).toHaveBeenCalledTimes(1);
});

it('checks a local request again each minute, and merges an approved one once the conflict is gone', async () => {
  vi.useFakeTimers({ now: Date.parse('2026-12-04T10:00:00.000Z') });
  mocks.invoke.mockResolvedValue(mergeStatus(['a.ts']));
  start(true, 'passed');
  await conflictsChecked();
  expect(mocks.invoke).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(45_000);
  expect(mocks.invoke).toHaveBeenCalledTimes(1);

  // Someone reverted the base's clashing change.
  mocks.invoke.mockResolvedValue(mergeStatus([]));
  vi.advanceTimersByTime(15_000);
  expect(mocks.invoke).toHaveBeenCalledTimes(2);
  await vi.waitFor(() =>
    expect(mocks.mergeFinishRequest).toHaveBeenCalledWith('t1', { unattended: true }),
  );
});

it('leaves a pull request’s conflicts to GitHub, without a local check', async () => {
  setPrChecks('t1', prReport({ mergeable: 'CONFLICTING' }));
  start(true, 'passed', PR_URL);
  expect(mocks.invoke).not.toHaveBeenCalledWith(IPC.CheckMergeStatus, expect.anything());
  expect(mocks.mergeFinishRequest).not.toHaveBeenCalled();
});

it('merges by itself once ready only when the user approved in the chat', async () => {
  start(true, 'running');
  await conflictsChecked();
  expect(mocks.mergeFinishRequest).not.toHaveBeenCalled();
  setStore('tasks', 't1', 'verificationRun', verifyRun('passed'));
  expect(mocks.mergeFinishRequest).toHaveBeenCalledWith('t1', { unattended: true });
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
  expect(mocks.mergeFinishRequest).toHaveBeenCalledWith('t1', { unattended: true });
  expect(mocks.showNotification).not.toHaveBeenCalled();
});

it.each([prReport({ overall: 'pending', pending: 1 }), prReport({ mergeable: 'UNKNOWN' })])(
  'refreshes a waiting PR without regular watcher updates ($overall, $mergeable)',
  (report) => {
    vi.useFakeTimers({ now: Date.parse(report.checkedAt) });
    setPrChecks('t1', report);
    start(true, 'passed', PR_URL);

    expect(mocks.refreshPrChecks).toHaveBeenCalledTimes(1);
    expect(mocks.refreshPrChecks).toHaveBeenCalledWith('t1');
    vi.advanceTimersByTime(60_000);
    expect(mocks.refreshPrChecks).toHaveBeenCalledTimes(2);
    setPrChecks('t1', greenReport(['lint'], new Date().toISOString()));
    expect(mocks.mergeFinishRequest).not.toHaveBeenCalled();

    vi.advanceTimersByTime(60_000);
    expect(mocks.refreshPrChecks).toHaveBeenCalledTimes(3);
    setPrChecks('t1', greenReport(['lint'], new Date().toISOString()));
    expect(mocks.mergeFinishRequest.mock.calls).toEqual([['t1', { unattended: true }]]);
  },
);

it('asks GitHub again once the first green report of an approved pull request is a minute old', () => {
  vi.useFakeTimers({ now: Date.parse('2026-12-04T10:00:00.000Z') });
  setPrChecks('t1', greenReport(['lint'], '2026-12-04T10:00:00.000Z'));
  start(true, 'passed', PR_URL);

  vi.advanceTimersByTime(45_000);
  expect(mocks.refreshPrChecks).not.toHaveBeenCalled();
  vi.advanceTimersByTime(15_000);
  expect(mocks.refreshPrChecks).toHaveBeenCalledTimes(1);
  expect(mocks.refreshPrChecks).toHaveBeenCalledWith('t1');
  expect(mocks.mergeFinishRequest).not.toHaveBeenCalled();

  // The answer: unchanged, but fetched a minute later.
  setPrChecks('t1', greenReport(['lint'], '2026-12-04T10:01:02.000Z'));
  expect(mocks.mergeFinishRequest).toHaveBeenCalledWith('t1', { unattended: true });
});

it.each([
  {
    ending: 'stops',
    runtime: { note: 'Automatic merge stopped: Merge conflict', failed: true },
    toast: { tone: 'error' },
  },
  {
    ending: 'is only queued on GitHub',
    runtime: { note: 'GitHub accepted the merge but has not merged it yet.' },
    toast: { durationMs: 10_000 },
  },
])(
  'tells the user, who may have walked away, when an automatic merge $ending',
  async ({ runtime, toast }) => {
    mocks.mergeFinishRequest.mockImplementationOnce(async (taskId: string) =>
      setFinishRuntime(taskId, runtime),
    );
    start(true, 'running');
    setStore('tasks', 't1', 'verificationRun', verifyRun('passed'));
    await vi.waitFor(() =>
      expect(mocks.showNotification).toHaveBeenCalledWith(`Thing — ${runtime.note}`, toast),
    );
  },
);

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

const NO_REVIEWS: PrReviewFeedback = { reviews: [], threads: [], truncated: false };
const OPEN_REVIEWS: PrReviewFeedback = {
  ...NO_REVIEWS,
  reviews: [
    { id: 'r1', author: 'ann', body: 'Rename it', state: 'CHANGES_REQUESTED', trusted: true },
  ] as never,
};
// Room for Babysit's look every two minutes and the ticks that act on it.
const NEXT_LOOK_MS = 2 * 60_000 + 30_000;

/** An approved, green PR with Babysit on, which reads its reviews through `readReviews`.
 *  Returns what confirms the green checks, so that only the reviews can hold the merge. */
function startBabysat(readReviews: () => Promise<PrReviewFeedback>): () => void {
  vi.useFakeTimers({ now: Date.parse('2026-12-04T10:00:00.000Z') });
  mocks.invoke.mockImplementation(async (channel: string) => {
    if (channel === IPC.GetPrReviewFeedback) return readReviews();
    if (channel === IPC.GetPullRequestDetails) return { authoredByViewer: true };
  });
  markTaskPrsDetected('t1');
  setPrChecks('t1', greenReport(['lint'], '2026-12-04T10:00:00.000Z'));
  start(true, 'passed', PR_URL);
  setStore('tasks', 't1', {
    prBabysit: { attempts: 0 },
    prFollowUp: { sentFeedback: [], rounds: 0 },
  });
  // As the real merge does first, so that it starts once.
  mocks.mergeFinishRequest.mockImplementation(async (taskId: string) =>
    setFinishRuntime(taskId, { merging: true }),
  );
  const stopBabysit = startPrBabysitWatcher();
  onTestFinished(async () => {
    stopBabysit();
    forgetTaskPrsDetected();
    mocks.mergeFinishRequest.mockReset();
    // Without PRs nothing is open: what was read here must not carry over.
    await loadTrustedFeedback({ id: 't1' } as Task);
  });
  return () => setPrChecks('t1', greenReport(['lint'], '2026-12-04T10:01:02.000Z'));
}

function showCard(): HTMLElement {
  const host = document.body.appendChild(document.createElement('div'));
  const unmount = render(() => <FinishRequestCard task={store.tasks.t1 as Task} />, host);
  onTestFinished(() => {
    unmount();
    host.remove();
  });
  return host;
}

const status = (host: HTMLElement) => host.querySelector('.task-suggestion-title')?.textContent;

it('holds an approved merge while trusted reviewers wait for something, then merges once', async () => {
  let reviews = OPEN_REVIEWS;
  const confirmGreen = startBabysat(async () => reviews);
  await vi.advanceTimersByTimeAsync(NEXT_LOOK_MS);
  confirmGreen();
  await vi.advanceTimersByTimeAsync(2 * NEXT_LOOK_MS);
  expect(mocks.mergeFinishRequest).not.toHaveBeenCalled();

  reviews = NO_REVIEWS;
  await vi.advanceTimersByTimeAsync(3 * NEXT_LOOK_MS);
  expect(mocks.mergeFinishRequest.mock.calls).toEqual([['t1', { unattended: true }]]);
});

it('holds an approved merge until the reviews were read', async () => {
  let answer: (reviews: PrReviewFeedback) => void = () => {};
  const confirmGreen = startBabysat(() => new Promise((resolve) => (answer = resolve)));
  confirmGreen();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(mocks.mergeFinishRequest).not.toHaveBeenCalled();
  expect(status(showCard())).toBe('All checks passed · checking for open review comments first');
  answer(NO_REVIEWS);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(mocks.mergeFinishRequest.mock.calls).toEqual([['t1', { unattended: true }]]);
});

it('merges an approved pull request whose reviews can never be read', async () => {
  // The backend gives up on an unanswered request to GitHub after 30 seconds.
  const confirmGreen = startBabysat(
    () => new Promise((_, reject) => setTimeout(() => reject(new Error('gh timed out')), 30_000)),
  );
  confirmGreen();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(mocks.mergeFinishRequest).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(NEXT_LOOK_MS);
  expect(mocks.mergeFinishRequest.mock.calls).toEqual([['t1', { unattended: true }]]);
});

it('merges as soon as the checks are confirmed when Babysit is off, whatever reviewers wrote', async () => {
  const confirmGreen = startBabysat(async () => OPEN_REVIEWS);
  await vi.advanceTimersByTimeAsync(NEXT_LOOK_MS);
  setStore('tasks', 't1', 'prBabysit', undefined);
  confirmGreen();
  expect(mocks.mergeFinishRequest.mock.calls).toEqual([['t1', { unattended: true }]]);
});

it('leaves an approved merge to the user once Babysit gave up on the reviews', async () => {
  const confirmGreen = startBabysat(async () => OPEN_REVIEWS);
  setStore('tasks', 't1', 'prBabysit', undefined);
  setStore('tasks', 't1', 'prFollowUp', { sentFeedback: ['r1'], rounds: 3, gaveUpHeads: SHA });
  confirmGreen();
  await vi.advanceTimersByTimeAsync(NEXT_LOOK_MS);
  expect(mocks.mergeFinishRequest).not.toHaveBeenCalled();
  expect(status(showCard())).toBe('All checks passed · reviews open, so Merge PR needs your click');
});

it('says that an approved merge waits for reviews, and still merges at once on a click', async () => {
  const confirmGreen = startBabysat(async () => OPEN_REVIEWS);
  await vi.advanceTimersByTimeAsync(NEXT_LOOK_MS);
  confirmGreen();
  const host = showCard();
  expect(host.querySelector('.task-suggestion-label')?.textContent).toBe('Waiting to merge');
  expect(status(host)).toBe('All checks passed · waiting until review comments are settled');
  expect(mocks.mergeFinishRequest).not.toHaveBeenCalled();
  [...host.querySelectorAll('button')].find((b) => b.textContent === 'Merge PR')?.click();
  expect(mocks.mergeFinishRequest.mock.calls).toEqual([['t1']]);
});
