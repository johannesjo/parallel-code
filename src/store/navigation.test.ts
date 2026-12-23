import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectDefined, type MockStoreHarness } from './test-helpers';

type MockStore = {
  taskProjectFilter?: string | null;
  activeTaskId: string | null;
  githubIssuesProjectId: string | null;
  activeDocumentProjectId: string | null;
  activeAgentId: string | null;
  tasks: Record<
    string,
    {
      id: string;
      agentIds: string[];
      selectedAgentId?: string;
      projectId?: string;
      coordinatedBy?: string;
    }
  >;
  terminals: Record<string, unknown>;
  taskOrder: string[];
  collapsedTaskOrder: string[];
  projects: Array<{ id: string }>;
  focusedPanel: Record<string, string>;
  sidebarFocused: boolean;
  sidebarFocusedProjectId: string | null;
  sidebarFocusedTaskId: string | null;
  newTaskPanelFocused: boolean;
};

let mockStore: MockStore;
const core = vi.hoisted(() => ({
  harness: undefined as MockStoreHarness<MockStore> | undefined,
}));

vi.mock('./core', async () => {
  const { createMockStoreHarness } = await import('./test-helpers');
  core.harness = createMockStoreHarness<MockStore>({} as MockStore);
  return core.harness.moduleMock();
});

vi.mock('./focus', () => ({}));
vi.mock('./notification', () => ({ showNotification: vi.fn() }));
vi.mock('./projects', () => ({ pickAndAddProject: vi.fn() }));
vi.mock('./tasks', () => ({ reorderTaskInTileOrder: vi.fn() }));
// DOM focus is exercised in navigation.client.test.tsx; here, where there is no
// document, only whether focus is requested is observed. The gates stay real.
vi.mock('./focused-panel', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./focused-panel')>()),
  scheduleTaskFocus: vi.fn(),
  setTaskFocusedPanel: vi.fn(),
}));

import {
  activateTaskFromPointer,
  jumpToTask,
  moveActiveTask,
  openNewTaskDraft,
  setActiveTask,
} from './navigation';
import {
  isPanelFocused,
  registerFocusFn,
  scheduleTaskFocus,
  unregisterFocusFn,
} from './focused-panel';
import { wasTaskOpened } from './opened-tasks';
import { reorderTaskInTileOrder } from './tasks';

beforeEach(() => {
  const harness = expectDefined(core.harness, 'mock store harness');
  mockStore = harness.reset({
    activeTaskId: null,
    githubIssuesProjectId: null,
    activeDocumentProjectId: null,
    activeAgentId: null,
    tasks: {
      'task-1': { id: 'task-1', agentIds: ['agent-a'] },
      'task-2': { id: 'task-2', agentIds: ['agent-b'] },
      'task-3': { id: 'task-3', agentIds: ['agent-c'] },
    },
    terminals: {},
    taskOrder: ['task-1', 'task-2', 'task-3'],
    collapsedTaskOrder: [],
    projects: [],
    focusedPanel: {},
    sidebarFocused: false,
    sidebarFocusedProjectId: null,
    sidebarFocusedTaskId: null,
    newTaskPanelFocused: false,
  });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('moveActiveTask', () => {
  it.each([
    ['right', 'task-1', 'task-1', 1],
    ['left', 'task-3', 'task-3', 0],
  ] as const)(
    'moves %s past tasks hidden by the project filter',
    (direction, activeId, movedId, target) => {
      mockStore.projects = [{ id: 'a' }, { id: 'b' }];
      mockStore.taskProjectFilter = 'a';
      mockStore.tasks['task-1'].projectId = 'a';
      mockStore.tasks['task-2'].projectId = 'b';
      mockStore.tasks['task-3'].projectId = 'a';
      mockStore.activeTaskId = activeId;
      moveActiveTask(direction);
      expect(reorderTaskInTileOrder).toHaveBeenCalledWith(movedId, target);
    },
  );

  it('moves a coordinated child with its block past the neighbouring tile', () => {
    mockStore.tasks['task-3'].coordinatedBy = 'task-2';
    mockStore.activeTaskId = 'task-3';
    moveActiveTask('left');
    // Before task-1, counted with only the active child removed.
    expect(reorderTaskInTileOrder).toHaveBeenCalledWith('task-3', 0);
  });

  it('moves a task right past a whole coordinator block', () => {
    mockStore.tasks['task-3'].coordinatedBy = 'task-2';
    mockStore.activeTaskId = 'task-1';
    moveActiveTask('right');
    // After task-3, the block's last tile, counted with task-1 removed.
    expect(reorderTaskInTileOrder).toHaveBeenCalledWith('task-1', 2);
  });

  it('does not move a coordinator block that already ends the row', () => {
    mockStore.tasks['task-3'].coordinatedBy = 'task-2';
    mockStore.activeTaskId = 'task-2';
    moveActiveTask('right');
    expect(reorderTaskInTileOrder).not.toHaveBeenCalled();
  });

  it('does not reorder the previous task while the new-task panel is focused', () => {
    mockStore.activeTaskId = 'task-2';
    mockStore.newTaskPanelFocused = true;

    moveActiveTask('right');

    expect(reorderTaskInTileOrder).not.toHaveBeenCalled();
  });
});

describe('jumpToTask', () => {
  it('selects the document after coding panels even with no document agent installed', () => {
    mockStore.activeDocumentProjectId = 'docs';
    jumpToTask(3);
    expect(mockStore.activeTaskId).toBe('doc-agent-docs');
    expect(mockStore.activeAgentId).toBeNull();
    jumpToTask(0);
    expect(mockStore.activeTaskId).toBe('task-1');
    expect(mockStore.activeDocumentProjectId).toBe('docs');
  });
  it('switches to the task at the given 0-based index', () => {
    jumpToTask(1);
    expect(mockStore.activeTaskId).toBe('task-2');
  });

  it('switches to the first task with index 0', () => {
    jumpToTask(0);
    expect(mockStore.activeTaskId).toBe('task-1');
  });

  it('switches to the last task with index matching last position', () => {
    jumpToTask(2);
    expect(mockStore.activeTaskId).toBe('task-3');
  });

  it('does nothing when index is out of bounds', () => {
    mockStore.activeTaskId = 'task-1';
    jumpToTask(9);
    expect(mockStore.activeTaskId).toBe('task-1');
  });

  it("moves the sidebar's mark along and gives its list the keyboard", () => {
    const focusList = vi.fn();
    registerFocusFn('sidebar', focusList);
    mockStore.sidebarFocused = true;
    jumpToTask(1);
    unregisterFocusFn('sidebar');
    expect(mockStore.sidebarFocusedTaskId).toBe('task-2');
    expect(focusList).toHaveBeenCalledOnce();
  });

  it('sets activeAgentId to first agent of the target task', () => {
    jumpToTask(1);
    expect(mockStore.activeAgentId).toBe('agent-b');
  });

  it('preserves activeAgentId when it already belongs to the target task', () => {
    mockStore.tasks['task-2'].agentIds = ['agent-b', 'agent-b2'];
    mockStore.activeAgentId = 'agent-b2';
    jumpToTask(1);
    expect(mockStore.activeAgentId).toBe('agent-b2');
  });

  it('prefers the focused AI pane when switching back to a multi-agent task', () => {
    mockStore.tasks['task-1'].agentIds = ['agent-a', 'agent-a2'];
    mockStore.activeTaskId = 'task-2';
    mockStore.activeAgentId = 'agent-b';
    mockStore.focusedPanel['task-1'] = 'ai-terminal:agent-a2';

    jumpToTask(0);

    expect(mockStore.activeTaskId).toBe('task-1');
    expect(mockStore.activeAgentId).toBe('agent-a2');
  });

  it('restores the per-task selected agent when focus is on a non-agent panel', () => {
    mockStore.tasks['task-1'].agentIds = ['agent-a', 'agent-a2'];
    mockStore.tasks['task-1'].selectedAgentId = 'agent-a2';
    mockStore.activeTaskId = 'task-2';
    mockStore.activeAgentId = 'agent-b';
    mockStore.focusedPanel['task-1'] = 'prompt';

    jumpToTask(0);

    expect(mockStore.activeTaskId).toBe('task-1');
    expect(mockStore.activeAgentId).toBe('agent-a2');
  });

  it('indexes taskOrder, not collapsed tasks', () => {
    // Collapsed tasks live in collapsedTaskOrder and must not be reachable
    // by index — the user can't see them, so jumping there would surprise.
    mockStore.taskOrder = ['task-1', 'task-2'];
    mockStore.collapsedTaskOrder = ['task-3'];
    jumpToTask(2);
    expect(mockStore.activeTaskId).toBe(null);
  });

  it('moves the sidebar focus outline when jumping while the sidebar is focused', () => {
    mockStore.activeTaskId = 'task-1';
    mockStore.sidebarFocused = true;
    mockStore.sidebarFocusedTaskId = 'task-1';
    mockStore.sidebarFocusedProjectId = 'project-1';

    jumpToTask(2);

    expect(mockStore.activeTaskId).toBe('task-3');
    expect(mockStore.sidebarFocusedTaskId).toBe('task-3');
    expect(mockStore.sidebarFocusedProjectId).toBe(null);
  });
});

// `sidebarFocused` gates every panel: while it is set, `isPanelFocused` is false
// and `scheduleTaskFocus` will not move DOM focus. A click into a column is the
// user leaving the sidebar; a keyboard jump is not.
describe('activateTaskFromPointer', () => {
  const panel = 'ai-terminal:agent-b';

  beforeEach(() => {
    mockStore.activeTaskId = 'task-1';
    mockStore.sidebarFocused = true;
    mockStore.focusedPanel = { 'task-2': panel };
  });

  it('setActiveTask leaves sidebarFocused set (keyboard jumps rely on it)', () => {
    setActiveTask('task-2');
    expect(mockStore.activeTaskId).toBe('task-2');
    // The user chose it, which a scheduled run's Close if nothing changed respects.
    expect(wasTaskOpened('task-2')).toBe(true);
    expect(isPanelFocused('task-2', panel)).toBe(false);
  });

  it('activates the column and hands it focus', () => {
    activateTaskFromPointer('task-2');
    expect(mockStore.activeTaskId).toBe('task-2');
    expect(mockStore.sidebarFocused).toBe(false);
    expect(isPanelFocused('task-2', panel)).toBe(true);
  });

  // Nothing about the selection changes here, so no focus effect runs again; the
  // activation has to request focus itself.
  it('clears the sidebar gate and requests focus when the column is already active', () => {
    mockStore.activeTaskId = 'task-2';
    activateTaskFromPointer('task-2');
    expect(isPanelFocused('task-2', panel)).toBe(true);
    expect(scheduleTaskFocus).toHaveBeenCalledWith('task-2', panel);
  });

  it('requests no focus itself when switching to another column', () => {
    activateTaskFromPointer('task-2');
    expect(scheduleTaskFocus).not.toHaveBeenCalled();
  });

  it('requests no focus when the sidebar did not have it', () => {
    mockStore.sidebarFocused = false;
    mockStore.activeTaskId = 'task-2';
    activateTaskFromPointer('task-2');
    expect(scheduleTaskFocus).not.toHaveBeenCalled();
  });

  it('leaves the sidebar focused when the id is not something setActiveTask accepts', () => {
    activateTaskFromPointer('no-such-task');
    expect(mockStore.activeTaskId).toBe('task-1');
    expect(mockStore.sidebarFocused).toBe(true);
  });

  it('keeps keyboard jumps on the sidebar, as they were', () => {
    jumpToTask(1);
    expect(mockStore.sidebarFocused).toBe(true);
  });
});

describe('issue page navigation', () => {
  it('returns to the workspace even when selecting the already active task', () => {
    mockStore.activeTaskId = 'task-1';
    mockStore.githubIssuesProjectId = 'project';
    setActiveTask('task-1');
    expect(mockStore.githubIssuesProjectId).toBeNull();
    expect(mockStore.activeTaskId).toBe('task-1');
  });

  it('keeps the issue page open when its own agent panel selects an agent', () => {
    mockStore.activeTaskId = 'task-1';
    mockStore.githubIssuesProjectId = 'project';
    mockStore.tasks['gh-agent-project'] = {
      id: 'gh-agent-project',
      agentIds: ['gh-agent-project'],
    };
    setActiveTask('gh-agent-project');
    expect(mockStore.githubIssuesProjectId).toBe('project');
    expect(mockStore.activeTaskId).toBe('task-1');
  });

  it('keeps the issue page open for an invalid task target', () => {
    mockStore.githubIssuesProjectId = 'project';
    setActiveTask('missing');
    expect(mockStore.githubIssuesProjectId).toBe('project');
  });
});

describe('openNewTaskDraft', () => {
  type DraftStore = MockStore & {
    showNewTaskPanel: boolean;
    newTaskDropUrl: string | null;
    newTaskPrefillPrompt: unknown;
  };
  const draftStore = () => mockStore as DraftStore;
  beforeEach(() => {
    Object.assign(mockStore, {
      projects: [{ id: 'p1' }],
      showNewTaskPanel: false,
      newTaskDropUrl: 'https://example.com/dropped',
      newTaskPrefillPrompt: null,
    });
  });

  it('opens the panel filled in, and leaves the name to be made from the prompt', () => {
    expect(openNewTaskDraft({ prompt: 'Fix the login page', projectId: 'p1' })).toBe(true);
    expect(draftStore().showNewTaskPanel).toBe(true);
    expect(draftStore().newTaskDropUrl).toBeNull();
    expect(draftStore().newTaskPrefillPrompt).toEqual({
      prompt: 'Fix the login page',
      name: '',
      projectId: 'p1',
    });
  });

  it('keeps a draft that is already open, with what was typed in it, and says so', () => {
    draftStore().showNewTaskPanel = true;
    expect(openNewTaskDraft({ prompt: 'Something else', projectId: null })).toBe(false);
    expect(draftStore().showNewTaskPanel).toBe(true);
    expect(draftStore().newTaskPrefillPrompt).toBeNull();
    expect(draftStore().newTaskDropUrl).toBe('https://example.com/dropped');
  });

  it('leaves no prompt behind for a later form when there is no project to open it on', () => {
    draftStore().projects = [];
    openNewTaskDraft({ prompt: 'From a page', projectId: null });
    expect(draftStore().showNewTaskPanel).toBe(false);
    expect(draftStore().newTaskPrefillPrompt).toBeNull();
  });
});
