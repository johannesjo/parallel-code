import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { setStore } from '../store/core';
import { boardSidePanelOpen } from '../store/project-pages';
import { closeTask } from '../store/store';
import { sendPrompt } from '../store/tasks';
import type { Agent, Task } from '../store/types';
import { CloseTaskDialog, closeTaskNow } from './CloseTaskDialog';
import { closeRetroPrompt } from './RetroButton';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(async () => ({})) }));
vi.mock('../store/store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../store/store')>()),
  armSpCompletion: vi.fn(),
  closeTask: vi.fn(),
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

beforeEach(() => {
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
  vi.mocked(invoke).mockResolvedValueOnce({
    base_branch: 'feature',
    has_commits_ahead: true,
    has_committed_changes: false,
  });
  openDialog({ ...task, gitIsolation: 'worktree', baseBranch: 'feature' });
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain('commits outside the history of feature'),
  );
  expect(invoke).toHaveBeenCalledWith(IPC.GetWorktreeStatus, {
    worktreePath: task.worktreePath,
    baseBranch: 'feature',
    closingBranch: 'shown',
  });
});

it('warns about everything the worktree would take with it', async () => {
  vi.mocked(invoke).mockResolvedValueOnce({
    base_branch: 'main',
    has_uncommitted_changes: true,
    nested_work: ['service'],
    has_commits_ahead: true,
  });
  openDialog({ ...task, gitIsolation: 'worktree' });
  await vi.waitFor(() => expect(document.body.textContent).toContain('Warning: '));
  const text = document.body.textContent;
  expect(text).toContain('Warning: There are uncommitted changes that will be permanently lost.');
  expect(text).toContain(
    'Warning: Repositories inside this worktree may hold work that is nowhere else: service.',
  );
  expect(text).toContain('Warning: This branch has commits outside the history of main.');
});

it.each([
  ['answers that it could not read it', () => Promise.resolve({ unreadable: true })],
  ['fails', () => Promise.reject(new Error('git broke'))],
])('does not take a worktree for clean when Git %s', async (_, answer) => {
  vi.mocked(invoke).mockImplementationOnce(answer);
  openDialog({ ...task, gitIsolation: 'worktree' });
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain(
      'Git could not check this worktree for uncommitted changes or unmerged commits.',
    ),
  );
  // Still the user's call: a broken worktree could not be closed otherwise.
  button('Delete')?.click();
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
