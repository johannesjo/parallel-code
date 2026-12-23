import { reconcile } from 'solid-js/store';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { consumePendingShellCommand } from '../lib/bookmarks';
import { _resetForTests, popDialog, pushDialog } from '../lib/dialog-stack';
import { setStore, store } from './core';
import { logInToGitHub } from './github-login';
import { toggleNewTaskPanel } from './navigation';
import { registerOpenDraft } from './task-creation';
import type { Task } from './types';
import { toggleVisualizations } from './visualizations';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock('./persistence', () => ({ saveState: vi.fn() }));

const task = (id: string, extra: Partial<Task> = {}): Task => ({
  id,
  name: id,
  projectId: 'p1',
  branchName: id,
  worktreePath: `/repo/${id}`,
  agentIds: [],
  shellAgentIds: [],
  notes: '',
  lastPrompt: '',
  gitIsolation: 'worktree',
  ...extra,
});
/** What the open New task panel holds; it hands this over when it steps aside. */
const draft = { prefill: { prompt: 'Half a thought', projectId: 'p1', name: '' }, dropUrl: null };
const ownTerminal = () => store.terminals[store.activeTaskId ?? ''];
const command = (shellId: string | undefined) => consumePendingShellCommand(shellId ?? '');

let now = 0;
beforeEach(() => {
  // Creating terminals is held to one per 300ms.
  vi.spyOn(Date, 'now').mockReturnValue((now += 1_000));
  toggleVisualizations(false);
  setStore('tasks', reconcile({ a: task('a'), b: task('b') }));
  setStore('terminals', reconcile({}));
  setStore({
    projects: [{ id: 'p1', name: 'p1', path: '/repo', color: 'red' }],
    notification: null,
    taskOrder: ['a', 'b'],
    activeTaskId: 'b',
    focusedPanel: {},
    boardView: false,
    boardPeek: false,
    focusMode: false,
    showNewTaskPanel: false,
    kanbanProjectId: null,
    githubIssuesProjectId: null,
    libraryProjectId: null,
    taskProjectFilter: null,
  });
});
afterEach(() => {
  _resetForTests();
  vi.restoreAllMocks();
});

it('runs the login in a terminal of its own, in place of the page that asked for it', () => {
  setStore('githubIssuesProjectId', 'p1');
  logInToGitHub();
  expect(ownTerminal()?.name).toBe('GitHub login');
  expect(command(ownTerminal()?.agentId)).toBe('gh auth login');
  expect(store.githubIssuesProjectId).toBeNull();
});

it("runs it in the task's own shells for a message about a task", () => {
  setStore('tasks', 'a', 'shellAgentIds', ['earlier']);
  logInToGitHub('a');
  expect(store.activeTaskId).toBe('a');
  expect(store.terminals).toEqual({});
  const [, shellId] = store.tasks.a.shellAgentIds;
  expect(command(shellId)).toBe('gh auth login');
  // The new shell, which also brings back a side column hidden in the split layout.
  expect(store.focusedPanel.a).toBe('shell:1');
});

it('logs in on this computer when the shells of the task run in a container', () => {
  setStore('tasks', 'a', 'dockerMode', true);
  logInToGitHub('a');
  expect(store.tasks.a.shellAgentIds).toEqual([]);
  expect(command(ownTerminal()?.agentId)).toBe('gh auth login');
});

it.each([undefined, 'a'])('shows the terminal beside the board (task: %s)', (taskId) => {
  setStore('boardView', true);
  logInToGitHub(taskId);
  expect(store.boardView).toBe(true);
  expect(store.boardPeek).toBe(true);
  expect(store.activeTaskId).not.toBe('b');
});

it('goes back to the board from a page over it, past a draft beside the board', () => {
  const unregister = registerOpenDraft(() => draft);
  setStore({ boardView: true, showNewTaskPanel: true, githubIssuesProjectId: 'p1' });
  logInToGitHub();
  unregister();
  expect(store.githubIssuesProjectId).toBeNull();
  expect(store.boardView).toBe(true);
  expect(store.boardPeek).toBe(true);
  expect(store.showNewTaskPanel).toBe(false);
  expect(ownTerminal()).toBeDefined();
});

it('leaves the Visualizations view, which would cover the terminal', () => {
  toggleVisualizations(true);
  logInToGitHub();
  expect(store.showVisualizations).toBe(false);
});

it('sets aside a new-task draft that would cover the terminal in focus mode', () => {
  const unregister = registerOpenDraft(() => draft);
  setStore({ focusMode: true, showNewTaskPanel: true });
  logInToGitHub();
  unregister();
  expect(store.showNewTaskPanel).toBe(false);
  expect(ownTerminal()).toBeDefined();
  toggleNewTaskPanel(true);
  expect(store.newTaskPrefillPrompt?.prompt).toBe('Half a thought');
});

it('leaves a draft open that has a tile of its own beside the terminal', () => {
  setStore('showNewTaskPanel', true);
  logInToGitHub();
  expect(store.showNewTaskPanel).toBe(true);
});

it('closes the dialogs in front of the terminal, topmost first', () => {
  const closed: string[] = [];
  const open = (id: string, hidden = () => false) =>
    pushDialog(id, hidden, false, () => {
      closed.push(id);
      popDialog(id);
      return true;
    });
  // Hidden with its task until the login shows that task.
  open('Finish of a', () => store.activeTaskId !== 'a');
  open('Finish of b', () => store.activeTaskId !== 'b');
  open('Settings');
  logInToGitHub('a');
  expect(closed).toEqual(['Settings', 'Finish of a']);
  expect(store.notification).toBeNull();
});

it('says that the terminal is behind a dialog that holds typed text', () => {
  pushDialog('Create pull request', undefined, false, () => false);
  logInToGitHub('a');
  expect(store.notification).toBe('Close this dialog to see the GitHub login');
});
