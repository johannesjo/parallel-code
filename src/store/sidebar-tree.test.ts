import { beforeEach, describe, expect, it, vi } from 'vitest';
import { expectDefined, type MockStoreHarness } from './test-helpers';

type MockTask = {
  projectId?: string;
  coordinatorMode?: boolean;
  coordinatedBy?: string;
  collapsed?: boolean;
  archivedChildrenShown?: boolean;
};
type MockProject = {
  id: string;
  kind?: 'document';
  documentPath?: string;
  favorite?: boolean;
  tasksCollapsed?: boolean;
  restingTasksShown?: boolean;
};
type MockStore = {
  taskProjectFilter?: string | null;
  sidebarHidesIdleProjects?: boolean;
  lastProjectId?: string | null;
  libraryProjectId?: string | null;
  tasks: Record<string, MockTask>;
  taskOrder: string[];
  collapsedTaskOrder: string[];
  projects: MockProject[];
};

const core = vi.hoisted(() => ({
  harness: undefined as MockStoreHarness<MockStore> | undefined,
  snoozed: new Set<string>(),
}));
let mockStore: MockStore;

vi.mock('./core', async () => {
  const { createMockStoreHarness } = await import('./test-helpers');
  core.harness = createMockStoreHarness<MockStore>({
    tasks: {},
    taskOrder: [],
    collapsedTaskOrder: [],
    projects: [],
  });
  return core.harness.moduleMock();
});
vi.mock('./background-tasks', () => ({
  isTaskBackgrounded: (id: string) => core.snoozed.has(id),
}));

import { kanbanAgentTaskId } from '../documents/task-id';
import { askForProjectChat, resetProjectPageChat } from './project-page-chat';
import { computeSidebarTree, draggableTaskOrder, sidebarRows } from './sidebar-tree';

beforeEach(() => {
  core.snoozed.clear();
  resetProjectPageChat();
  mockStore = expectDefined(core.harness, 'mock store harness').reset({
    tasks: {},
    taskOrder: [],
    collapsedTaskOrder: [],
    projects: [],
  });
});

/** The rows as the arrow keys walk them, projects in brackets. */
const rows = () =>
  sidebarRows(computeSidebarTree()).map(({ kind, id }) => (kind === 'project' ? `[${id}]` : id));
const draggable = () => draggableTaskOrder(computeSidebarTree());

describe('the sidebar tree', () => {
  it('lists every code project with its tasks, favorites first, also those without tasks', () => {
    mockStore.projects = [{ id: 'one' }, { id: 'empty' }, { id: 'fav', favorite: true }];
    mockStore.tasks = { a: { projectId: 'one' }, b: { projectId: 'fav' }, c: { projectId: 'one' } };
    mockStore.taskOrder = ['a', 'b', 'c'];

    expect(rows()).toEqual(['[fav]', 'b', '[one]', 'a', 'c', '[empty]']);
    expect(draggable()).toEqual(['b', 'a', 'c']);
  });

  it('lists a document project only while it holds tasks', () => {
    mockStore.projects = [
      { id: 'quiet', kind: 'document', documentPath: 'a.md' },
      { id: 'busy', kind: 'document', documentPath: 'b.md' },
    ];
    mockStore.tasks = { a: { projectId: 'busy' } };
    mockStore.taskOrder = ['a'];

    expect(rows()).toEqual(['[busy]', 'a']);
  });

  it('leaves out the tasks of a folded project, not its row', () => {
    mockStore.projects = [{ id: 'one', tasksCollapsed: true }, { id: 'two' }];
    mockStore.tasks = { a: { projectId: 'one' }, b: { projectId: 'two' } };
    mockStore.taskOrder = ['a', 'b'];

    expect(rows()).toEqual(['[one]', '[two]', 'b']);
    expect(draggable()).toEqual(['b']);
  });

  it('nests sub-tasks under their coordinator, archived ones once shown', () => {
    mockStore.projects = [{ id: 'one' }];
    mockStore.tasks = {
      coord: { projectId: 'one', coordinatorMode: true },
      child: { projectId: 'one', coordinatedBy: 'coord' },
      archived: { projectId: 'one', coordinatedBy: 'coord', collapsed: true },
      other: { projectId: 'one' },
    };
    mockStore.taskOrder = ['coord', 'other', 'child'];
    mockStore.collapsedTaskOrder = ['archived'];

    expect(rows()).toEqual(['[one]', 'coord', 'child', 'other']);
    expect(draggable()).toEqual(['coord', 'other']);
    mockStore.tasks.coord.archivedChildrenShown = true;
    expect(rows()).toEqual(['[one]', 'coord', 'child', 'archived', 'other']);
  });

  it('folds snoozed and minimized tasks away until the user shows them', () => {
    mockStore.projects = [{ id: 'one' }];
    mockStore.tasks = {
      snoozed: { projectId: 'one' },
      a: { projectId: 'one' },
      minimized: { projectId: 'one', collapsed: true },
    };
    mockStore.taskOrder = ['snoozed', 'a'];
    mockStore.collapsedTaskOrder = ['minimized'];
    core.snoozed.add('snoozed');

    expect(computeSidebarTree().projects[0].tasks).toEqual({
      active: ['a'],
      resting: ['snoozed', 'minimized'],
    });
    expect(rows()).toEqual(['[one]', 'a']);
    mockStore.projects[0].restingTasksShown = true;
    expect(rows()).toEqual(['[one]', 'a', 'snoozed', 'minimized']);
    expect(draggable()).toEqual(['a']);
  });

  it('keeps to the filtered project, and to all of them once that one is removed', () => {
    mockStore.projects = [{ id: 'one' }, { id: 'two' }];
    mockStore.tasks = {
      a: { projectId: 'one' },
      b: { projectId: 'two' },
      c: { projectId: 'two', collapsed: true },
      orphan: {},
    };
    mockStore.taskOrder = ['a', 'b', 'orphan'];
    mockStore.collapsedTaskOrder = ['c'];
    mockStore.taskProjectFilter = 'two';
    expect(rows()).toEqual(['[two]', 'b']);
    expect(computeSidebarTree().orphans.active).toEqual([]);

    mockStore.taskProjectFilter = 'removed';
    expect(rows()).toEqual(['[one]', 'a', '[two]', 'b', 'orphan']);
  });

  it('ends with the tasks whose project is gone, minimized ones too', () => {
    mockStore.projects = [{ id: 'one' }];
    mockStore.tasks = { lost: {}, away: { collapsed: true }, a: { projectId: 'one' } };
    mockStore.taskOrder = ['lost', 'a'];
    mockStore.collapsedTaskOrder = ['away'];

    expect(rows()).toEqual(['[one]', 'a', 'lost', 'away']);
  });
});

describe('hiding idle projects', () => {
  beforeEach(() => {
    mockStore.projects = [{ id: 'busy' }, { id: 'chat' }, { id: 'idle' }, { id: 'asked' }];
    mockStore.tasks = {
      a: { projectId: 'busy' },
      [kanbanAgentTaskId('chat')]: { projectId: 'chat' },
    };
    mockStore.taskOrder = ['a'];
  });

  it('lists every project until the user hides the idle ones', () => {
    expect(rows()).toEqual(['[busy]', 'a', '[chat]', '[idle]', '[asked]']);
    expect(computeSidebarTree().hiddenIdle).toBe(0);
  });

  it('leaves out projects with neither a task nor a Project chat', () => {
    mockStore.sidebarHidesIdleProjects = true;
    askForProjectChat('asked');

    expect(rows()).toEqual(['[busy]', 'a', '[chat]', '[asked]']);
    expect(computeSidebarTree().hiddenIdle).toBe(1);
  });

  it('counts snoozed and minimized tasks as tasks', () => {
    mockStore.sidebarHidesIdleProjects = true;
    mockStore.projects = [{ id: 'snoozed' }, { id: 'minimized' }, { id: 'idle' }];
    mockStore.tasks = {
      s: { projectId: 'snoozed' },
      m: { projectId: 'minimized', collapsed: true },
    };
    mockStore.taskOrder = ['s'];
    mockStore.collapsedTaskOrder = ['m'];
    core.snoozed.add('s');

    expect(rows()).toEqual(['[snoozed]', '[minimized]']);
  });

  it.each([
    ['open on screen', () => (mockStore.libraryProjectId = 'idle')],
    ['the one new tasks start in', () => (mockStore.lastProjectId = 'idle')],
    ['the one tasks are filtered to', () => (mockStore.taskProjectFilter = 'idle')],
  ])('keeps the selected project, %s', (_label, select) => {
    mockStore.sidebarHidesIdleProjects = true;
    select();

    expect(rows()).toContain('[idle]');
  });
});
