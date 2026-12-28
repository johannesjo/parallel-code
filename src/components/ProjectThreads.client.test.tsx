import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { render } from 'solid-js/web';
import { produce, reconcile } from 'solid-js/store';
import { IPC } from '../../electron/ipc/channels';
import { kanbanAgentTaskId } from '../documents/task-id';
import type { PrReviewThread } from '../ipc/types';
import { applyAgentHookEvent, clearAgentHookStatus } from '../store/agentHookStatus';
import { setStore, store } from '../store/core';
import { libraryView, openLibrary, setChatIsTab, setLibraryView } from '../store/library-page';
import {
  checksFromUpdate,
  extraPrWatchId,
  removePrChecks,
  setPrChecks,
  setTaskExtraPrs,
} from '../store/pr-checks-state';
import { loadTrustedFeedback } from '../store/pr-follow-up';
import { closeProjectThread } from '../store/project-thread';
import type { Agent, Task } from '../store/types';
import { LibraryPage } from './LibraryPage';
import { threadLine } from '../store/thread-line';
import { ProjectThreadBack, boardSidePanelBasis } from './BoardSidePanel';
import { deletePanelUserSize, setPanelUserSize } from '../store/ui';
import { threadReplacesPage } from '../store/project-thread-view';

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock('../lib/ipc', () => ({ invoke: mockInvoke, Channel: vi.fn(), fireAndForget: vi.fn() }));

const chat = kanbanAgentTaskId('web');

function task(id: string, name: string, extra: Partial<Task> = {}): Task {
  return {
    id,
    name,
    projectId: 'web',
    branchName: id,
    worktreePath: `/repo/${id}`,
    agentIds: [],
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
    gitIsolation: 'worktree',
    createdByTaskId: chat,
    ...extra,
  };
}

function runningAgent(taskId: string): Agent {
  return {
    id: `${taskId}-agent`,
    taskId,
    status: 'running',
    resumed: false,
    exitCode: null,
    signal: null,
    generation: 1,
    lastOutput: [],
    def: {
      id: 'claude',
      name: 'Claude',
      command: 'claude',
      args: [],
      resume_args: [],
      skip_permissions_args: [],
      description: '',
    },
  };
}

let host: HTMLDivElement;
let dispose: () => void;

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

const groups = () =>
  [...host.querySelectorAll<HTMLElement>('.threads-group')].map((group) => ({
    title: group.querySelector('h3')?.textContent,
    names: [...group.querySelectorAll('.thread-name')].map((n) => n.textContent),
  }));

beforeEach(() => {
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(async (channel) =>
    channel === IPC.MemoryRead ? { entries: [], staleness: {} } : undefined,
  );
  setStore(
    'tasks',
    reconcile({
      review: task('review', 'Fix login redirect', {
        needsReview: true,
        prUrl: 'https://github.com/o/r/pull/599',
      }),
      idle: task('idle', 'Update docs'),
      handed: task('handed', 'Handed over', { createdByTaskId: undefined, handedToTaskId: chat }),
      mine: task('mine', 'Started by hand', { createdByTaskId: undefined }),
      parked: task('parked', 'Archived', { collapsed: true }),
      // Project chat is in use, so the page shows it.
      [chat]: task(chat, 'Planning', { createdByTaskId: undefined }),
    }),
  );
  setStore('agents', reconcile({}));
  setStore('taskOrder', ['idle', 'review', 'handed', 'mine']);
  setStore('collapsedTaskOrder', ['parked']);
  setStore('activeTaskId', null);
  setStore(
    produce((s) => {
      s.projects = [{ id: 'web', name: 'Website', path: '/repo', color: '#0af' }];
    }),
  );
  openLibrary('web', 'threads');
  host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <LibraryPage />, host);
});

afterEach(() => {
  dispose();
  host.remove();
  setStore('libraryProjectId', null);
  setStore('missingProjectIds', reconcile({}));
});

it('opens on Open tasks and calls the overview Context', async () => {
  await settle();
  const tabs = [...host.querySelectorAll('[role="tab"]')].map((t) => t.textContent);
  expect(tabs.slice(0, 2)).toEqual(['Open tasks', 'Context']);
  expect(host.querySelector('#library-tab-threads')?.getAttribute('aria-selected')).toBe('true');
});

it("lists the project's open tasks, whoever started them, waiting first, without archived ones", async () => {
  await settle();
  expect(groups()).toEqual([
    { title: 'Ready for review · 1', names: ['Fix login redirect'] },
    { title: 'Idle · 3', names: ['Update docs', 'Handed over', 'Started by hand'] },
  ]);
  const review = host.querySelector('.thread-row');
  expect(review?.querySelector('.thread-line')?.textContent).toMatch(/^Ready for review/);
  expect(review?.querySelector('.thread-pr')?.textContent).toBe('#599');
});

it('opens a thread beside Project chat without leaving the page', async () => {
  await settle();
  const row = [...host.querySelectorAll<HTMLButtonElement>('.thread-row')].find(
    (b) => b.querySelector('.thread-name')?.textContent === 'Update docs',
  );
  row?.click();
  expect(store.libraryProjectId).toBe('web');
  expect(store.projects[0]?.projectChatThreadTaskId).toBe('idle');
  // The task takes the page's place beside the chat.
  expect(threadReplacesPage()).toBe(true);
  expect(host.querySelector('.project-page-split')?.classList.contains('thread-open')).toBe(true);
});

it('opens a task in the workspace while the page shows without Project chat', async () => {
  setStore('projects', 0, 'projectChat', { closedOnPage: true });
  await settle();
  const row = rowOf('Update docs');
  expect(row?.title).toBe('Open Update docs');
  row?.click();
  expect(store.libraryProjectId).toBeNull();
  expect(store.activeTaskId).toBe('idle');
});

it('says so when the project has no open tasks', () => {
  setStore('taskOrder', []);
  expect(host.querySelector('.threads-empty')?.textContent).toBe('No open tasks.');
});

it('goes back to Open tasks from a task open in its place', async () => {
  await settle();
  setStore('projects', 0, 'projectChatThreadTaskId', 'idle');
  // Opened from a link in the chat while another tab showed.
  setLibraryView('tasks');
  const back = document.createElement('div');
  document.body.append(back);
  const disposeBack = render(() => <ProjectThreadBack />, back);
  back.querySelector('button')?.click();
  expect(store.projects[0]?.projectChatThreadTaskId).toBeUndefined();
  expect(host.querySelector('.project-page-split')?.classList.contains('thread-open')).toBe(false);
  expect(libraryView()).toBe('threads');
  disposeBack();
  back.remove();
});

it('counts the tasks that wait for the user where Open tasks is one tab of a narrow page', async () => {
  await settle();
  const tab = () => host.querySelector('#library-tab-threads')?.textContent;
  setStore('tasks', 'idle', 'landingState', 'landing_failed');
  expect(tab()).toBe('Open tasks');
  setChatIsTab(true);
  onTestFinished(() => void setChatIsTab(false));
  expect(tab()).toBe('Open tasks · 1 needs you');
  // Finished work waits, but nothing stands still for it.
  setStore('tasks', 'idle', 'landingState', undefined);
  expect(tab()).toBe('Open tasks');
});

it('leads from an open thread to the next one with a question, and round to the first', async () => {
  const asks = (taskId: string) =>
    applyAgentHookEvent({
      agentId: `${taskId}-agent`,
      taskId,
      state: 'waiting',
      event: 'PermissionRequest',
      prompt: 'permission',
      detail: 'Bash: npm test',
      at: Date.now(),
    });
  for (const id of ['idle', 'review', 'handed']) {
    setStore('agents', `${id}-agent`, runningAgent(id));
    setStore('tasks', id, 'agentIds', [`${id}-agent`]);
  }
  setStore('projects', 0, 'projectChatThreadTaskId', 'review');
  const back = document.createElement('div');
  document.body.append(back);
  const disposeBack = render(() => <ProjectThreadBack />, back);
  const next = () => back.querySelector<HTMLButtonElement>('.project-thread-next');
  try {
    expect(next()).toBeNull();
    // The open thread's own question is the one on screen, so it is not counted.
    for (const id of ['idle', 'review', 'handed']) asks(id);
    expect(next()?.textContent).toBe('Next question · 2 left');
    next()?.click();
    expect(store.projects[0]?.projectChatThreadTaskId).toBe('handed');
    next()?.click();
    expect(store.projects[0]?.projectChatThreadTaskId).toBe('idle');
  } finally {
    disposeBack();
    back.remove();
    for (const id of ['idle', 'review', 'handed']) clearAgentHookStatus(`${id}-agent`);
  }
});

const rowOf = (name: string) =>
  [...host.querySelectorAll<HTMLButtonElement>('.thread-row')].find(
    (b) => b.querySelector('.thread-name')?.textContent === name,
  );

it("keeps the other rows, and the focus on one, when a thread's state changes", async () => {
  await settle();
  const docs = rowOf('Update docs');
  docs?.focus();
  setStore('tasks', 'review', 'needsReview', false);
  await settle();
  expect(groups().map((g) => g.title)).toEqual(['Idle · 4']);
  expect(rowOf('Update docs')).toBe(docs);
  expect(document.activeElement).toBe(docs);
});

it("returns focus to the thread's row when the thread closes", async () => {
  await settle();
  rowOf('Update docs')?.click();
  await settle();
  (document.activeElement as HTMLElement | null)?.blur();
  closeProjectThread();
  await settle();
  expect(document.activeElement).toBe(rowOf('Update docs'));
});

it("sizes a task in the page's place apart from Plan's side panel", async () => {
  await settle();
  setPanelUserSize('board:side-panel', 500);
  expect(boardSidePanelBasis()).toBe('500px');
  rowOf('Update docs')?.click();
  await settle();
  // Plan's width does not carry over; the CSS default (half the room) applies.
  expect(boardSidePanelBasis()).toBeUndefined();
  setPanelUserSize('project-page:thread', 700);
  expect(boardSidePanelBasis()).toBe('700px');
  deletePanelUserSize(['board:side-panel', 'project-page:thread']);
});

it('leads to History for closed tasks', async () => {
  await settle();
  host.querySelector<HTMLButtonElement>('.threads-history')?.click();
  expect(libraryView()).toBe('tasks');
});

it('shows the Overview, not Open tasks, for a project whose folder is missing', async () => {
  setStore('missingProjectIds', { web: true });
  await settle();
  const tabs = [...host.querySelectorAll('[role="tab"]')].map((t) => t.textContent);
  expect(tabs[0]).toBe('Overview');
  expect(host.querySelector('.threads-body')).toBeNull();
});

it("says what a working thread is doing from its plan's step in progress", () => {
  setStore('tasks', 'idle', 'agentPlan', {
    steps: [
      { step: 'Read the march renderer', status: 'completed' },
      { step: 'Find what draws the straight line', status: 'in_progress' },
    ],
    updatedAt: 1,
  });
  const idle = store.tasks.idle;
  expect(idle && threadLine(idle, 'active')).toBe('Find what draws the straight line');
  expect(idle && threadLine(idle, 'needs_input')).toMatch(/^Needs input/);
});

describe('a thread with an open pull request', () => {
  type Report = Parameters<typeof checksFromUpdate>[0];

  /** Has GitHub call a pull request ready to merge, but for `report`. */
  function prIs(watchId: string, report: Report): void {
    setPrChecks(
      watchId,
      checksFromUpdate({
        overall: 'success',
        passing: 2,
        headSha: 'a',
        headRefName: 'idle',
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
        ...report,
      }),
    );
  }

  /** Gives “Update docs” a pull request. */
  function docsPr(report: Report = {}, extra: Partial<Task> = {}): void {
    setStore('tasks', 'idle', { prUrl: 'https://github.com/o/r/pull/600', ...extra });
    prIs('idle', report);
  }
  const red = { overall: 'failure', passing: 1, failing: 1 } as const;
  const docs = async () => {
    await settle();
    const group = groups().find((g) => g.names.includes('Update docs'));
    return {
      group: group?.title?.split(' · ')[0],
      line: rowOf('Update docs')?.querySelector('.thread-line')?.textContent?.trim(),
    };
  };

  /** Gives “Update docs” an agent, in the middle of a turn or ready for a prompt. */
  function agentIs(status: 'working' | 'ready'): void {
    setStore('agents', 'docs-agent', {
      id: 'docs-agent',
      taskId: 'idle',
      status: 'running',
      def: { id: 'codex' },
      chatState: { status, items: [], requests: [] },
    } as unknown as Agent);
    setStore('tasks', 'idle', { agentIds: ['docs-agent'], mainAgentView: 'chat' });
  }

  /** The commits of “Update docs” are pushed, with or without changes left behind. */
  function worktreeIs(state: 'clean' | 'dirty'): void {
    setStore('taskGitStatus', 'idle', {
      head_sha: 'a',
      refreshedAt: Date.now(),
      has_committed_changes: true,
      has_uncommitted_changes: state === 'dirty',
      current_branch: 'idle',
      base_branch: 'main',
    });
  }

  const openThread: PrReviewThread = {
    path: 'docs.md',
    line: 1,
    isOutdated: false,
    comments: [{ id: 'c1', author: 'ann', body: 'Typo', trusted: true, byPrAuthor: false }],
  };

  /** Has Babysit read which threads on the pull request of “Update docs” are unresolved. */
  async function babysitReads(threads: PrReviewThread[]): Promise<void> {
    mockInvoke.mockImplementation((channel) =>
      Promise.resolve(
        channel === IPC.GetPrReviewFeedback
          ? { reviews: [], threads, truncated: false }
          : undefined,
      ),
    );
    const docsTask = store.tasks.idle;
    if (docsTask) await loadTrustedFeedback(docsTask);
  }

  afterEach(() => {
    removePrChecks('idle');
    setTaskExtraPrs('idle', []);
    setStore('taskGitStatus', reconcile({}));
  });

  it('is under Working while its checks run', async () => {
    docsPr({ overall: 'pending', pending: 2 });
    expect(await docs()).toEqual({ group: 'Working', line: 'Checks running' });
  });

  it('is under Working while it waits for a review', async () => {
    docsPr({ reviewDecision: 'REVIEW_REQUIRED', mergeStateStatus: 'BLOCKED' });
    expect(await docs()).toEqual({ group: 'Working', line: 'Waiting for a review' });
  });

  it('is under Working while Babysit has its failing checks fixed', async () => {
    agentIs('ready');
    docsPr(red, { prBabysit: { attempts: 1, lastSentSha: 'a' } });
    expect(await docs()).toEqual({
      group: 'Working',
      line: 'Babysit · Waiting for a new push',
    });
  });

  it('is under Needs you while the user has paused the task, although Babysit is on', async () => {
    agentIs('ready');
    docsPr(red, { prBabysit: { attempts: 0 }, delegationPaused: true });
    expect((await docs()).group).toBe('Needs you');
  });

  it('stays under Working while the user types a prompt, and says that Babysit waits for it', async () => {
    agentIs('ready');
    docsPr(red, { prBabysit: { attempts: 0 } });
    expect(await docs()).toEqual({
      group: 'Working',
      line: 'Babysit · Sending CI failures and conflicts to the agent',
    });
    setStore('tasks', 'idle', 'promptDraft', 'Also rename the page');
    expect(await docs()).toEqual({
      group: 'Working',
      line: 'Babysit · Checks failed; waiting: Your draft in the task prompt is unsent',
    });
  });

  it('says how it lands while its agent works with Babysit on', async () => {
    agentIs('working');
    docsPr(red, { prBabysit: { attempts: 0 } });
    expect((await docs()).group).toBe('Working');

    setStore('tasks', 'idle', 'prBabysit', undefined);
    expect((await docs()).group).toBe('Working');
  });

  it('still is under Working once its agent has said it is done', async () => {
    docsPr({ overall: 'pending', pending: 2 }, { signalDoneReceived: true });
    expect((await docs()).group).toBe('Working');
  });

  it('is under Needs you when nothing fixes its failing checks', async () => {
    docsPr(red);
    expect((await docs()).group).toBe('Needs you');

    // Babysit found no fix was pushed.
    docsPr(red, { prBabysit: { attempts: 1, lastSentSha: 'a', stalled: true } });
    expect((await docs()).group).toBe('Needs you');
  });

  it('is under Needs you when Babysit gave up on the review, until an approval or a new commit', async () => {
    docsPr({}, { prFollowUp: { sentFeedback: ['t1'], rounds: 3, gaveUpHeads: 'a' } });
    expect(await docs()).toEqual({
      group: 'Needs you',
      line: 'Babysit stopped: reviewers still ask for changes',
    });

    docsPr({ reviewDecision: 'APPROVED' });
    expect((await docs()).group).toBe('Ready for review');

    docsPr({ headSha: 'b', overall: 'pending', pending: 2 });
    expect((await docs()).group).toBe('Working');
  });

  it('is Ready for review once it can be merged, whatever is left in the worktree', async () => {
    worktreeIs('dirty');
    docsPr();
    expect((await docs()).group).toBe('Ready for review');
  });

  it.each([
    ['can be merged', {}, { group: 'Ready for review', line: 'Ready to merge' }],
    [
      'waits for a review',
      { reviewDecision: 'REVIEW_REQUIRED', mergeStateStatus: 'BLOCKED' },
      { group: 'Working', line: 'Waiting for a review' },
    ],
  ] as const)(
    'says that review comments are open, rather than that it %s',
    async (_, report, resolved) => {
      worktreeIs('clean');
      docsPr(report, { prBabysit: { attempts: 0 } });
      await babysitReads([openThread]);
      expect(await docs()).toEqual({ group: 'Ready for review', line: 'Review comments open' });

      // Somebody resolved the thread on GitHub.
      await babysitReads([]);
      expect(await docs()).toEqual(resolved);
    },
  );

  it('forgets open review comments once Babysit, which reads them, is off', async () => {
    worktreeIs('clean');
    docsPr({}, { prBabysit: { attempts: 0 } });
    await babysitReads([openThread]);
    setStore('tasks', 'idle', 'prBabysit', undefined);
    expect(await docs()).toEqual({ group: 'Ready for review', line: 'Ready to merge' });
  });

  it('is not Landing while it waits for the user', async () => {
    docsPr({ overall: 'pending', pending: 2 }, { needsReview: true });
    expect((await docs()).group).toBe('Ready for review');

    // Only they can end the draft, and nobody reviews it before.
    docsPr(
      { isDraft: true, mergeStateStatus: 'DRAFT', reviewDecision: 'REVIEW_REQUIRED' },
      { needsReview: false },
    );
    expect((await docs()).group).toBe('Idle');

    docsPr({ reviewDecision: 'CHANGES_REQUESTED', mergeStateStatus: 'BLOCKED' });
    expect((await docs()).group).toBe('Idle');
  });

  it('is under Working with two pull requests only if neither waits for the user', async () => {
    const url = 'https://github.com/o/lib/pull/3';
    const watchId = extraPrWatchId('idle', url);
    setTaskExtraPrs('idle', [{ url, repo: 'lib' }]);
    docsPr({ overall: 'pending', pending: 2 });
    prIs(watchId, {});
    expect(await docs()).toEqual({ group: 'Working', line: 'Checks running' });

    prIs(watchId, { reviewDecision: 'CHANGES_REQUESTED', mergeStateStatus: 'BLOCKED' });
    expect((await docs()).group).toBe('Idle');
  });

  it('is not Landing for a pull request it only links to', async () => {
    docsPr(
      { overall: 'pending', pending: 2, headRefName: 'someone-elses-branch' },
      { prUrl: undefined, githubUrl: 'https://github.com/o/r/pull/600' },
    );
    expect((await docs()).group).toBe('Idle');
  });
});
