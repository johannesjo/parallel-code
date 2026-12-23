import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { setStore } from '../store/core';
import { armLibraryOutcome } from '../store/library';
import { boardSidePanelOpen } from '../store/project-pages';
import { closeTask } from '../store/store';
import { sendPrompt } from '../store/tasks';
import type { Agent, Task } from '../store/types';
import { CloseTaskDialog, closeTaskNow } from './CloseTaskDialog';
import { closeRetroPrompt } from './RetroButton';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn() }));
vi.mock('../store/store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../store/store')>()),
  armSpCompletion: vi.fn(),
  closeTask: vi.fn(),
}));
vi.mock('../store/library', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../store/library')>()),
  armLibraryOutcome: vi.fn(),
}));
vi.mock('../store/tasks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../store/tasks')>()),
  sendPrompt: vi.fn(() => Promise.resolve()),
}));
vi.mock('../store/taskStatus', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../store/taskStatus')>()),
  isAgentIdle: () => true,
  isAgentAskingQuestion: () => false,
}));

const task: Task = {
  id: 'shown',
  name: 'Shown task',
  projectId: 'web',
  branchName: 'shown',
  worktreePath: '/repo',
  agentIds: [],
  shellAgentIds: [],
  notes: '',
  lastPrompt: '',
  gitIsolation: 'direct',
};

let dispose: (() => void) | undefined;

function button(label: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent?.trim() === label,
  );
}

function openDialog(shown: Task = task, onDone = vi.fn()) {
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <CloseTaskDialog open task={shown} onDone={onDone} />, host);
  return onDone;
}

function confirmClose(): void {
  openDialog();
  button('Close')?.click();
}

/** What git says of the worktree; nothing unless named. */
function answerWith(answers: Record<string, unknown>) {
  vi.mocked(invoke).mockImplementation(
    async (channel: string) => answers[channel] ?? (channel === IPC.GetWorktreeStatus ? {} : []),
  );
}

beforeEach(() => {
  answerWith({});
  setStore('tasks', 'shown', task);
  setStore({ boardView: true, boardPeek: true, showNewTaskPanel: false });
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  setStore({ boardView: false, boardPeek: false, activeTaskId: null });
  setStore('agents', {});
  vi.mocked(closeTask).mockClear();
  vi.mocked(sendPrompt).mockClear();
});

it('closes the board side panel at once when its task is closed', () => {
  setStore('activeTaskId', 'shown');
  confirmClose();
  expect(closeTask).toHaveBeenCalledWith('shown', { mergedHead: undefined });
  expect(boardSidePanelOpen()).toBe(false);
});

it('leaves the side panel open when another task is closed', () => {
  setStore('activeTaskId', 'other');
  confirmClose();
  expect(closeTask).toHaveBeenCalledWith('shown', { mergedHead: undefined });
  expect(boardSidePanelOpen()).toBe(true);
});

it('has the Library record a merged task as merged', () => {
  void closeTaskNow('shown', 'closed');
  expect(armLibraryOutcome).not.toHaveBeenCalled();
  void closeTaskNow('shown', 'merged');
  expect(armLibraryOutcome).toHaveBeenCalledExactlyOnceWith('shown', 'merged');
});

it('shows why the coordinator suggested closing the task', () => {
  openDialog({
    ...task,
    closeSuggestion: { reason: 'Superseded by the retry task', at: '2026-11-06T10:00:00.000Z' },
  });
  expect(document.body.textContent).toContain(
    'The coordinator suggested closing this task: Superseded by the retry task',
  );
});

it('warns about a merge commit even when the change list is empty', async () => {
  answerWith({
    [IPC.GetWorktreeStatus]: {
      current_branch: 'shown',
      base_branch: 'feature',
      has_commits_ahead: true,
      has_committed_changes: false,
    },
  });
  openDialog({ ...task, gitIsolation: 'worktree', baseBranch: 'feature' });
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain('commits outside the history of feature'),
  );
  expect(invoke).toHaveBeenCalledWith(IPC.GetWorktreeStatus, {
    worktreePath: task.worktreePath,
    baseBranch: 'feature',
    forTaskClose: true,
    taskBranch: 'shown',
  });
});

it('names what would be lost before it lets you delete it', async () => {
  answerWith({
    [IPC.GetWorktreeStatus]: {
      current_branch: 'shown',
      base_branch: 'main',
      has_uncommitted_changes: true,
      has_commits_ahead: true,
    },
    [IPC.GetUncommittedChangedFiles]: [
      { path: 'src/a.ts', status: 'M' },
      { path: 'src/b.ts', status: '?' },
    ],
    [IPC.GetBranchCommits]: [{ hash: 'a1' }, { hash: 'b2' }],
  });
  openDialog({ ...task, gitIsolation: 'worktree' });
  expect(button('Close and delete')?.disabled).toBe(true);
  await vi.waitFor(() => expect(button('Close and delete')?.disabled).toBe(false));
  expect(document.body.textContent).toContain(
    'Warning: 2 uncommitted changed files (src/a.ts, src/b.ts), 1 of them new, will be permanently lost.',
  );
  expect(document.body.textContent).toContain(
    'Warning: This branch has 2 commits that are not in main.',
  );
});

it.each<Partial<Task>>([
  { gitIsolation: 'direct' },
  { gitIsolation: 'none' },
  { gitIsolation: 'worktree', externalWorktree: true },
])('does not speak of deleting where nothing is deleted: %j', (kind) => {
  openDialog({ ...task, ...kind });
  expect(button('Close')?.disabled).toBe(false);
  expect(button('Close and delete')).toBeUndefined();
});

it.each([
  ['answers that it could not read it', { current_branch: null, base_branch: null }],
  ['fails', undefined],
])('does not take a worktree for clean when Git %s', async (_, status) => {
  vi.mocked(invoke).mockImplementation(async (channel: string) => {
    if (channel !== IPC.GetWorktreeStatus) return [];
    if (!status) throw new Error('git broke');
    return status;
  });
  openDialog({ ...task, gitIsolation: 'worktree' });
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain(
      'Warning: Could not check the worktree for work that would be lost.',
    ),
  );
  // Still the user's call: a broken worktree could not be closed otherwise.
  button('Close and delete')?.click();
  expect(closeTask).toHaveBeenCalled();
});

it('closes a merged task only as far as its merge goes', () => {
  closeTaskNow('shown', 'merged', 'abc');
  expect(closeTask).toHaveBeenCalledWith('shown', { mergedHead: 'abc' });
});

it('offers no retro when the task has no running agent', () => {
  openDialog();
  expect(button('Retro')).toBeUndefined();
});

it('sends the close retro to the running agent and keeps the task open', async () => {
  const withAgent: Task = {
    ...task,
    agentIds: ['agent-1'],
    gitIsolation: 'worktree',
    worktreePath: '/repo/.worktrees/shown',
  };
  setStore('tasks', 'shown', withAgent);
  setStore('agents', 'agent-1', {
    id: 'agent-1',
    taskId: 'shown',
    status: 'running',
    def: { name: 'Claude Code' },
  } as Agent);
  const onDone = openDialog(withAgent);

  button('Retro')?.click();
  button('Send to Claude Code')?.click();

  await vi.waitFor(() => expect(onDone).toHaveBeenCalled());
  expect(sendPrompt).toHaveBeenCalledWith('shown', 'agent-1', closeRetroPrompt(true), {
    appPrompt: true,
  });
  expect(closeTask).not.toHaveBeenCalled();
});

it('names the suggested task that closing starts', () => {
  const suggestion = {
    id: 'suggestion_ab12cd34',
    title: 'Fix the badge',
    tldr: 'It is stale.',
    prompt: 'Fix it.',
    createdAt: 1,
    status: 'pending' as const,
  };
  openDialog({ ...task, taskSuggestions: [suggestion] });
  expect(document.body.textContent).not.toContain('Closing it starts');
  dispose?.();
  openDialog({ ...task, taskSuggestions: [{ ...suggestion, startWhenDone: true }] });
  expect(document.body.textContent).toContain('Closing it starts “Fix the badge”');
});
