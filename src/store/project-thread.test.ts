import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openBesideBoard } from './board-side-panel';
import { setStore, store } from './core';
import { openThread } from './agent-threads';
import { sendTaskToBack } from './background-tasks';
import { isSoloTaskColumn } from './focused-panel';
import { openKanban } from './kanban';
import { activateTaskFromPointer, setActiveTask, setTaskProjectFilter } from './navigation';
import { wasTaskOpened } from './opened-tasks';
import { setProjectChatOpenOnPage } from './project-chat';
import { closeProjectThread, syncThreadWithActive } from './project-thread';
import { projectThreadId } from './project-thread-view';
import { uncollapseTask } from './tasks';
import type { Project, Task } from './types';
import { toggleTaskFocusMode } from './ui';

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

/** The project's Project chat, which its page shows once there is one. */
const chat = (projectId: string): Task =>
  task(`kanban-agent-${projectId}`, projectId, { createdByTaskId: undefined });

beforeEach(() => {
  setStore({
    projects: [project('p1'), project('p2')],
    tasks: {
      'kanban-agent-p1': chat('p1'),
      'kanban-agent-p2': chat('p2'),
      a: task('a', 'p1'),
      b: task('b', 'p1'),
      mine: task('mine', 'p1', { createdByTaskId: undefined }),
      other: task('other', 'p2'),
      sub: task('sub', 'p1', { createdByTaskId: undefined, coordinatedBy: 'a' }),
      elsewhere: task('elsewhere', 'p2', { createdByTaskId: 'kanban-agent-p1' }),
    },
    taskOrder: ['a', 'sub', 'b', 'mine', 'other', 'elsewhere'],
    activeTaskId: null,
    boardView: false,
    boardPeek: false,
    focusMode: false,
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

// Project chat can start a task in another project.
it('opens a followed task of another project beside it too', () => {
  setStore('taskProjectFilter', 'p1');
  openThread('elsewhere');
  // It is part of p1's page, so the picker still names p1.
  expect(store.taskProjectFilter).toBe('p1');
  expect(store.libraryProjectId).toBe('p1');
  expect(projectThreadId()).toBe('elsewhere');
  expect(store.activeTaskId).toBe('elsewhere');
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

// The project page lists every open task of the project, Plan only the chat's own.
it('opens a task Project chat does not follow beside it on the project page, not on Plan', () => {
  openThread('mine');
  expect(store.libraryProjectId).toBe('p1');
  expect(projectThreadId()).toBe('mine');

  closeProjectThread();
  showPlan();
  openThread('mine');
  expect(projectThreadId()).toBeNull();
  expect(store.activeTaskId).toBe('mine');
});

it('leaves the project page for a task while Project chat is not open there', () => {
  setStore('projects', 0, 'projectChat', { closedOnPage: true });
  openThread('a');
  expect(store.libraryProjectId).toBeNull();
  expect(projectThreadId()).toBeNull();
  expect(store.activeTaskId).toBe('a');
});

it('shows the page again, without the task, once Project chat closes', () => {
  openThread('a');
  setProjectChatOpenOnPage('p1', false);
  expect(store.libraryProjectId).toBe('p1');
  expect(projectThreadId()).toBeNull();
  setProjectChatOpenOnPage('p1', true);
  expect(projectThreadId()).toBeNull();
});

const showPage = () => setStore({ libraryProjectId: 'p1' });
const showPlan = () =>
  setStore({
    libraryProjectId: null,
    boardView: true,
    kanbanProjectId: 'p1',
    taskProjectFilter: 'p1',
  });
const views: [string, () => void][] = [
  ['project page', showPage],
  ['Plan', showPlan],
];

it.each(views)(
  'opens the open task’s subtask in its place, and the parent back (%s)',
  (_, show) => {
    show();
    const shown = () => [store.libraryProjectId, store.boardView, store.kanbanProjectId];
    const before = shown();
    openThread('a');
    openThread('sub');
    expect(projectThreadId()).toBe('sub');
    expect(store.activeTaskId).toBe('sub');
    expect(shown()).toEqual(before);
    openThread('a');
    expect(projectThreadId()).toBe('a');
    expect(shown()).toEqual(before);
  },
);

it('leaves the page for the subtask of a task that is not open beside it', () => {
  openThread('b');
  openThread('sub');
  expect(store.libraryProjectId).toBeNull();
  expect(store.activeTaskId).toBe('sub');
});

// Any click in the open task's panel activates it again.
it('stays on the project page when the open task is clicked', () => {
  openThread('a');
  activateTaskFromPointer('a');
  expect(store.libraryProjectId).toBe('p1');
  expect(projectThreadId()).toBe('a');
});

it('stays on Plan when the open task is clicked', () => {
  setStore({ libraryProjectId: null, boardView: true, kanbanProjectId: 'p1' });
  openThread('a');
  activateTaskFromPointer('a');
  expect(store.boardView).toBe(true);
  expect(store.kanbanProjectId).toBe('p1');
});

it('leaves the page when a task other than the open one is activated', () => {
  openThread('a');
  setActiveTask('mine');
  expect(store.libraryProjectId).toBeNull();
});

it.each([false, true])('expands the open task into focus mode (already on: %s)', (focusMode) => {
  vi.stubGlobal('requestAnimationFrame', vi.fn());
  setStore({ focusMode });
  openThread('a');
  toggleTaskFocusMode('a');
  expect(store.libraryProjectId).toBeNull();
  expect(store.focusMode).toBe(true);
  expect(store.activeTaskId).toBe('a');
  vi.unstubAllGlobals();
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
  showPlan();
  openThread('a');
  setStore({ activeTaskId: 'b' });
  syncThreadWithActive(['a', 'b'], ['a', 'a']);
  expect(projectThreadId()).toBe('b');
  setStore({ activeTaskId: 'mine' });
  syncThreadWithActive(['b', 'mine'], ['b', 'b']);
  expect(projectThreadId()).toBeNull();
  expect(store.activeTaskId).toBe('mine');
});

it('opens an archived parent in place once it is resumed', () => {
  openThread('a');
  openThread('sub');
  setStore('tasks', 'a', 'collapsed', true);
  setStore({ taskOrder: ['sub', 'b'], collapsedTaskOrder: ['a'] });
  uncollapseTask('a', { activate: false });
  openThread('a');
  expect(store.libraryProjectId).toBe('p1');
  expect(projectThreadId()).toBe('a');
});

describe('with a task of another project open', () => {
  it('keeps naming the plan’s project when it opens and is clicked', () => {
    showPlan();
    openThread('elsewhere');
    activateTaskFromPointer('elsewhere');
    expect(store.taskProjectFilter).toBe('p1');
    expect(store.kanbanProjectId).toBe('p1');
    expect(projectThreadId()).toBe('elsewhere');
  });

  it.each(views)('stays open when its page’s project is chosen (%s)', (_, show) => {
    show();
    setStore({ taskProjectFilter: null });
    openThread('elsewhere');
    setTaskProjectFilter('p1');
    expect(store.taskProjectFilter).toBe('p1');
    expect(projectThreadId()).toBe('elsewhere');
    expect(store.activeTaskId).toBe('elsewhere');
  });

  it('stays open when the project page is swapped for its Plan', () => {
    openThread('elsewhere');
    openKanban('p1');
    expect(store.kanbanProjectId).toBe('p1');
    expect(store.taskProjectFilter).toBe('p1');
    expect(projectThreadId()).toBe('elsewhere');
    expect(store.activeTaskId).toBe('elsewhere');
  });

  it('shows the all-tasks Board, not the plan, when a task of another project takes the side panel', () => {
    showPlan();
    openBesideBoard(() => activateTaskFromPointer('other'));
    expect(store.boardView).toBe(true);
    expect(store.activeTaskId).toBe('other');
    // Choosing "All projects" on a plan does the same.
    expect(store.taskProjectFilter).toBeNull();
    expect(store.kanbanProjectId).toBeNull();
  });

  it('leaves the page when another project is chosen', () => {
    openThread('elsewhere');
    setStore('projects', 2, project('p3'));
    setStore('tasks', 'third', task('third', 'p3'));
    setStore('taskOrder', (order) => [...order, 'third']);
    setTaskProjectFilter('p3');
    expect(store.libraryProjectId).toBeNull();
    expect(store.activeTaskId).toBe('third');
  });

  it.each(views)('selects a task of the shown project once it closes (%s)', async (_, show) => {
    show();
    setStore({ taskProjectFilter: 'p1' });
    openThread('elsewhere');
    closeProjectThread();
    syncThreadWithActive([null, 'elsewhere'], ['elsewhere', 'elsewhere']);
    await Promise.resolve();
    expect(store.activeTaskId).toBe('a');
    expect(store.taskProjectFilter).toBe('p1');
    expect(store.kanbanProjectId ?? store.libraryProjectId).toBe('p1');
  });

  it('shows it in focus mode when expanded, though the filter named the page’s project', async () => {
    vi.stubGlobal('requestAnimationFrame', vi.fn());
    setStore({ taskProjectFilter: 'p1' });
    openThread('elsewhere');
    toggleTaskFocusMode('elsewhere');
    syncThreadWithActive([projectThreadId(), store.activeTaskId], ['elsewhere', 'elsewhere']);
    await Promise.resolve();
    expect(store.focusMode).toBe(true);
    expect(store.activeTaskId).toBe('elsewhere');
    expect(store.taskProjectFilter).toBeNull();
    vi.unstubAllGlobals();
  });
});

it('opens the first task when all projects are chosen with no page and no task open', () => {
  setStore('tasks', 'fresh', task('fresh', 'p1'));
  setStore({ libraryProjectId: null, taskOrder: ['fresh'], taskProjectFilter: 'p2' });
  setTaskProjectFilter(null);
  expect(store.activeTaskId).toBe('fresh');
  expect(wasTaskOpened('fresh')).toBe(true);
});

it('stays on the project page when its project is chosen and no task is open', () => {
  setStore({ activeTaskId: 'other' });
  setTaskProjectFilter('p1');
  expect(store.libraryProjectId).toBe('p1');
  expect(store.activeTaskId).toBe('a');
});

// Last: snoozing stays in module state that the store reset does not clear.
it('stays on the project page when the open task is snoozed', () => {
  const tabs = { agentIds: ['x1', 'x2'], selectedAgentId: 'x2' };
  setStore('tasks', 'unopened', task('unopened', 'p1', tabs));
  setStore('taskOrder', ['a', 'unopened']);
  openThread('a');
  sendTaskToBack('a', 1);
  expect(store.libraryProjectId).toBe('p1');
  expect(projectThreadId()).toBeNull();
  // Active for when the page closes, but nobody opened it.
  expect(store.activeTaskId).toBe('unopened');
  expect(store.activeAgentId).toBe('x2');
  expect(wasTaskOpened('unopened')).toBe(false);
});

it('leaves a snoozed task snoozed rather than waking it by showing it', () => {
  openThread('b');
  sendTaskToBack('b', 1);
  setStore({ libraryProjectId: 'p1' }); // back on its page
  expect(projectThreadId()).toBeNull();
});
