import { beforeEach, expect, it, vi } from 'vitest';
import { setStore, store } from './core';
import { openThread } from './agent-threads';
import { sendTaskToBack } from './background-tasks';
import { isSoloTaskColumn } from './focused-panel';
import { closeProjectThread, syncThreadWithActive } from './project-thread';
import { projectThreadId } from './project-thread-view';
import type { Project, Task } from './types';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock('./persistence', () => ({ saveState: vi.fn() }));

const project = (id: string): Project => ({ id, name: id, path: `/repo/${id}`, color: 'red' });
const task = (id: string, projectId: string, extra: Partial<Task> = {}): Task =>
  ({
    id,
    name: id,
    projectId,
    agentIds: [],
    shellAgentIds: [],
    createdByTaskId: `kanban-agent-${projectId}`,
    ...extra,
  }) as Task;

beforeEach(() => {
  setStore({
    projects: [project('p1'), project('p2')],
    tasks: {
      a: task('a', 'p1'),
      b: task('b', 'p1'),
      mine: task('mine', 'p1', { createdByTaskId: undefined }),
      other: task('other', 'p2'),
    },
    taskOrder: ['a', 'b', 'mine', 'other'],
    activeTaskId: null,
    boardView: false,
    boardPeek: false,
    kanbanProjectId: null,
    libraryProjectId: 'p1',
    githubIssuesProjectId: null,
    taskProjectFilter: null,
  });
});

it('opens a task Project chat follows beside it, on the project page', () => {
  openThread('a');
  expect(store.libraryProjectId).toBe('p1');
  expect(projectThreadId()).toBe('a');
  expect(store.activeTaskId).toBe('a');
});

it('opens it beside Plan too, closing Plan’s own side panel', () => {
  setStore({ libraryProjectId: null, boardView: true, boardPeek: true, kanbanProjectId: 'p1' });
  openThread('b');
  expect(store.kanbanProjectId).toBe('p1');
  expect(store.boardPeek).toBe(false);
  expect(projectThreadId()).toBe('b');
});

it('counts as a single column, so hidden tasks release their terminals', () => {
  setStore({ focusMode: false });
  openThread('a');
  expect(isSoloTaskColumn()).toBe(true);
});

it('shows one at a time: a second replaces the first', () => {
  openThread('a');
  openThread('b');
  expect(projectThreadId()).toBe('b');
});

it('remembers the open task per project', () => {
  openThread('a');
  setStore({ libraryProjectId: 'p2' });
  expect(projectThreadId()).toBeNull();
  openThread('other');
  setStore({ libraryProjectId: 'p1' });
  expect(projectThreadId()).toBe('a');
  setStore({ libraryProjectId: 'p2' });
  expect(projectThreadId()).toBe('other');
});

it('closes for the shown project only', () => {
  openThread('a');
  setStore({ libraryProjectId: 'p2' });
  openThread('other');
  closeProjectThread();
  expect(projectThreadId()).toBeNull();
  setStore({ libraryProjectId: 'p1' });
  expect(projectThreadId()).toBe('a');
});

it('leaves the page for a task Project chat does not follow', () => {
  openThread('mine');
  expect(store.libraryProjectId).toBeNull();
  expect(store.activeTaskId).toBe('mine');
});

it('stops showing a task once it is archived', () => {
  openThread('a');
  setStore('tasks', 'a', 'collapsed', true);
  expect(projectThreadId()).toBeNull();
});

it('gives way to a new-task draft and comes back once it closes', () => {
  openThread('a');
  setStore({ showNewTaskPanel: true });
  expect(projectThreadId()).toBeNull();
  setStore({ showNewTaskPanel: false });
  expect(projectThreadId()).toBe('a');
});

// App runs syncThreadWithActive in an effect with the previous pair; effects
// do not run in this environment, so the pairs are passed by hand.
it('makes a remembered thread the active task when it shows again', () => {
  openThread('a');
  setStore({ activeTaskId: 'other' });
  syncThreadWithActive(['a', 'other'], [null, 'other']);
  expect(store.activeTaskId).toBe('a');
});

it('follows a move to another task it follows, and closes for one it does not', () => {
  openThread('a');
  setStore({ activeTaskId: 'b' });
  syncThreadWithActive(['a', 'b'], ['a', 'a']);
  expect(projectThreadId()).toBe('b');
  setStore({ activeTaskId: 'mine' });
  syncThreadWithActive(['b', 'mine'], ['b', 'b']);
  expect(projectThreadId()).toBeNull();
  expect(store.activeTaskId).toBe('mine');
});

// Last: snoozing stays in module state that the store reset does not clear.
it('leaves a snoozed task snoozed rather than waking it by showing it', () => {
  openThread('b');
  sendTaskToBack('b', 1);
  setStore({ libraryProjectId: 'p1' }); // back on its page
  expect(projectThreadId()).toBeNull();
});
