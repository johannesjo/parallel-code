import { createRoot } from 'solid-js';
import { reconcile } from 'solid-js/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import { startFinishRequestWatcher } from '../components/finish-request-watcher';
import { mergeFinishRequest } from '../components/finish-request-merge';
import { fireAndForget } from '../lib/ipc';
import { setStore, store } from './core';
import { setFinishRuntime } from './finish-request-state';
import { getPrReviewFeedback, getPullRequestDetails, loadFailedChecksPrompt } from './github';
import { showNotification } from './notification';
import { startPrBabysit, startPrBabysitWatcher, stopPrBabysit } from './pr-babysit';
import { loadTrustedFeedback } from './pr-follow-up';
import {
  extraPrWatchId,
  forgetTaskPrsDetected,
  markTaskPrsDetected,
  removePrChecks,
  setPrChecks,
  setTaskExtraPrs,
  type PrChecksState,
} from './pr-checks-state';
import { AgentInputBusyError, sendPrompt } from './tasks';
import { isAgentIdle } from './taskStatus';
import type { PrReviewFeedback, PrReviewThread, PullRequestDetails } from '../ipc/types';
import type { Agent, Task } from './types';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(), fireAndForget: vi.fn() }));
vi.mock('./persistence', () => ({ saveState: vi.fn(() => Promise.resolve()) }));
vi.mock('./notification', () => ({ showNotification: vi.fn() }));
vi.mock('./tasks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./tasks')>()),
  sendPrompt: vi.fn(() => Promise.resolve()),
}));
vi.mock('./taskStatus', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./taskStatus')>()),
  isAgentIdle: vi.fn(() => true),
}));
vi.mock('./github', () => ({
  getPullRequestDetails: vi.fn(() => Promise.resolve({ authoredByViewer: true })),
  getPrReviewFeedback: vi.fn(),
  loadFailedChecksPrompt: vi.fn(() => Promise.resolve('fix CI')),
  refreshPrChecks: vi.fn(),
}));
vi.mock('../components/finish-request-merge', () => ({ mergeFinishRequest: vi.fn() }));

type PrReviewComment = PrReviewThread['comments'][number];

// Room for the 5 s tick that notices something and for reading what it is about.
const SOON_MS = 10_000;
// Two minutes lie between two looks for feedback.
const NEXT_LOOK_MS = 2 * 60_000 + SOON_MS;
const extraUrl = 'https://github.com/acme/lib/pull/3';
const extraWatchId = extraPrWatchId('task-1', extraUrl);
let prNumber = 100;
let prUrl = '';
let stop: (() => void) | undefined;

/** A new object each time: the store keeps the one it is given and writes to it. */
const green = (over: Partial<PrChecksState> = {}): PrChecksState => ({
  overall: 'success',
  headSha: 'a',
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  reviewDecision: null,
  passing: 2,
  pending: 0,
  failing: 0,
  checks: [{ name: 'test', bucket: 'pass' }],
  checkedAt: '2026-10-23T00:00:00Z',
  ...over,
});
const red = () => green({ overall: 'failure', passing: 1, failing: 1 });

function comment(id: string, over: Partial<PrReviewComment> = {}): PrReviewComment {
  return { id, author: 'ann', body: `text of ${id}`, trusted: true, byPrAuthor: false, ...over };
}

function thread(...comments: PrReviewComment[]): PrReviewThread {
  return { path: 'src/a.ts', line: 4, isOutdated: false, comments };
}

/** What GitHub lists as unresolved from now on. */
function feedbackIs(...threads: PrReviewThread[]): void {
  const feedback: PrReviewFeedback = { reviews: [], threads, truncated: false };
  vi.mocked(getPrReviewFeedback).mockImplementation(() => Promise.resolve(feedback));
}

const prompts = () => vi.mocked(sendPrompt).mock.calls.map((call) => call[2]);

beforeEach(() => {
  vi.useFakeTimers();
  // A PR of its own per test: who opened one is remembered.
  prUrl = `https://github.com/acme/app/pull/${prNumber++}`;
  const task: Task = {
    id: 'task-1',
    name: 'Task',
    projectId: 'project-1',
    branchName: 'task/task-1',
    worktreePath: '/repo/.worktrees/task-1',
    agentIds: ['agent-1'],
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
    gitIsolation: 'worktree',
    prUrl,
    prBabysit: { attempts: 0 },
    prFollowUp: { sentFeedback: [], rounds: 0 },
  };
  setStore('tasks', reconcile({ 'task-1': task }));
  setStore(
    'agents',
    reconcile({ 'agent-1': { id: 'agent-1', taskId: 'task-1', status: 'running' } as Agent }),
  );
  markTaskPrsDetected('task-1');
  setPrChecks('task-1', green());
  feedbackIs();
});

afterEach(() => {
  stop?.();
  stop = undefined;
  removePrChecks('task-1');
  removePrChecks(extraWatchId);
  setTaskExtraPrs('task-1', []);
  setFinishRuntime('task-1', {});
  forgetTaskPrsDetected();
  setStore('tasks', reconcile({}));
  setStore('agents', reconcile({}));
  setStore('taskGitStatus', reconcile({}));
  setStore({ taskOrder: [], desktopNotificationsEnabled: false });
  vi.clearAllMocks();
  // clearAllMocks keeps implementations a test set.
  vi.mocked(isAgentIdle).mockReturnValue(true);
  vi.mocked(loadFailedChecksPrompt).mockImplementation(() => Promise.resolve('fix CI'));
  vi.mocked(getPullRequestDetails).mockImplementation(() =>
    Promise.resolve({ authoredByViewer: true } as PullRequestDetails),
  );
  vi.useRealTimers();
});

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('Babysit and review feedback', () => {
  it('sends trusted feedback to the agent once and never quotes the rest', async () => {
    feedbackIs(
      thread(comment('c1'), comment('evil', { author: 'mallory', trusted: false })),
      thread(comment('bot', { author: 'ci-bot', trusted: false })),
    );
    stop = startPrBabysitWatcher();
    await pass(SOON_MS);
    expect(sendPrompt).toHaveBeenCalledWith('task-1', 'agent-1', expect.any(String), {
      appPrompt: true,
      stopOnQuestion: true,
    });
    expect(prompts()[0]).toContain('text of c1');
    expect(prompts()[0]).not.toMatch(/text of evil|mallory|text of bot|ci-bot/);
    expect(showNotification).toHaveBeenCalledWith(
      'Babysit sent review feedback to the agent (1/3).',
    );

    await pass(3 * NEXT_LOOK_MS);
    expect(sendPrompt).toHaveBeenCalledOnce();
    // Failing checks have a count of their own.
    expect(store.tasks['task-1']?.prBabysit).toEqual({ attempts: 0 });
  });

  it('sends nothing when only strangers and bots wrote', async () => {
    feedbackIs(thread(comment('evil', { trusted: false })));
    stop = startPrBabysitWatcher();
    await pass(NEXT_LOOK_MS);
    expect(getPrReviewFeedback).toHaveBeenCalledWith(prUrl);
    expect(sendPrompt).not.toHaveBeenCalled();
  });

  it('sends failing checks and feedback as one turn', async () => {
    feedbackIs(thread(comment('c1')));
    setPrChecks('task-1', red());
    stop = startPrBabysitWatcher();
    await pass(3 * NEXT_LOOK_MS);
    expect(sendPrompt).toHaveBeenCalledOnce();
    expect(prompts()[0]).toMatch(/^fix CI\n\n[\s\S]*text of c1/);
    expect(showNotification).toHaveBeenCalledWith(
      'Babysit sent CI failures or conflicts and review feedback to the agent (1/3).',
    );
    expect(store.tasks['task-1']?.prBabysit).toMatchObject({ attempts: 1, lastSentSha: 'a' });
    expect(store.tasks['task-1']?.prFollowUp).toMatchObject({ sentFeedback: ['c1'], rounds: 1 });
  });

  it('waits for running checks, whose failures would go along', async () => {
    stop = startPrBabysitWatcher();
    await pass(SOON_MS);
    feedbackIs(thread(comment('c1')));
    setPrChecks('task-1', green({ overall: 'pending' }));
    await pass(NEXT_LOOK_MS);
    expect(sendPrompt).not.toHaveBeenCalled();
    setPrChecks('task-1', green());
    await pass(SOON_MS);
    expect(sendPrompt).toHaveBeenCalledOnce();
  });

  it('sends feedback after half an hour beside a check that never finishes', async () => {
    stop = startPrBabysitWatcher();
    await pass(SOON_MS);
    feedbackIs(thread(comment('c1')));
    // Such as one that waits for somebody to approve a deployment.
    setPrChecks('task-1', green({ overall: 'pending' }));
    await pass(29 * 60_000);
    expect(sendPrompt).not.toHaveBeenCalled();
    await pass(60_000 + SOON_MS);
    expect(sendPrompt).toHaveBeenCalledOnce();
  });

  it('sends the failing checks alone when the feedback cannot be read', async () => {
    vi.mocked(getPrReviewFeedback).mockRejectedValue(new Error('gh offline'));
    setPrChecks('task-1', red());
    stop = startPrBabysitWatcher();
    await pass(SOON_MS);
    expect(prompts()).toEqual(['fix CI']);
    expect(store.tasks['task-1']?.prBabysit).toBeDefined();
  });

  it("starts no round on the agent's own reply, but does when a reviewer adds to it", async () => {
    feedbackIs(thread(comment('c1')));
    stop = startPrBabysitWatcher();
    await pass(SOON_MS);
    // The agent answers from the user's account, which also opened the PR.
    const reply = comment('r1', { author: 'me', byPrAuthor: true });
    feedbackIs(thread(comment('c1'), reply));
    await pass(NEXT_LOOK_MS);
    expect(sendPrompt).toHaveBeenCalledOnce();

    feedbackIs(thread(comment('c1'), reply, comment('c2')));
    await pass(NEXT_LOOK_MS);
    expect(sendPrompt).toHaveBeenCalledTimes(2);
    expect(prompts()[1]).toContain('text of c2');
  });

  it('sends a thread the user starts on their own pull request', async () => {
    feedbackIs(thread(comment('mine', { author: 'me', byPrAuthor: true })));
    stop = startPrBabysitWatcher();
    await pass(SOON_MS);
    expect(prompts()[0]).toContain('text of mine');
  });

  it('stops after three rounds in a row and leaves the rest to the user', async () => {
    stop = startPrBabysitWatcher();
    for (const id of ['c1', 'c2', 'c3', 'c4']) {
      feedbackIs(thread(comment(id)));
      await pass(NEXT_LOOK_MS);
    }
    expect(sendPrompt).toHaveBeenCalledTimes(3);
    expect(prompts()[2]).toContain('text of c3');
    expect(store.tasks['task-1']?.prBabysit).toBeUndefined();
    expect(showNotification).toHaveBeenLastCalledWith(
      'Babysit stopped on “Task”: reviewers still ask for changes after 3 rounds.',
      { tone: 'error' },
    );
  });

  it('sends failing checks after three rounds without further feedback', async () => {
    stop = startPrBabysitWatcher();
    for (const id of ['c1', 'c2', 'c3']) {
      feedbackIs(thread(comment(id)));
      await pass(NEXT_LOOK_MS);
    }
    feedbackIs(thread(comment('c4')));
    setPrChecks('task-1', red());
    await pass(SOON_MS);
    expect(prompts().slice(3)).toEqual(['fix CI']);
  });

  it('counts rounds afresh once reviewers have nothing open', async () => {
    stop = startPrBabysitWatcher();
    for (const id of ['c1', 'c2', 'c3', null, 'c4']) {
      feedbackIs(...(id ? [thread(comment(id))] : []));
      await pass(NEXT_LOOK_MS);
    }
    expect(sendPrompt).toHaveBeenCalledTimes(4);
    expect(store.tasks['task-1']?.prBabysit).toBeDefined();
  });

  it('leaves feedback to the user that was open before the app could send it', async () => {
    setStore('tasks', 'task-1', 'prFollowUp', undefined);
    feedbackIs(thread(comment('old')));
    stop = startPrBabysitWatcher();
    await pass(NEXT_LOOK_MS);
    expect(sendPrompt).not.toHaveBeenCalled();

    feedbackIs(thread(comment('old')), thread(comment('new')));
    await pass(NEXT_LOOK_MS);
    expect(prompts()).toEqual([expect.stringContaining('text of new')]);
    expect(prompts()[0]).not.toContain('text of old');
  });

  it('sends open feedback when the user turns Babysit on, but none a second time', async () => {
    setStore('tasks', 'task-1', { prBabysit: undefined, prFollowUp: undefined });
    feedbackIs(thread(comment('c1')));
    stop = startPrBabysitWatcher();
    await startPrBabysit('task-1');
    await pass(NEXT_LOOK_MS);
    expect(sendPrompt).toHaveBeenCalledOnce();

    stopPrBabysit('task-1');
    await startPrBabysit('task-1');
    await pass(NEXT_LOOK_MS);
    expect(sendPrompt).toHaveBeenCalledOnce();
  });

  it('holds feedback while the agent works and sends it once it is done', async () => {
    vi.mocked(isAgentIdle).mockReturnValue(false);
    feedbackIs(thread(comment('c1')));
    stop = startPrBabysitWatcher();
    await pass(NEXT_LOOK_MS);
    expect(sendPrompt).not.toHaveBeenCalled();
    vi.mocked(isAgentIdle).mockReturnValue(true);
    await pass(SOON_MS);
    expect(sendPrompt).toHaveBeenCalledOnce();
  });

  it('sends feedback later when the agent turns busy at the last moment', async () => {
    vi.mocked(sendPrompt).mockRejectedValueOnce(new AgentInputBusyError('busy'));
    feedbackIs(thread(comment('c1')));
    stop = startPrBabysitWatcher();
    await pass(SOON_MS);
    expect(store.tasks['task-1']?.prFollowUp).toMatchObject({ sentFeedback: [], rounds: 0 });
    await pass(NEXT_LOOK_MS);
    expect(sendPrompt).toHaveBeenCalledTimes(2);
    expect(store.tasks['task-1']?.prFollowUp).toMatchObject({ sentFeedback: ['c1'], rounds: 1 });
  });

  it('does not read a pull request the user did not open, and keeps Babysit on', async () => {
    vi.mocked(getPullRequestDetails).mockResolvedValue({
      authoredByViewer: false,
    } as PullRequestDetails);
    stop = startPrBabysitWatcher();
    await pass(NEXT_LOOK_MS);
    expect(getPrReviewFeedback).not.toHaveBeenCalled();
    expect(store.tasks['task-1']?.prBabysit).toBeDefined();
  });
});

describe('the notice that a task can be merged', () => {
  /** Babysit beside the watcher that tells the user, as the app runs them. */
  function startWatchers(windowFocused = true): void {
    setStore('taskOrder', ['task-1']);
    createRoot((dispose) => {
      startFinishRequestWatcher(() => windowFocused);
      const stopBabysit = startPrBabysitWatcher();
      stop = () => {
        stopBabysit();
        dispose();
      };
    });
  }

  const askToFinish = (userApproved = false) =>
    setStore('tasks', 'task-1', 'finishRequest', {
      closes: [],
      followUps: [],
      userApproved,
      headSha: 'a',
      requestedAt: Date.now(),
    });

  const notices = () =>
    vi.mocked(showNotification).mock.calls.filter(([text]) => text === 'Task can be merged now')
      .length;

  it('comes once per commit', async () => {
    startWatchers();
    await pass(3 * NEXT_LOOK_MS);
    expect(notices()).toBe(1);

    setPrChecks('task-1', green({ overall: 'pending', headSha: 'b' }));
    await pass(NEXT_LOOK_MS);
    expect(notices()).toBe(1);
    setPrChecks('task-1', green({ headSha: 'b' }));
    await pass(3 * NEXT_LOOK_MS);
    expect(notices()).toBe(2);
  });

  it('is not repeated when one of two pull requests merges', async () => {
    setTaskExtraPrs('task-1', [{ url: extraUrl, repo: 'lib' }]);
    setPrChecks(extraWatchId, green({ headSha: 'x' }));
    startWatchers();
    await pass(NEXT_LOOK_MS);
    expect(notices()).toBe(1);
    setPrChecks(extraWatchId, green({ headSha: 'x', merged: true }));
    await pass(2 * NEXT_LOOK_MS);
    expect(notices()).toBe(1);
  });

  it('is not repeated after a restart', async () => {
    setStore('tasks', 'task-1', 'prFollowUp', { sentFeedback: [], rounds: 0, readyHeads: 'a' });
    startWatchers();
    await pass(NEXT_LOOK_MS);
    expect(notices()).toBe(0);
  });

  it('waits until trusted reviewers have nothing open, even if the agent was sent it', async () => {
    feedbackIs(thread(comment('c1')));
    startWatchers();
    await pass(3 * NEXT_LOOK_MS);
    expect(sendPrompt).toHaveBeenCalledOnce();
    expect(notices()).toBe(0);

    // What strangers write holds nothing up.
    feedbackIs(thread(comment('evil', { trusted: false })));
    await pass(NEXT_LOOK_MS);
    expect(notices()).toBe(1);
  });

  it('is taken back when a trusted reviewer writes, and comes again once that is settled', async () => {
    startWatchers();
    await pass(NEXT_LOOK_MS);
    expect(notices()).toBe(1);

    feedbackIs(thread(comment('c1')));
    await pass(NEXT_LOOK_MS);
    // Project chat's report that waits to be sent goes by this.
    expect(store.tasks['task-1']?.prFollowUp?.readyHeads).toBeUndefined();
    expect(notices()).toBe(1);

    feedbackIs();
    await pass(3 * NEXT_LOOK_MS);
    expect(notices()).toBe(2);
  });

  it('waits for a review the repository requires', async () => {
    setPrChecks('task-1', green({ reviewDecision: 'REVIEW_REQUIRED' }));
    startWatchers();
    await pass(NEXT_LOOK_MS);
    expect(notices()).toBe(0);
    setPrChecks('task-1', green({ reviewDecision: 'APPROVED' }));
    await pass(NEXT_LOOK_MS);
    expect(notices()).toBe(1);
  });

  it('waits for commits the agent has not pushed', async () => {
    const headRefName = 'task/task-1';
    setPrChecks('task-1', green({ headRefName }));
    const git = { current_branch: headRefName, head_sha: 'b', refreshedAt: Date.now() };
    setStore('taskGitStatus', 'task-1', git as never);
    startWatchers();
    await pass(NEXT_LOOK_MS);
    expect(notices()).toBe(0);
    setPrChecks('task-1', green({ headRefName, headSha: 'b' }));
    await pass(NEXT_LOOK_MS);
    expect(notices()).toBe(1);
  });

  it('reaches a user away from the window as a desktop notification', async () => {
    setStore('desktopNotificationsEnabled', true);
    startWatchers(false);
    await pass(NEXT_LOOK_MS);
    expect(fireAndForget).toHaveBeenCalledWith(IPC.ShowNotification, {
      title: 'Ready to merge',
      body: 'Task can be merged now',
      taskIds: ['task-1'],
    });
    expect(notices()).toBe(0);
  });

  it('waits for trusted reviewers also when the task asked to finish', async () => {
    feedbackIs(thread(comment('c1')));
    setPrChecks('task-1', green({ overall: 'pending' }));
    startWatchers();
    askToFinish();
    setPrChecks('task-1', green());
    await pass(3 * NEXT_LOOK_MS);
    expect(sendPrompt).toHaveBeenCalledOnce();
    expect(notices()).toBe(0);

    feedbackIs();
    await pass(3 * NEXT_LOOK_MS);
    expect(notices()).toBe(1);
  });

  it('comes once although the reviews cannot be read, if the task asked to finish', async () => {
    vi.mocked(getPrReviewFeedback).mockRejectedValue(new Error('gh offline'));
    startWatchers();
    await pass(2 * NEXT_LOOK_MS);
    expect(notices()).toBe(0);
    askToFinish();
    await pass(2 * NEXT_LOOK_MS);
    expect(notices()).toBe(1);

    feedbackIs();
    await pass(2 * NEXT_LOOK_MS);
    expect(notices()).toBe(1);
  });

  it('leaves feedback from before the update to the user also when the first reading fails', async () => {
    setStore('tasks', 'task-1', 'prFollowUp', undefined);
    vi.mocked(getPrReviewFeedback).mockRejectedValue(new Error('gh offline'));
    startWatchers();
    askToFinish();
    await pass(SOON_MS);
    feedbackIs(thread(comment('old')));
    await pass(2 * NEXT_LOOK_MS);
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(notices()).toBe(0);
  });

  it('waits for feedback that was open when the reviews could last be read', async () => {
    feedbackIs(thread(comment('c1')));
    startWatchers();
    askToFinish();
    await pass(SOON_MS);
    vi.mocked(getPrReviewFeedback).mockRejectedValue(new Error('gh offline'));
    await pass(3 * NEXT_LOOK_MS);
    expect(notices()).toBe(0);
  });

  it('comes while the agent works only if the task asked to finish', async () => {
    // It may never be idle, such as beside a server it left running.
    vi.mocked(isAgentIdle).mockReturnValue(false);
    startWatchers();
    await pass(NEXT_LOOK_MS);
    expect(notices()).toBe(0);
    askToFinish();
    await pass(NEXT_LOOK_MS);
    expect(notices()).toBe(1);
  });

  it('comes from the Finish card when the user turns Babysit off before it said so', async () => {
    setPrChecks('task-1', green({ overall: 'pending' }));
    startWatchers();
    askToFinish();
    await pass(SOON_MS);
    setPrChecks('task-1', green());
    await pass(2 * SOON_MS);
    expect(notices()).toBe(0);
    stopPrBabysit('task-1');
    await pass(2 * SOON_MS);
    expect(notices()).toBe(1);
  });

  it.each([
    ['has no checks', () => setPrChecks('task-1', green({ overall: 'none', passing: 0 }))],
    ['may have others the app could not list', () => forgetTaskPrsDetected()],
  ])('comes from the Finish card for a pull request that %s', async (_, given) => {
    given();
    startWatchers();
    askToFinish();
    await pass(NEXT_LOOK_MS);
    expect(notices()).toBe(1);
    expect(store.tasks['task-1']?.prFollowUp?.readyHeads).toBeUndefined();
  });

  it('waits for open feedback also on a pull request that has no checks', async () => {
    setPrChecks('task-1', green({ overall: 'none', passing: 0 }));
    feedbackIs(thread(comment('c1')));
    startWatchers();
    await pass(SOON_MS);
    askToFinish();
    await pass(2 * NEXT_LOOK_MS);
    expect(notices()).toBe(0);
    feedbackIs();
    await pass(2 * NEXT_LOOK_MS);
    expect(notices()).toBe(1);
  });

  it('waits for an approval once Babysit gave up on the reviewers', async () => {
    setStore('tasks', 'task-1', 'prFollowUp', { sentFeedback: ['c1'], rounds: 3 });
    feedbackIs(thread(comment('c1')), thread(comment('c2')));
    setPrChecks('task-1', green({ overall: 'pending' }));
    startWatchers();
    askToFinish();
    setPrChecks('task-1', green());
    await pass(3 * NEXT_LOOK_MS);
    expect(store.tasks['task-1']?.prFollowUp?.gaveUpHeads).toBe('a');
    expect(notices()).toBe(0);

    setPrChecks('task-1', green({ reviewDecision: 'APPROVED' }));
    await pass(2 * SOON_MS);
    expect(notices()).toBe(1);
  });

  it('repeats what the Finish card said before Babysit was on only after new feedback', async () => {
    setStore('tasks', 'task-1', 'prBabysit', undefined);
    setPrChecks('task-1', green({ overall: 'pending' }));
    startWatchers();
    askToFinish();
    setPrChecks('task-1', green());
    expect(notices()).toBe(1);
    await startPrBabysit('task-1');
    await pass(3 * NEXT_LOOK_MS);
    expect(store.tasks['task-1']?.prFollowUp?.readyHeads).toBe('a');
    expect(notices()).toBe(1);

    feedbackIs(thread(comment('c1')));
    await pass(NEXT_LOOK_MS);
    expect(notices()).toBe(1);
    feedbackIs();
    await pass(3 * NEXT_LOOK_MS);
    expect(notices()).toBe(2);
  });

  it('is not repeated by a Finish card for the same commit', async () => {
    startWatchers();
    await pass(NEXT_LOOK_MS);
    expect(notices()).toBe(1);
    askToFinish();
    await pass(NEXT_LOOK_MS);
    expect(notices()).toBe(1);
    // From here on the card speaks for itself.
    stopPrBabysit('task-1');
    await pass(NEXT_LOOK_MS);
    expect(notices()).toBe(1);
  });

  it('stays out when the task merges by itself', async () => {
    startWatchers();
    askToFinish(true);
    await pass(NEXT_LOOK_MS);
    expect(notices()).toBe(0);
  });

  it.each([
    ['cannot send them', () => {}],
    [
      'gave up on failing checks',
      () => {
        setStore('tasks', 'task-1', 'prBabysit', { attempts: 3, lastSentSha: 'z' });
        setPrChecks('task-1', red());
      },
    ],
    [
      'found a failing pull request of somebody else',
      () => {
        vi.mocked(getPullRequestDetails).mockResolvedValue({
          authoredByViewer: false,
        } as PullRequestDetails);
        setTaskExtraPrs('task-1', [{ url: extraUrl, repo: 'lib' }]);
        setPrChecks(extraWatchId, { ...red(), headSha: 'x' });
      },
    ],
  ])('does not let an approved merge past open reviews once Babysit %s', async (why, given) => {
    if (why === 'cannot send them')
      vi.mocked(sendPrompt).mockRejectedValueOnce(new Error('The agent needs your input.'));
    feedbackIs(thread(comment('c1')));
    startWatchers();
    askToFinish(true);
    await pass(SOON_MS);
    given();
    // Longer than the look at whether the agent started on what it was sent.
    await pass(2 * SOON_MS);
    expect(store.tasks['task-1']?.prBabysit).toBeUndefined();
    setTaskExtraPrs('task-1', []);
    setPrChecks('task-1', green({ checkedAt: '2026-10-23T00:02:00Z' }));
    await pass(NEXT_LOOK_MS);
    setPrChecks('task-1', green({ checkedAt: '2026-10-23T00:04:00Z' }));
    await pass(NEXT_LOOK_MS);
    expect(mergeFinishRequest).not.toHaveBeenCalled();
  });

  it('does not let an approved merge past reviews that cannot be read after a restart', async () => {
    // A restart forgets what was open; only what was sent before it is saved.
    await loadTrustedFeedback(store.tasks['task-1'] as Task);
    setStore('tasks', 'task-1', 'prFollowUp', { sentFeedback: ['c1'], rounds: 1 });
    vi.mocked(getPrReviewFeedback).mockRejectedValue(new Error('gh offline'));
    startWatchers();
    askToFinish(true);
    await pass(SOON_MS);
    setPrChecks('task-1', green({ checkedAt: '2026-10-23T00:02:00Z' }));
    await pass(2 * NEXT_LOOK_MS);
    expect(mergeFinishRequest).not.toHaveBeenCalled();

    feedbackIs();
    await pass(2 * NEXT_LOOK_MS);
    expect(mergeFinishRequest).toHaveBeenCalled();
  });

  it('stays out while a merge is under way', async () => {
    startWatchers();
    askToFinish();
    setFinishRuntime('task-1', { merging: true });
    await pass(NEXT_LOOK_MS);
    expect(store.tasks['task-1']?.prFollowUp?.readyHeads).toBe('a');
    expect(notices()).toBe(0);
  });
});
