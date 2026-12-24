// Runs syncThreadWithActive in an effect, as App does: actions that write the
// store in several steps must not let it act on a state between two of them.
import { createEffect, createRoot, on } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openThread } from './agent-threads';
import { sendTaskToBack } from './background-tasks';
import { setStore, store } from './core';
import { navigateColumn, navigateTask } from './focus';
import { openGitHubIssues } from './github';
import { jumpToTask, setActiveTask, toggleNewTaskPanel } from './navigation';
import { closeProjectThread, syncThreadWithActive } from './project-thread';
import { projectThreadId } from './project-thread-view';
import { uncollapseTask } from './tasks';
import { createTerminal } from './terminals';
import type { Project, Task } from './types';
import { toggleTaskFocusMode } from './ui';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock('./persistence', () => ({ saveState: vi.fn() }));

const project = (id: string): Project => ({ id, name: id, path: `/repo/${id}`, color: 'red' });
const task = (id: string, projectId: string): Task =>
  ({
    id,
    name: id,
    projectId,
    agentIds: [],
    shellAgentIds: [],
    createdByTaskId: 'kanban-agent-p1',
  }) as unknown as Task;

let dispose: () => void;

beforeEach(() => {
  setStore({
    githubIssuesProjectId: null,
    projects: [project('p1'), project('p2')],
    tasks: {
      // The project page shows Project chat once there is one.
      'kanban-agent-p1': task('kanban-agent-p1', 'p1'),
      a: task('a', 'p1'),
      b: task('b', 'p1'),
      elsewhere: task('elsewhere', 'p2'),
    },
    taskOrder: ['a', 'b', 'elsewhere'],
    activeTaskId: null,
    boardView: false,
    boardPeek: false,
    focusMode: false,
    showNewTaskPanel: false,
    kanbanProjectId: null,
    libraryProjectId: 'p1',
    taskProjectFilter: 'p1',
  });
  dispose = createRoot((stop) => {
    createEffect(
      on(
        () => [projectThreadId(), store.activeTaskId] as [string | null, string | null],
        syncThreadWithActive,
      ),
    );
    return stop;
  });
});

afterEach(() => dispose());

it('keeps the project filter when a draft replaces a task of another project', async () => {
  openThread('elsewhere');
  toggleNewTaskPanel(true);
  await Promise.resolve();
  expect(store.showNewTaskPanel).toBe(true);
  expect(store.taskProjectFilter).toBe('p1');
  expect(store.activeTaskId).toBe('a');
});

it.each([
  ['a sidebar row', () => setActiveTask('b'), 'b'],
  ['a task shortcut', () => jumpToTask(1), 'b'],
  ['the GitHub page', () => openGitHubIssues('p1'), 'a'],
  ['closing it', () => closeProjectThread(), 'a'],
])(
  'keeps the project filter when %s replaces a task of another project',
  async (_, act, active) => {
    openThread('elsewhere');
    act();
    await Promise.resolve();
    expect(store.taskProjectFilter).toBe('p1');
    expect(store.activeTaskId).toBe(active);
  },
);

it('keeps the project filter when a terminal replaces a task of another project', async () => {
  openThread('elsewhere');
  createTerminal();
  await Promise.resolve();
  expect(store.taskProjectFilter).toBe('p1');
  expect(store.terminals[store.activeTaskId ?? '']).toBeDefined();
});

it('expands the task of another project, not one from the board under its page', async () => {
  setStore({ boardView: true, boardPeek: true });
  openThread('elsewhere');
  // The Board's side panel was open under the page.
  setStore('boardPeek', true);
  toggleTaskFocusMode('elsewhere');
  await Promise.resolve();
  expect(store.focusMode).toBe(true);
  expect(store.activeTaskId).toBe('elsewhere');
});

it.each([
  ['a task Project chat follows, in place of the open one', 'b', 'b', false],
  ['any other task, in the side panel', 'other', null, true],
])('shows %s, when activated over Plan', async (_, id, thread, beside) => {
  setStore('tasks', 'other', { ...task('other', 'p1'), createdByTaskId: undefined });
  setStore('taskOrder', ['a', 'b', 'other']);
  setStore({ libraryProjectId: null, boardView: true, kanbanProjectId: 'p1' });
  openThread('a');
  expect(projectThreadId()).toBe('a');
  setActiveTask(id);
  await Promise.resolve();
  expect(projectThreadId()).toBe(thread);
  expect(store.boardView).toBe(true);
  expect(store.boardPeek).toBe(beside);
  expect(store.activeTaskId).toBe(id);
});

it('shows the all-tasks board once a minimized task of another project opens over Plan', () => {
  setStore('tasks', 'elsewhere', 'collapsed', true);
  setStore({
    taskOrder: ['a', 'b'],
    collapsedTaskOrder: ['elsewhere'],
    libraryProjectId: null,
    boardView: true,
    kanbanProjectId: 'p1',
  });
  // Restoring it drops the project filter before it is activated.
  uncollapseTask('elsewhere');
  setActiveTask('elsewhere');
  expect(store.boardView).toBe(true);
  expect(store.boardPeek).toBe(true);
  expect(store.kanbanProjectId).toBeNull();
});

it('lets the keyboard leave a task of another project', async () => {
  setStore({ sidebarVisible: true, sidebarFocused: false });
  openThread('elsewhere');
  navigateColumn('left');
  expect(store.sidebarFocused).toBe(true);
  navigateTask('right');
  await Promise.resolve();
  expect(store.activeTaskId).toBe('a');
  expect(store.taskProjectFilter).toBe('p1');
});

// Last: snoozing stays in module state that the store reset does not clear.
it('does not wake a snoozed task when a task of another project closes', async () => {
  setActiveTask('b', { besidePage: true });
  sendTaskToBack('a');
  sendTaskToBack('b');
  openThread('elsewhere');
  closeProjectThread();
  await Promise.resolve();
  expect(store.activeTaskId).toBeNull();
});
