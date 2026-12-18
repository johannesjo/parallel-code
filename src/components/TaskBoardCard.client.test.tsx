import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reconcile } from 'solid-js/store';
import { render } from 'solid-js/web';
import { TaskBoardCard } from './TaskBoardCard';
import { store, setStore } from '../store/core';
import { bringTaskToFront, isTaskBackgrounded } from '../store/background-tasks';
import { invoke } from '../lib/ipc';
import {
  extraPrWatchId,
  getTaskExtraPrs,
  markPrimaryPrClosed,
  removePrChecks,
  setPrChecks,
  setTaskExtraPrs,
  type PrChecksState,
} from '../store/pr-checks-state';
import { IPC } from '../../electron/ipc/channels';
import type { Task } from '../store/types';
import { confirm } from '../lib/dialog';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(), fireAndForget: vi.fn() }));
vi.mock('../lib/dialog', () => ({ confirm: vi.fn(async () => true) }));

const task: Task = {
  id: 'one',
  name: 'one',
  projectId: 'project',
  branchName: 'one',
  worktreePath: '/tmp/one',
  agentIds: [],
  shellAgentIds: [],
  notes: '',
  lastPrompt: '',
  gitIsolation: 'worktree',
  baseBranch: 'main',
};

let container: HTMLDivElement;
let dispose: () => void;

beforeEach(() => {
  vi.mocked(invoke).mockResolvedValue(undefined);
  bringTaskToFront('one');
  setStore('collapsedTaskOrder', []);
  setStore('tasks', reconcile({ one: { ...task } }));
  setStore('taskOrder', ['one']);
  container = document.createElement('div');
  document.body.append(container);
  dispose = render(() => <TaskBoardCard task={store.tasks.one} lane="working" />, container);
});

afterEach(() => {
  dispose();
  container.remove();
  for (const pr of getTaskExtraPrs('one')) removePrChecks(extraPrWatchId('one', pr.url));
  setTaskExtraPrs('one', []);
  removePrChecks('one');
  markPrimaryPrClosed('one', undefined);
});

const failingChecks: PrChecksState = {
  overall: 'failure',
  passing: 0,
  pending: 0,
  failing: 1,
  checks: [],
  checkedAt: '2026-10-10T00:00:00Z',
};

const rightClick = () =>
  container
    .querySelector('.task-board-card')
    ?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 40, clientY: 40 }));

const labels = () =>
  [...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent?.trim());

const menuItem = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
    (item) => item.textContent?.trim() === label,
  );

it('opens a context menu on right-click that snoozes the task', () => {
  rightClick();
  expect(document.querySelector('[role="menu"]')?.getAttribute('aria-label')).toBe('Task one');
  expect(labels()).toEqual([
    'Open',
    'Open on the left',
    'Snooze until new activity',
    'Snooze · keep running',
    'Snooze · stop agents',
    'Minimize (stop agents)',
    'Finish and close',
    'Create draft pull request',
    'Write pull request…',
    'Close',
  ]);
  menuItem('Snooze until new activity')?.click();
  expect(isTaskBackgrounded('one')).toBe(true);
  expect(document.querySelector('[role="menu"]')).toBeNull();

  rightClick();
  menuItem('Restore to front')?.click();
  expect(isTaskBackgrounded('one')).toBe(false);
});

it('offers only restore for a minimized task', () => {
  setStore('tasks', 'one', { collapsed: true });
  setStore('collapsedTaskOrder', ['one']);
  rightClick();
  expect(labels()).toEqual([
    'Open',
    'Open on the left',
    'Restore (start agents)',
    'Finish and close',
    'Create draft pull request',
    'Write pull request…',
    'Close',
  ]);
  menuItem('Restore (start agents)')?.click();
  expect(store.tasks.one.collapsed).toBe(false);
});

describe('handing the task to Project chat', () => {
  beforeEach(() => {
    vi.mocked(confirm).mockClear();
    vi.mocked(invoke).mockClear();
    setStore('projects', [{ id: 'project', name: 'Repo', path: '/repo', color: '#888' }]);
  });
  afterEach(() => setStore('projects', []));

  it('hands it over from its menu, then offers to take it back', async () => {
    rightClick();
    menuItem('Hand to Project chat')?.click();
    await vi.waitFor(() => expect(store.tasks.one?.handedToTaskId).toBe('kanban-agent-project'));
    expect(invoke).toHaveBeenCalledWith(IPC.DelegationRequest, {
      action: 'handOver',
      taskId: 'one',
      to: 'kanban-agent-project',
    });
    expect(confirm).not.toHaveBeenCalled();

    rightClick();
    expect(labels()).not.toContain('Hand to Project chat');
    menuItem('Take back from Project chat')?.click();
    await vi.waitFor(() => expect(store.tasks.one?.handedToTaskId).toBeUndefined());
    expect(invoke).toHaveBeenCalledWith(IPC.DelegationRequest, {
      action: 'handOver',
      taskId: 'one',
      to: null,
    });
  });

  it('asks first for a task that skips permission prompts', async () => {
    setStore('tasks', 'one', 'skipPermissions', true);
    vi.mocked(confirm).mockResolvedValueOnce(false);
    rightClick();
    menuItem('Hand to Project chat')?.click();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    expect(store.tasks.one?.handedToTaskId).toBeUndefined();
    expect(invoke).not.toHaveBeenCalledWith(
      IPC.DelegationRequest,
      expect.objectContaining({ action: 'handOver' }),
    );
  });

  it('offers nothing for a task Project chat started, or a sub-task', () => {
    setStore('tasks', 'one', 'createdByTaskId', 'kanban-agent-project');
    rightClick();
    expect(labels().filter((label) => label?.includes('Project chat'))).toEqual([]);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    setStore('tasks', 'one', { createdByTaskId: undefined, coordinatedBy: 'parent' });
    rightClick();
    expect(labels().filter((label) => label?.includes('Project chat'))).toEqual([]);
  });
});

it('offers no set-aside actions while the task closes', () => {
  setStore('tasks', 'one', { closingStatus: 'closing' });
  rightClick();
  expect(labels()).toEqual(['Open', 'Open on the left']);
});

it('asks Finish to close the task after merging from its menu', () => {
  rightClick();
  menuItem('Finish and close')?.click();
  expect(store.pendingAction).toEqual({ type: 'finish', taskId: 'one', closeAfter: true });
  setStore('pendingAction', null);
});

it('offers a plain Finish where the Finish dialog cannot delete the worktree', () => {
  setStore('tasks', 'one', { externalWorktree: true });
  rightClick();
  expect(labels()).not.toContain('Finish and close');
  menuItem('Finish')?.click();
  expect(store.pendingAction).toEqual({ type: 'finish', taskId: 'one', closeAfter: false });
  setStore('pendingAction', null);
});

it('opens the pull request in the browser from its menu', () => {
  setStore('tasks', 'one', { prUrl: 'https://github.com/o/r/pull/7' });
  rightClick();
  expect(labels().slice(0, 3)).toEqual(['Open', 'Open on the left', 'Open PR in browser']);
  menuItem('Open PR in browser')?.click();
  expect(invoke).toHaveBeenCalledWith(IPC.ShellOpenExternal, {
    url: 'https://github.com/o/r/pull/7',
  });
  expect(labels()).not.toContain('Create draft pull request');
  expect(labels()).not.toContain('Write pull request…');
});

it('shows the PR row of a task whose only PR is in a nested repository', () => {
  const url = 'https://github.com/o/lib/pull/3';
  setTaskExtraPrs('one', [{ url, repo: 'lib' }]);
  setPrChecks(extraPrWatchId('one', url), failingChecks);
  expect(container.querySelector('.task-board-status')?.textContent).toBe('CI failed');
  expect(container.querySelector('.task-pr-babysit')).not.toBeNull();
});

it('links, tints and opens the PR its row describes', () => {
  const url = 'https://github.com/o/lib/pull/3';
  setStore('tasks', 'one', { prUrl: 'https://github.com/o/r/pull/7' });
  setPrChecks('one', { ...failingChecks, overall: 'success', failing: 0 });
  setTaskExtraPrs('one', [{ url, repo: 'lib' }]);
  setPrChecks(extraPrWatchId('one', url), failingChecks);
  const card = container.querySelector('.task-board-card');
  expect(card?.classList).toContain('failed');
  expect(
    container.querySelector('.task-board-link[title*="pull request"]')?.getAttribute('title'),
  ).toContain('3');
  rightClick();
  menuItem('Open PR in browser')?.click();
  expect(invoke).toHaveBeenCalledWith(IPC.ShellOpenExternal, { url });
});

it('still links and opens its own PR once that closed unmerged', () => {
  const url = 'https://github.com/o/r/pull/7';
  setStore('tasks', 'one', { prUrl: url });
  markPrimaryPrClosed('one', url);
  expect(container.querySelector('.task-board-link')?.getAttribute('title')).toBe(
    'Open pull request #7',
  );
  rightClick();
  menuItem('Open PR in browser')?.click();
  expect(invoke).toHaveBeenCalledWith(IPC.ShellOpenExternal, { url });
});

it('asks the task panel for a one-click PR, or for the form, from its menu', () => {
  rightClick();
  menuItem('Create draft pull request')?.click();
  expect(store.pendingAction).toEqual({ type: 'create-pr', taskId: 'one' });
  rightClick();
  menuItem('Write pull request…')?.click();
  expect(store.pendingAction).toEqual({ type: 'write-pr', taskId: 'one' });
  setStore('pendingAction', null);
});

it('offers no Finish for a task without its own worktree', () => {
  setStore('tasks', 'one', { gitIsolation: 'direct' });
  rightClick();
  expect(labels()).not.toContain('Finish');
  expect(labels()).toContain('Close');
});

it('asks to confirm closing the task from its menu', () => {
  setStore('tasks', 'one', { gitIsolation: 'direct' });
  rightClick();
  menuItem('Close')?.click();
  expect(document.querySelector('[role="menu"]')).toBeNull();
  const dialog = document.querySelector('[role="dialog"], [role="alertdialog"]');
  expect(dialog?.textContent).toContain('Close');
});

it("opens the task on the board's other side from its menu", () => {
  setStore('boardView', true);
  setStore('boardSidePanelLeft', false);
  setStore('boardPeek', false);
  rightClick();
  menuItem('Open on the left')?.click();
  expect(store.boardSidePanelLeft).toBe(true);
  expect(store.boardPeek).toBe(true);
  rightClick();
  expect(labels()).toContain('Open on the right');
  setStore({ boardView: false, boardPeek: false, boardSidePanelLeft: false });
});

it('marks a subtask', () => {
  const card = () => container.querySelector('.task-board-card');
  expect(card()?.classList.contains('subtask')).toBe(false);
  setStore('tasks', 'parent', { ...task, id: 'parent', name: 'Coordinator' });
  setStore('tasks', 'one', 'coordinatedBy', 'parent');
  expect(card()?.classList.contains('subtask')).toBe(true);
});

/** Gives the card's task a running agent named Codex CLI. */
function runCodexOnTask(): void {
  setStore('agents', 'a1', {
    id: 'a1',
    taskId: 'one',
    def: {
      id: 'codex',
      name: 'Codex CLI',
      command: 'codex',
      args: [],
      resume_args: [],
      skip_permissions_args: [],
      description: '',
    },
    resumed: false,
    status: 'running',
    exitCode: null,
    signal: null,
    lastOutput: [],
    generation: 0,
  });
  setStore('tasks', 'one', 'agentIds', ['a1']);
}

// The title's click area covers the card, so its tooltip is the one a mouse reaches.
it("repeats the agent label in the card's tooltip, for when it is cut or gives way", () => {
  const tooltip = () => container.querySelector('.task-board-title')?.getAttribute('title');
  expect(tooltip()).toBe('one');
  runCodexOnTask();
  expect(tooltip()).toBe('one\nCodex CLI');
  // "Scheduled" is part of that label, so it goes when the label does.
  setStore('tasks', 'one', 'scheduleId', 'nightly');
  expect(tooltip()).toBe('one\nCodex CLI\nScheduled');
  setStore('agents', reconcile({}));
});

it('says a scheduled task is scheduled, in the same label as its agent', () => {
  runCodexOnTask();
  // One label, so a narrow card cuts or drops both together.
  const label = () => container.querySelector('.task-board-agent > span');
  expect(label()?.textContent).toBe('Codex CLI');
  setStore('tasks', 'one', 'scheduleId', 'nightly');
  expect(label()?.textContent).toBe('Codex CLI Scheduled');
  expect(label()?.querySelector('.task-board-scheduled')?.textContent).toBe('Scheduled');
  setStore('agents', reconcile({}));
});

it('says a coordinator waits on its working subtasks instead of naming its branch', () => {
  const line = () => container.querySelector('.task-board-activity');
  expect(line()?.textContent).toContain('one');
  setStore('tasks', 'kid', {
    ...task,
    id: 'kid',
    coordinatedBy: 'one',
    reviewStatus: { state: 'running', startedAt: 1 },
  });
  expect(line()?.textContent).toContain('Waiting on 1 subtask');
  expect(line()?.classList.contains('busy')).toBe(true);
});

it('offers Merge, opening Finish, on a ready card without a pull request', () => {
  dispose();
  dispose = render(() => <TaskBoardCard task={store.tasks.one} lane="ready" />, container);
  const row = container.querySelector('.task-board-ask.quiet');
  expect(row?.textContent).toContain('Review passed');
  row?.querySelector<HTMLButtonElement>('.task-board-act')?.click();
  expect(store.pendingAction).toEqual({ type: 'finish', taskId: 'one' });
  setStore('pendingAction', null);
});

it('leaves a ready card with a pull request to its PR row', () => {
  dispose();
  setStore('tasks', 'one', { prUrl: 'https://github.com/acme/app/pull/12' });
  dispose = render(() => <TaskBoardCard task={store.tasks.one} lane="ready" />, container);
  expect(container.querySelector('.task-board-ask.quiet')).toBeNull();
});

const renderInLane = (lane: 'done' | 'stopped') => {
  dispose();
  dispose = render(() => <TaskBoardCard task={store.tasks.one} lane={lane} />, container);
};

const button = (label: string) =>
  [...container.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent?.trim() === label,
  );

it('offers Close on a Done card, which still asks to confirm', () => {
  renderInLane('done');
  expect(container.textContent).toContain('Merged, nothing left');
  button('Close')?.click();
  expect(store.pendingAction).toEqual({ type: 'close', taskId: 'one' });
  setStore('pendingAction', null);
});

it('names the loose ends the agent recorded on a resting card', () => {
  setStore('tasks', 'one', 'finishItems', {
    items: ['Update the changelog', 'File a follow-up'],
    publishedAt: 1,
  });
  renderInLane('stopped');
  expect(container.textContent).toContain('Mostly done: 2 loose ends');
  // The items themselves are a hover away.
  expect(container.querySelector('[title*="Update the changelog"]')).not.toBeNull();
  expect(button('Close')).toBeUndefined();
  setStore('tasks', 'one', 'finishItems', undefined);
});

it('says the agent left suggested tasks waiting in the task panel', () => {
  const suggestion = { tldr: 'Why.', prompt: 'Do it.', createdAt: 1 };
  setStore('tasks', 'one', 'taskSuggestions', [
    { ...suggestion, id: 'suggestion_00000001', title: 'Fix badge', status: 'pending' },
    { ...suggestion, id: 'suggestion_00000002', title: 'Drop flag', status: 'pending' },
    { ...suggestion, id: 'suggestion_00000003', title: 'Old one', status: 'dismissed' },
  ]);
  renderInLane('stopped');
  expect(container.textContent).toContain('2 suggested tasks');
  expect(container.querySelector('[title="Fix badge\nDrop flag"]')).not.toBeNull();
  setStore('tasks', 'one', 'taskSuggestions', undefined);
});
