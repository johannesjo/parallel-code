import { reconcile } from 'solid-js/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setStore, store } from './core';
import { getPullRequestDetails } from './github';
import { showNotification } from './notification';
import { setAutoBabysit, startAutoBabysitWatcher } from './pr-auto-babysit';
import { stopPrBabysit } from './pr-babysit';
import {
  extraPrWatchId,
  removePrChecks,
  setPrChecks,
  setTaskExtraPrs,
  type PrChecksState,
} from './pr-checks-state';
import { setProjectChatSetting } from './project-chat';
import type { PullRequestDetails } from '../ipc/types';
import type { Project, Task } from './types';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(), fireAndForget: vi.fn() }));
vi.mock('./persistence', () => ({ saveState: vi.fn(() => Promise.resolve()) }));
vi.mock('./notification', () => ({ showNotification: vi.fn() }));
vi.mock('./github', () => ({
  getPullRequestDetails: vi.fn(() => Promise.resolve({ authoredByViewer: true })),
  getPrReviewFeedback: vi.fn(() => Promise.resolve({ reviews: [], threads: [], truncated: false })),
  loadFailedChecksPrompt: vi.fn(() => Promise.resolve('fix CI')),
}));

const prUrl = 'https://github.com/acme/app/pull/12';
const extraUrl = 'https://github.com/acme/lib/pull/3';
const extraWatchId = extraPrWatchId('task-1', extraUrl);
let stop: (() => void) | undefined;

const pending: PrChecksState = {
  overall: 'pending',
  headSha: 'a',
  passing: 0,
  pending: 1,
  failing: 0,
  checks: [{ name: 'test', bucket: 'pending' }],
  checkedAt: '2026-10-23T00:00:00Z',
};

function task(overrides: Partial<Task> = {}): Task {
  return {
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
    ...overrides,
  };
}

async function tick(): Promise<void> {
  await vi.advanceTimersByTimeAsync(5_000);
}

beforeEach(() => {
  vi.useFakeTimers();
  setStore('autoBabysit', true);
  setStore('tasks', reconcile({ 'task-1': task() }));
});

afterEach(() => {
  stop?.();
  stop = undefined;
  removePrChecks('task-1');
  removePrChecks(extraWatchId);
  setTaskExtraPrs('task-1', []);
  setStore('autoBabysit', false);
  setStore('tasks', reconcile({}));
  vi.clearAllMocks();
  vi.mocked(getPullRequestDetails).mockImplementation(() =>
    Promise.resolve({ authoredByViewer: true } as PullRequestDetails),
  );
  vi.useRealTimers();
});

it('turns Babysit on once an open PR of the task is reported', async () => {
  stop = startAutoBabysitWatcher();
  await tick();
  expect(store.tasks['task-1']?.prBabysit).toBeUndefined();

  setPrChecks('task-1', pending);
  await tick();
  expect(store.tasks['task-1']?.prBabysit).toEqual({ attempts: 0 });
  expect(store.tasks['task-1']?.autoBabysatPrs).toEqual([prUrl]);
});

it('does nothing while the setting is off', async () => {
  setStore('autoBabysit', false);
  setPrChecks('task-1', pending);
  stop = startAutoBabysitWatcher();
  await tick();
  expect(store.tasks['task-1']?.prBabysit).toBeUndefined();
  expect(getPullRequestDetails).not.toHaveBeenCalled();
});

it('leaves Babysit off for a PR once the user stopped it', async () => {
  setPrChecks('task-1', pending);
  stop = startAutoBabysitWatcher();
  await tick();
  stopPrBabysit('task-1');
  await tick();
  await tick();
  expect(store.tasks['task-1']?.prBabysit).toBeUndefined();
});

it('turns Babysit on again when the task opens another PR', async () => {
  setPrChecks('task-1', pending);
  stop = startAutoBabysitWatcher();
  await tick();
  stopPrBabysit('task-1');

  setTaskExtraPrs('task-1', [{ url: extraUrl }]);
  setPrChecks(extraWatchId, pending);
  await tick();
  expect(store.tasks['task-1']?.prBabysit).toEqual({ attempts: 0 });
  expect(store.tasks['task-1']?.autoBabysatPrs).toEqual([prUrl, extraUrl]);
});

it('skips PRs someone else opened without a notification, and does not ask again', async () => {
  vi.mocked(getPullRequestDetails).mockResolvedValue({
    authoredByViewer: false,
  } as PullRequestDetails);
  setPrChecks('task-1', pending);
  stop = startAutoBabysitWatcher();
  await tick();
  await tick();
  expect(store.tasks['task-1']?.prBabysit).toBeUndefined();
  expect(showNotification).not.toHaveBeenCalled();
  expect(getPullRequestDetails).toHaveBeenCalledTimes(1);
});

it('ignores merged PRs', async () => {
  setPrChecks('task-1', { ...pending, overall: 'success', pending: 0, merged: true });
  stop = startAutoBabysitWatcher();
  await tick();
  expect(store.tasks['task-1']?.prBabysit).toBeUndefined();
  expect(store.tasks['task-1']?.autoBabysatPrs).toBeUndefined();
});

it('asks again later when gh cannot say who opened the PR', async () => {
  vi.mocked(getPullRequestDetails).mockResolvedValue({} as PullRequestDetails);
  setPrChecks('task-1', pending);
  stop = startAutoBabysitWatcher();
  await tick();
  await tick();
  expect(getPullRequestDetails).toHaveBeenCalledTimes(1);
  expect(store.tasks['task-1']?.autoBabysatPrs).toBeUndefined();

  vi.mocked(getPullRequestDetails).mockResolvedValue({
    authoredByViewer: true,
  } as PullRequestDetails);
  await vi.advanceTimersByTimeAsync(2 * 60_000);
  expect(store.tasks['task-1']?.prBabysit).toEqual({ attempts: 0 });
});

it('keeps a stop for a PR that opened while Babysit was on', async () => {
  setPrChecks('task-1', pending);
  stop = startAutoBabysitWatcher();
  await tick();
  setTaskExtraPrs('task-1', [{ url: extraUrl }]);
  setPrChecks(extraWatchId, pending);
  await tick();
  stopPrBabysit('task-1');
  await tick();
  await tick();
  expect(store.tasks['task-1']?.prBabysit).toBeUndefined();
});

it('skips a task while any of its open PRs is someone else’s', async () => {
  vi.mocked(getPullRequestDetails).mockImplementation((url) =>
    Promise.resolve({ authoredByViewer: url === extraUrl } as PullRequestDetails),
  );
  setPrChecks('task-1', pending);
  stop = startAutoBabysitWatcher();
  await tick();
  setTaskExtraPrs('task-1', [{ url: extraUrl }]);
  setPrChecks(extraWatchId, pending);
  await tick();
  await tick();
  expect(store.tasks['task-1']?.prBabysit).toBeUndefined();
  expect(store.tasks['task-1']?.autoBabysatPrs).toEqual([prUrl, extraUrl]);
  expect(showNotification).not.toHaveBeenCalled();
});

it('tries again later when Babysit’s own lookup fails after the first', async () => {
  vi.mocked(getPullRequestDetails)
    .mockResolvedValueOnce({ authoredByViewer: true } as PullRequestDetails)
    .mockRejectedValueOnce(new Error('gh offline'));
  setPrChecks('task-1', pending);
  stop = startAutoBabysitWatcher();
  await tick();
  expect(store.tasks['task-1']?.prBabysit).toBeUndefined();
  expect(store.tasks['task-1']?.autoBabysatPrs).toEqual([]);

  await vi.advanceTimersByTimeAsync(2 * 60_000);
  expect(store.tasks['task-1']?.prBabysit).toEqual({ attempts: 0 });
});

it('turning the setting on leaves PRs open at that moment alone', async () => {
  setStore('autoBabysit', false);
  setPrChecks('task-1', pending);
  setAutoBabysit(true);
  stop = startAutoBabysitWatcher();
  await tick();
  expect(store.tasks['task-1']?.prBabysit).toBeUndefined();
  expect(getPullRequestDetails).not.toHaveBeenCalled();

  setTaskExtraPrs('task-1', [{ url: extraUrl }]);
  setPrChecks(extraWatchId, pending);
  await tick();
  expect(store.tasks['task-1']?.prBabysit).toEqual({ attempts: 0 });
});

it('leaves landed tasks alone', async () => {
  setStore('tasks', 'task-1', 'landingState', 'landed_pending_review');
  setPrChecks('task-1', pending);
  stop = startAutoBabysitWatcher();
  await tick();
  expect(getPullRequestDetails).not.toHaveBeenCalled();
});

it('drops a task that closed while gh was asked', async () => {
  let answer: (details: PullRequestDetails) => void = () => {};
  vi.mocked(getPullRequestDetails).mockReturnValue(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  setPrChecks('task-1', pending);
  stop = startAutoBabysitWatcher();
  setStore('tasks', reconcile({}));
  answer({ authoredByViewer: true } as PullRequestDetails);
  await tick();
  expect(store.tasks['task-1']).toBeUndefined();
});

describe('tasks Project chat created', () => {
  const NOW = '2026-10-23T12:00:00Z';
  const BEFORE = '2026-10-23T11:59:00Z';
  const AFTER = '2026-10-23T12:01:00Z';
  const chatTask = (over: Partial<Task> = {}) =>
    task({ createdByTaskId: 'kanban-agent-project-1', ...over });

  function openedAt(createdAt: string | null): void {
    vi.mocked(getPullRequestDetails).mockImplementation(() =>
      Promise.resolve({ authoredByViewer: true, createdAt } as PullRequestDetails),
    );
  }

  beforeEach(() => {
    vi.setSystemTime(new Date(NOW));
    setStore('autoBabysit', false);
    setStore('projects', [{ id: 'project-1', name: 'App', path: '/repo' } as Project]);
    setStore('tasks', reconcile({ 'task-1': chatTask() }));
    openedAt(AFTER);
  });

  afterEach(() => setStore('projects', []));

  it('babysits a pull request they open while the setting is off, until the user stops it', async () => {
    stop = startAutoBabysitWatcher();
    setPrChecks('task-1', { ...pending });
    await tick();
    expect(store.tasks['task-1']?.prBabysit).toEqual({ attempts: 0 });

    stopPrBabysit('task-1');
    await tick();
    await tick();
    expect(store.tasks['task-1']?.prBabysit).toBeUndefined();
  });

  it('does the same for no other task', async () => {
    for (const other of [
      task(),
      task({ createdByTaskId: 'task-9' }),
      task({ createdByTaskId: 'kanban-agent-project-2' }),
      // The user started it and handed it over later.
      task({ handedToTaskId: 'kanban-agent-project-1' }),
    ]) {
      setStore('tasks', reconcile({ 'task-1': other }));
      setPrChecks('task-1', { ...pending });
      stop = startAutoBabysitWatcher();
      await tick();
      stop();
      expect(store.tasks['task-1']?.prBabysit).toBeUndefined();
    }
    expect(getPullRequestDetails).not.toHaveBeenCalled();
  });

  it.each([
    ['is left alone when Project chat created the task', chatTask, undefined],
    // As before Project chat's tasks had a choice of their own.
    ['follows the setting in any other task', task, { attempts: 0 }],
  ])('a pull request the task only links to %s', async (_, create, prBabysit) => {
    setStore('autoBabysit', true);
    const linked = create({ prUrl: undefined, githubUrl: prUrl });
    setStore('tasks', reconcile({ 'task-1': linked }));
    setPrChecks('task-1', { ...pending, headRefName: 'other-branch' });
    stop = startAutoBabysitWatcher();
    await tick();
    expect(store.tasks['task-1']?.prBabysit).toEqual(prBabysit);
  });

  it('leaves them to the user where the project turned it off, whatever the setting says', async () => {
    setProjectChatSetting('project-1', 'babysitTasks', false);
    setStore('autoBabysit', true);
    setPrChecks('task-1', { ...pending });
    stop = startAutoBabysitWatcher();
    await tick();
    expect(store.tasks['task-1']?.prBabysit).toBeUndefined();
    expect(getPullRequestDetails).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'counts pull requests as tried that were open when the app first did this, with the setting at %s',
    async (setting) => {
      setStore('autoBabysit', setting);
      openedAt(BEFORE);
      setPrChecks('task-1', { ...pending });
      stop = startAutoBabysitWatcher();
      await tick();
      expect(store.tasks['task-1']?.prBabysit).toBeUndefined();
      expect(store.tasks['task-1']?.autoBabysatPrs).toEqual([prUrl]);
      expect(showNotification).not.toHaveBeenCalled();

      openedAt(AFTER);
      setTaskExtraPrs('task-1', [{ url: extraUrl }]);
      setPrChecks(extraWatchId, { ...pending });
      await tick();
      expect(store.tasks['task-1']?.prBabysit).toEqual({ attempts: 0 });
    },
  );

  it('babysits a pull request opened while the app was closed', async () => {
    setStore('projects', 0, 'babysitSince', Date.parse('2026-10-20T00:00:00Z'));
    openedAt(BEFORE);
    setPrChecks('task-1', { ...pending });
    stop = startAutoBabysitWatcher();
    await tick();
    expect(store.tasks['task-1']?.prBabysit).toEqual({ attempts: 0 });
  });

  it('asks again later when GitHub does not say when the pull request was opened', async () => {
    openedAt(null);
    setPrChecks('task-1', { ...pending });
    stop = startAutoBabysitWatcher();
    await tick();
    await tick();
    expect(getPullRequestDetails).toHaveBeenCalledTimes(1);
    expect(store.tasks['task-1']?.prBabysit).toBeUndefined();
    expect(store.tasks['task-1']?.autoBabysatPrs).toBeUndefined();

    openedAt(AFTER);
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(store.tasks['task-1']?.prBabysit).toEqual({ attempts: 0 });
  });

  it('turned on again, leaves pull requests alone that were opened meanwhile', async () => {
    setProjectChatSetting('project-1', 'babysitTasks', false);
    setStore('projects', 0, 'babysitSince', Date.parse('2026-10-20T00:00:00Z'));
    openedAt(BEFORE);
    setPrChecks('task-1', { ...pending });
    stop = startAutoBabysitWatcher();
    await tick();
    setProjectChatSetting('project-1', 'babysitTasks', true);
    await tick();
    expect(store.tasks['task-1']?.prBabysit).toBeUndefined();
    expect(store.tasks['task-1']?.autoBabysatPrs).toEqual([prUrl]);
  });
});
