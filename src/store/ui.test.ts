import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectDefined, type MockStoreHarness } from './test-helpers';

type MockStore = {
  activeTaskId: string | null;
  activeDocumentProjectId: string | null;
  focusMode: boolean;
  tilesEnabled: boolean;
  boardView: boolean;
  boardPeek: boolean;
  showNewTaskPanel: boolean;
  kanbanProjectId: string | null;
  taskProjectFilter: string | null;
  githubIssuesProjectId: string | null;
  tasks: Record<
    string,
    {
      id: string;
      projectId: string;
      coordinatedBy?: string;
      collapsed?: boolean;
      archivedChildrenShown?: boolean;
    }
  >;
  focusedPanel: Record<string, string>;
  panelUserSize: Record<string, number>;
  projects: Array<{ id: string; tasksCollapsed?: boolean }>;
  projectsCollapsed: boolean;
  sidebarFocusedProjectId: string | null;
  sidebarFocusedTaskId: string | null;
  terminalScreenReaderMode: boolean;
};

let mockStore: MockStore;
const core = vi.hoisted(() => ({
  harness: undefined as MockStoreHarness<MockStore> | undefined,
}));
const mocks = vi.hoisted(() => ({
  setActiveTask: vi.fn((id: string) => {
    mockStore.activeTaskId = id;
  }),
  setTaskFocusedPanel: vi.fn((taskId: string, panel: string) => {
    mockStore.focusedPanel[taskId] = panel;
  }),
  withViewTransition: vi.fn((update: () => void, _types?: string[]) => update()),
}));

vi.mock('../lib/viewTransition', () => ({
  withViewTransition: mocks.withViewTransition,
  withoutViewTransition: (update: () => void) => update(),
}));

vi.mock('solid-js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('solid-js')>()),
  batch: (fn: () => void) => fn(),
}));

// Real Solid produce uses Proxy mutation tracking; for the mock, a thin
// pass-through is enough because our store slices are plain objects.
vi.mock('solid-js/store', async () => {
  const { mockSolidStoreProduce } = await import('./test-helpers');
  return mockSolidStoreProduce();
});

vi.mock('./core', async () => {
  const { createMockStoreHarness } = await import('./test-helpers');
  core.harness = createMockStoreHarness<MockStore>({} as MockStore);
  return core.harness.moduleMock();
});

vi.mock('./navigation', () => ({
  setActiveTask: mocks.setActiveTask,
}));

vi.mock('./focused-panel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./focused-panel')>();
  return {
    ...actual,
    setTaskFocusedPanel: mocks.setTaskFocusedPanel,
    isShellPanel: (panel: string) => panel.startsWith('shell:'),
    isShellToolbarPanel: (panel: string) => panel.startsWith('shell-toolbar:'),
    // The real key builder and read over the harness store (panelUserSize is
    // part of the mock harness above), so collapse tests exercise the actual
    // key format rather than a copy of it.
    isTaskSectionCollapsed: (taskId: string, section: TaskPanelSection) =>
      mockStore.panelUserSize[actual.taskSectionCollapseKey(taskId, section)] !== undefined,
  };
});

vi.mock('../lib/ipc', () => ({
  invoke: vi.fn(() => Promise.resolve()),
}));

vi.mock('../../electron/ipc/channels', () => ({
  IPC: {},
}));

import { closeProjectPages } from './project-pages';
import {
  setWorkspaceView,
  switchOutOfFocus,
  switchWorkspaceView,
  toggleBoardView,
  workspaceView,
  workspaceViewTransitionTypes,
  toggleTaskFocusMode,
  getPanelUserSize,
  setPanelUserSize,
  deletePanelUserSize,
  setTaskSectionCollapsed,
  setArchivedChildrenShown,
  setProjectTasksCollapsed,
  setProjectsCollapsed,
  setTerminalScreenReaderMode,
  setTilesEnabled,
  focusCoversView,
} from './ui';
import { isTaskSectionCollapsed, type TaskPanelSection } from './focused-panel';
beforeEach(() => {
  const harness = expectDefined(core.harness, 'mock store harness');
  mockStore = harness.reset({
    activeDocumentProjectId: null,
    activeTaskId: 'task-1',
    focusMode: false,
    tilesEnabled: true,
    boardView: false,
    boardPeek: false,
    showNewTaskPanel: false,
    kanbanProjectId: null,
    taskProjectFilter: null,
    githubIssuesProjectId: null,
    tasks: {
      'task-1': { id: 'task-1', projectId: 'project-1' },
      'task-2': { id: 'task-2', projectId: 'project-2' },
    },
    focusedPanel: {},
    panelUserSize: {},
    projects: [{ id: 'project-1' }, { id: 'project-2' }],
    projectsCollapsed: false,
    sidebarFocusedProjectId: null,
    sidebarFocusedTaskId: null,
    terminalScreenReaderMode: false,
  });

  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('workspace views', () => {
  it('covers focus mode with the board and returns to it when the board closes', () => {
    mockStore.focusMode = true;

    setWorkspaceView('board');
    expect(workspaceView()).toBe('board');

    toggleBoardView();
    expect(workspaceView()).toBe('focus');
  });

  it('leaves focus mode when tiles are chosen from the board', () => {
    mockStore.focusMode = true;
    mockStore.boardView = true;

    setWorkspaceView('tiles');

    expect(workspaceView()).toBe('tiles');
  });

  it('closes a plan on the board so the chosen view shows', () => {
    mockStore.boardView = true;
    mockStore.kanbanProjectId = 'project-1';

    setWorkspaceView('focus');

    expect(mockStore.kanbanProjectId).toBeNull();
    expect(workspaceView()).toBe('focus');
  });

  it('closes the board and its side panel when another view is chosen', () => {
    mockStore.boardView = true;
    mockStore.boardPeek = true;

    setWorkspaceView('tiles');

    expect(workspaceView()).toBe('tiles');
    expect(mockStore.boardPeek).toBe(false);
  });

  it('expands a task from the side panel into focus mode, even if focus mode was on', () => {
    mockStore.focusMode = true;
    mockStore.boardView = true;
    mockStore.boardPeek = true;

    toggleTaskFocusMode('task-1');

    expect(workspaceView()).toBe('focus');
    expect(mockStore.boardPeek).toBe(false);
  });

  it('stays on tiles when focus is chosen without a task to show', () => {
    mockStore.activeTaskId = null;
    mockStore.boardView = true;

    setWorkspaceView('focus');

    expect(workspaceView()).toBe('tiles');
  });

  it('animates the shown task only between tiles and focus', () => {
    expect(workspaceViewTransitionTypes('focus')).toEqual(['focus-enter']);
    expect(workspaceViewTransitionTypes('tiles')).toEqual([]);
    expect(workspaceViewTransitionTypes('board')).toEqual([]);

    mockStore.focusMode = true;
    expect(workspaceViewTransitionTypes('tiles')).toEqual(['focus-exit']);

    mockStore.boardView = true;
    expect(workspaceViewTransitionTypes('tiles')).toEqual([]);
  });

  it('opens and closes the board at once, without a view transition', () => {
    switchWorkspaceView('board');
    expect(workspaceView()).toBe('board');

    switchWorkspaceView('focus');
    expect(workspaceView()).toBe('focus');
    expect(mocks.withViewTransition).not.toHaveBeenCalled();
  });

  it('still animates switching between tiles and focus', () => {
    switchWorkspaceView('focus');

    expect(workspaceView()).toBe('focus');
    expect(mocks.withViewTransition).toHaveBeenCalledWith(expect.any(Function), ['focus-enter']);
  });

  it('skips the animation when there is no task to focus', () => {
    mockStore.activeTaskId = null;

    expect(workspaceViewTransitionTypes('focus')).toEqual([]);
  });

  it('leaves a covering page to its own transition', () => {
    mockStore.githubIssuesProjectId = 'project-1';

    expect(workspaceViewTransitionTypes('focus')).toEqual([]);
  });
});

describe('leaving focus mode', () => {
  it('returns to the board it was opened from', () => {
    mockStore.boardView = true;
    switchWorkspaceView('focus');

    switchOutOfFocus();

    expect(workspaceView()).toBe('board');
    expect(mockStore.focusMode).toBe(false);
    expect(mockStore.boardPeek).toBe(false);
  });

  it('returns to the board when focus mode was already on beneath it', () => {
    mockStore.focusMode = true;
    mockStore.boardView = true;
    switchWorkspaceView('focus');

    switchOutOfFocus();

    expect(workspaceView()).toBe('board');
  });

  it('shows a task expanded from the side panel beside the board again', () => {
    mockStore.boardView = true;
    mockStore.boardPeek = true;
    toggleTaskFocusMode('task-1');

    toggleTaskFocusMode('task-1');

    expect(workspaceView()).toBe('board');
    expect(mockStore.boardPeek).toBe(true);
  });

  it('returns to the plan while its project is still selected', () => {
    Object.assign(mockStore, {
      boardView: true,
      kanbanProjectId: 'project-1',
      taskProjectFilter: 'project-1',
    });
    switchWorkspaceView('focus');
    expect(mockStore.kanbanProjectId).toBeNull();

    switchOutOfFocus();

    expect(mockStore.kanbanProjectId).toBe('project-1');
  });

  it('returns to the running tasks when another project was selected meanwhile', () => {
    Object.assign(mockStore, {
      boardView: true,
      kanbanProjectId: 'project-1',
      taskProjectFilter: 'project-1',
    });
    switchWorkspaceView('focus');
    mockStore.taskProjectFilter = 'project-2';

    switchOutOfFocus();

    expect(workspaceView()).toBe('board');
    expect(mockStore.kanbanProjectId).toBeNull();
  });

  it('returns to the board after a task opened from it showed the focus mode beneath', () => {
    mockStore.focusMode = true;
    mockStore.boardView = true;
    // What activating a task from the sidebar does.
    closeProjectPages();
    expect(workspaceView()).toBe('focus');

    switchOutOfFocus();

    expect(workspaceView()).toBe('board');
  });

  it('returns to the board a project page covered', () => {
    mockStore.boardView = true;
    mockStore.githubIssuesProjectId = 'project-1';
    switchWorkspaceView('focus');

    switchOutOfFocus();

    expect(workspaceView()).toBe('board');
    expect(mockStore.githubIssuesProjectId).toBeNull();
  });

  it('still returns to the board after a project page covered focus mode', () => {
    mockStore.boardView = true;
    switchWorkspaceView('focus');
    mockStore.githubIssuesProjectId = 'project-1';
    toggleTaskFocusMode('task-1');
    expect(workspaceView()).toBe('focus');

    switchOutOfFocus();

    expect(workspaceView()).toBe('board');
  });

  it('returns to tiles when opened from tiles, also after an earlier visit from the board', () => {
    mockStore.boardView = true;
    switchWorkspaceView('focus');
    switchWorkspaceView('tiles');
    expect(workspaceView()).toBe('tiles');

    switchWorkspaceView('focus');
    switchOutOfFocus();

    expect(workspaceView()).toBe('tiles');
  });
});

describe('with tiles turned off', () => {
  it('moves from tiles to focus at once', () => {
    setTilesEnabled(false);

    expect(workspaceView()).toBe('focus');
  });

  it('stays in focus without a task to show', () => {
    mockStore.activeTaskId = null;

    setTilesEnabled(false);
    setWorkspaceView('focus');

    expect(workspaceView()).toBe('focus');
  });

  it('leaves focus for the board, and shows focus when the board closes', () => {
    setTilesEnabled(false);

    switchOutOfFocus();
    expect(workspaceView()).toBe('board');
    expect(mocks.withViewTransition).not.toHaveBeenCalled();

    toggleBoardView();
    expect(workspaceView()).toBe('focus');
  });

  it('shows a task expanded from the side panel beside the board again', () => {
    setTilesEnabled(false);
    mockStore.boardView = true;
    mockStore.boardPeek = true;
    toggleTaskFocusMode('task-1');
    expect(workspaceView()).toBe('focus');

    switchOutOfFocus();

    expect(workspaceView()).toBe('board');
    expect(mockStore.boardPeek).toBe(true);
  });

  // Escape closes the board too: reopening it would make a held Escape flip between the two.
  it('has a view for Escape to return to only when focus was opened from the board', () => {
    setTilesEnabled(false);
    expect(focusCoversView()).toBe(false);

    mockStore.boardView = true;
    switchWorkspaceView('focus');
    expect(focusCoversView()).toBe(true);

    switchOutOfFocus();
    toggleBoardView();
    expect(workspaceView()).toBe('focus');
    expect(focusCoversView()).toBe(false);
  });

  it('offers tiles again once turned back on', () => {
    setTilesEnabled(false);
    setTilesEnabled(true);
    expect(focusCoversView()).toBe(true);

    switchOutOfFocus();

    expect(workspaceView()).toBe('tiles');
  });
});

describe('toggleTaskFocusMode', () => {
  it('can focus the document panel before an agent is installed', () => {
    mockStore.activeDocumentProjectId = 'docs';
    toggleTaskFocusMode('doc-agent-docs');
    expect(mockStore.focusMode).toBe(true);
    expect(mockStore.activeTaskId).toBe('doc-agent-docs');
  });
  it('refocuses the last focused task panel when entering focus mode', () => {
    mockStore.focusedPanel['task-1'] = 'notes';

    toggleTaskFocusMode('task-1');

    expect(mockStore.focusMode).toBe(true);
    expect(mocks.setTaskFocusedPanel).toHaveBeenCalledWith('task-1', 'notes');
  });

  it('falls back to the default task panel when there is no remembered focus', () => {
    toggleTaskFocusMode('task-1');

    expect(mocks.setTaskFocusedPanel).toHaveBeenCalledWith('task-1', 'ai-terminal');
    expect(mockStore.focusedPanel['task-1']).toBe('ai-terminal');
  });

  it('leaves focus in an open draft, which focus mode shows instead of the task', () => {
    mockStore.showNewTaskPanel = true;

    toggleTaskFocusMode('task-1');

    expect(mockStore.focusMode).toBe(true);
    expect(mocks.setTaskFocusedPanel).not.toHaveBeenCalled();
  });

  it('does not refocus again when leaving focus mode', () => {
    mockStore.focusMode = true;

    toggleTaskFocusMode('task-1');

    expect(mockStore.focusMode).toBe(false);
    expect(mocks.setTaskFocusedPanel).not.toHaveBeenCalled();
  });

  it('activates the requested task before entering focus mode', () => {
    mockStore.activeTaskId = 'task-1';
    mockStore.focusedPanel['task-2'] = 'changed-files';

    toggleTaskFocusMode('task-2');

    expect(mocks.setActiveTask).toHaveBeenCalledWith('task-2');
    expect(mockStore.activeTaskId).toBe('task-2');
    expect(mocks.setTaskFocusedPanel).toHaveBeenCalledWith('task-2', 'changed-files');
  });
});

describe('panelUserSize', () => {
  it('round-trips set and get', () => {
    setPanelUserSize('task:abc:prompt', 150);
    expect(getPanelUserSize('task:abc:prompt')).toBe(150);
  });

  it('returns undefined for unset keys', () => {
    expect(getPanelUserSize('never-set')).toBeUndefined();
  });

  it('overwrites an existing entry', () => {
    setPanelUserSize('k', 100);
    setPanelUserSize('k', 220);
    expect(getPanelUserSize('k')).toBe(220);
  });

  it('deletes multiple keys in one call and leaves others intact', () => {
    setPanelUserSize('a', 100);
    setPanelUserSize('b', 200);
    setPanelUserSize('c', 300);

    deletePanelUserSize(['a', 'c']);

    expect(getPanelUserSize('a')).toBeUndefined();
    expect(getPanelUserSize('b')).toBe(200);
    expect(getPanelUserSize('c')).toBeUndefined();
  });

  it('is a no-op when called with an empty key list', () => {
    setPanelUserSize('keep', 42);
    expect(() => deletePanelUserSize([])).not.toThrow();
    expect(getPanelUserSize('keep')).toBe(42);
  });
});

describe('task section collapse', () => {
  it('stores 1 under task:${id}:collapsed:${section} and reads back collapsed', () => {
    expect(isTaskSectionCollapsed('task-1', 'notes')).toBe(false);

    setTaskSectionCollapsed('task-1', 'notes', true);

    expect(mockStore.panelUserSize['task:task-1:collapsed:notes']).toBe(1);
    expect(isTaskSectionCollapsed('task-1', 'notes')).toBe(true);
  });

  it('deletes the key on expand, so absence means expanded', () => {
    setTaskSectionCollapsed('task-1', 'shell-section', true);
    setTaskSectionCollapsed('task-1', 'shell-section', false);

    expect(mockStore.panelUserSize['task:task-1:collapsed:shell-section']).toBeUndefined();
    expect(isTaskSectionCollapsed('task-1', 'shell-section')).toBe(false);
  });

  it('keeps sections and tasks independent', () => {
    setTaskSectionCollapsed('task-1', 'changed-files', true);

    expect(isTaskSectionCollapsed('task-1', 'changed-files')).toBe(true);
    expect(isTaskSectionCollapsed('task-1', 'notes')).toBe(false);
    expect(isTaskSectionCollapsed('task-1', 'shell-section')).toBe(false);
    expect(isTaskSectionCollapsed('task-2', 'changed-files')).toBe(false);
  });

  it('rides the same panelUserSize map as the drag pins', () => {
    setPanelUserSize('task:task-1:ai-terminal', 300);
    setTaskSectionCollapsed('task-1', 'notes', true);

    expect(getPanelUserSize('task:task-1:ai-terminal')).toBe(300);
    deletePanelUserSize(['task:task-1:ai-terminal']);
    expect(isTaskSectionCollapsed('task-1', 'notes')).toBe(true);
  });

  it('drops the task panel focus when collapsing the section that holds it', () => {
    mockStore.focusedPanel['task-1'] = 'notes';
    setTaskSectionCollapsed('task-1', 'notes', true);
    expect(mockStore.focusedPanel['task-1']).toBeUndefined();

    mockStore.focusedPanel['task-2'] = 'changed-files';
    setTaskSectionCollapsed('task-2', 'changed-files', true);
    expect(mockStore.focusedPanel['task-2']).toBeUndefined();

    // Collapsing the shell section hides the `shell:N` terminal rows, so focus
    // on one of them is dropped...
    mockStore.focusedPanel['task-1'] = 'shell:0';
    setTaskSectionCollapsed('task-1', 'shell-section', true);
    expect(mockStore.focusedPanel['task-1']).toBeUndefined();

    // ...but the shell toolbar stays visible and in the keyboard grid while
    // the section is collapsed, so focus on it is left where the user put it.
    mockStore.focusedPanel['task-1'] = 'shell-toolbar:1';
    setTaskSectionCollapsed('task-1', 'shell-section', true);
    expect(mockStore.focusedPanel['task-1']).toBe('shell-toolbar:1');
  });

  it('keeps panel focus that belongs elsewhere while a section collapses', () => {
    mockStore.focusedPanel['task-1'] = 'ai-terminal:agent-1';
    setTaskSectionCollapsed('task-1', 'notes', true);
    expect(mockStore.focusedPanel['task-1']).toBe('ai-terminal:agent-1');

    mockStore.focusedPanel['task-1'] = 'notes';
    setTaskSectionCollapsed('task-1', 'shell-section', true);
    expect(mockStore.focusedPanel['task-1']).toBe('notes');

    mockStore.focusedPanel['task-1'] = 'shell-toolbar:0';
    setTaskSectionCollapsed('task-1', 'changed-files', true);
    expect(mockStore.focusedPanel['task-1']).toBe('shell-toolbar:0');
  });
});

describe('setProjectsCollapsed', () => {
  it('clears sidebarFocusedProjectId when collapsing', () => {
    mockStore.projectsCollapsed = false;
    mockStore.sidebarFocusedProjectId = 'project-1';

    setProjectsCollapsed(true);

    expect(mockStore.projectsCollapsed).toBe(true);
    expect(mockStore.sidebarFocusedProjectId).toBeNull();
  });

  it('leaves sidebarFocusedProjectId untouched when expanding', () => {
    mockStore.projectsCollapsed = true;
    mockStore.sidebarFocusedProjectId = null;

    setProjectsCollapsed(false);

    expect(mockStore.projectsCollapsed).toBe(false);
    expect(mockStore.sidebarFocusedProjectId).toBeNull();
  });

  it('is a no-op for focus when collapsing with no project highlighted', () => {
    mockStore.projectsCollapsed = false;
    mockStore.sidebarFocusedProjectId = null;

    setProjectsCollapsed(true);

    expect(mockStore.projectsCollapsed).toBe(true);
    expect(mockStore.sidebarFocusedProjectId).toBeNull();
  });
});

describe('setProjectTasksCollapsed', () => {
  it('collapses only the requested project task group and clears hidden task focus', () => {
    mockStore.sidebarFocusedTaskId = 'task-1';

    setProjectTasksCollapsed('project-1', true);

    expect(mockStore.projects).toEqual([
      { id: 'project-1', tasksCollapsed: true },
      { id: 'project-2' },
    ]);
    expect(mockStore.sidebarFocusedTaskId).toBeNull();
  });

  it('preserves focus when expanding a project task group', () => {
    mockStore.projects[0].tasksCollapsed = true;
    mockStore.sidebarFocusedTaskId = 'task-1';

    setProjectTasksCollapsed('project-1', false);

    expect(mockStore.projects[0].tasksCollapsed).toBe(false);
    expect(mockStore.sidebarFocusedTaskId).toBe('task-1');
  });
});

describe('setArchivedChildrenShown', () => {
  it("folds a coordinator's archived children and moves focus off a hidden one", () => {
    mockStore.tasks['task-2'].coordinatedBy = 'task-1';
    mockStore.tasks['task-2'].collapsed = true;
    mockStore.tasks['task-1'].archivedChildrenShown = true;
    mockStore.sidebarFocusedTaskId = 'task-2';

    setArchivedChildrenShown('task-1', false);

    expect(mockStore.tasks['task-1'].archivedChildrenShown).toBe(false);
    expect(mockStore.sidebarFocusedTaskId).toBe('task-1');
  });

  it('shows archived children and keeps focus', () => {
    mockStore.sidebarFocusedTaskId = 'task-1';

    setArchivedChildrenShown('task-1', true);

    expect(mockStore.tasks['task-1'].archivedChildrenShown).toBe(true);
    expect(mockStore.sidebarFocusedTaskId).toBe('task-1');
  });
});

describe('setTerminalScreenReaderMode', () => {
  it('updates the global terminal accessibility option', () => {
    setTerminalScreenReaderMode(true);

    expect(mockStore.terminalScreenReaderMode).toBe(true);
  });
});
