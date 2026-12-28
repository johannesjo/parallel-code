import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import { CANVAS_INSTRUCTIONS } from '../../electron/shared/canvas-view';
import { expectDefined, type MockStoreHarness } from './test-helpers';
import { showNotification } from './notification';

// Hoisted so these refs are available both in vi.mock() factories and in test bodies.
const { mockInvoke, mockIsAgentBracketedPasteEnabled, mockRefreshBranchFacts, mockSaveState } =
  vi.hoisted(() => ({
    mockInvoke: vi.fn(),
    mockRefreshBranchFacts: vi.fn(),
    mockIsAgentBracketedPasteEnabled: vi.fn(),
    mockSaveState: vi.fn(),
  }));
const core = vi.hoisted(() => ({
  harness: undefined as
    | MockStoreHarness<{
        tasks: Record<string, MockTask>;
        agents: Record<string, unknown>;
        taskOrder: string[];
        collapsedTaskOrder: string[];
        projects: { id: string; path: string; tasksCollapsed?: boolean }[];
        availableAgents: unknown[];
        preferUiMode: boolean;
        disableClaudeUiMode: boolean;
      }>
    | undefined,
}));

// ─── Coordinator test infrastructure ─────────────────────────────────────────

type MockTask = {
  controlledBy?: 'coordinator' | 'human';
  coordinatedBy?: string;
  agentIds: string[];
  shellAgentIds: string[];
  agentSessionIds?: Record<string, string>;
  [key: string]: unknown;
};

let mockTasks: Record<string, MockTask> = {};
let mockAgents: Record<string, unknown> = {};
let mockTaskOrder: string[] = [];
let mockCollapsedTaskOrder: string[] = [];
let mockProjects: {
  id: string;
  path: string;
  tasksCollapsed?: boolean;
  terminalBookmarks?: { id: string; command: string }[];
  foreignBranches?: string[];
}[] = [];
let mockAgentEnvFiles: Record<string, string> = {};
const ipcHandlers = new Map<string, (data: unknown) => void>();

// ─── Mocks ───────────────────────────────────────────────────────────────────

vi.mock('../lib/ipc', () => ({ Channel: vi.fn(), invoke: mockInvoke }));
vi.mock('./notification', () => ({ NOTIFICATION_ERROR_MS: 10_000, showNotification: vi.fn() }));

vi.mock('./core', async () => {
  const { createMockStoreHarness } = await import('./test-helpers');
  core.harness = createMockStoreHarness({
    get tasks() {
      return mockTasks;
    },
    set tasks(next) {
      mockTasks = next;
    },
    get agents() {
      return mockAgents;
    },
    set agents(next) {
      mockAgents = next;
    },
    get taskOrder() {
      return mockTaskOrder;
    },
    set taskOrder(next) {
      mockTaskOrder = next;
    },
    get collapsedTaskOrder() {
      return mockCollapsedTaskOrder;
    },
    set collapsedTaskOrder(next) {
      mockCollapsedTaskOrder = next;
    },
    get projects() {
      return mockProjects;
    },
    set projects(next) {
      mockProjects = next;
    },
    availableAgents: [],
    taskSplitMode: {},
    preferUiMode: false,
    disableClaudeUiMode: false,
    get agentEnvFiles() {
      return mockAgentEnvFiles;
    },
    set agentEnvFiles(next) {
      mockAgentEnvFiles = next;
    },
  });
  return core.harness.moduleMock({ cleanupPanelEntries: vi.fn() });
});

vi.mock('./persistence', () => ({ saveState: mockSaveState }));
vi.mock('./app-facts', () => ({ refreshBranchFacts: mockRefreshBranchFacts }));
vi.mock('./focus', () => ({ setTaskFocusedPanel: vi.fn() }));
vi.mock('./projects', () => ({
  getProject: vi.fn(),
  getProjectPath: vi.fn(),
  getProjectBranchPrefix: vi.fn(),
  isProjectMissing: vi.fn(),
}));
vi.mock('../lib/bookmarks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/bookmarks')>()),
  setPendingShellCommand: vi.fn(),
}));
// No close animation: a closed task leaves the store on a 0ms timer, which the
// top-level afterEach drains, so it cannot delete the next test's same-id task.
vi.mock('../lib/reducedMotion', () => ({ prefersMotion: () => false }));
vi.mock('./taskStatus', () => ({
  markAgentSpawned: vi.fn(),
  markAgentBusy: vi.fn(),
  clearAgentActivity: vi.fn(),
  clearTaskGitStatusTracking: vi.fn(),
  isAgentBracketedPasteEnabled: mockIsAgentBracketedPasteEnabled,
  isAgentIdle: vi.fn(),
  rescheduleTaskStatusPolling: vi.fn(),
}));
vi.mock('./completion', () => ({
  recordMergedLines: vi.fn(),
  recordTaskMerged: vi.fn(),
}));
vi.mock('../lib/log', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/log')>()),
  warn: vi.fn(),
}));
vi.mock('../lib/clean-task-name', () => ({ cleanTaskName: vi.fn() }));
vi.mock('./sidebar-order', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sidebar-order')>();
  return {
    ...actual,
    getCoordinatorChildren: vi.fn(),
  };
});
vi.mock('../lib/github-url', async (importOriginal) => ({
  parseGitHubUrl: vi.fn(
    (await importOriginal<typeof import('../lib/github-url')>()).parseGitHubUrl,
  ),
  taskNameFromGitHubUrl: vi.fn(),
}));
vi.mock('./superProductivity', () => ({
  armSpCompletion: vi.fn(),
  disarmSpCompletion: vi.fn(),
  fireSpCompletion: vi.fn(),
  onTaskRenamed: vi.fn(),
}));
vi.mock('./library', () => ({
  armLibraryOutcome: vi.fn(),
  disarmLibraryOutcome: vi.fn(),
  fireLibrarySnapshot: vi.fn(),
}));

vi.mock('./memory', () => ({ memoryForFirstPrompt: vi.fn(async () => '') }));

vi.stubGlobal('window', {
  electron: {
    ipcRenderer: {
      on: (_channel: string, handler: (data: unknown) => void) => {
        ipcHandlers.set(_channel, handler);
        return () => ipcHandlers.delete(_channel);
      },
    },
  },
});

import {
  createTask,
  createImportedTask,
  initMCPListeners,
  collapseTask,
  uncollapseTask,
  closeTask,
  keepTaskAfterMerge,
  mergeTask,
  retryCloseTask,
  pushTask,
  sendPrompt,
  setLastPrompt,
  pasteDelayMs,
  setTaskTerminalInputPendingFromQuestion,
  clearTerminalInputPendingFromQuestion,
  markTaskMcpPending,
  markTaskMcpReady,
  markTaskMcpError,
  retryTaskMcpStartup,
  clearTaskLandingReview,
  toggleAITerminalLayout,
  reorderTaskVisually,
  createAgentRecord,
  selectActiveNeighborAfterRemoval,
  updateTaskName,
  forgetTask,
  runBookmarkInTask,
  spawnProgramForTask,
  spawnShellForTask,
  startRunInTask,
  stopRunInTask,
  closeShell,
} from './tasks';
import {
  markTaskUserActivity,
  setTaskControl,
  setTaskPromptDraftActive,
  setTaskTerminalInputPending,
} from './task-input';
import { cancelTaskGit, taskGitWork } from './task-git';
import {
  consumePendingRunScript,
  forgetRunShells,
  noteRunShellExit,
  runShellId,
  runState,
} from './runs';
import {
  armSpCompletion,
  disarmSpCompletion,
  fireSpCompletion,
  onTaskRenamed,
} from './superProductivity';
import { armLibraryOutcome, disarmLibraryOutcome, fireLibrarySnapshot } from './library';
import { memoryForFirstPrompt } from './memory';
import { updateTaskBranch } from './task-branch';
import { isTaskDone } from './task-done';
import type { Task } from './types';
import { getCoordinatorChildren } from './sidebar-order';
import { recordMergedLines, recordTaskMerged } from './completion';
import {
  clearAgentActivity,
  clearTaskGitStatusTracking,
  isAgentIdle,
  markAgentSpawned,
  rescheduleTaskStatusPolling,
} from './taskStatus';
import { agentPublication, recordAgentPublication } from './reasoning-activity';
import { saveState } from './persistence';
import { flagProjectChatDecision, projectChatDecision } from './project-chat-decision';
import { MAX_PROMPT_HISTORY } from '../lib/prompt-history';
import { getProject, getProjectBranchPrefix, getProjectPath, isProjectMissing } from './projects';
import * as worktreeSetup from './worktree-setup';
import {
  consumePendingSetupScript,
  forgetSetupShells,
  noteSetupShellExit,
  setupShellState,
} from './worktree-setup';
const mockSetStore = expectDefined(core.harness, 'mock store harness').setStore;

// ─── Coordinator listener setup ───────────────────────────────────────────────

initMCPListeners();
const taskCreatedHandler = ipcHandlers.get('mcp_task_created');
if (!taskCreatedHandler) throw new Error('mcp_task_created handler not registered');
const taskStateSyncHandler = ipcHandlers.get('mcp_task_state_sync');
if (!taskStateSyncHandler) throw new Error('mcp_task_state_sync handler not registered');

describe('task record helpers', () => {
  const agentDef = {
    id: 'agent-def',
    name: 'Claude',
    command: 'claude',
    args: [],
    resume_args: [],
    skip_permissions_args: [],
    description: 'Claude',
  };

  it('creates running agent records with default state', () => {
    expect(createAgentRecord({ id: 'agent-1', taskId: 'task-1', def: agentDef })).toEqual({
      id: 'agent-1',
      taskId: 'task-1',
      def: agentDef,
      resumed: false,
      status: 'running',
      exitCode: null,
      signal: null,
      lastOutput: [],
      generation: 0,
      attachExisting: undefined,
      spawnDelayMs: undefined,
    });
  });

  it('preserves resume and attachment metadata on agent records', () => {
    expect(
      createAgentRecord({
        id: 'agent-1',
        taskId: 'task-1',
        def: agentDef,
        resumed: true,
        attachExisting: true,
        spawnDelayMs: 250,
      }),
    ).toMatchObject({
      resumed: true,
      attachExisting: true,
      spawnDelayMs: 250,
    });
  });

  it.each([
    { order: ['task-1', 'task-2', 'task-3'], removedTaskId: 'task-1', expected: 'task-2' },
    { order: ['task-1', 'task-2', 'task-3'], removedTaskId: 'task-2', expected: 'task-1' },
    { order: ['task-1', 'task-2', 'task-3'], removedTaskId: 'task-3', expected: 'task-2' },
    { order: ['task-1'], removedTaskId: 'task-1', expected: null },
  ])(
    'selects $expected after removing $removedTaskId from $order',
    ({ order, removedTaskId, expected }) => {
      expect(selectActiveNeighborAfterRemoval(order, removedTaskId)).toBe(expected);
    },
  );
});

afterEach(async () => {
  // Timers of equal delay fire in order, so pending task removals run first.
  await new Promise((resolve) => setTimeout(resolve, 0));
});

beforeEach(() => {
  vi.clearAllMocks();
  const harness = expectDefined(core.harness, 'mock store harness');
  harness.reset(harness.state());
  mockTasks = {};
  mockAgents = {};
  mockTaskOrder = [];
  mockCollapsedTaskOrder = [];
  mockProjects = [];
  mockAgentEnvFiles = {};
  mockInvoke.mockResolvedValue(undefined);
  mockSaveState.mockResolvedValue(undefined);
});

describe('task removal beside the board', () => {
  const state = () =>
    expectDefined(core.harness, 'mock store harness').state() as unknown as Record<string, unknown>;
  beforeEach(() => {
    mockTasks.shown = { agentIds: [], shellAgentIds: [] };
    mockTasks.other = { agentIds: [], shellAgentIds: [] };
    mockTaskOrder.push('shown', 'other');
    Object.assign(state(), {
      activeTaskId: 'shown',
      boardView: true,
      boardPeek: true,
      taskGitStatus: {},
    });
  });

  it('closes the side panel when the task it shows goes', () => {
    forgetTask('shown', []);
    expect(state().boardPeek).toBe(false);
  });

  it('stops the plan watcher and activity tracking of a hidden task', () => {
    forgetTask('other', ['agent-1']);
    expect(mockInvoke).toHaveBeenCalledWith(IPC.StopPlanWatcher, { taskId: 'other' });
    expect(clearAgentActivity).toHaveBeenCalledWith('agent-1');
  });

  it('keeps the side panel when another task goes', () => {
    forgetTask('other', []);
    expect(state().boardPeek).toBe(true);
  });

  it('closes the task beside the Visualizations view when that task goes, not another', () => {
    Object.assign(state(), { showVisualizations: true, vizSidePanel: true });
    forgetTask('other', []);
    expect(state().vizSidePanel).toBe(true);
    forgetTask('shown', []);
    expect(state().vizSidePanel).toBe(false);
  });

  it('closes the task beside the Visualizations view when that task is archived', async () => {
    Object.assign(state(), { showVisualizations: true, vizSidePanel: true });
    await collapseTask('shown');
    expect(state().activeTaskId).toBe('other');
    expect(state().vizSidePanel).toBe(false);
  });

  it('keeps suggestions the user never answered as board ideas', () => {
    const suggestion = { id: 'suggestion_ab12cd34', createdAt: 1, tldr: 'Why.' };
    Object.assign(mockTasks.shown, {
      projectId: 'p1',
      taskSuggestions: [
        { ...suggestion, title: 'Fix badge', prompt: 'Edit README.md.', status: 'pending' },
        {
          ...suggestion,
          id: 'suggestion_00000001',
          title: 'Gone',
          prompt: '',
          status: 'dismissed',
        },
      ],
    });
    state().taskIdeas = [{ id: 'old', text: 'Older idea', projectId: null, createdAt: 0 }];
    forgetTask('shown', []);
    expect(state().taskIdeas).toEqual([
      {
        // The suggestion's own, so one that starts later can remove it.
        id: 'suggestion_ab12cd34',
        text: 'Fix badge\n\nEdit README.md.',
        projectId: 'p1',
        createdAt: expect.any(Number),
      },
      { id: 'old', text: 'Older idea', projectId: null, createdAt: 0 },
    ]);
  });
});

describe('updateTaskBranch', () => {
  it('clears an inferred PR URL when the branch changes', () => {
    mockTasks['task-1'] = {
      agentIds: [],
      shellAgentIds: [],
      branchName: 'task/old',
      prUrl: 'https://github.com/acme/app/pull/12',
    };

    updateTaskBranch('task-1', 'task/new');

    expect(mockTasks['task-1'].branchName).toBe('task/new');
    expect(mockTasks['task-1'].prUrl).toBeUndefined();
  });

  it('keeps the inferred PR URL when the branch name is unchanged', () => {
    mockTasks['task-1'] = {
      agentIds: [],
      shellAgentIds: [],
      branchName: 'task/same',
      prUrl: 'https://github.com/acme/app/pull/12',
    };

    updateTaskBranch('task-1', 'task/same');

    expect(mockTasks['task-1'].prUrl).toBe('https://github.com/acme/app/pull/12');
  });
});

describe('reorderTaskVisually', () => {
  it('resolves the drop index among the rows shown, leaving the folded ones in place', () => {
    mockProjects = [
      { id: 'project-hidden', path: '/hidden', tasksCollapsed: true },
      { id: 'project-visible', path: '/visible' },
    ];
    mockTasks = {
      hidden: { projectId: 'project-hidden', agentIds: [], shellAgentIds: [] },
      first: { projectId: 'project-visible', agentIds: [], shellAgentIds: [] },
      second: { projectId: 'project-visible', agentIds: [], shellAgentIds: [] },
    };
    mockTaskOrder = ['hidden', 'first', 'second'];
    vi.mocked(getCoordinatorChildren).mockReturnValue({ active: [], collapsed: [] });

    reorderTaskVisually(['first', 'second'], 'first', 1);

    expect(mockTaskOrder).toEqual(['hidden', 'second', 'first']);
  });
});

describe('toggleAITerminalLayout', () => {
  it('flips an unset (split) layout to tabs and back', () => {
    mockTasks['task-1'] = { agentIds: ['a', 'b'], shellAgentIds: [] };

    toggleAITerminalLayout('task-1');
    expect(mockTasks['task-1'].aiTerminalLayout).toBe('tabs');

    toggleAITerminalLayout('task-1');
    expect(mockTasks['task-1'].aiTerminalLayout).toBe('split');
  });

  it('is a no-op for an unknown task', () => {
    toggleAITerminalLayout('missing');
    expect(mockTasks['missing']).toBeUndefined();
  });
});

// ─── Coordinator tests ────────────────────────────────────────────────────────

const baseEvent = {
  taskId: 'sub-task-1',
  name: 'Sub Task',
  projectId: 'proj-1',
  branchName: 'task/sub-task-1',
  worktreePath: '/repo/.worktrees/sub-task-1',
  agentId: 'agent-sub-1',
  coordinatorTaskId: 'coordinator-1',
  mcpLaunchArgs: ['--config', 'mcp_servers.parallel-code={ command = "node" }'],
};

describe('coordinator controlledBy state machine (item 9: UI disabled-state regression tests)', () => {
  it('9a: sub-task created via MCP starts with controlledBy: coordinator (not undefined)', () => {
    taskCreatedHandler(baseEvent);
    expect(mockTasks['sub-task-1'].controlledBy).toBe('coordinator');
  });

  it('9b: manually added task without coordinatorMode starts with controlledBy undefined', () => {
    mockTasks['plain-task'] = {
      agentIds: ['agent-plain'],
      shellAgentIds: [],
    };
    expect(mockTasks['plain-task'].controlledBy).toBeUndefined();
  });

  it('9c: setTaskControl transitions controlledBy to human', () => {
    taskCreatedHandler(baseEvent);
    expect(mockTasks['sub-task-1'].controlledBy).toBe('coordinator');
    setTaskControl('sub-task-1', 'human');
    expect(mockTasks['sub-task-1'].controlledBy).toBe('human');
  });

  it('9c: setTaskControl transitions controlledBy back to coordinator', () => {
    taskCreatedHandler(baseEvent);
    setTaskControl('sub-task-1', 'human');
    setTaskControl('sub-task-1', 'coordinator');
    expect(mockTasks['sub-task-1'].controlledBy).toBe('coordinator');
  });

  it('9d: setTaskControl is a no-op for unknown taskId (no crash)', () => {
    expect(() => setTaskControl('nonexistent-task', 'human')).not.toThrow();
    expect(mockInvoke).not.toHaveBeenCalledWith(IPC.MCP_ControlChanged, expect.anything());
  });

  it('rolls back sub-task control when backend acknowledgement fails', async () => {
    taskCreatedHandler(baseEvent);
    mockInvoke.mockRejectedValueOnce(new Error('coordinator missing'));

    setTaskControl('sub-task-1', 'human');
    expect(mockTasks['sub-task-1'].controlledBy).toBe('human');

    await Promise.resolve();
    await Promise.resolve();

    expect(mockTasks['sub-task-1'].controlledBy).toBe('coordinator');
    expect(mockSaveState).toHaveBeenCalledTimes(1);
  });

  it('persists sub-task control only after backend acknowledgement succeeds', async () => {
    taskCreatedHandler(baseEvent);

    setTaskControl('sub-task-1', 'human');
    expect(mockSaveState).not.toHaveBeenCalled();

    await Promise.resolve();
    await Promise.resolve();

    expect(mockTasks['sub-task-1'].controlledBy).toBe('human');
    expect(mockInvoke).toHaveBeenCalledWith(IPC.MCP_ControlChanged, {
      taskId: 'sub-task-1',
      controlledBy: 'human',
    });
    expect(mockSaveState).toHaveBeenCalledTimes(1);
  });

  it('9e: removing a coordinator task leaves no entry in mockTasks', () => {
    mockTasks['coordinator-task'] = {
      agentIds: ['agent-coord'],
      shellAgentIds: [],
      controlledBy: 'coordinator',
    };
    mockTaskOrder.push('coordinator-task');
    expect(mockTasks['coordinator-task'].controlledBy).toBe('coordinator');

    delete mockTasks['coordinator-task'];
    const idx = mockTaskOrder.indexOf('coordinator-task');
    if (idx !== -1) mockTaskOrder.splice(idx, 1);

    const hasActiveCoordinator = Object.values(mockTasks).some(
      (t) => (t as MockTask & { coordinatorMode?: boolean }).coordinatorMode,
    );
    expect(hasActiveCoordinator).toBe(false);
    expect(mockTasks['coordinator-task']).toBeUndefined();
  });
});

describe('MCP_TaskCreated IPC handler', () => {
  it('ignores duplicate task-created events without resetting spawn state', () => {
    taskCreatedHandler(baseEvent);
    taskCreatedHandler(baseEvent);

    expect(mockTaskOrder).toEqual(['sub-task-1']);
    expect(markAgentSpawned).toHaveBeenCalledTimes(1);
    expect(rescheduleTaskStatusPolling).toHaveBeenCalledTimes(1);
  });

  it('sets controlledBy to coordinator on the new sub-task', () => {
    taskCreatedHandler(baseEvent);
    expect(mockTasks['sub-task-1'].controlledBy).toBe('coordinator');
  });

  it('sets coordinatedBy to the coordinator task ID', () => {
    taskCreatedHandler(baseEvent);
    expect(mockTasks['sub-task-1'].coordinatedBy).toBe('coordinator-1');
  });

  it('stores MCP launch args so coordinated subtasks respawn with MCP configured', () => {
    taskCreatedHandler(baseEvent);
    expect(mockTasks['sub-task-1'].mcpLaunchArgs).toEqual(baseEvent.mcpLaunchArgs);
  });

  it('stores the backend-owned initial prompt for display and restart hydration', () => {
    taskCreatedHandler({ ...baseEvent, prompt: 'do the work' });
    expect(mockTasks['sub-task-1'].initialPrompt).toBe('do the work');
  });

  it('preserves completion metadata when adopting an existing backend task', () => {
    const completion = {
      id: '11111111-1111-4111-8111-111111111111',
      completedAt: '2026-09-26T10:00:00.000Z',
      reviewRevision: 4,
      snapshotState: 'unknown',
      result: { summary: 'Already completed' },
    };
    // A completion sync can arrive while native startup has not adopted the task yet.
    taskStateSyncHandler({
      taskId: baseEvent.taskId,
      completion,
      signalDoneReceived: true,
      signalDoneAt: completion.completedAt,
      signalDoneConsumed: true,
    });
    expect(mockTasks[baseEvent.taskId]).toBeUndefined();
    taskCreatedHandler({
      ...baseEvent,
      completion,
      reviewRevision: 4,
      signalDoneReceived: true,
      signalDoneAt: completion.completedAt,
      signalDoneConsumed: true,
    });
    expect(mockTasks['sub-task-1'].completion).toEqual(completion);
    expect(mockTasks['sub-task-1'].reviewRevision).toBe(4);
    expect(mockTasks['sub-task-1'].signalDoneReceived).toBe(true);
    expect(mockTasks['sub-task-1'].signalDoneAt).toBe(completion.completedAt);
    expect(mockTasks['sub-task-1'].signalDoneConsumed).toBe(true);
    taskCreatedHandler(baseEvent);
    expect(mockTasks['sub-task-1'].completion).toEqual(completion);
  });

  it("opens a setup terminal with the project's setup script, once per sub-task", () => {
    vi.mocked(getProject).mockReturnValueOnce({
      id: 'proj-1',
      path: '/repo',
      worktreeSetupScript: 'npm ci',
    } as never);
    taskCreatedHandler(baseEvent);
    taskCreatedHandler(baseEvent);
    const shellIds = mockTasks['sub-task-1'].shellAgentIds;
    expect(shellIds).toHaveLength(1);
    expect(consumePendingSetupScript(shellIds[0])).toBe('npm ci');
    forgetSetupShells(shellIds);
  });

  it("skips the setup terminal for a Docker coordinator's sub-task", () => {
    // Its setup shell once ran on the host; see the shortcut in the handler.
    vi.mocked(getProject).mockReturnValueOnce({
      id: 'proj-1',
      path: '/repo',
      worktreeSetupScript: 'npm ci',
    } as never);
    mockTasks['coordinator-1'] = { agentIds: [], shellAgentIds: [], dockerMode: true };
    try {
      taskCreatedHandler(baseEvent);
      expect(mockTasks['sub-task-1'].shellAgentIds).toEqual([]);
    } finally {
      delete mockTasks['coordinator-1'];
    }
  });

  it("records a Docker coordinator's container settings on its sub-task", () => {
    mockTasks['coordinator-1'] = {
      agentIds: [],
      shellAgentIds: [],
      dockerMode: true,
      dockerImage: 'team/agent:1',
      dockerSource: 'custom',
    };
    try {
      taskCreatedHandler(baseEvent);
      expect(mockTasks['sub-task-1']).toMatchObject({
        dockerMode: true,
        dockerSubTask: true,
        dockerImage: 'team/agent:1',
        dockerSource: 'custom',
      });
    } finally {
      delete mockTasks['coordinator-1'];
    }
  });

  it.each([
    [{ githubUrl: 'https://github.com/o/r/pull/5' }, true],
    [{ foreignCode: true }, true],
    [{ externalWorktree: true }, true],
    [{ githubUrl: 'https://github.com/o/r/issues/5' }, undefined],
    // Its own pull request holds its own code.
    [{ prUrl: 'https://github.com/o/r/pull/5' }, undefined],
  ])(
    'records whether the parent %o holds code from outside on its sub-task',
    (parent, expected) => {
      mockTasks['coordinator-1'] = { agentIds: [], shellAgentIds: [], ...parent };
      try {
        taskCreatedHandler(baseEvent);
        expect(mockTasks['sub-task-1'].foreignCode).toBe(expected);
      } finally {
        delete mockTasks['coordinator-1'];
      }
    },
  );

  it("records that a sub-task starts from a pull request's branch", () => {
    mockTasks['pr-task'] = {
      agentIds: [],
      shellAgentIds: [],
      projectId: baseEvent.projectId,
      gitIsolation: 'worktree',
      branchName: 'fix-typo',
      githubUrl: 'https://github.com/o/r/pull/5',
    };
    try {
      taskCreatedHandler({ ...baseEvent, baseBranch: 'fix-typo' });
      expect(mockTasks['sub-task-1'].foreignCode).toBe(true);
    } finally {
      delete mockTasks['pr-task'];
    }
  });

  it('records no container on the sub-task of a coordinator on the host', () => {
    taskCreatedHandler(baseEvent);
    expect(mockTasks['sub-task-1'].dockerMode).toBeUndefined();
    expect(mockTasks['sub-task-1'].dockerSubTask).toBeUndefined();
  });

  it("forgets the sub-task's setup terminal when the coordinator closes it", () => {
    vi.mocked(getProject).mockReturnValueOnce({
      id: 'proj-1',
      path: '/repo',
      worktreeSetupScript: 'npm ci',
    } as never);
    Object.assign(expectDefined(core.harness, 'mock store harness').store, { taskGitStatus: {} });
    taskCreatedHandler(baseEvent);
    const [shellId] = mockTasks['sub-task-1'].shellAgentIds;
    const closedHandler = expectDefined(ipcHandlers.get(IPC.MCP_TaskClosed), 'closed handler');
    closedHandler({ taskId: 'sub-task-1' });
    expect(setupShellState(shellId)).toBeUndefined();
    expect(consumePendingSetupScript(shellId)).toBeUndefined();
  });

  it('leaves nothing of the sub-task running or recorded when the coordinator closes it', () => {
    Object.assign(expectDefined(core.harness, 'mock store harness').store, { taskGitStatus: {} });
    taskCreatedHandler(baseEvent);
    mockTasks['sub-task-1'].shellAgentIds = ['shell-1'];
    recordAgentPublication({ taskId: 'sub-task-1', agentId: 'agent-sub-1', generation: 1 });
    const closedHandler = expectDefined(ipcHandlers.get(IPC.MCP_TaskClosed), 'closed handler');
    closedHandler({ taskId: 'sub-task-1' });
    expect(mockInvoke).toHaveBeenCalledWith(IPC.StopPlanWatcher, { taskId: 'sub-task-1' });
    expect(clearAgentActivity).toHaveBeenCalledWith('agent-sub-1');
    expect(clearAgentActivity).toHaveBeenCalledWith('shell-1');
    expect(clearTaskGitStatusTracking).toHaveBeenCalledWith('sub-task-1');
    expect(agentPublication('sub-task-1')).toBeUndefined();
  });

  it('regression: sub-tasks must not be created without controlledBy defined', () => {
    taskCreatedHandler(baseEvent);
    expect(mockTasks['sub-task-1'].controlledBy).toBeDefined();
  });

  // This def is synthesised when availableAgents has no entry for the
  // coordinator's command, and it is persisted under `id: cmd` — an id
  // enrichAgentDef will never match on restore — so an empty list here is
  // stored permanently and read by every later consumer of the def.
  it("synthesises a fallback def carrying the command's skip-permissions flags", () => {
    taskCreatedHandler({ ...baseEvent, agentCommand: 'claude' });
    const agent = mockAgents['agent-sub-1'] as { def: { skip_permissions_args: string[] } };
    expect(agent.def.skip_permissions_args).toEqual(['--dangerously-skip-permissions']);
  });

  it('leaves the fallback def empty for a command that takes no such flag', () => {
    taskCreatedHandler({ ...baseEvent, agentCommand: 'opencode' });
    const agent = mockAgents['agent-sub-1'] as { def: { skip_permissions_args: string[] } };
    expect(agent.def.skip_permissions_args).toEqual([]);
  });

  describe('with a custom agent', () => {
    const aider = {
      id: 'custom-aider',
      name: 'Aider',
      description: '',
      command: 'aider',
      args: ['--yes-always', '--model', 'x'],
      resume_args: ['--restore-chat-history', '--yes-always'],
      skip_permissions_args: ['--yes-always'],
    };
    const event = {
      ...baseEvent,
      agentCommand: 'aider',
      agentArgs: ['--model', 'x'],
      agentSkipArgs: ['--yes-always'],
    };
    const createdDef = () => (mockAgents['agent-sub-1'] as { def: typeof aider }).def;
    const setAvailableAgents = (agents: unknown[]) => {
      expectDefined(core.harness, 'mock store harness').store.availableAgents = agents;
    };
    afterEach(() => setAvailableAgents([]));

    it('strips its skip flag from the resume args when permissions do not propagate', () => {
      setAvailableAgents([aider]);
      taskCreatedHandler({ ...event, skipPermissions: false });
      expect(createdDef().args).toEqual(['--model', 'x']);
      expect(createdDef().resume_args).toEqual(['--restore-chat-history']);
    });

    it("strips a built-in agent's bypass flag from the resume args too", () => {
      setAvailableAgents([
        {
          ...aider,
          command: 'claude',
          resume_args: ['--continue', '--dangerously-skip-permissions'],
        },
      ]);
      taskCreatedHandler({ ...baseEvent, agentCommand: 'claude', skipPermissions: false });
      expect(createdDef().resume_args).toEqual(['--continue']);
    });

    it('keeps the resume args when permissions propagate', () => {
      setAvailableAgents([aider]);
      taskCreatedHandler({ ...event, skipPermissions: true });
      expect(createdDef().resume_args).toEqual(aider.resume_args);
    });

    it('keeps its skip args on a definition synthesised for an unknown agent', () => {
      taskCreatedHandler({ ...event, skipPermissions: true });
      expect(createdDef().skip_permissions_args).toEqual(['--yes-always']);
    });

    it('tells apart two agents with the same command by their skip args', () => {
      setAvailableAgents([{ ...aider, id: 'custom-other', skip_permissions_args: [] }, aider]);
      taskCreatedHandler({ ...event, skipPermissions: false });
      expect(createdDef().id).toBe('custom-aider');
    });
  });
});

describe('task automation activity lease', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    mockTasks['sub-task-1'] = {
      agentIds: ['agent-sub-1'],
      shellAgentIds: [],
      coordinatedBy: 'coordinator-1',
      controlledBy: 'coordinator',
    };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('temporarily holds automation after user activity, then releases automatically', () => {
    markTaskUserActivity('sub-task-1');

    expect(mockTasks['sub-task-1'].controlledBy).toBe('human');
    expect(mockTasks['sub-task-1'].userActivityHoldUntil).toBe(5_000);

    vi.advanceTimersByTime(4_999);
    expect(mockTasks['sub-task-1'].controlledBy).toBe('human');

    vi.advanceTimersByTime(1);
    expect(mockTasks['sub-task-1'].controlledBy).toBe('coordinator');
  });

  it('does not optimistically switch to human while a coordinated initial prompt is pending', () => {
    mockTasks['sub-task-1'].initialPrompt = 'do the work';

    markTaskUserActivity('sub-task-1');

    expect(mockTasks['sub-task-1'].controlledBy).toBe('coordinator');
    expect(mockInvoke).not.toHaveBeenCalledWith(IPC.MCP_ControlChanged, {
      taskId: 'sub-task-1',
      controlledBy: 'human',
    });
  });

  it('extends the activity hold when more user activity arrives', () => {
    markTaskUserActivity('sub-task-1');
    vi.advanceTimersByTime(3_000);

    markTaskUserActivity('sub-task-1');

    expect(mockTasks['sub-task-1'].userActivityHoldUntil).toBe(8_000);
    vi.advanceTimersByTime(4_999);
    expect(mockTasks['sub-task-1'].controlledBy).toBe('human');

    vi.advanceTimersByTime(1);
    expect(mockTasks['sub-task-1'].controlledBy).toBe('coordinator');
  });

  it('does not release while a prompt draft remains active', () => {
    setTaskPromptDraftActive('sub-task-1', true);

    vi.advanceTimersByTime(10_000);
    expect(mockTasks['sub-task-1'].controlledBy).toBe('human');

    setTaskPromptDraftActive('sub-task-1', false);
    vi.runOnlyPendingTimers();
    expect(mockTasks['sub-task-1'].controlledBy).toBe('coordinator');
  });

  it('does not release while terminal input remains pending', () => {
    setTaskTerminalInputPending('sub-task-1', true);

    vi.advanceTimersByTime(10_000);
    expect(mockTasks['sub-task-1'].controlledBy).toBe('human');

    setTaskTerminalInputPending('sub-task-1', false);
    vi.runOnlyPendingTimers();
    expect(mockTasks['sub-task-1'].controlledBy).toBe('coordinator');
  });
});

describe('terminalInputPendingFromQuestion — real typing survives self-resolving question', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    const harness = expectDefined(core.harness, 'mock store harness');
    harness.reset(harness.state());
    mockTasks['sub-task-1'] = {
      agentIds: ['agent-sub-1'],
      shellAgentIds: [],
      coordinatedBy: 'coordinator-1',
      controlledBy: 'coordinator' as const,
    };
    mockTaskOrder.push('sub-task-1');
  });

  afterEach(() => {
    vi.useRealTimers();
    mockTaskOrder.length = 0;
  });

  it('clearing the question flag does not clear terminalInputPending', () => {
    // Question appears: mark pending as question-originated.
    setTaskTerminalInputPendingFromQuestion('sub-task-1');
    setTaskTerminalInputPending('sub-task-1', true);
    expect(mockTasks['sub-task-1'].terminalInputPendingFromQuestion).toBe(true);
    expect(mockTasks['sub-task-1'].terminalInputPending).toBe(true);

    // User types in the terminal before question self-dismisses: clears the flag, not pending.
    clearTerminalInputPendingFromQuestion('sub-task-1');
    expect(mockTasks['sub-task-1'].terminalInputPendingFromQuestion).toBeUndefined();
    expect(mockTasks['sub-task-1'].terminalInputPending).toBe(true);
  });

  it('setTaskTerminalInputPending(false) also clears the question flag when pending is cleared', () => {
    setTaskTerminalInputPendingFromQuestion('sub-task-1');
    setTaskTerminalInputPending('sub-task-1', true);
    // Question resolves with flag still set (no real typing happened).
    setTaskTerminalInputPending('sub-task-1', false);
    expect(mockTasks['sub-task-1'].terminalInputPending).toBeUndefined();
    expect(mockTasks['sub-task-1'].terminalInputPendingFromQuestion).toBeUndefined();
  });
});

describe('uncollapseTask with Claude chat turned off', () => {
  it.each([
    [true, undefined],
    [false, 'chat'],
  ] as const)('with chat off: %s, a Claude chat reopens in %s', async (disabled, expected) => {
    const harness = expectDefined(core.harness, 'mock store harness');
    const sessionId = 'fb4f2bc6-62d9-4b29-a795-240caf2fc459';
    const def = {
      id: 'claude-code',
      name: 'Claude Code',
      command: 'claude',
      args: [],
      resume_args: ['--continue'],
      skip_permissions_args: [],
      description: '',
    };
    mockTasks.task = {
      id: 'task',
      agentIds: ['a'],
      shellAgentIds: [],
      mainAgentView: 'chat',
      claudeChatSessionId: sessionId,
    };
    mockAgents.a = createAgentRecord({ id: 'a', taskId: 'task', def });
    mockTaskOrder.push('task');
    await collapseTask('task');
    harness.store.disableClaudeUiMode = disabled;
    try {
      uncollapseTask('task');
      const task = mockTasks.task;
      expect(task.mainAgentView).toBe(expected);
      // The terminal resumes the conversation the chat had.
      if (disabled) expect(task.agentSessionIds?.[task.agentIds[0]]).toBe(sessionId);
    } finally {
      harness.store.disableClaudeUiMode = false;
    }
  });
});

describe('collapseTask and reopen', () => {
  it('keeps each pane on its own session across repeated collapse and reopen', async () => {
    const def = {
      id: 'claude',
      name: 'Claude',
      command: 'claude',
      args: [],
      resume_args: ['--continue'],
      skip_permissions_args: [],
      description: '',
    };
    const sessions = [
      'fb4f2bc6-62d9-4b29-a795-240caf2fc459',
      null,
      'fb4f2bc6-62d9-4b29-a795-240caf2fc460',
    ] as const;
    mockTasks.task = {
      id: 'task',
      agentIds: ['a', 'b', 'c'],
      shellAgentIds: [],
      agentSessionIds: { a: sessions[0], c: sessions[2] },
    };
    for (const id of ['a', 'b', 'c']) {
      mockAgents[id] = createAgentRecord({ id, taskId: 'task', def });
    }
    mockTaskOrder.push('task');
    for (let round = 0; round < 2; round++) {
      await collapseTask('task');
      expect(mockTasks.task.savedAgentSessionIds).toEqual(sessions);
      expect(mockTasks.task.agentSessionIds).toBeUndefined();
      uncollapseTask('task');
      const task = mockTasks.task;
      expect(task.agentIds.map((id) => task.agentSessionIds?.[id] ?? null)).toEqual(sessions);
      expect(task.savedAgentSessionIds).toBeUndefined();
      for (const id of task.agentIds) expect(mockAgents[id]).toMatchObject({ resumed: true });
    }
  });

  it('keeps a coordinated child on its agent ID so its coordinator still tracks it', async () => {
    const def = {
      id: 'claude',
      name: 'Claude',
      command: 'claude',
      args: [],
      resume_args: ['--continue'],
      skip_permissions_args: [],
      description: '',
    };
    mockTasks['sub-task-1'] = {
      id: 'sub-task-1',
      agentIds: ['agent-1'],
      shellAgentIds: [],
      coordinatedBy: 'coordinator-1',
      collapsed: false,
    };
    mockAgents['agent-1'] = createAgentRecord({ id: 'agent-1', taskId: 'sub-task-1', def });
    mockTaskOrder.push('sub-task-1');

    await collapseTask('sub-task-1');
    expect(mockTasks['sub-task-1']).toMatchObject({ collapsed: true, savedAgentIds: ['agent-1'] });

    uncollapseTask('sub-task-1');
    expect(mockTasks['sub-task-1'].agentIds).toEqual(['agent-1']);
    expect(mockTasks['sub-task-1'].savedAgentIds).toBeUndefined();
    // Replace rather than reattach: the killed process may not have exited yet.
    expect(mockAgents['agent-1']).toMatchObject({ resumed: true, attachExisting: false });
  });

  it('moves sidebar focus to the current task when the focused one closes', () => {
    const state = expectDefined(core.harness, 'mock store harness').state() as unknown as Record<
      string,
      unknown
    >;
    mockTasks['task-1'] = { id: 'task-1', agentIds: [], shellAgentIds: [] };
    mockTasks['task-2'] = { id: 'task-2', agentIds: [], shellAgentIds: [] };
    mockTaskOrder.push('task-1', 'task-2');
    Object.assign(state, {
      activeTaskId: 'task-2',
      sidebarFocusedTaskId: 'task-2',
      taskGitStatus: {},
    });

    forgetTask('task-2', []);

    expect(state.sidebarFocusedTaskId).toBe('task-1');
  });

  it('moves sidebar focus to the coordinator when it archives the focused child', async () => {
    const harness = expectDefined(core.harness, 'mock store harness');
    mockTasks['coordinator-1'] = { id: 'coordinator-1', agentIds: [], shellAgentIds: [] };
    mockTasks['sub-task-1'] = {
      id: 'sub-task-1',
      agentIds: [],
      shellAgentIds: [],
      coordinatedBy: 'coordinator-1',
    };
    mockTaskOrder.push('coordinator-1', 'sub-task-1');
    (harness.store as { sidebarFocusedTaskId?: string | null }).sidebarFocusedTaskId = 'sub-task-1';

    await collapseTask('sub-task-1');

    // The folded archive group hides the child; Enter on it would restore it.
    expect((harness.store as { sidebarFocusedTaskId?: string | null }).sidebarFocusedTaskId).toBe(
      'coordinator-1',
    );
  });

  it('closes the archive group again when a child is archived into an empty one', async () => {
    mockTasks['coordinator-1'] = {
      id: 'coordinator-1',
      agentIds: [],
      shellAgentIds: [],
      archivedChildrenShown: true,
    };
    mockTasks['sub-task-1'] = {
      id: 'sub-task-1',
      agentIds: [],
      shellAgentIds: [],
      coordinatedBy: 'coordinator-1',
    };
    mockTaskOrder.push('coordinator-1', 'sub-task-1');

    await collapseTask('sub-task-1');

    // The user opened the group for earlier children, all since restored.
    expect(mockTasks['coordinator-1'].archivedChildrenShown).toBe(false);
  });

  it('keeps an open archive group open while it still holds children', async () => {
    mockTasks['coordinator-1'] = {
      id: 'coordinator-1',
      agentIds: [],
      shellAgentIds: [],
      archivedChildrenShown: true,
    };
    mockTasks['sub-task-0'] = {
      id: 'sub-task-0',
      agentIds: [],
      shellAgentIds: [],
      coordinatedBy: 'coordinator-1',
      collapsed: true,
    };
    mockTasks['sub-task-1'] = {
      id: 'sub-task-1',
      agentIds: [],
      shellAgentIds: [],
      coordinatedBy: 'coordinator-1',
    };
    mockTaskOrder.push('coordinator-1', 'sub-task-1');
    mockCollapsedTaskOrder.push('sub-task-0');

    await collapseTask('sub-task-1');

    expect(mockTasks['coordinator-1'].archivedChildrenShown).toBe(true);
  });

  it('proceeds normally for tasks without coordinatedBy', async () => {
    mockTasks['plain-task'] = {
      agentIds: ['agent-2'],
      shellAgentIds: [],
      collapsed: false,
    };
    mockTaskOrder.push('plain-task');

    await collapseTask('plain-task');

    expect(mockTasks['plain-task'].agentIds).toEqual([]);
    expect(mockTasks['plain-task'].collapsed).toBe(true);
  });
});

describe('suspend and resume scripts', () => {
  const project = {
    id: 'proj-1',
    path: '/repo',
    worktreeSuspendScript: 'docker compose stop',
    worktreeResumeScript: 'docker compose start',
  };
  const lifecycleCalls = () =>
    mockInvoke.mock.calls.filter(([c]) => c === IPC.RunWorktreeLifecycleScript);

  beforeEach(() => {
    vi.mocked(getProject).mockReturnValue(project as never);
    vi.mocked(getProjectPath).mockReturnValue('/repo');
    mockTasks.task = {
      id: 'task',
      name: 'Fix login',
      agentIds: ['agent-1'],
      shellAgentIds: ['shell-1'],
      gitIsolation: 'worktree',
      branchName: 'task/x',
      worktreePath: '/repo/.worktrees/task/x',
      projectId: 'proj-1',
    };
    mockTaskOrder.push('task');
  });

  afterEach(() => {
    vi.mocked(getProject).mockReturnValue(undefined);
    vi.mocked(getProjectPath).mockReturnValue(undefined);
  });

  it('suspends the worktree after the agents stop, and resumes it on restore', async () => {
    await collapseTask('task');

    const kinds = mockInvoke.mock.calls
      .map(([c, args]) =>
        c === IPC.KillAgent
          ? `kill:${(args as { agentId: string }).agentId}`
          : c === IPC.RunWorktreeLifecycleScript
            ? (args as { kind: string }).kind
            : undefined,
      )
      .filter(Boolean);
    expect(kinds).toEqual(['kill:agent-1', 'kill:shell-1', 'suspend']);
    expect(lifecycleCalls()[0]?.[1]).toEqual({
      kind: 'suspend',
      taskId: 'task',
      projectId: 'proj-1',
      projectRoot: '/repo',
      worktreePath: '/repo/.worktrees/task/x',
      branchName: 'task/x',
      script: 'docker compose stop',
    });
    expect(mockTasks.task.worktreeSuspended).toBe(true);

    uncollapseTask('task');

    expect(lifecycleCalls()[1]?.[1]).toMatchObject({
      kind: 'resume',
      worktreePath: '/repo/.worktrees/task/x',
      script: 'docker compose start',
    });
    expect(mockTasks.task.worktreeSuspended).toBeUndefined();
  });

  it('never waits for the scripts: the task is minimized and restored at once', async () => {
    let finishSuspend: (value: unknown) => void = () => undefined;
    mockInvoke.mockImplementation((channel: string) =>
      channel === IPC.RunWorktreeLifecycleScript
        ? new Promise((resolve) => (finishSuspend = resolve))
        : Promise.resolve(undefined),
    );

    await collapseTask('task');
    expect(mockTasks.task.collapsed).toBe(true);
    uncollapseTask('task');
    expect(mockTasks.task.collapsed).toBe(false);
    finishSuspend({});
  });

  it('reports a failed script in a notification naming the task', async () => {
    mockInvoke.mockImplementation((channel: string, args: { kind?: string }) =>
      Promise.resolve(
        channel === IPC.RunWorktreeLifecycleScript
          ? {
              warning: `${args.kind === 'suspend' ? 'Suspend' : 'Resume'} script exited with code 1.`,
            }
          : undefined,
      ),
    );

    await collapseTask('task');
    await vi.waitFor(() =>
      expect(showNotification).toHaveBeenCalledWith(
        'Minimized “Fix login”. Suspend script exited with code 1.',
        expect.anything(),
      ),
    );
    uncollapseTask('task');
    await vi.waitFor(() =>
      expect(showNotification).toHaveBeenCalledWith(
        'Restored “Fix login”. Resume script exited with code 1.',
        expect.anything(),
      ),
    );
    expect(mockTasks.task.collapsed).toBe(false);
  });

  it('reports a script the main process refused to run', async () => {
    mockInvoke.mockImplementation((channel: string) =>
      channel === IPC.RunWorktreeLifecycleScript
        ? Promise.reject(new Error('worktreePath must be absolute'))
        : Promise.resolve(undefined),
    );

    await collapseTask('task');

    await vi.waitFor(() =>
      expect(showNotification).toHaveBeenCalledWith(
        'Minimized “Fix login”. Suspend script could not run: worktreePath must be absolute',
        expect.anything(),
      ),
    );
    expect(mockTasks.task.collapsed).toBe(true);
  });

  it('resumes only a task the suspend script ran for', async () => {
    // Minimized before the project had a suspend script, e.g. in an earlier session.
    mockTasks.task.collapsed = true;
    mockTaskOrder = [];
    mockCollapsedTaskOrder = ['task'];

    uncollapseTask('task');

    expect(lifecycleCalls()).toEqual([]);
  });

  it('marks nothing and resumes nothing without a suspend script', async () => {
    vi.mocked(getProject).mockReturnValue({
      ...project,
      worktreeSuspendScript: undefined,
    } as never);

    await collapseTask('task');
    expect(mockTasks.task.worktreeSuspended).toBeUndefined();
    uncollapseTask('task');

    expect(lifecycleCalls()).toEqual([]);
  });

  it('clears the mark without a resume script', async () => {
    vi.mocked(getProject).mockReturnValue({ ...project, worktreeResumeScript: undefined } as never);

    await collapseTask('task');
    uncollapseTask('task');

    expect(lifecycleCalls().map(([, args]) => (args as { kind: string }).kind)).toEqual([
      'suspend',
    ]);
    expect(mockTasks.task.worktreeSuspended).toBeUndefined();
  });

  it('runs nothing for a task on the current branch', async () => {
    mockTasks.task.gitIsolation = 'direct';
    mockTasks.task.worktreePath = '/repo';

    await collapseTask('task');
    uncollapseTask('task');

    expect(lifecycleCalls()).toEqual([]);
  });
});

describe('hasActiveCoordinator condition — coordinator task removal', () => {
  it('condition is false when the store has no tasks', () => {
    const result = Object.values(mockTasks).some((t) => t.coordinatorMode && !t.closingStatus);
    expect(result).toBe(false);
  });

  it('condition is true when a coordinator task exists in the store', () => {
    mockTasks['coord-1'] = {
      coordinatorMode: true,
      closingStatus: undefined,
      projectId: 'proj-1',
      agentIds: [],
      shellAgentIds: [],
    };
    const result = Object.values(mockTasks).some((t) => t.coordinatorMode && !t.closingStatus);
    expect(result).toBe(true);
  });

  it('condition is false after the coordinator task is removed from the store', () => {
    mockTasks['coord-1'] = {
      coordinatorMode: true,
      closingStatus: undefined,
      projectId: 'proj-1',
      agentIds: [],
      shellAgentIds: [],
    };
    delete mockTasks['coord-1'];
    const result = Object.values(mockTasks).some((t) => t.coordinatorMode && !t.closingStatus);
    expect(result).toBe(false);
  });

  it('condition is false when the coordinator task has closingStatus set (is being closed)', () => {
    mockTasks['coord-1'] = {
      coordinatorMode: true,
      closingStatus: 'closing',
      projectId: 'proj-1',
      agentIds: [],
      shellAgentIds: [],
    };
    const result = Object.values(mockTasks).some((t) => t.coordinatorMode && !t.closingStatus);
    expect(result).toBe(false);
  });
});

// ─── MCP startup failure handling (TODO #43) ─────────────────────────────────

describe('MCP startup status transitions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const harness = expectDefined(core.harness, 'mock store harness');
    harness.reset(harness.state());
    mockInvoke.mockResolvedValue(undefined);
    mockProjects = [{ id: 'proj-1', path: '/repo' }];
  });

  it('markTaskMcpPending sets status to pending', () => {
    mockTasks['task-1'] = { agentIds: [], shellAgentIds: [] };
    markTaskMcpPending('task-1');
    expect(mockTasks['task-1'].mcpStartupStatus).toBe('pending');
  });

  it('markTaskMcpReady sets status to ready', () => {
    mockTasks['task-1'] = { agentIds: [], shellAgentIds: [], mcpStartupStatus: 'pending' };
    markTaskMcpReady('task-1');
    expect(mockTasks['task-1'].mcpStartupStatus).toBe('ready');
  });

  it('markTaskMcpError sets status to error with control chars stripped', () => {
    mockTasks['task-1'] = { agentIds: [], shellAgentIds: [], mcpStartupStatus: 'pending' };
    // \x1b (ESC, 0x1b) is a control char and gets stripped; printable chars like '[31m' remain
    markTaskMcpError('task-1', 'Connection refused\x1b[31m injected\x1b[0m');
    expect(mockTasks['task-1'].mcpStartupStatus).toBe('error');
    expect(mockTasks['task-1'].mcpStartupError).toBe('Connection refused[31m injected[0m');
  });

  it('failed StartMCPServer marks coordinator task with error instead of staying pending', async () => {
    mockTasks['coord-1'] = {
      agentIds: ['agent-coord'],
      shellAgentIds: [],
      coordinatorMode: true,
      projectId: 'proj-1',
      gitIsolation: 'worktree',
      worktreePath: '/repo/.worktrees/coord',
    };
    mockAgents['agent-coord'] = { def: { command: 'claude', args: [] } };
    mockInvoke.mockRejectedValueOnce(new Error('port in use'));

    markTaskMcpPending('coord-1');
    await retryTaskMcpStartup('coord-1');

    expect(mockTasks['coord-1'].mcpStartupStatus).toBe('error');
    expect(String(mockTasks['coord-1'].mcpStartupError)).toContain('port in use');
  });

  it('successful StartMCPServer marks coordinator task as ready', async () => {
    mockTasks['coord-1'] = {
      agentIds: ['agent-coord'],
      shellAgentIds: [],
      coordinatorMode: true,
      projectId: 'proj-1',
      gitIsolation: 'worktree',
      worktreePath: '/repo/.worktrees/coord',
    };
    mockAgents['agent-coord'] = { def: { command: 'claude', args: [] } };
    mockInvoke.mockResolvedValueOnce({ mcpLaunchArgs: ['--mcp-config', '/tmp/coord.json'] });

    markTaskMcpPending('coord-1');
    await retryTaskMcpStartup('coord-1');

    expect(mockTasks['coord-1'].mcpStartupStatus).toBe('ready');
    expect(mockTasks['coord-1'].mcpLaunchArgs).toEqual(['--mcp-config', '/tmp/coord.json']);
  });

  it("sends the coordinator agent's own skip args to the main process", async () => {
    mockTasks['coord-1'] = {
      agentIds: ['agent-coord'],
      shellAgentIds: [],
      coordinatorMode: true,
      projectId: 'proj-1',
      gitIsolation: 'worktree',
      worktreePath: '/repo/.worktrees/coord',
    };
    mockAgents['agent-coord'] = {
      def: { command: 'aider', args: [], skip_permissions_args: ['--yes-always'] },
    };
    mockInvoke.mockResolvedValueOnce({ mcpLaunchArgs: [] });

    await retryTaskMcpStartup('coord-1');

    expect(mockInvoke).toHaveBeenCalledWith(
      IPC.StartMCPServer,
      expect.objectContaining({ agentSkipArgs: ['--yes-always'] }),
    );
  });

  it('allows Claude Docker coordinator MCP startup with no launch args', async () => {
    mockTasks['coord-1'] = {
      agentIds: ['agent-coord'],
      shellAgentIds: [],
      coordinatorMode: true,
      projectId: 'proj-1',
      gitIsolation: 'worktree',
      worktreePath: '/repo/.worktrees/coord',
      dockerMode: true,
    };
    mockAgents['agent-coord'] = { def: { command: 'claude', args: [] } };
    mockInvoke.mockResolvedValueOnce({ mcpLaunchArgs: [] });

    markTaskMcpPending('coord-1');
    await retryTaskMcpStartup('coord-1');

    expect(mockTasks['coord-1'].mcpStartupStatus).toBe('ready');
    expect(mockTasks['coord-1'].mcpStartupError).toBeUndefined();
  });

  it('allows Antigravity coordinator MCP startup with persisted config path and no launch args', async () => {
    mockTasks['coord-1'] = {
      agentIds: ['agent-coord'],
      shellAgentIds: [],
      coordinatorMode: true,
      projectId: 'proj-1',
      gitIsolation: 'worktree',
      worktreePath: '/repo/.worktrees/coord',
      mcpConfigPath: '/tmp/coord.json',
    };
    mockAgents['agent-coord'] = { def: { command: 'agy', args: [] } };
    mockInvoke.mockResolvedValueOnce({ mcpLaunchArgs: [] });

    markTaskMcpPending('coord-1');
    await retryTaskMcpStartup('coord-1');

    expect(mockTasks['coord-1'].mcpStartupStatus).toBe('ready');
    expect(mockTasks['coord-1'].mcpStartupError).toBeUndefined();
  });

  it('missing MCP launch args leaves a Codex coordinated task in error', async () => {
    mockTasks['coord-1'] = {
      agentIds: [],
      shellAgentIds: [],
      coordinatorMode: true,
      projectId: 'proj-1',
      mcpStartupStatus: 'ready',
    };
    mockTasks['child-1'] = {
      agentIds: ['agent-child'],
      shellAgentIds: [],
      coordinatedBy: 'coord-1',
      projectId: 'proj-1',
      gitIsolation: 'worktree',
      worktreePath: '/repo/.worktrees/child-1',
      branchName: 'task/child-1',
    };
    mockAgents['agent-child'] = { def: { command: 'codex', args: [] } };
    mockInvoke.mockResolvedValueOnce({ mcpLaunchArgs: [] });

    markTaskMcpPending('child-1');
    await retryTaskMcpStartup('child-1');

    expect(mockTasks['child-1'].mcpStartupStatus).toBe('error');
    expect(String(mockTasks['child-1'].mcpStartupError)).toContain('no launch args');
  });

  it('child hydration failure marks only that child as error, leaving sibling spawnable', async () => {
    mockTasks['coord-1'] = {
      agentIds: [],
      shellAgentIds: [],
      coordinatorMode: true,
      projectId: 'proj-1',
      mcpStartupStatus: 'ready',
    };
    mockTasks['child-a'] = {
      agentIds: [],
      shellAgentIds: [],
      coordinatedBy: 'coord-1',
      projectId: 'proj-1',
      gitIsolation: 'worktree',
      worktreePath: '/repo/.worktrees/child-a',
      branchName: 'task/child-a',
    };
    mockTasks['child-b'] = {
      agentIds: [],
      shellAgentIds: [],
      coordinatedBy: 'coord-1',
      projectId: 'proj-1',
      gitIsolation: 'worktree',
      worktreePath: '/repo/.worktrees/child-b',
      branchName: 'task/child-b',
    };

    // child-a fails, child-b succeeds
    mockInvoke
      .mockRejectedValueOnce(new Error('hydrate failed'))
      .mockResolvedValueOnce({ mcpLaunchArgs: ['--mcp-config', '/tmp/child-b.json'] });

    markTaskMcpPending('child-a');
    await retryTaskMcpStartup('child-a');
    markTaskMcpPending('child-b');
    await retryTaskMcpStartup('child-b');

    expect(mockTasks['child-a'].mcpStartupStatus).toBe('error');
    expect(mockTasks['child-b'].mcpStartupStatus).toBe('ready');
    expect(mockTasks['child-b'].mcpLaunchArgs).toEqual(['--mcp-config', '/tmp/child-b.json']);
  });

  it('keeps a hydrating child pending until its launch args arrive', async () => {
    // A child that turns ready without launch args spawns with its stale saved
    // --mcp-config, which spawn_agent rejects as custom MCP configuration.
    mockTasks['coord-1'] = { agentIds: [], shellAgentIds: [], mcpStartupStatus: 'ready' };
    mockTasks['child-1'] = {
      agentIds: ['agent-child'],
      shellAgentIds: [],
      coordinatedBy: 'coord-1',
      projectId: 'proj-1',
      gitIsolation: 'worktree',
      worktreePath: '/repo/.worktrees/child-1',
      branchName: 'task/child-1',
      mcpConfigPath: '/tmp/stale.json',
    };
    mockAgents['agent-child'] = { def: { command: 'claude', args: [] } };
    let resolveHydrate: (value: { mcpLaunchArgs: string[] }) => void = () => {};
    mockInvoke.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveHydrate = resolve;
      }),
    );

    markTaskMcpPending('child-1');
    const retry = retryTaskMcpStartup('child-1');
    // Guard: an early "hydrated" signal (removed) used to mark the child ready here.
    ipcHandlers.get('mcp_task_hydrated')?.({ taskId: 'child-1' });
    expect(mockTasks['child-1'].mcpStartupStatus).toBe('pending');

    resolveHydrate({ mcpLaunchArgs: ['--mcp-config', '/tmp/fresh.json'] });
    await retry;
    expect(mockTasks['child-1'].mcpStartupStatus).toBe('ready');
    expect(mockTasks['child-1'].mcpLaunchArgs).toEqual(['--mcp-config', '/tmp/fresh.json']);
  });

  it('passes the saved completion and revision when hydrating a coordinated child', async () => {
    const completion = {
      id: '11111111-1111-4111-8111-111111111111',
      completedAt: '2026-09-26T10:00:00.000Z',
      reviewRevision: 4,
      snapshotState: 'unknown',
      result: { summary: 'Already completed' },
    };
    mockTasks['coord-1'] = { agentIds: [], shellAgentIds: [], mcpStartupStatus: 'ready' };
    mockTasks['child-1'] = {
      id: 'child-1',
      agentIds: [],
      shellAgentIds: [],
      coordinatedBy: 'coord-1',
      projectId: 'proj-1',
      gitIsolation: 'worktree',
      worktreePath: '/repo/.worktrees/child-1',
      branchName: 'task/child-1',
      completion,
      reviewRevision: 4,
    };
    mockInvoke.mockResolvedValueOnce({ mcpLaunchArgs: ['--mcp-config', '/tmp/child.json'] });
    await retryTaskMcpStartup('child-1');
    expect(mockInvoke).toHaveBeenCalledWith(
      IPC.MCP_HydrateCoordinatedTask,
      expect.objectContaining({ id: 'child-1', completion, reviewRevision: 4 }),
    );
    expect(mockTasks['child-1'].completion).toEqual(completion);
  });

  it('retry of child when coordinator is in error surfaces dependency message', async () => {
    mockTasks['coord-1'] = {
      agentIds: [],
      shellAgentIds: [],
      coordinatorMode: true,
      projectId: 'proj-1',
      mcpStartupStatus: 'error',
    };
    mockTasks['child-1'] = {
      agentIds: [],
      shellAgentIds: [],
      coordinatedBy: 'coord-1',
      projectId: 'proj-1',
      gitIsolation: 'worktree',
      worktreePath: '/repo/.worktrees/child-1',
      branchName: 'task/child-1',
      mcpStartupStatus: 'error',
    };

    await retryTaskMcpStartup('child-1');

    expect(mockTasks['child-1'].mcpStartupStatus).toBe('error');
    expect(String(mockTasks['child-1'].mcpStartupError)).toContain('coordinator');
    expect(mockInvoke).not.toHaveBeenCalledWith(IPC.MCP_HydrateCoordinatedTask, expect.anything());
  });
});

describe('createTask delegation options', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const harness = expectDefined(core.harness, 'mock store harness');
    harness.reset(harness.state());
    mockTasks = {};
    mockAgents = {};
    mockTaskOrder = [];
    mockAgentEnvFiles = { 'agent-def': '~/.config/parallel-code/claude.env' };
    vi.mocked(getProjectPath).mockReturnValue('/repo');
    mockProjects = [{ id: 'proj-1', path: '/repo' }];
    vi.mocked(getProjectBranchPrefix).mockReturnValue('task');
    vi.mocked(isProjectMissing).mockReturnValue(false);
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === IPC.CreateTask) {
        return Promise.resolve({
          id: 'parent-1',
          branch_name: 'task/parent-work',
          worktree_path: '/repo/.worktrees/parent-work',
        });
      }
      return Promise.resolve(undefined);
    });
  });

  async function createParent(options = {}) {
    return createTask({
      name: 'Parent',
      agentDef: {
        id: 'agent-def',
        name: 'Claude',
        command: 'claude',
        args: [],
        resume_args: [],
        skip_permissions_args: [],
        description: 'Claude',
      },
      projectId: 'proj-1',
      gitIsolation: 'worktree',
      baseBranch: 'main',
      initialPrompt: 'Work through this backlog',
      ...options,
    });
  }

  it('keeps backlog instructions as the prompt and prepares authority without eager MCP', async () => {
    await createParent({
      autoMergeChildren: true,
      autoSendChildUpdates: true,
      propagateSkipPermissions: true,
      maxConcurrentTasks: 5,
    });

    expect(mockTasks['parent-1']).toMatchObject({
      initialPrompt: 'Work through this backlog',
      savedInitialPrompt: 'Work through this backlog',
      autoMergeChildren: true,
      autoSendChildUpdates: true,
      propagateSkipPermissions: true,
      maxConcurrentTasks: 5,
    });
    expect(mockTasks['parent-1'].coordinatorMode).toBeUndefined();
    expect(mockTasks['parent-1'].controlledBy).toBeUndefined();
    expect(mockTasks['parent-1'].mcpStartupStatus).toBeUndefined();
    expect(mockInvoke.mock.calls.some(([channel]) => channel === IPC.StartMCPServer)).toBe(false);
    expect(
      mockInvoke.mock.calls.some(([channel]) => channel === IPC.MCP_CoordinatorRegistered),
    ).toBe(false);
    expect(mockInvoke).toHaveBeenCalledWith(IPC.DelegationRequest, {
      action: 'register',
      task: expect.objectContaining({
        taskId: 'parent-1',
        autoMergeChildren: true,
        autoSendChildUpdates: true,
        propagateSkipPermissions: true,
        maxConcurrentTasks: 5,
        agentEnvFile: '~/.config/parallel-code/claude.env',
      }),
    });
  });

  it('defaults worktree permissions and concurrency safely and retains explicit false options', async () => {
    await createParent({ autoMergeChildren: false, autoSendChildUpdates: false });
    expect(mockTasks['parent-1']).toMatchObject({
      autoMergeChildren: false,
      autoSendChildUpdates: false,
      propagateSkipPermissions: false,
      maxConcurrentTasks: 4,
    });
  });
});

describe('createTask worktree setup', () => {
  const agentDef = {
    id: 'agent-def',
    name: 'Claude',
    command: 'claude',
    args: [],
    resume_args: [],
    skip_permissions_args: [],
    description: 'Claude',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    const harness = expectDefined(core.harness, 'mock store harness');
    harness.reset(harness.state());
    mockTasks = {};
    mockAgents = {};
    mockTaskOrder = [];
    mockProjects = [{ id: 'proj-1', path: '/repo' }];
    vi.mocked(getProjectPath).mockReturnValue('/repo');
    vi.mocked(getProjectBranchPrefix).mockReturnValue('task');
    vi.mocked(isProjectMissing).mockReturnValue(false);
    mockInvoke.mockImplementation((channel: string) =>
      Promise.resolve(
        channel === IPC.CreateTask
          ? { id: 'task-s', branch_name: 'task/s', worktree_path: '/repo/.worktrees/task/s' }
          : undefined,
      ),
    );
  });

  function create(gitIsolation: 'worktree' | 'direct' = 'worktree', extra = {}) {
    return createTask({
      name: 'Setup',
      agentDef,
      projectId: 'proj-1',
      gitIsolation,
      baseBranch: 'main',
      ...extra,
    });
  }

  it('adds nothing when the project has no setup script', async () => {
    vi.mocked(getProject).mockReturnValue({ id: 'proj-1', path: '/repo' } as never);
    await create();
    expect(mockTasks['task-s'].shellAgentIds).toEqual([]);
    const createCall = mockInvoke.mock.calls.find(([c]) => c === IPC.CreateTask);
    expect(createCall?.[1]).not.toHaveProperty('copyDirs');
  });

  it('opens a setup terminal with the script when the task registers', async () => {
    vi.mocked(getProject).mockReturnValue({
      id: 'proj-1',
      path: '/repo',
      worktreeSetupScript: 'npm ci',
    } as never);
    await create();
    const [shellId] = mockTasks['task-s'].shellAgentIds;
    expect(shellId).toBeDefined();
    expect(setupShellState(shellId)).toBe('running');
    expect(consumePendingSetupScript(shellId)).toBe('npm ci');
    // Consumed once: a remounted or restored terminal never re-runs it.
    expect(consumePendingSetupScript(shellId)).toBeUndefined();
    forgetSetupShells([shellId]);
  });

  it('never runs setup for a task on the current branch', async () => {
    vi.mocked(getProject).mockReturnValue({
      id: 'proj-1',
      path: '/repo',
      worktreeSetupScript: 'npm ci',
    } as never);
    mockInvoke.mockResolvedValue(undefined);
    const id = await create('direct');
    expect(mockTasks[id].shellAgentIds).toEqual([]);
  });

  it('lets its caller record the task before both are saved', async () => {
    vi.mocked(getProject).mockReturnValue({ id: 'proj-1', path: '/repo' } as never);
    const onAdded = vi.fn((taskId: string) => {
      expect(mockTasks[taskId]).toBeDefined();
      expect(saveState).not.toHaveBeenCalled();
    });
    await create('worktree', { onAdded });
    expect(onAdded).toHaveBeenCalledExactlyOnceWith('task-s');
    expect(saveState).toHaveBeenCalled();
  });

  it('sends copied entries separately from symlinks', async () => {
    vi.mocked(getProject).mockReturnValue({ id: 'proj-1', path: '/repo' } as never);
    await create('worktree', { symlinkDirs: ['node_modules'], copyDirs: ['.env'] });
    const createCall = mockInvoke.mock.calls.find(([c]) => c === IPC.CreateTask);
    expect(createCall?.[1]).toMatchObject({ symlinkDirs: ['node_modules'], copyDirs: ['.env'] });
  });

  it('reports a failed setup and records a passed one quietly', () => {
    const { setPendingSetupScript } = worktreeSetup;
    setPendingSetupScript('shell-fail', 'false');
    noteSetupShellExit('shell-fail', 'Fix login', 2);
    expect(setupShellState('shell-fail')).toBe('failed');
    expect(showNotification).toHaveBeenCalledWith(
      expect.stringContaining('Setup script failed in “Fix login” (exit 2)'),
      expect.anything(),
    );

    // node-pty reports a killed process as exit 0 plus a signal.
    vi.mocked(showNotification).mockClear();
    setPendingSetupScript('shell-killed', 'sleep 60');
    noteSetupShellExit('shell-killed', 'Fix login', 0, 'SIGINT');
    expect(setupShellState('shell-killed')).toBe('failed');
    expect(showNotification).toHaveBeenCalledWith(
      expect.stringContaining('(SIGINT)'),
      expect.anything(),
    );
    forgetSetupShells(['shell-killed']);

    vi.mocked(showNotification).mockClear();
    setPendingSetupScript('shell-ok', 'true');
    noteSetupShellExit('shell-ok', 'Fix login', 0);
    expect(setupShellState('shell-ok')).toBe('passed');
    expect(showNotification).not.toHaveBeenCalled();
    forgetSetupShells(['shell-fail', 'shell-ok']);
    expect(setupShellState('shell-ok')).toBeUndefined();
  });
});

// A task's own first pane is created by a different path from the panes added
// to it later, and only the latter used to get a session id. Without one the
// pane launches on the positional default, which means "the newest session in
// this worktree" — so as soon as a second pane exists, pane one resumes pane
// two's conversation. That silent swap is the whole reason ids exist.
describe('createTask initial agent state', () => {
  function agentDef(command: string) {
    return {
      id: 'agent-def',
      name: command,
      command,
      args: [],
      resume_args: [],
      skip_permissions_args: [],
      description: command,
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    const harness = expectDefined(core.harness, 'mock store harness');
    harness.reset(harness.state());
    harness.store.preferUiMode = false;
    mockTasks = {};
    mockAgents = {};
    mockTaskOrder = [];
    vi.mocked(getProjectPath).mockReturnValue('/repo');
    mockProjects = [{ id: 'proj-1', path: '/repo' }];
    vi.mocked(getProjectBranchPrefix).mockReturnValue('task');
    vi.mocked(isProjectMissing).mockReturnValue(false);
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === IPC.CreateTask) {
        return Promise.resolve({
          id: 'task-1',
          branch_name: 'task/my-task',
          worktree_path: '/repo/.worktrees/my-task',
        });
      }
      return Promise.resolve(undefined);
    });
  });

  async function createWith(command: string, baseBranch = 'main') {
    await createTask({
      name: 'My Task',
      agentDef: agentDef(command),
      projectId: 'proj-1',
      gitIsolation: 'worktree',
      baseBranch,
    });
    return mockTasks['task-1'];
  }

  it.each([
    ['fix-typo', true],
    ['origin/fix-typo', true],
    // Kept from a task that is closed.
    ['left', true],
    // The branch of a task that opened its own pull request, one of another project, and the
    // one that a task without a worktree reviews a pull request on.
    ['own-work', undefined],
    ['elsewhere', undefined],
    ['main', undefined],
  ])('records whether a task from %s starts with code from outside', async (branch, expected) => {
    const pr = 'https://github.com/o/r/pull/5';
    mockProjects = [{ id: 'proj-1', path: '/repo', foreignBranches: ['left'] }];
    const task = {
      agentIds: [],
      shellAgentIds: [],
      projectId: 'proj-1',
      gitIsolation: 'worktree',
    };
    mockTasks['pr-task'] = { ...task, branchName: 'fix-typo', githubUrl: pr };
    mockTasks['own-task'] = { ...task, branchName: 'own-work', prUrl: pr };
    mockTasks['other'] = { ...task, projectId: 'p2', branchName: 'elsewhere', githubUrl: pr };
    mockTasks['reviewer'] = {
      ...task,
      gitIsolation: 'direct',
      branchName: 'main',
      githubUrl: pr,
    };
    expect((await createWith('claude', branch)).foreignCode).toBe(expected);
  });

  it('keeps the chosen extra folders, except in Docker or for an agent without the flag', async () => {
    const base = {
      name: 'My Task',
      agentDef: agentDef('claude'),
      projectId: 'proj-1',
      gitIsolation: 'worktree' as const,
      baseBranch: 'main',
      extraFolders: ['/home/me/web', 'relative'],
    };
    await createTask(base);
    expect(mockTasks['task-1'].extraFolders).toEqual(['/home/me/web']);
    mockTasks = {};
    await createTask({ ...base, dockerMode: true });
    expect(mockTasks['task-1'].extraFolders).toBeUndefined();
    // Otherwise a Claude agent added to the task later would get folders nobody chose for it.
    mockTasks = {};
    await createTask({ ...base, agentDef: agentDef('opencode') });
    expect(mockTasks['task-1'].extraFolders).toBeUndefined();
  });

  it('lets Codex’s automatic review answer Project chat’s tasks in its own project once chosen', async () => {
    const project = { id: 'proj-1', path: '/repo', projectChat: { codexAutoReview: true } };
    const base = {
      name: 'My Task',
      agentDef: agentDef('codex'),
      projectId: 'proj-1',
      gitIsolation: 'worktree' as const,
      baseBranch: 'main',
      createdByTaskId: 'kanban-agent-proj-1',
    };
    const reviewed = async (options: Parameters<typeof createTask>[0], chat?: boolean) => {
      mockTasks = {
        'kanban-agent-proj-1': { agentIds: [], shellAgentIds: [], codexAutoReview: chat },
      };
      await createTask(options);
      return mockTasks['task-1'].codexAutoReview;
    };
    vi.mocked(getProject).mockReturnValue(project as never);
    expect(await reviewed(base)).toBe(true);
    // The user's own task, another agent's, and one for another project's Project chat.
    expect(await reviewed({ ...base, createdByTaskId: undefined })).toBeUndefined();
    expect(await reviewed({ ...base, createdByTaskId: 'task-7' })).toBeUndefined();
    expect(await reviewed({ ...base, createdByTaskId: 'kanban-agent-other' })).toBeUndefined();
    // Only Codex has such a review.
    expect(await reviewed({ ...base, agentDef: agentDef('claude') })).toBeUndefined();
    vi.mocked(getProject).mockReturnValue({ ...project, projectChat: undefined } as never);
    expect(await reviewed(base)).toBeUndefined();
    // Unticked again: a Codex that would use its review by itself has to be told.
    expect(await reviewed(base, false)).toBe(false);
    // Only the tick the user sees lets the review answer.
    expect(await reviewed(base, true)).toBe(false);
    vi.mocked(getProject).mockReturnValue(undefined);
  });

  it('waits for authority acknowledgment before inserting a task that can spawn', async () => {
    const original = mockInvoke.getMockImplementation();
    let release: (() => void) | undefined;
    const registered = new Promise<void>((resolve) => {
      release = resolve;
    });
    mockInvoke.mockImplementation((channel: string, args: unknown) => {
      if (channel === IPC.DelegationRequest) return registered;
      return original?.(channel, args);
    });
    const creating = createWith('claude');
    await vi.waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith(
        IPC.DelegationRequest,
        expect.objectContaining({ action: 'register' }),
      ),
    );
    expect(mockTasks['task-1']).toBeUndefined();
    release?.();
    await creating;
    expect(mockTasks['task-1']).toBeDefined();
  });

  it.each([
    ['codex', true, false, 'chat'],
    ['claude-code', true, false, 'chat'],
    ['codex', false, false, undefined],
    ['claude-code', false, false, undefined],
    ['custom-agent', true, false, undefined],
    ['codex', true, true, undefined],
    ['claude-code', true, true, undefined],
  ] as const)(
    'initial view for %s (prefer UI: %s, Docker: %s) is %s',
    async (id, preferUiMode, dockerMode, expected) => {
      const harness = expectDefined(core.harness, 'mock store harness');
      harness.store.preferUiMode = preferUiMode;
      await createTask({
        name: 'My Task',
        agentDef: { ...agentDef(id === 'claude-code' ? 'claude' : id), id },
        projectId: 'proj-1',
        gitIsolation: 'worktree',
        baseBranch: 'main',
        dockerMode,
      });
      expect(mockTasks['task-1'].mainAgentView).toBe(expected);
      harness.store.preferUiMode = false;
    },
  );

  it.each([
    ['claude-code', undefined],
    ['codex', 'chat'],
  ] as const)('with Claude chat turned off, prefer UI starts %s in %s', async (id, expected) => {
    const harness = expectDefined(core.harness, 'mock store harness');
    harness.store.preferUiMode = true;
    harness.store.disableClaudeUiMode = true;
    try {
      await createTask({
        name: 'My Task',
        agentDef: { ...agentDef(id === 'claude-code' ? 'claude' : id), id },
        projectId: 'proj-1',
        gitIsolation: 'worktree',
        baseBranch: 'main',
      });
      expect(mockTasks['task-1'].mainAgentView).toBe(expected);
    } finally {
      harness.store.preferUiMode = false;
      harness.store.disableClaudeUiMode = false;
    }
  });

  it('gives the first Claude pane an id of its own', async () => {
    const task = await createWith('claude');
    const agentId = expectDefined(task?.agentIds[0], 'first pane id');
    expect(task?.agentSessionIds?.[agentId]).toEqual(expect.any(String));
  });

  // Claude rejects `--session-id` for a session that already exists, so the id
  // has to be new rather than reused from anywhere.
  it('gives two tasks different ids', async () => {
    const first = (await createWith('claude'))?.agentSessionIds;
    mockTasks = {};
    mockAgents = {};
    const second = (await createWith('claude'))?.agentSessionIds;
    expect(Object.values(first ?? {})[0]).not.toBe(Object.values(second ?? {})[0]);
  });

  // Codex assigns its own ids, so one invented here would name a session that
  // never existed and break the resume it was meant to fix.
  it('leaves a Codex pane without one', async () => {
    const task = await createWith('codex');
    expect(task?.agentSessionIds ?? {}).toEqual({});
  });
});

// Bringing back a worktree whose task was lost: the pane must reopen the
// conversation that was running there, not start an empty one.
describe('createImportedTask', () => {
  const claude = {
    id: 'claude-code',
    name: 'Claude',
    command: 'claude',
    args: [],
    resume_args: [],
    skip_permissions_args: [],
    description: 'Claude',
  };
  const worktree = {
    path: '/repo/.worktrees/task/old-work-123456',
    branch_name: 'task/old-work-123456',
    has_committed_changes: true,
    has_uncommitted_changes: false,
    app_created: true,
  };
  const sessionId = '240604e8-6d6c-43ce-9178-6d63236f39a9';

  beforeEach(() => {
    vi.clearAllMocks();
    const harness = expectDefined(core.harness, 'mock store harness');
    harness.reset(harness.state());
    harness.store.preferUiMode = false;
    mockTasks = {};
    mockAgents = {};
    mockTaskOrder = [];
    vi.mocked(getProjectPath).mockReturnValue('/repo');
    vi.mocked(isProjectMissing).mockReturnValue(false);
    mockProjects = [{ id: 'proj-1', path: '/repo' }];
    mockInvoke.mockResolvedValue(undefined);
  });

  it('resumes the chosen session in the first pane', async () => {
    const taskId = await createImportedTask({
      projectId: 'proj-1',
      worktree,
      agentDef: claude,
      resumeSessionId: sessionId,
    });
    const task = mockTasks[taskId];
    const agentId = expectDefined(task.agentIds[0], 'first pane id');
    expect(task.agentSessionIds).toEqual({ [agentId]: sessionId });
    expect(mockAgents[agentId]).toMatchObject({ resumed: true });
  });

  it('starts a fresh conversation without a session to resume', async () => {
    const taskId = await createImportedTask({ projectId: 'proj-1', worktree, agentDef: claude });
    const task = mockTasks[taskId];
    const agentId = expectDefined(task.agentIds[0], 'first pane id');
    expect(task.agentSessionIds?.[agentId]).toEqual(expect.any(String));
    expect(task.agentSessionIds?.[agentId]).not.toBe(sessionId);
    expect(mockAgents[agentId]).toMatchObject({ resumed: false });
  });

  it('leaves the worktree alone on close unless cleanup was chosen', async () => {
    const kept = await createImportedTask({ projectId: 'proj-1', worktree, agentDef: claude });
    expect(mockTasks[kept]).toMatchObject({ externalWorktree: true, foreignCode: true });
    mockTasks = {};
    mockTaskOrder = [];
    const owned = await createImportedTask({
      projectId: 'proj-1',
      worktree,
      agentDef: claude,
      cleanupOnClose: true,
    });
    // Cleaning up after it does not say who wrote its code.
    expect(mockTasks[owned]).toMatchObject({ externalWorktree: false, foreignCode: true });
  });

  it('takes focus unless told not to', async () => {
    const state = expectDefined(core.harness, 'mock store harness').store as {
      activeTaskId?: string;
    };
    const focused = await createImportedTask({ projectId: 'proj-1', worktree, agentDef: claude });
    expect(state.activeTaskId).toBe(focused);
    mockTasks = {};
    mockTaskOrder = [];
    const background = await createImportedTask({
      projectId: 'proj-1',
      worktree,
      agentDef: claude,
      activate: false,
    });
    expect(state.activeTaskId).toBe(focused);
    expect(mockTasks[background]).toBeDefined();
  });

  it('creates one task when the same worktree is imported twice at once', async () => {
    const opts = { projectId: 'proj-1', worktree, agentDef: claude };
    const results = await Promise.allSettled([createImportedTask(opts), createImportedTask(opts)]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(Object.keys(mockTasks)).toHaveLength(1);
    // The reservation ends with the import, so a later import after closing works.
    mockTasks = {};
    mockTaskOrder = [];
    await expect(createImportedTask(opts)).resolves.toEqual(expect.any(String));
  });
});

// ─── sendPrompt tests ─────────────────────────────────────────────────────────

function writePayloads(): string[] {
  return mockInvoke.mock.calls
    .filter(([channel]) => channel === IPC.WriteToAgent)
    .map(([, payload]) => (payload as { data: string }).data);
}

describe('sendPrompt', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const harness = expectDefined(core.harness, 'mock store harness');
    harness.reset(harness.state());
    mockInvoke.mockResolvedValue(undefined);
    mockIsAgentBracketedPasteEnabled.mockReturnValue(false);
    mockAgents = { 'agent-1': { status: 'running' } };
    mockTasks = { 'task-1': { agentIds: [], shellAgentIds: [], lastPrompt: '' } };
  });

  it('cancels an automated prompt during readiness retries', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    mockInvoke.mockRejectedValue(new Error('agent not found'));
    const sending = sendPrompt('task-1', 'agent-1', 'Child complete', {
      signal: controller.signal,
    });
    const result = expect(sending).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    await vi.advanceTimersByTimeAsync(50);
    await result;
    expect(writePayloads()).toEqual(['\x1b[I']);
    expect(mockTasks['task-1'].lastPrompt).toBe('');
    vi.useRealTimers();
  });

  it('does not write the automated body if policy changes while focus delivery is pending', async () => {
    const controller = new AbortController();
    mockInvoke.mockImplementationOnce(async () => {
      controller.abort();
    });
    await expect(
      sendPrompt('task-1', 'agent-1', 'Child complete', { signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(writePayloads()).toEqual(['\x1b[I']);
    expect(mockTasks['task-1'].lastPrompt).toBe('');
  });

  it('cancels automatic Enter during the paste delay without changing manual delivery', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const sending = sendPrompt('task-1', 'agent-1', 'Child complete', {
      signal: controller.signal,
    });
    const result = expect(sending).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(0);
    expect(writePayloads()).toEqual(['\x1b[I', 'Child complete']);
    expect(mockInvoke).toHaveBeenLastCalledWith(IPC.WriteToAgent, {
      agentId: 'agent-1',
      data: 'Child complete',
      automation: true,
    });
    controller.abort();
    await vi.advanceTimersByTimeAsync(500);
    await result;
    expect(writePayloads()).not.toContain('\r');
    expect(mockTasks['task-1'].lastPrompt).toBe('');
    mockInvoke.mockClear();
    const manual = sendPrompt('task-1', 'agent-1', 'Manual prompt');
    await vi.advanceTimersByTimeAsync(500);
    await manual;
    expect(writePayloads()).toEqual(['\x1b[I', 'Manual prompt', '\r']);
    vi.useRealTimers();
  });

  it('clears the decision Project chat flagged when it is sent a message', async () => {
    const chat = 'kanban-agent-p1';
    mockTasks = { [chat]: { agentIds: ['agent-1'], shellAgentIds: [], lastPrompt: '' } };
    mockAgents['agent-1'] = { id: 'agent-1', taskId: chat, status: 'running' };
    flagProjectChatDecision(chat, { question: 'API first?' });
    await sendPrompt(chat, 'agent-1', 'API first');
    expect(projectChatDecision(chat)).toBeUndefined();
  });

  it('keeps the decision Project chat flagged when the message fails to reach it', async () => {
    const chat = 'kanban-agent-p1';
    mockTasks = { [chat]: { agentIds: ['agent-1'], shellAgentIds: [], lastPrompt: '' } };
    mockAgents['agent-1'] = { id: 'agent-1', taskId: chat, status: 'running' };
    flagProjectChatDecision(chat, { question: 'API first?' });
    await expect(
      sendPrompt(chat, 'agent-1', 'API first', {
        assertDocumentTarget: () => {
          throw new Error('target moved');
        },
      }),
    ).rejects.toThrow('target moved');
    expect(projectChatDecision(chat)?.question).toBe('API first?');
  });

  it('wraps prompt text in bracketed paste when the agent enabled it', async () => {
    mockIsAgentBracketedPasteEnabled.mockReturnValue(true);

    await sendPrompt('task-1', 'agent-1', 'hello Codex');

    expect(writePayloads()).toEqual(['\x1b[I', '\x1b[200~hello Codex\x1b[201~', '\r']);
    expect(mockSetStore).toHaveBeenCalledWith('tasks', 'task-1', 'lastPrompt', 'hello Codex');
  });

  it('sends a document as one guarded write and preserves input typed during delivery', async () => {
    const assertDocumentTarget = vi.fn();
    mockTasks['task-1'].agentIds = ['agent-1'];
    mockInvoke.mockImplementation(async (channel: string) => {
      if (channel === IPC.WriteToAgent) {
        mockTasks['task-1'].terminalInputPending = true;
        return true;
      }
    });
    await sendPrompt('task-1', 'agent-1', 'Check this', { assertDocumentTarget });
    expect(assertDocumentTarget).toHaveBeenCalledOnce();
    expect(writePayloads()).toEqual(['Check this']);
    expect(mockInvoke).toHaveBeenCalledWith(IPC.WriteToAgent, {
      taskId: 'task-1',
      agentId: 'agent-1',
      data: 'Check this',
      documentPrompt: true,
    });
    expect(mockTasks['task-1'].terminalInputPending).toBe(true);
  });

  it('requests the question guard for every write of a babysit prompt', async () => {
    await sendPrompt('task-1', 'agent-1', 'fix CI', { appPrompt: true, stopOnQuestion: true });
    const writes = mockInvoke.mock.calls.filter(([channel]) => channel === IPC.WriteToAgent);
    expect(writes.map(([, args]) => args)).toEqual(
      ['\x1b[I', 'fix CI', '\r'].map((data) => ({
        taskId: 'task-1',
        agentId: 'agent-1',
        data,
        stopOnQuestion: true,
      })),
    );
  });

  it('sends raw prompt text when bracketed paste is not enabled', async () => {
    await sendPrompt('task-1', 'agent-1', 'hello Codex');

    expect(writePayloads()).toEqual(['\x1b[I', 'hello Codex', '\r']);
  });

  it('clears stale terminal input after the app submits a prompt', async () => {
    mockTasks['task-1'].agentIds = ['agent-1'];
    mockTasks['task-1'].terminalInputPending = true;
    await sendPrompt('task-1', 'agent-1', 'Continue');
    expect(mockTasks['task-1'].terminalInputPending).toBeUndefined();
  });

  it('keeps terminal input pending if submitting Enter fails', async () => {
    mockTasks['task-1'].agentIds = ['agent-1'];
    mockTasks['task-1'].terminalInputPending = true;
    mockInvoke.mockImplementation(async (_channel, payload) => {
      if (payload?.data === '\r') throw new Error('PTY closed');
    });
    await expect(sendPrompt('task-1', 'agent-1', 'Continue')).rejects.toThrow('PTY closed');
    expect(mockTasks['task-1'].terminalInputPending).toBe(true);
  });

  it('does not clear the main terminal draft when sending to another agent', async () => {
    mockTasks['task-1'].agentIds = ['main-agent', 'agent-1'];
    mockTasks['task-1'].terminalInputPending = true;
    await sendPrompt('task-1', 'agent-1', 'Continue');
    expect(mockTasks['task-1'].terminalInputPending).toBe(true);
  });

  it.each([
    'please explain our architecture in reasoning graph',
    'show the Reasoning Graph',
    'update the mindmap',
    'create a mind map',
    'show a live map',
  ])('includes canvas tool guidance with the chat request: %s', async (prompt) => {
    mockAgents['agent-1'] = { status: 'running', canvasTools: true };
    mockTasks['task-1'].promptedAgentIds = ['agent-1'];
    mockIsAgentBracketedPasteEnabled.mockReturnValue(true);

    await sendPrompt('task-1', 'agent-1', prompt);

    const writes = writePayloads();
    expect(writes).toHaveLength(3);
    expect(writes[1].startsWith('\x1b[200~')).toBe(true);
    expect(writes[1]).toContain(prompt);
    expect(writes[1]).toContain('canvas_open with view "reasoning"');
    expect(writes[1]).toContain('reasoning_read and reasoning_update');
    expect(writes[1]).toContain('mindmap_read and mindmap_update');
    expect(writes[1]).toContain('A Mermaid diagram or text graph in chat does not populate');
    expect(writes[1].endsWith('\x1b[201~')).toBe(true);
    expect(writes[2]).toBe('\r');
    expect(mockTasks['task-1'].lastPrompt).toBe(prompt);
  });

  it('sends the canvas guidance once per agent session and never with app prompts', async () => {
    mockAgents['agent-1'] = { status: 'running', canvasTools: true, generation: 3 };
    mockTasks['task-1'].promptedAgentIds = ['agent-1'];
    const prompt = 'update the mind map';

    await sendPrompt('task-1', 'agent-1', prompt, { appPrompt: true });
    expect(writePayloads()[1]).toBe(prompt);

    await sendPrompt('task-1', 'agent-1', prompt);
    expect(writePayloads()[4]).toContain('mindmap_read and mindmap_update');

    await sendPrompt('task-1', 'agent-1', 'and the reasoning graph too');
    expect(writePayloads()[7]).toBe('and the reasoning graph too');

    mockAgents['agent-1'] = { status: 'running', canvasTools: true, generation: 4 };
    await sendPrompt('task-1', 'agent-1', prompt);
    expect(writePayloads()[10]).toContain('mindmap_read and mindmap_update');
  });

  it('sends the canvas guidance again when the delivery failed', async () => {
    mockAgents['agent-1'] = { status: 'running', canvasTools: true, generation: 5 };
    mockTasks['task-1'].promptedAgentIds = ['agent-1'];
    const prompt = 'update the mind map';
    mockInvoke.mockImplementationOnce(async () => {}).mockRejectedValueOnce(new Error('gone'));

    await expect(sendPrompt('task-1', 'agent-1', prompt)).rejects.toThrow('gone');
    await sendPrompt('task-1', 'agent-1', prompt);
    expect(writePayloads().at(-2)).toContain('mindmap_read and mindmap_update');
  });

  it('does not mark a session restarted mid-send as guided', async () => {
    mockAgents['agent-1'] = { status: 'running', canvasTools: true, generation: 6 };
    mockTasks['task-1'].promptedAgentIds = ['agent-1'];
    const prompt = 'update the mind map';
    mockInvoke.mockImplementation(async (channel: string, payload: unknown) => {
      // The agent restarts while the prompt text is on its way to the old session.
      if (channel === IPC.WriteToAgent && (payload as { data: string }).data.includes(prompt))
        mockAgents['agent-1'] = { status: 'running', canvasTools: true, generation: 7 };
    });

    await sendPrompt('task-1', 'agent-1', prompt);
    expect(mockAgents['agent-1']).not.toHaveProperty('canvasGuidanceGeneration');

    await sendPrompt('task-1', 'agent-1', prompt);
    expect(writePayloads().at(-2)).toContain('mindmap_read and mindmap_update');
    expect(mockAgents['agent-1']).toMatchObject({ canvasGuidanceGeneration: 7 });
  });

  it.each([false, undefined])(
    'does not advertise unavailable canvas tools (%s)',
    async (available) => {
      mockAgents['agent-1'] = { status: 'running', canvasTools: available };
      const prompt = 'please explain our architecture in reasoning graph';

      await sendPrompt('task-1', 'agent-1', prompt);

      expect(writePayloads()).toEqual(['\x1b[I', prompt, '\r']);
    },
  );

  it('does not repeat canvas guidance the prompt already carries', async () => {
    mockAgents['agent-1'] = { status: 'running', canvasTools: true, generation: 1 };
    const prompt = `why was this sent?\n\n---\n${CANVAS_INSTRUCTIONS}`;

    await sendPrompt('task-1', 'agent-1', prompt);

    expect(writePayloads()[1]).toBe(prompt);
  });

  it('leaves unrelated prompts unchanged when canvas tools are available', async () => {
    mockAgents['agent-1'] = { status: 'running', canvasTools: true };

    await sendPrompt('task-1', 'agent-1', 'explain our architecture');

    expect(writePayloads()).toEqual(['\x1b[I', 'explain our architecture', '\r']);
  });

  it('checks canvas availability after startup when sending the initial prompt', async () => {
    const prompt = 'please explain our architecture in reasoning graph';
    mockTasks['task-1'].agentIds = ['agent-1'];
    mockTasks['task-1'].initialPrompt = prompt;
    mockInvoke.mockImplementationOnce(async () => {
      mockAgents['agent-1'] = { status: 'running', canvasTools: true };
    });

    await sendPrompt('task-1', 'agent-1', prompt);

    expect(writePayloads()[1]).toContain('canvas_open with view "reasoning"');
    expect(mockTasks['task-1'].initialPrompt).toBeUndefined();
    expect(mockTasks['task-1'].lastPrompt).toBe(prompt);
  });

  it('appends project memory to the first prompt only as it is written', async () => {
    const prompt = 'Fix the token refresh';
    mockAgents['agent-1'] = { status: 'running' };
    mockTasks['task-1'].agentIds = ['agent-1'];
    mockTasks['task-1'].initialPrompt = prompt;
    vi.mocked(memoryForFirstPrompt).mockResolvedValueOnce(
      'Project notes\n- (fact) Tokens last 5 minutes.',
    );

    await sendPrompt('task-1', 'agent-1', prompt);

    // A session without the app's tools cannot expand an index.
    expect(memoryForFirstPrompt).toHaveBeenCalledWith('task-1', { tools: false });
    const written = writePayloads().find((data) => data.includes(prompt)) ?? '';
    expect(written.indexOf(prompt)).toBeLessThan(written.indexOf('Tokens last 5 minutes.'));
    expect(mockTasks['task-1'].lastPrompt).toBe(prompt);
    expect(JSON.stringify(mockTasks['task-1'].promptHistory)).not.toContain('Tokens last');

    vi.mocked(memoryForFirstPrompt).mockClear();
    await sendPrompt('task-1', 'agent-1', 'And add a test');
    expect(memoryForFirstPrompt).not.toHaveBeenCalled();
  });

  it('appends project memory to a first prompt that was never queued', async () => {
    mockAgents['agent-1'] = { status: 'running' };
    mockAgents['agent-2'] = { status: 'running' };
    mockTasks['task-1'].agentIds = ['agent-1', 'agent-2'];
    // Created without a prompt, or from a dropped link: nothing was queued.
    mockTasks['task-1'].initialPrompt = undefined;
    vi.mocked(memoryForFirstPrompt).mockResolvedValue(
      'Project notes\n- (fact) Tokens last 5 minutes.',
    );

    // A second pane's first prompt is not the task's first prompt.
    await sendPrompt('task-1', 'agent-2', 'Review the plan');
    expect(memoryForFirstPrompt).not.toHaveBeenCalled();
    mockTasks['task-1'].promptHistory = undefined;
    mockTasks['task-1'].lastPrompt = '';

    await sendPrompt('task-1', 'agent-1', 'Fix the token refresh');
    expect(memoryForFirstPrompt).toHaveBeenCalledOnce();
    expect(writePayloads().find((data) => data.includes('Fix the token refresh'))).toContain(
      'Tokens last 5 minutes.',
    );
    vi.mocked(memoryForFirstPrompt).mockReset();
    vi.mocked(memoryForFirstPrompt).mockResolvedValue('');
  });

  it("leaves memory out of a sub-task's prompts: main sent it with the assignment", async () => {
    mockAgents['agent-1'] = { status: 'running' };
    mockTasks['task-1'].agentIds = ['agent-1'];
    mockTasks['task-1'].initialPrompt = undefined;
    mockTasks['task-1'].coordinatedBy = 'coord-1';
    try {
      await sendPrompt('task-1', 'agent-1', 'Also handle retries');
      expect(memoryForFirstPrompt).not.toHaveBeenCalled();
    } finally {
      mockTasks['task-1'].coordinatedBy = undefined;
    }
  });

  it('appends project memory when the queued prompt was edited before sending', async () => {
    // With the app's tools, a large memory can go as an index.
    mockAgents['agent-1'] = { status: 'running', canvasTools: true };
    mockTasks['task-1'].agentIds = ['agent-1'];
    mockTasks['task-1'].initialPrompt = 'Fix the token refresh';

    await sendPrompt('task-1', 'agent-1', 'Fix the token refresh and add a test');
    expect(memoryForFirstPrompt).toHaveBeenCalledWith('task-1', { tools: true });
  });

  it('routes chat prompts through app-server without writing into the hidden terminal', async () => {
    mockAgents = { 'agent-1': { status: 'running', def: { id: 'codex' } } };
    mockTasks['task-1'].agentIds = ['agent-1'];
    mockTasks['task-1'].mainAgentView = 'chat';
    await sendPrompt('task-1', 'agent-1', 'hello chat');
    expect(mockInvoke).toHaveBeenCalledWith(IPC.AgentChat, {
      action: 'send',
      agentId: 'agent-1',
      text: 'hello chat',
    });
    expect(writePayloads()).toEqual([]);
    expect(mockTasks['task-1'].lastPrompt).toBe('hello chat');
  });

  it('supplies canvas guidance to a fresh chat and keeps it out of later messages and history', async () => {
    const items: { kind: 'user'; text: string }[] = [];
    mockAgents = {
      'agent-1': {
        status: 'running',
        def: { id: 'codex' },
        canvasTools: true,
        chatState: { items },
      },
    };
    mockTasks['task-1'].agentIds = ['agent-1'];
    mockTasks['task-1'].mainAgentView = 'chat';
    const sentText = () => (mockInvoke.mock.lastCall?.[1] as { text: string }).text;
    await sendPrompt('task-1', 'agent-1', 'Create a mind map');
    expect(sentText()).toContain('canvas_open');
    expect(mockTasks['task-1'].lastPrompt).toBe('Create a mind map');
    items.push({ kind: 'user', text: 'Create a mind map' });
    await sendPrompt('task-1', 'agent-1', 'Continue');
    expect(sentText()).toBe('Continue');
  });

  it('supplies canvas guidance to chat only when a prompt mentions a canvas, once per session', async () => {
    const items: { kind: 'user'; text: string }[] = [];
    mockAgents = {
      'agent-1': {
        status: 'running',
        def: { id: 'codex' },
        canvasTools: true,
        generation: 2,
        chatState: { items },
      },
    };
    mockTasks['task-1'].agentIds = ['agent-1'];
    mockTasks['task-1'].mainAgentView = 'chat';
    const sentText = () => (mockInvoke.mock.lastCall?.[1] as { text: string }).text;

    await sendPrompt('task-1', 'agent-1', 'fix the typo');
    expect(sentText()).toBe('fix the typo');
    items.push({ kind: 'user', text: 'fix the typo' });

    await sendPrompt('task-1', 'agent-1', 'now show it in a mind map');
    expect(sentText()).toContain('mindmap_read and mindmap_update');

    await sendPrompt('task-1', 'agent-1', 'update the mind map');
    expect(sentText()).toBe('update the mind map');
  });

  it('delivers chat images and records only accepted prompts', async () => {
    mockAgents = { 'agent-1': { status: 'running', def: { id: 'codex' } } };
    mockTasks['task-1'].agentIds = ['agent-1'];
    mockTasks['task-1'].mainAgentView = 'chat';
    const images = [{ name: 'shot.png', mediaType: 'image/png' as const, data: 'AAAA' }];
    mockInvoke.mockRejectedValueOnce(new Error('Disconnected'));
    await expect(sendPrompt('task-1', 'agent-1', 'hello chat', { images })).rejects.toThrow(
      'Disconnected',
    );
    expect(mockTasks['task-1'].lastPrompt).toBe('');
    await sendPrompt('task-1', 'agent-1', 'hello chat', { images });
    expect(mockInvoke).toHaveBeenLastCalledWith(IPC.AgentChat, {
      action: 'send',
      agentId: 'agent-1',
      text: 'hello chat',
      images,
    });
    expect(mockTasks['task-1'].lastPrompt).toBe('hello chat');
    expect(writePayloads()).toEqual([]);
  });

  it('does not record a prompt rejected by app-server', async () => {
    mockAgents = { 'agent-1': { status: 'running', def: { id: 'codex' } } };
    mockTasks['task-1'].agentIds = ['agent-1'];
    mockTasks['task-1'].mainAgentView = 'chat';
    mockInvoke.mockRejectedValue(new Error('Disconnected'));
    await expect(sendPrompt('task-1', 'agent-1', 'not accepted')).rejects.toThrow('Disconnected');
    expect(mockTasks['task-1'].lastPrompt).toBe('');
    expect(writePayloads()).toEqual([]);
  });

  it('keeps Enter outside the bracketed paste block', async () => {
    mockIsAgentBracketedPasteEnabled.mockReturnValue(true);

    await sendPrompt('task-1', 'agent-1', 'line 1\nline 2');

    expect(writePayloads()).toEqual(['\x1b[I', '\x1b[200~line 1\nline 2\x1b[201~', '\r']);
  });

  it('drops controls and invisible characters that keep Claude Code from submitting', async () => {
    mockIsAgentBracketedPasteEnabled.mockReturnValue(true);
    // Each of these made Claude Code hold the paste; a paste end must not escape it either.
    const text = 'FAIL\b\x07 a\r\nb \u{1F468}‍\u{1F469}\x1b[201~x';

    await sendPrompt('task-1', 'agent-1', text, { appPrompt: true });

    expect(writePayloads()).toEqual([
      '\x1b[I',
      '\x1b[200~FAIL a\nb \u{1F468}\u{1F469}[201~x\x1b[201~',
      '\r',
    ]);
    expect(mockSetStore).toHaveBeenCalledWith('tasks', 'task-1', 'lastPrompt', text);
  });

  it('records repeated sent prompts separately and preserves the legacy last prompt', async () => {
    mockTasks['task-1'].lastPrompt = 'Earlier prompt';
    mockAgents['agent-1'] = { status: 'running', def: { name: 'Codex' } };
    await sendPrompt('task-1', 'agent-1', 'continue');
    await sendPrompt('task-1', 'agent-1', 'continue');
    expect(mockTasks['task-1'].promptHistory).toEqual([
      { text: 'Earlier prompt' },
      { text: 'continue', sentAt: expect.any(Number), agentId: 'agent-1' },
      { text: 'continue', sentAt: expect.any(Number), agentId: 'agent-1' },
    ]);
  });

  it('records terminal-entered prompts, but ignores empty input and removed tasks', () => {
    setLastPrompt('task-1', 'Typed in the terminal', 'agent-1');
    setLastPrompt('task-1', '   ', 'agent-1');
    setLastPrompt('missing', 'Do not recreate this task', 'agent-1');
    expect(mockTasks['task-1'].promptHistory).toHaveLength(1);
    expect(mockTasks['task-1'].lastPrompt).toBe('Typed in the terminal');
    expect(mockTasks.missing).toBeUndefined();
  });

  it('keeps only the most recent prompts so a long session cannot grow the save forever', () => {
    for (let i = 0; i < MAX_PROMPT_HISTORY + 20; i++) setLastPrompt('task-1', `prompt ${i}`);
    const history = mockTasks['task-1'].promptHistory as Array<{ text: string }>;
    expect(history).toHaveLength(MAX_PROMPT_HISTORY);
    expect(history[0].text).toBe('prompt 20');
    expect(history.at(-1)?.text).toBe(`prompt ${MAX_PROMPT_HISTORY + 19}`);
  });

  it('does not record a prompt when sending fails', async () => {
    mockInvoke.mockRejectedValueOnce(new Error('PTY closed'));
    await expect(sendPrompt('task-1', 'agent-1', 'not sent')).rejects.toThrow('PTY closed');
    expect(mockTasks['task-1'].promptHistory).toBeUndefined();
    expect(mockTasks['task-1'].lastPrompt).toBe('');
  });

  it.each(['landed_pending_review', 'landed_cleanup_failed', 'reviewed'] as const)(
    'does not write to the agent when the task is %s',
    async (landingState) => {
      mockTasks['task-1'].landingState = landingState;

      await expect(sendPrompt('task-1', 'agent-1', 'hello Codex')).rejects.toThrow(
        'no longer writable',
      );

      expect(writePayloads()).toEqual([]);
      expect(mockSetStore).not.toHaveBeenCalledWith('tasks', 'task-1', 'lastPrompt', 'hello Codex');
    },
  );
});

// ─── MCP_TaskCleanupFailed IPC handler ───────────────────────────────────────

const cleanupFailedHandler = ipcHandlers.get(IPC.MCP_TaskCleanupFailed);
if (!cleanupFailedHandler) throw new Error('mcp_task_cleanup_failed handler not registered');

describe('MCP_TaskCleanupFailed IPC handler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const harness = expectDefined(core.harness, 'mock store harness');
    harness.reset(harness.state());
    mockTasks = {
      'task-1': {
        agentIds: ['agent-1'],
        shellAgentIds: [],
        closingStatus: 'closing',
      },
    };
  });

  it('marks the task closingStatus as error', () => {
    cleanupFailedHandler({ taskId: 'task-1', error: 'git worktree delete failed' });

    expect(mockTasks['task-1'].closingStatus).toBe('error');
  });

  it('sets closingError to the error message', () => {
    cleanupFailedHandler({ taskId: 'task-1', error: 'git worktree delete failed' });

    expect(mockTasks['task-1'].closingError).toBe('git worktree delete failed');
  });

  it('does NOT remove the task from the store', () => {
    cleanupFailedHandler({ taskId: 'task-1', error: 'delete failed' });

    expect(mockTasks['task-1']).toBeDefined();
  });

  it('is a no-op if the task does not exist', () => {
    expect(() =>
      cleanupFailedHandler({ taskId: 'nonexistent', error: 'delete failed' }),
    ).not.toThrow();
    expect(mockTasks['task-1'].closingStatus).toBe('closing');
  });
});

// ─── closeTask — IPC ordering (#37) ──────────────────────────────────────────

describe('closeTask — IPC cleanup ordering', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const harness = expectDefined(core.harness, 'mock store harness');
    harness.reset(harness.state());
    mockInvoke.mockResolvedValue(undefined);
  });

  it('keeps a task whose worktree is still there, to be closed again', async () => {
    mockTasks['task-1'] = {
      agentIds: [],
      shellAgentIds: [],
      gitIsolation: 'worktree',
      worktreePath: '/repo/.worktrees/a',
      projectId: 'proj-1',
    };
    const removalWarning = 'The worktree could not be removed.';
    mockInvoke.mockImplementation(async (channel: string) =>
      channel === IPC.DeleteTask ? { removalWarning } : undefined,
    );
    await closeTask('task-1', { mergedHead: 'merged' });
    expect(mockTasks['task-1']).toMatchObject({
      closingStatus: 'error',
      closingError: expect.stringContaining(removalWarning),
    });

    mockInvoke.mockResolvedValue(undefined);
    await closeTask('task-1');
    expect(mockTasks['task-1']?.closingStatus).toBe('removing');
  });

  it.each([
    { gitIsolation: 'direct', externalWorktree: undefined, removes: true },
    { gitIsolation: 'none', externalWorktree: undefined, removes: true },
    { gitIsolation: 'worktree', externalWorktree: true, removes: true },
    { gitIsolation: 'worktree', externalWorktree: undefined, removes: false },
  ])(
    'removes reasoning reports only when the checkout outlives the task: %j',
    async ({ gitIsolation, externalWorktree, removes }) => {
      mockTasks['task-1'] = {
        agentIds: [],
        shellAgentIds: [],
        gitIsolation,
        externalWorktree,
        worktreePath: '/repo',
        projectId: 'proj-1',
      };
      mockInvoke.mockResolvedValue(undefined);

      await closeTask('task-1');

      const removal = mockInvoke.mock.calls.find(([c]) => c === IPC.RemoveReasoningFeeds);
      expect(removal?.[1]).toEqual(
        removes ? { worktreePath: '/repo', taskId: 'task-1' } : undefined,
      );
      expect(mockTasks['task-1']?.closingStatus).toBe('removing');
    },
  );

  // Its check runs stop there, as nothing is deleted.
  it.each([
    { gitIsolation: 'direct' },
    { gitIsolation: 'none' },
    { gitIsolation: 'worktree', externalWorktree: true },
  ])('unregisters a task whose checkout stays: %j', async (kept) => {
    mockTasks['task-1'] = {
      agentIds: [],
      shellAgentIds: [],
      worktreePath: '/repo',
      projectId: 'proj-1',
      ...kept,
    };

    await closeTask('task-1');

    expect(mockInvoke).not.toHaveBeenCalledWith(IPC.DeleteTask, expect.anything());
    expect(mockInvoke).toHaveBeenCalledWith(IPC.DelegationRequest, {
      action: 'unregister',
      taskId: 'task-1',
    });
  });

  it.each([
    ['a branch that goes with its task', {}, true, undefined],
    ['the user’s own branch', { githubUrl: undefined }, false, undefined],
    ['a branch the project keeps', {}, false, ['left', 'fix-typo']],
    [
      'an imported one',
      { githubUrl: undefined, externalWorktree: true },
      true,
      ['left', 'fix-typo'],
    ],
  ])(
    'remembers that a branch holds code from outside: %s',
    async (_, task, deleteBranchOnClose, remembered) => {
      mockProjects = [
        { id: 'proj-1', path: '/repo', ...(remembered && { foreignBranches: ['left'] }) },
      ];
      vi.mocked(getProject).mockReturnValueOnce({ deleteBranchOnClose } as never);
      mockTasks['task-1'] = {
        agentIds: [],
        shellAgentIds: [],
        projectId: 'proj-1',
        gitIsolation: 'worktree',
        branchName: 'fix-typo',
        githubUrl: 'https://github.com/o/r/pull/5',
        ...task,
      };
      await closeTask('task-1');
      expect(mockProjects[0]?.foreignBranches).toEqual(remembered);
    },
  );

  it('passes the teardown script to DeleteTask and shows its failure', async () => {
    mockTasks['task-1'] = {
      name: 'Fix login',
      agentIds: [],
      shellAgentIds: [],
      gitIsolation: 'worktree',
      branchName: 'task/x',
      worktreePath: '/repo/.worktrees/task/x',
      projectId: 'proj-1',
    };
    vi.mocked(getProject).mockReturnValue({
      id: 'proj-1',
      path: '/repo',
      worktreeTeardownScript: 'docker compose down',
    } as never);
    mockInvoke.mockImplementation((channel: string) =>
      Promise.resolve(
        channel === IPC.DeleteTask
          ? { teardownWarning: 'Teardown script exited with code 1.' }
          : undefined,
      ),
    );

    await closeTask('task-1');

    const del = mockInvoke.mock.calls.find(([c]) => c === IPC.DeleteTask);
    expect(del?.[1]).toMatchObject({ teardownScript: 'docker compose down', projectId: 'proj-1' });
    expect(showNotification).toHaveBeenCalledWith(
      'Closed “Fix login”. Teardown script exited with code 1.',
      expect.anything(),
    );
    expect(mockTasks['task-1']?.closingStatus).toBe('removing');
  });

  it('sends no teardown script for a project without one', async () => {
    mockTasks['task-1'] = {
      agentIds: [],
      shellAgentIds: [],
      gitIsolation: 'worktree',
      branchName: 'task/x',
      worktreePath: '/repo/.worktrees/task/x',
      projectId: 'proj-1',
    };
    vi.mocked(getProject).mockReturnValue({ id: 'proj-1', path: '/repo' } as never);

    await closeTask('task-1');

    const del = mockInvoke.mock.calls.find(([c]) => c === IPC.DeleteTask);
    expect(del?.[1]).not.toHaveProperty('teardownScript');
  });

  it('MCP_CoordinatedTaskClosed rejection is swallowed and task is still removed', async () => {
    mockTasks['task-1'] = {
      agentIds: ['agent-1'],
      shellAgentIds: [],
      coordinatedBy: 'coord-1',
      gitIsolation: 'direct', // skip DeleteTask to keep invoke sequence simple
      projectId: 'proj-1',
    };
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === IPC.MCP_CoordinatedTaskClosed) {
        return Promise.reject(new Error('backend gone'));
      }
      return Promise.resolve(undefined);
    });

    await closeTask('task-1');

    // removeTaskFromStore marks 'removing' synchronously; setTimeout deletion is not awaited
    expect(mockTasks['task-1']?.closingStatus).toBe('removing');
  });

  it('MCP_CoordinatedTaskClosed resolves before removeTaskFromStore is called', async () => {
    const order: string[] = [];
    mockTasks['task-1'] = {
      agentIds: [],
      shellAgentIds: [],
      coordinatedBy: 'coord-1',
      gitIsolation: 'direct',
      projectId: 'proj-1',
    };
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === IPC.MCP_CoordinatedTaskClosed) {
        return Promise.resolve(undefined).then(() => {
          order.push('ipc');
        });
      }
      return Promise.resolve(undefined);
    });
    // Intercept setStore to detect when removeTaskFromStore marks task as 'removing'
    const origImpl = mockSetStore.getMockImplementation();
    mockSetStore.mockImplementation((...args: unknown[]) => {
      if (origImpl) origImpl(...args);
      // Phase-1 of removeTaskFromStore: setStore('tasks', id, 'closingStatus', 'removing')
      if (args[2] === 'closingStatus' && args[3] === 'removing') order.push('remove');
    });

    await closeTask('task-1');

    const ipcIdx = order.indexOf('ipc');
    const removeIdx = order.indexOf('remove');
    expect(ipcIdx).toBeGreaterThanOrEqual(0);
    expect(removeIdx).toBeGreaterThan(ipcIdx);
  });

  it('closes a parent through one backend lifecycle operation', async () => {
    vi.mocked(getCoordinatorChildren).mockReturnValue({ active: [], collapsed: [] });
    mockTasks['coord-1'] = {
      id: 'coord-1',
      agentIds: ['agent-coord'],
      shellAgentIds: [],
      coordinatorMode: true,
      gitIsolation: 'direct',
      projectId: 'proj-1',
    };
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === IPC.DelegationRequest) return Promise.resolve({ detachedChildIds: [] });
      return Promise.resolve(undefined);
    });

    await closeTask('coord-1');

    expect(mockInvoke).toHaveBeenCalledWith(IPC.DelegationRequest, {
      action: 'closeParent',
      taskId: 'coord-1',
      removal: null,
    });
    expect(mockInvoke).not.toHaveBeenCalledWith(IPC.MCP_CoordinatorDeregistered, expect.anything());
    // removeTaskFromStore marks 'removing' synchronously; setTimeout deletion is not awaited
    expect(mockTasks['coord-1']?.closingStatus).toBe('removing');
  });

  it("reports a failed teardown when a parent's worktree is removed", async () => {
    vi.mocked(getCoordinatorChildren).mockReturnValue({ active: [], collapsed: [] });
    mockTasks['coord-1'] = {
      name: 'Fix login',
      agentIds: ['agent-coord'],
      shellAgentIds: [],
      coordinatorMode: true,
      gitIsolation: 'worktree',
      projectId: 'proj-1',
    };
    mockInvoke.mockImplementation((channel: string) =>
      Promise.resolve(
        channel === IPC.DelegationRequest
          ? { detachedChildIds: [], teardownWarning: 'Teardown script exited with code 1.' }
          : undefined,
      ),
    );

    await closeTask('coord-1');

    expect(showNotification).toHaveBeenCalledWith(
      'Closed “Fix login”. Teardown script exited with code 1.',
      expect.anything(),
    );
  });

  it('detaches coordinator children without clearing backend review state', async () => {
    mockInvoke.mockImplementation(async (channel: string) =>
      channel === IPC.DelegationRequest ? { detachedChildIds: ['child-1'] } : undefined,
    );
    vi.mocked(getCoordinatorChildren).mockReturnValue({ active: ['child-1'], collapsed: [] });
    mockTasks['coord-1'] = {
      agentIds: ['agent-coord'],
      shellAgentIds: [],
      coordinatorMode: true,
      gitIsolation: 'direct',
      projectId: 'proj-1',
    };
    mockTasks['child-1'] = {
      agentIds: ['agent-child'],
      shellAgentIds: [],
      coordinatedBy: 'coord-1',
      controlledBy: 'coordinator',
      mcpConfigPath: '/tmp/mcp.json',
      mcpStartupStatus: 'ready',
      mcpStartupError: 'stale',
      signalDoneReceived: true,
      needsReview: true,
      gitIsolation: 'direct',
      projectId: 'proj-1',
    };

    await closeTask('coord-1');

    expect(mockTasks['child-1'].coordinatedBy).toBeUndefined();
    expect(mockTasks['child-1'].controlledBy).toBeUndefined();
    expect(mockTasks['child-1'].mcpConfigPath).toBeUndefined();
    expect(mockTasks['child-1'].mcpStartupStatus).toBeUndefined();
    expect(mockTasks['child-1'].mcpStartupError).toBeUndefined();
    expect(mockTasks['child-1'].signalDoneReceived).toBe(true);
    expect(mockTasks['child-1'].needsReview).toBe(true);
  });

  describe('a task whose worktree could not be deleted', () => {
    const failed = (fields: Record<string, unknown> = {}) => ({
      name: 'Fix login',
      agentIds: ['agent-1'],
      shellAgentIds: [],
      gitIsolation: 'worktree',
      projectId: 'proj-1',
      branchName: 'task/one',
      worktreePath: '/old/.worktrees/task/one',
      closingStatus: 'error',
      closingError: 'belongs to another repository',
      ...fields,
    });
    const requests = () =>
      mockInvoke.mock.calls
        .filter(([channel]) => channel === IPC.DelegationRequest)
        .map(([, request]) => request);

    beforeEach(() => {
      vi.mocked(getCoordinatorChildren).mockReturnValue({ active: [], collapsed: [] });
      vi.mocked(getProjectPath).mockReturnValue('/new');
    });

    it('leaves the app without deleting its worktree or branch when the user keeps them', async () => {
      mockTasks['task-1'] = failed();

      await retryCloseTask('task-1', { keepWorktree: true });

      expect(mockInvoke).not.toHaveBeenCalledWith(IPC.DeleteTask, expect.anything());
      expect(mockInvoke).toHaveBeenCalledWith(IPC.KillAgent, { agentId: 'agent-1' });
      expect(requests()).toEqual([{ action: 'unregister', taskId: 'task-1' }]);
      expect(mockTasks['task-1']?.closingStatus).toBe('removing');
    });

    it('tries to delete them again on a plain retry', async () => {
      mockTasks['task-1'] = failed();

      await retryCloseTask('task-1');

      expect(mockInvoke).toHaveBeenCalledWith(
        IPC.DeleteTask,
        expect.objectContaining({
          projectRoot: '/new',
          worktreePath: '/old/.worktrees/task/one',
          branchName: 'task/one',
          deleteBranch: true,
        }),
      );
    });

    it("sends where a parent's worktree and project are now, or nothing to delete", async () => {
      mockInvoke.mockImplementation(async (channel: string) =>
        channel === IPC.DelegationRequest ? { detachedChildIds: [] } : undefined,
      );
      mockTasks['coord-1'] = failed({ id: 'coord-1', coordinatorMode: true });
      await retryCloseTask('coord-1');
      mockTasks['coord-1'] = failed({ id: 'coord-1', coordinatorMode: true });
      await retryCloseTask('coord-1', { keepWorktree: true });

      expect(requests()).toEqual([
        {
          action: 'closeParent',
          taskId: 'coord-1',
          removal: {
            projectRoot: '/new',
            worktreePath: '/old/.worktrees/task/one',
            deleteBranch: true,
          },
        },
        { action: 'closeParent', taskId: 'coord-1', removal: null },
      ]);
    });

    it('closes a parent that the main process does not know like any other task', async () => {
      mockInvoke.mockImplementation(async (channel: string) =>
        channel === IPC.DelegationRequest ? null : undefined,
      );
      vi.mocked(getCoordinatorChildren).mockReturnValue({ active: ['child-1'], collapsed: [] });
      mockTasks['coord-1'] = failed({ id: 'coord-1', coordinatorMode: true });
      mockTasks['child-1'] = failed({ coordinatedBy: 'coord-1', closingStatus: undefined });

      await retryCloseTask('coord-1', { keepWorktree: true });

      expect(mockInvoke).not.toHaveBeenCalledWith(IPC.DeleteTask, expect.anything());
      expect(mockTasks['coord-1']?.closingStatus).toBe('removing');
      expect(mockTasks['child-1'].coordinatedBy).toBeUndefined();
    });
  });
});

describe('Super Productivity completion wiring', () => {
  const worktreeTask = () => ({
    agentIds: [],
    shellAgentIds: [],
    gitIsolation: 'worktree',
    projectId: 'proj-1',
    branchName: 'task/task-1',
    worktreePath: '/repo/.worktrees/task-1',
    baseBranch: 'main',
  });

  beforeEach(() => {
    vi.clearAllMocks();
    const harness = expectDefined(core.harness, 'mock store harness');
    harness.reset(harness.state());
    vi.mocked(getProjectPath).mockReturnValue('/repo');
    mockProjects = [{ id: 'proj-1', path: '/repo' }];
    mockInvoke.mockImplementation((channel: string) =>
      Promise.resolve(
        channel === IPC.MergeTask ? { lines_added: 10, lines_removed: 2 } : undefined,
      ),
    );
  });

  it('arms a merged completion on merge with cleanup and fires it on removal', async () => {
    mockTasks['task-1'] = worktreeTask();
    await mergeTask('task-1', { cleanup: true });
    expect(armSpCompletion).toHaveBeenCalledWith('task-1', {
      kind: 'merged',
      linesAdded: 10,
      linesRemoved: 2,
    });
    expect(fireSpCompletion).toHaveBeenCalledWith('task-1');
    expect(armLibraryOutcome).toHaveBeenCalledWith('task-1', 'merged');
    expect(fireLibrarySnapshot).toHaveBeenCalledWith('task-1');
    expect(fireLibrarySnapshot).toHaveBeenCalledTimes(1);
  });

  it('removes a merged task even when unregistering its authority fails', async () => {
    mockTasks['task-1'] = { ...worktreeTask(), coordinatedBy: 'coord-1' };
    mockInvoke.mockImplementation((channel: string) =>
      channel === IPC.MergeTask
        ? Promise.resolve({ lines_added: 1, lines_removed: 0 })
        : channel === IPC.DelegationRequest
          ? Promise.reject(new Error('persist failed'))
          : Promise.resolve(undefined),
    );
    await mergeTask('task-1', { cleanup: true });
    // The worktree and branch are gone; keeping the task would leave it unrestorable.
    expect(fireSpCompletion).toHaveBeenCalledWith('task-1');
  });

  /** Answers the merge and the removal after it; a function is called with the task's state then. */
  function answer(merge: Record<string, unknown>, removal?: () => Promise<unknown>): void {
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === IPC.MergeTask)
        return Promise.resolve({
          main_branch: 'main',
          lines_added: 1,
          lines_removed: 0,
          merged_head: 'merged',
          ...merge,
        });
      return channel === IPC.DeleteTask && removal ? removal() : Promise.resolve(undefined);
    });
  }
  const removals = () => mockInvoke.mock.calls.filter(([channel]) => channel === IPC.DeleteTask);

  it('removes a task the merge has all of, its agents and teardown script included', async () => {
    mockTasks['task-1'] = { ...worktreeTask(), id: 'task-1', agentIds: ['agent-1'] };
    vi.mocked(getProject).mockReturnValue({
      id: 'proj-1',
      path: '/repo',
      worktreeTeardownScript: 'docker compose down',
    } as never);
    const statusAtRemoval: unknown[] = [];
    answer({}, async () => {
      statusAtRemoval.push(mockTasks['task-1']?.closingStatus);
    });
    const merging = mergeTask('task-1', { cleanup: true });
    // The merge may fail or take long; a shell opened meanwhile goes with the task too.
    expect(mockTasks['task-1'].closingStatus).toBeUndefined();
    mockTasks['task-1'].shellAgentIds = ['shell-1'];
    expect(await merging).toEqual([]);
    // Otherwise the stopped agents' signal exits show the card as failed.
    expect(statusAtRemoval).toEqual(['closing']);
    expect(removals()).toEqual([
      [
        IPC.DeleteTask,
        {
          taskId: 'task-1',
          agentIds: ['agent-1', 'shell-1'],
          projectRoot: '/repo',
          branchName: 'task/task-1',
          worktreePath: '/repo/.worktrees/task-1',
          deleteBranch: true,
          mergedHead: 'merged',
          teardownScript: 'docker compose down',
          projectId: 'proj-1',
        },
      ],
    ]);
  });

  it('can be cancelled until the merge has answered, and not while the task goes', async () => {
    mockTasks['task-1'] = { ...worktreeTask(), id: 'task-1' };
    const work: unknown[] = [];
    const noteWork = async () => void work.push([...taskGitWork('task-1')]);
    answer({}, noteWork);
    const merging = mergeTask('task-1', { cleanup: true });
    await noteWork();
    await merging;
    expect(work).toEqual([['merge'], []]);

    mockTasks['task-1'] = { ...worktreeTask(), id: 'task-1' };
    mockInvoke.mockRejectedValue(new Error('conflict'));
    await expect(mergeTask('task-1')).rejects.toThrow('conflict');
    expect(taskGitWork('task-1')).toEqual([]);
  });

  it('merges a task once, also when a phone asks for it meanwhile', async () => {
    mockTasks['task-1'] = { ...worktreeTask(), id: 'task-1' };
    const merging = mergeTask('task-1');
    await expect(mergeTask('task-1')).rejects.toThrow('Task is being merged already');
    await merging;
    expect(mockInvoke.mock.calls.filter(([c]) => c === IPC.MergeTask)).toHaveLength(1);

    mockTasks['task-1'].closingStatus = 'closing';
    await expect(mergeTask('task-1')).rejects.toThrow('Task is being closed');
    // One that could not be closed can still be merged.
    mockTasks['task-1'].closingStatus = 'error';
    await mergeTask('task-1');
  });

  it('leaves the task alone when the merge fails, or was to keep it', async () => {
    mockTasks['task-1'] = worktreeTask();
    await mergeTask('task-1', { cleanup: false });
    mockInvoke.mockImplementation((channel: string) =>
      channel === IPC.MergeTask ? Promise.reject(new Error('conflict')) : Promise.resolve(),
    );
    await expect(mergeTask('task-1', { cleanup: true })).rejects.toThrow('conflict');
    expect(removals()).toEqual([]);
    expect(mockTasks['task-1'].closingStatus).toBeUndefined();
  });

  it.each([
    ['the merge says so', { kept: ['Has a.js.', 'Has web.'] }, undefined, 0, 'Has a.js. Has web.'],
    ['its removal says so', {}, async () => ({ kept: ['Has a.js.'] }), 1, 'Has a.js.'],
    [
      'its removal fails',
      {},
      () => Promise.reject(new Error('No git')),
      1,
      'It could not be removed (No git).',
    ],
  ])('keeps a merged task open when %s', async (_, merge, removal, requested, reasons) => {
    mockTasks['task-1'] = { ...worktreeTask(), name: 'Add forecast' };
    answer(merge, removal);
    expect((await mergeTask('task-1', { cleanup: true })).join(' ')).toBe(reasons);
    expect(removals()).toHaveLength(requested);
    expect(showNotification).toHaveBeenCalledExactlyOnceWith(
      `Merged “Add forecast” into main · +1 −0. The task stays open. ${reasons}`,
      { tone: 'success', durationMs: 10_000 },
    );
    expect(mockTasks['task-1'].closingStatus).toBeUndefined();
    // It is not done yet, so nothing counts it as such.
    expect(recordMergedLines).not.toHaveBeenCalled();
    expect(recordTaskMerged).not.toHaveBeenCalled();
    expect(armSpCompletion).not.toHaveBeenCalled();
    expect(armLibraryOutcome).not.toHaveBeenCalled();
    expect(fireSpCompletion).not.toHaveBeenCalled();
  });

  it('says in one notice what went wrong around a merge', async () => {
    mockTasks['task-1'] = { ...worktreeTask(), name: 'Add forecast' };
    answer({ warning: 'Changes kept.' }, async () => ({
      teardownWarning: 'Teardown script exited with code 1.',
      removalWarning: 'The worktree could not be removed.',
    }));
    expect(await mergeTask('task-1', { cleanup: true })).toEqual([]);
    expect(showNotification).toHaveBeenCalledExactlyOnceWith(
      'Merged “Add forecast” into main · +1 −0. Changes kept. ' +
        'Teardown script exited with code 1. The worktree could not be removed.',
      { tone: 'error', durationMs: 10_000 },
    );
    expect(fireSpCompletion).toHaveBeenCalledWith('task-1');
  });

  it('stops the agents of a closed task even when its worktree cannot be deleted', async () => {
    mockTasks['task-1'] = {
      ...worktreeTask(),
      agentIds: ['agent-1'],
      shellAgentIds: ['shell-1'],
    };
    mockInvoke.mockImplementation((channel: string) =>
      channel === IPC.DeleteTask ? Promise.reject(new Error('locked')) : Promise.resolve(),
    );
    await closeTask('task-1');
    const kills = mockInvoke.mock.calls.filter(([channel]) => channel === IPC.KillAgent);
    expect(kills.map(([, args]) => args)).toEqual([{ agentId: 'agent-1' }, { agentId: 'shell-1' }]);
    expect(mockTasks['task-1']).toMatchObject({
      closingStatus: 'error',
      closingError: 'locked',
    });
  });

  it("closes a merged pull request's task only as far as that merge goes", async () => {
    mockTasks['task-1'] = { ...worktreeTask(), name: 'Add forecast', agentIds: ['agent-1'] };
    answer({}, async () => ({ kept: ['It has a.js.'] }));
    await closeTask('task-1', { mergedHead: 'merged' });
    expect(removals()[0]?.[1]).toMatchObject({ mergedHead: 'merged', agentIds: ['agent-1'] });
    // Stopping them is part of the removal, which has to wait until they are gone.
    expect(mockInvoke).not.toHaveBeenCalledWith(IPC.KillAgent, expect.anything());
    expect(mockInvoke).not.toHaveBeenCalledWith(IPC.StopPlanWatcher, expect.anything());
    expect(mockTasks['task-1'].closingStatus).toBeUndefined();
    // Nor does it count as merged once it is closed for another reason.
    expect(disarmSpCompletion).toHaveBeenCalledWith('task-1');
    expect(disarmLibraryOutcome).toHaveBeenCalledWith('task-1');
    expect(fireSpCompletion).not.toHaveBeenCalled();
    expect(showNotification).toHaveBeenCalledWith(
      'Merged “Add forecast”. The task stays open. It has a.js.',
      { tone: 'success', durationMs: 10_000 },
    );

    answer({}, async () => ({}));
    await closeTask('task-1', { mergedHead: 'merged' });
    expect(fireSpCompletion).toHaveBeenCalledWith('task-1');
  });

  it('counts a merged task that stays open as done, but not one whose merge failed', async () => {
    mockTasks['task-kept'] = { ...worktreeTask(), id: 'task-kept' };
    const kept = () => mockTasks['task-kept'] as unknown as Task;
    mockInvoke.mockRejectedValueOnce(new Error('conflict'));
    await expect(mergeTask('task-kept', { cleanup: false })).rejects.toThrow('conflict');
    expect(isTaskDone(kept())).toBe(false);
    await mergeTask('task-kept', { cleanup: false });
    expect(isTaskDone(kept())).toBe(true);
  });

  it('counts a merged task that stays for its work as done, but not one that is being removed', async () => {
    const task = (id: string) => mockTasks[id] as unknown as Task;
    mockTasks['task-left'] = { ...worktreeTask(), id: 'task-left' };
    answer({}, async () => ({ kept: ['Has a.js.'] }));
    await mergeTask('task-left', { cleanup: true });
    expect(isTaskDone(task('task-left'))).toBe(true);

    mockTasks['task-gone'] = { ...worktreeTask(), id: 'task-gone' };
    const done: boolean[] = [];
    answer({}, async () => {
      done.push(isTaskDone(task('task-gone')));
      return {};
    });
    await mergeTask('task-gone', { cleanup: true });
    done.push(isTaskDone(task('task-gone')));
    expect(done).toEqual([false, true]);
  });

  it('confirms a merge with its target branch and line counts', async () => {
    mockTasks['task-1'] = { ...worktreeTask(), name: 'Add forecast' };
    mockInvoke.mockImplementation((channel: string) =>
      Promise.resolve(
        channel === IPC.MergeTask
          ? { main_branch: 'main', lines_added: 10, lines_removed: 2 }
          : undefined,
      ),
    );
    await mergeTask('task-1', { cleanup: true });
    expect(showNotification).toHaveBeenCalledWith('Merged “Add forecast” into main · +10 −2', {
      tone: 'success',
    });
  });

  it('keeps a merge warning up instead of the success notice', async () => {
    mockTasks['task-1'] = { ...worktreeTask(), name: 'Add forecast' };
    mockInvoke.mockImplementation((channel: string) =>
      Promise.resolve(
        channel === IPC.MergeTask
          ? { main_branch: 'main', lines_added: 10, lines_removed: 2, warning: 'Changes kept.' }
          : undefined,
      ),
    );
    await mergeTask('task-1', { cleanup: true, allowDirtyTarget: true });
    expect(mockInvoke).toHaveBeenCalledWith(
      IPC.MergeTask,
      expect.objectContaining({ allowDirtyTarget: true }),
    );
    expect(showNotification).toHaveBeenCalledWith(
      'Merged “Add forecast” into main · +10 −2. Changes kept.',
      { tone: 'error', durationMs: 10_000 },
    );
  });

  it('has only the work the user was shown go with the task', async () => {
    mockTasks['task-1'] = worktreeTask();
    answer({}, async () => ({}));
    const shown = { files: ['a.ts'], repositories: ['The repository web has 2 stashes.'] };
    expect(await mergeTask('task-1', { cleanup: true, shown })).toEqual([]);
    // Once before the agents are stopped and once after, as they may still be writing.
    for (const channel of [IPC.MergeTask, IPC.DeleteTask])
      expect(mockInvoke).toHaveBeenCalledWith(channel, expect.objectContaining({ shown }));
  });

  it('says all there is to know after a merge in one notice', async () => {
    mockTasks['task-1'] = { ...worktreeTask(), name: 'Add forecast' };
    answer({ warning: 'Changes kept.', kept: ['It has a.js.'] });
    await mergeTask('task-1', { cleanup: true, note: 'Close by hand: #12.' });
    expect(showNotification).toHaveBeenCalledExactlyOnceWith(
      'Merged “Add forecast” into main · +1 −0. Close by hand: #12. The task stays open. ' +
        'It has a.js. Changes kept.',
      { tone: 'error', durationMs: 10_000 },
    );
  });

  it('does not complete anything for a merge that keeps the task', async () => {
    mockTasks['task-1'] = worktreeTask();
    await mergeTask('task-1', { cleanup: false });
    expect(armSpCompletion).not.toHaveBeenCalled();
    expect(fireSpCompletion).not.toHaveBeenCalled();
    expect(fireLibrarySnapshot).not.toHaveBeenCalled();
  });

  const finishRequest = {
    closes: [],
    followUps: [],
    userApproved: true,
    headSha: 'abc1234def5678',
    requestedAt: 1,
  };

  it('drops the agent’s finish request once a merge that keeps the task lands', async () => {
    mockTasks['task-1'] = { ...worktreeTask(), finishRequest, finishedTurn: { at: 5 } };
    await mergeTask('task-1', { cleanup: false });
    expect(mockTasks['task-1'].finishRequest).toBeUndefined();
    // Nor does Project chat go on listing it as finished.
    expect(mockTasks['task-1'].finishedTurn).toMatchObject({ hidden: true });
  });

  // Otherwise it would merge by itself after all, once its checks pass.
  it.each([
    ['conflict', true],
    ['Merge cancelled; nothing was merged.', false],
    ['Merge cancelled; nothing was merged. Your changes are in a stash.', false],
  ])('takes back an approval to merge once the user cancels: %s', async (reason, approved) => {
    mockTasks['task-1'] = { ...worktreeTask(), finishRequest: { ...finishRequest } };
    mockInvoke.mockRejectedValue(new Error(reason));
    await expect(mergeTask('task-1')).rejects.toThrow(reason);
    expect(mockTasks['task-1'].finishRequest).toEqual({ ...finishRequest, userApproved: approved });
  });

  it('takes it back also when something else has stopped the merge by then', async () => {
    mockTasks['task-1'] = { ...worktreeTask(), id: 'task-1', finishRequest: { ...finishRequest } };
    mockInvoke.mockImplementation(async (channel: string) => {
      if (channel === IPC.CancelMerge) return true;
      void cancelTaskGit('task-1');
      throw new Error('conflict');
    });
    await expect(mergeTask('task-1')).rejects.toThrow('conflict');
    expect(mockTasks['task-1'].finishRequest).toEqual({ ...finishRequest, userApproved: false });
  });

  it('closeTask fires on removal but never arms by itself (project removal relies on this)', async () => {
    mockTasks['task-1'] = worktreeTask();
    await closeTask('task-1');
    expect(armSpCompletion).not.toHaveBeenCalled();
    expect(fireSpCompletion).toHaveBeenCalledWith('task-1');
    // The Library records every close, armed or not.
    expect(armLibraryOutcome).not.toHaveBeenCalled();
    expect(fireLibrarySnapshot).toHaveBeenCalledWith('task-1');
    expect(fireLibrarySnapshot).toHaveBeenCalledTimes(1);
  });

  it('a subtask the coordinator closes or lands is completed', () => {
    const closedHandler = expectDefined(ipcHandlers.get(IPC.MCP_TaskClosed), 'closed handler');
    // The removal also clears the task's git status entry.
    Object.assign(expectDefined(core.harness, 'mock store harness').store, { taskGitStatus: {} });
    mockTasks['child-1'] = { ...worktreeTask(), coordinatedBy: 'coord-1' };
    mockTasks['child-2'] = { ...worktreeTask(), coordinatedBy: 'coord-1' };
    closedHandler({ taskId: 'child-1' });
    // What the coordinator sends after land_self or merge_task with cleanup.
    closedHandler({ taskId: 'child-2', merged: { linesAdded: 4, linesRemoved: 1 } });
    expect(armSpCompletion).toHaveBeenCalledWith('child-1', { kind: 'closed' });
    expect(armSpCompletion).toHaveBeenCalledWith('child-2', {
      kind: 'merged',
      linesAdded: 4,
      linesRemoved: 1,
    });
    expect(fireSpCompletion).toHaveBeenCalledWith('child-1');
    expect(fireSpCompletion).toHaveBeenCalledWith('child-2');
    expect(armLibraryOutcome).toHaveBeenCalledWith('child-1', 'closed');
    expect(armLibraryOutcome).toHaveBeenCalledWith('child-2', 'merged');
    expect(fireLibrarySnapshot).toHaveBeenCalledWith('child-1');
    expect(fireLibrarySnapshot).toHaveBeenCalledWith('child-2');
  });

  it('reports a failed teardown when the coordinator closes a subtask', () => {
    const closedHandler = expectDefined(ipcHandlers.get(IPC.MCP_TaskClosed), 'closed handler');
    Object.assign(expectDefined(core.harness, 'mock store harness').store, { taskGitStatus: {} });
    mockTasks['child-4'] = { ...worktreeTask(), name: 'Fix login', coordinatedBy: 'coord-1' };
    closedHandler({ taskId: 'child-4', teardownWarning: 'Teardown script exited with code 1.' });
    expect(showNotification).toHaveBeenCalledWith(
      'Closed “Fix login”. Teardown script exited with code 1.',
      expect.anything(),
    );
  });

  it('a subtask that merged earlier and is closed later still counts as merged', () => {
    const closedHandler = expectDefined(ipcHandlers.get(IPC.MCP_TaskClosed), 'closed handler');
    Object.assign(expectDefined(core.harness, 'mock store harness').store, { taskGitStatus: {} });
    // approve-and-merge, or a land whose cleanup failed, then a plain close.
    mockTasks['child-3'] = {
      ...worktreeTask(),
      coordinatedBy: 'coord-1',
      landingState: 'landed_cleanup_failed',
    };
    closedHandler({ taskId: 'child-3' });
    expect(armSpCompletion).toHaveBeenCalledWith('child-3', { kind: 'merged' });
    expect(armLibraryOutcome).toHaveBeenCalledWith('child-3', 'merged');
  });

  it('a rename is passed on', () => {
    mockTasks['task-1'] = worktreeTask();
    updateTaskName('task-1', 'Renamed');
    expect(onTaskRenamed).toHaveBeenCalledWith('task-1');
  });

  describe('beside the board', () => {
    const state = () =>
      expectDefined(core.harness, 'mock store harness').state() as unknown as Record<
        string,
        unknown
      >;
    beforeEach(() => {
      Object.assign(state(), { activeTaskId: 'task-1', boardView: true, boardPeek: true });
    });

    it('closes the side panel once the merge lands, before the teardown', async () => {
      mockTasks['task-1'] = { ...worktreeTask(), agentIds: ['agent-1'] };
      const peekAtRemoval: unknown[] = [];
      mockInvoke.mockImplementation((channel: string) => {
        if (channel === IPC.DeleteTask) peekAtRemoval.push(state().boardPeek);
        return Promise.resolve(
          channel === IPC.MergeTask ? { lines_added: 1, lines_removed: 0 } : undefined,
        );
      });
      await mergeTask('task-1', { cleanup: true });
      // Not in the frame the task is deleted, where the whole board would reflow at once.
      expect(peekAtRemoval).toEqual([false]);
    });

    it('keeps the side panel when the merge fails', async () => {
      mockTasks['task-1'] = worktreeTask();
      mockInvoke.mockRejectedValue(new Error('conflict'));
      await expect(mergeTask('task-1', { cleanup: true })).rejects.toThrow('conflict');
      expect(state().boardPeek).toBe(true);
    });

    it('keeps the side panel when it shows another task', async () => {
      mockTasks['task-1'] = worktreeTask();
      state().activeTaskId = 'task-2';
      await mergeTask('task-1', { cleanup: true });
      expect(state().boardPeek).toBe(true);
    });
  });
});

describe('recordTaskMerged counts merges with cleanup, not closures', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const harness = expectDefined(core.harness, 'mock store harness');
    harness.reset(harness.state());
    mockInvoke.mockResolvedValue(undefined);
    vi.mocked(getProjectPath).mockReturnValue('/repo');
    mockProjects = [{ id: 'proj-1', path: '/repo' }];
  });

  it('closing an unmerged task does NOT increment the counter', async () => {
    mockTasks['task-1'] = {
      agentIds: [],
      shellAgentIds: [],
      gitIsolation: 'direct',
      projectId: 'proj-1',
    };

    await closeTask('task-1');

    expect(recordTaskMerged).not.toHaveBeenCalled();
  });

  it.each(['prUrl', 'githubUrl'])(
    'merging with cleanup passes the %s for deduplication',
    async (urlField) => {
      mockTasks['task-1'] = {
        agentIds: [],
        shellAgentIds: [],
        gitIsolation: 'worktree',
        projectId: 'proj-1',
        branchName: 'task/task-1',
        worktreePath: '/repo/.worktrees/task-1',
        baseBranch: 'main',
        [urlField]: 'https://github.com/acme/app/pull/12',
      };
      mockInvoke.mockImplementation((channel: string) => {
        if (channel === IPC.MergeTask) {
          return Promise.resolve({ lines_added: 10, lines_removed: 2 });
        }
        return Promise.resolve(undefined);
      });

      await mergeTask('task-1', { cleanup: true });

      expect(recordTaskMerged).toHaveBeenCalledTimes(1);
      expect(recordTaskMerged).toHaveBeenCalledWith('https://github.com/acme/app/pull/12');
      expect(recordMergedLines).toHaveBeenCalledTimes(1);
      expect(recordMergedLines).toHaveBeenCalledWith(10, 2);
    },
  );

  it('merging without cleanup does NOT increment the counter or lines totals', async () => {
    mockTasks['task-1'] = {
      agentIds: [],
      shellAgentIds: [],
      gitIsolation: 'worktree',
      projectId: 'proj-1',
      branchName: 'task/task-1',
      worktreePath: '/repo/.worktrees/task-1',
      baseBranch: 'main',
    };
    mockInvoke.mockImplementation((channel: string) => {
      if (channel === IPC.MergeTask) {
        return Promise.resolve({ lines_added: 10, lines_removed: 2 });
      }
      return Promise.resolve(undefined);
    });

    await mergeTask('task-1', { cleanup: false });

    expect(recordTaskMerged).not.toHaveBeenCalled();
    expect(recordMergedLines).not.toHaveBeenCalled();
  });
});

describe('MCP_TaskStateSync listener', () => {
  beforeEach(() => {
    const harness = expectDefined(core.harness, 'mock store harness');
    harness.reset(harness.state());
    mockTasks['task-1'] = {
      agentIds: [],
      shellAgentIds: [],
      coordinatedBy: 'coord-1',
      controlledBy: 'coordinator',
      mcpConfigPath: '/tmp/mcp.json',
      mcpStartupStatus: 'ready',
      mcpStartupError: 'stale',
      signalDoneReceived: true,
      signalDoneAt: '2026-05-19T10:00:00Z',
      signalDoneConsumed: true,
      needsReview: true,
    };
  });

  it('clears done/review flags when backend sends a running-state sync', () => {
    taskStateSyncHandler({
      taskId: 'task-1',
      signalDoneReceived: false,
      signalDoneAt: null,
      signalDoneConsumed: false,
      needsReview: false,
    });

    expect(mockTasks['task-1'].signalDoneReceived).toBe(false);
    expect(mockTasks['task-1'].signalDoneAt).toBeUndefined();
    expect(mockTasks['task-1'].signalDoneConsumed).toBe(false);
    expect(mockTasks['task-1'].needsReview).toBe(false);
  });

  it('sets a close suggestion and clears it when the backend withdraws it', () => {
    const closeSuggestion = { reason: 'Superseded', at: '2026-11-06T10:00:00.000Z' };
    taskStateSyncHandler({ taskId: 'task-1', closeSuggestion });
    expect(mockTasks['task-1'].closeSuggestion).toEqual(closeSuggestion);

    taskStateSyncHandler({ taskId: 'task-1', closeSuggestion: null });
    expect(mockTasks['task-1'].closeSuggestion).toBeUndefined();
  });

  it('collapses a child the backend reports archived', async () => {
    mockTaskOrder.push('task-1');
    taskStateSyncHandler({ taskId: 'task-1', archived: true });
    await vi.waitFor(() => expect(mockTasks['task-1'].collapsed).toBe(true));
    expect(mockTaskOrder).not.toContain('task-1');
  });

  it('clears coordinator wiring and MCP startup state from null sync fields', () => {
    taskStateSyncHandler({
      taskId: 'task-1',
      coordinatedBy: null,
      controlledBy: null,
      mcpConfigPath: null,
      mcpStartupStatus: null,
      mcpStartupError: null,
    });

    expect(mockTasks['task-1'].coordinatedBy).toBeUndefined();
    expect(mockTasks['task-1'].controlledBy).toBeUndefined();
    expect(mockTasks['task-1'].mcpConfigPath).toBeUndefined();
    expect(mockTasks['task-1'].mcpStartupStatus).toBeUndefined();
    expect(mockTasks['task-1'].mcpStartupError).toBeUndefined();
  });

  it('replaces the verification run outright and clears it on null', () => {
    const base = {
      command: 'npm test',
      exitCode: null,
      headSha: null,
      dirty: false,
      startedAt: '2026-09-03T10:00:00Z',
      finishedAt: '2026-09-03T10:10:00Z',
      outputTail: '',
    };
    taskStateSyncHandler({
      taskId: 'task-1',
      verificationRun: { ...base, status: 'timed_out', message: 'Timed out after 10 min.' },
    });
    expect(mockTasks['task-1'].verificationRun).toMatchObject({
      status: 'timed_out',
      message: 'Timed out after 10 min.',
    });

    // The next run arrives without a message key; it must not inherit the old one.
    taskStateSyncHandler({
      taskId: 'task-1',
      verificationRun: { ...base, status: 'passed', exitCode: 0 },
    });
    expect(mockTasks['task-1'].verificationRun).toMatchObject({ status: 'passed' });
    expect((mockTasks['task-1'].verificationRun as { message?: string }).message).toBeUndefined();

    taskStateSyncHandler({ taskId: 'task-1', verificationRun: null });
    expect(mockTasks['task-1'].verificationRun).toBeUndefined();
  });

  it('replaces completion packets and clears omitted optional fields without resurrecting reports', () => {
    const base = {
      id: '11111111-1111-4111-8111-111111111111',
      completedAt: '2026-09-26T10:00:00.000Z',
      reviewRevision: 1,
      snapshotState: 'clean',
    };
    taskStateSyncHandler({
      taskId: 'task-1',
      completion: {
        ...base,
        sourceCommit: 'a'.repeat(40),
        result: { summary: 'Old report', artifacts: [{ path: 'old.txt' }] },
      },
      reviewRevision: 1,
    });
    expect(mockTasks['task-1'].completion).toHaveProperty('result.summary', 'Old report');

    const next = {
      ...base,
      id: '22222222-2222-4222-8222-222222222222',
      reviewRevision: 2,
      snapshotState: 'unknown',
    };
    taskStateSyncHandler({ taskId: 'task-1', completion: next, reviewRevision: 2 });
    expect(mockTasks['task-1'].completion).toEqual(next);
    expect(mockTasks['task-1'].reviewRevision).toBe(2);
    expect(vi.mocked(saveState)).toHaveBeenCalled();

    taskStateSyncHandler({ taskId: 'task-1', completion: null });
    expect(mockTasks['task-1'].completion).toBeUndefined();
    taskStateSyncHandler({ taskId: 'task-1', needsReview: false });
    expect(mockTasks['task-1'].completion).toBeUndefined();
  });

  it('drops malformed completion packets rather than retaining an older report', () => {
    mockTasks['task-1'].completion = { result: { summary: 'Old report' } };
    taskStateSyncHandler({ taskId: 'task-1', completion: { id: 'invalid' } });
    expect(mockTasks['task-1'].completion).toBeUndefined();
  });

  it('stores automation write lock sync fields', () => {
    taskStateSyncHandler({
      taskId: 'task-1',
      automationWriteInFlight: true,
    });

    expect(mockTasks['task-1'].automationWriteInFlight).toBe(true);
  });

  it('stores landed pending-review and verification sync fields', () => {
    taskStateSyncHandler({
      taskId: 'task-1',
      verification: { checks: [{ name: 'test', command: 'npm test', result: 'passed' }] },
      landingState: 'landed_pending_review',
      landingSummary: 'implemented',
      landedMetadata: {
        taskId: 'task-1',
        taskName: 'Task 1',
        coordinatorTaskId: 'coord-1',
        targetBranch: 'main',
        landedCommit: 'abc123',
        landedAt: '2026-05-24T00:00:00Z',
        landedOrder: 1,
        verification: { checks: [{ name: 'test', command: 'npm test', result: 'passed' }] },
      },
      needsReview: true,
    });

    expect(mockTasks['task-1'].landingState).toBe('landed_pending_review');
    expect(
      (mockTasks['task-1'].verification as { checks: Array<{ result: string }> }).checks[0].result,
    ).toBe('passed');
    expect((mockTasks['task-1'].landedMetadata as { landedCommit: string }).landedCommit).toBe(
      'abc123',
    );
    expect(mockTasks['task-1'].needsReview).toBe(true);
    expect(vi.mocked(saveState)).toHaveBeenCalled();
  });

  it('clears landed pending-review state locally', () => {
    mockTasks['task-1'].landingState = 'landed_pending_review';
    mockTasks['task-1'].needsReview = true;

    clearTaskLandingReview('task-1');

    expect(mockTasks['task-1'].landingState).toBe('reviewed');
    expect(mockTasks['task-1'].needsReview).toBe(false);
    expect(mockInvoke).toHaveBeenCalledWith(IPC.MCP_TaskLandingReviewCleared, {
      taskId: 'task-1',
    });
  });
});

describe('pasteDelayMs', () => {
  it('returns 50ms for a short single-line prompt', () => {
    expect(pasteDelayMs('hello')).toBe(50);
  });

  it('scales by line count for a ~31-line prompt', () => {
    const text = Array.from({ length: 31 }, (_, i) => `line ${i + 1}`).join('\n');
    expect(pasteDelayMs(text)).toBe(Math.min(500, Math.max(50, 31 * 15)));
  });

  it('caps at 500ms for a very large prompt', () => {
    const text = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join('\n');
    expect(pasteDelayMs(text)).toBe(500);
  });
});

describe('mergeTask / pushTask preconditions', () => {
  beforeEach(() => {
    const harness = expectDefined(core.harness, 'mock store harness');
    harness.reset(harness.state());
    mockInvoke.mockReset();
    vi.mocked(getProjectPath).mockReset();
  });

  it('mergeTask throws instead of silently returning for a missing task', async () => {
    await expect(mergeTask('nope')).rejects.toThrow('Task no longer exists');
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('mergeTask refuses a task that is being closed', async () => {
    mockTasks['task-1'] = {
      agentIds: [],
      shellAgentIds: [],
      gitIsolation: 'worktree',
      closingStatus: 'removing',
      projectId: 'proj-1',
    };
    await expect(mergeTask('task-1')).rejects.toThrow('being closed');
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('mergeTask refuses direct-mode tasks with a reason', async () => {
    mockTasks['task-1'] = {
      agentIds: [],
      shellAgentIds: [],
      gitIsolation: 'direct',
      projectId: 'proj-1',
    };
    await expect(mergeTask('task-1')).rejects.toThrow('worktree');
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('mergeTask reports a missing project folder', async () => {
    mockTasks['task-1'] = {
      agentIds: [],
      shellAgentIds: [],
      gitIsolation: 'worktree',
      projectId: 'proj-gone',
    };
    vi.mocked(getProjectPath).mockReturnValue(undefined);
    await expect(mergeTask('task-1')).rejects.toThrow('Project folder not found');
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('pushTask throws for a missing task, a direct-mode task, and a missing project', async () => {
    const channel = { onmessage: undefined } as unknown as Parameters<typeof pushTask>[1];
    await expect(pushTask('nope', channel)).rejects.toThrow('Task no longer exists');

    mockTasks['task-1'] = {
      agentIds: [],
      shellAgentIds: [],
      gitIsolation: 'direct',
      projectId: 'p',
    };
    await expect(pushTask('task-1', channel)).rejects.toThrow('worktree');

    mockTasks['task-2'] = {
      agentIds: [],
      shellAgentIds: [],
      gitIsolation: 'worktree',
      projectId: 'p',
    };
    vi.mocked(getProjectPath).mockReturnValue(undefined);
    await expect(pushTask('task-2', channel)).rejects.toThrow('Project folder not found');
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('pushTask rereads the branch facts, so a card about origin is right at once', async () => {
    const channel = { onmessage: undefined } as unknown as Parameters<typeof pushTask>[1];
    mockTasks['task-1'] = {
      agentIds: [],
      shellAgentIds: [],
      gitIsolation: 'worktree',
      projectId: 'p',
      branchName: 'task/one',
      worktreePath: '/old/.worktrees/task/one',
    };
    vi.mocked(getProjectPath).mockReturnValue('/repo');
    mockInvoke.mockResolvedValue(undefined);
    mockRefreshBranchFacts.mockClear();
    await pushTask('task-1', channel);
    // With its worktree, so that a push from another repository can be refused.
    expect(mockInvoke).toHaveBeenCalledWith(IPC.PushTask, {
      projectRoot: '/repo',
      branchName: 'task/one',
      worktreePath: '/old/.worktrees/task/one',
      onOutput: channel,
    });
    expect(mockRefreshBranchFacts).toHaveBeenCalledWith('task-1');

    mockRefreshBranchFacts.mockClear();
    mockInvoke.mockRejectedValueOnce(new Error('rejected'));
    await expect(pushTask('task-1', channel)).rejects.toThrow('rejected');
    expect(mockRefreshBranchFacts).not.toHaveBeenCalled();
  });
});

describe('keepTaskAfterMerge', () => {
  it('marks the task, and only one that is still there', () => {
    const task = { agentIds: [], shellAgentIds: [] };
    mockTasks = { 'task-1': task };
    keepTaskAfterMerge('task-1');
    keepTaskAfterMerge('task-2');
    expect(mockTasks).toEqual({ 'task-1': { ...task, keptAfterMerge: true } });
  });
});

describe('runBookmarkInTask', () => {
  it('never types a bookmark into a quiet program terminal such as a cloud session', () => {
    mockTasks['task-b'] = { agentIds: [], shellAgentIds: [] };
    const programId = spawnProgramForTask('task-b', { command: 'claude', args: ['--cloud', 'x'] });
    vi.mocked(isAgentIdle).mockReturnValue(true);
    mockInvoke.mockClear();
    mockInvoke.mockResolvedValue(undefined);

    runBookmarkInTask('task-b', 'npm test');

    expect(mockInvoke).not.toHaveBeenCalledWith(
      IPC.WriteToAgent,
      expect.objectContaining({ agentId: programId }),
    );
    expect(mockTasks['task-b'].shellAgentIds).toHaveLength(2);
  });
});

describe('run commands', () => {
  const web = { id: 'run-web', name: 'web', command: 'npm run dev' };

  beforeEach(() => {
    mockTasks['task-r'] = { agentIds: [], shellAgentIds: [] };
    mockInvoke.mockClear();
    mockInvoke.mockResolvedValue(undefined);
    vi.mocked(showNotification).mockClear();
  });

  afterEach(() => {
    forgetRunShells(mockTasks['task-r']?.shellAgentIds ?? []);
  });

  it('starts a run in a terminal of its own that runs the command once', async () => {
    await startRunInTask('task-r', web);
    const [shellId] = mockTasks['task-r'].shellAgentIds;
    expect(runShellId('task-r', 'run-web')).toBe(shellId);
    expect(runState('task-r', 'run-web')).toBe('running');
    expect(consumePendingRunScript(shellId)).toBe('npm run dev');
    expect(consumePendingRunScript(shellId)).toBeUndefined();
  });

  it('restarts by closing the previous terminal, so each run keeps one log', async () => {
    await startRunInTask('task-r', web);
    const [first] = mockTasks['task-r'].shellAgentIds;
    await startRunInTask('task-r', web);
    expect(mockInvoke).toHaveBeenCalledWith(IPC.KillAgent, { agentId: first });
    expect(mockTasks['task-r'].shellAgentIds).toHaveLength(1);
    expect(mockTasks['task-r'].shellAgentIds[0]).not.toBe(first);
    expect(runState('task-r', 'run-web')).toBe('running');
  });

  it('stops with Ctrl+C and reads the exit that follows as stopped, quietly', async () => {
    await startRunInTask('task-r', web);
    const [shellId] = mockTasks['task-r'].shellAgentIds;
    stopRunInTask('task-r', 'run-web');
    expect(mockInvoke).toHaveBeenCalledWith(IPC.WriteToAgent, { agentId: shellId, data: '\x03' });
    // npm exits 1 on SIGINT; the user asked for the stop, so it is no failure.
    noteRunShellExit(shellId, 'Fix login', 1);
    expect(runState('task-r', 'run-web')).toBe('stopped');
    expect(showNotification).not.toHaveBeenCalled();
  });

  it('focuses the new terminal on every run, not a neighbour of the closed one', async () => {
    const panels: Record<string, string> = {};
    Object.assign(core.harness?.store ?? {}, { focusedPanel: panels });
    const other = spawnShellForTask('task-r');
    await startRunInTask('task-r', web);
    expect(panels['task-r']).toBe('shell:1');
    await startRunInTask('task-r', web);
    expect(mockTasks['task-r'].shellAgentIds[0]).toBe(other);
    expect(panels['task-r']).toBe('shell:1');
  });

  it('marks a command that ends on its own as finished, quietly', async () => {
    await startRunInTask('task-r', web);
    noteRunShellExit(mockTasks['task-r'].shellAgentIds[0], 'Fix login', 0);
    expect(runState('task-r', 'run-web')).toBe('finished');
    expect(showNotification).not.toHaveBeenCalled();
  });

  // node-pty reports a process killed by a signal as exit code 0 with that signal.
  it.each([
    { how: 'a clean exit', exitCode: 0, signal: null, state: 'finished' },
    { how: 'Ctrl+C typed in the terminal', exitCode: 0, signal: '2', state: 'stopped' },
    { how: 'an outside kill', exitCode: 0, signal: '15', state: 'stopped' },
    { how: 'a crash', exitCode: 1, signal: null, state: 'failed' },
  ])('reads $how as $state from the PTY exit report', async ({ exitCode, signal, state }) => {
    await startRunInTask('task-r', web);
    noteRunShellExit(mockTasks['task-r'].shellAgentIds[0], 'Fix login', exitCode, signal);
    expect(runState('task-r', 'run-web')).toBe(state);
    if (state === 'failed') {
      expect(showNotification).toHaveBeenCalledWith(
        expect.stringContaining('“web” stopped unexpectedly in “Fix login” (exit 1)'),
        expect.anything(),
      );
    } else {
      expect(showNotification).not.toHaveBeenCalled();
    }
  });

  it('treats Ctrl+C typed in the terminal as a stop and a crash as a failure', async () => {
    await startRunInTask('task-r', web);
    noteRunShellExit(mockTasks['task-r'].shellAgentIds[0], 'Fix login', 130);
    expect(runState('task-r', 'run-web')).toBe('stopped');

    await startRunInTask('task-r', web);
    noteRunShellExit(mockTasks['task-r'].shellAgentIds[0], 'Fix login', 1);
    expect(runState('task-r', 'run-web')).toBe('failed');
    expect(showNotification).toHaveBeenCalledWith(
      expect.stringContaining('“web” stopped unexpectedly in “Fix login” (exit 1)'),
      expect.anything(),
    );
  });

  it('starts one terminal when restart is pressed twice in quick succession', async () => {
    await startRunInTask('task-r', web);
    await Promise.all([startRunInTask('task-r', web), startRunInTask('task-r', web)]);
    expect(mockTasks['task-r'].shellAgentIds).toHaveLength(1);
  });

  it('reads the exit of a terminal being closed as a stop, never a crash', async () => {
    await startRunInTask('task-r', web);
    const [shellId] = mockTasks['task-r'].shellAgentIds;
    // On Windows a killed process reports a plain non-zero code and no signal.
    mockInvoke.mockImplementation(async (channel) => {
      if (channel === IPC.KillAgent) noteRunShellExit(shellId, 'Fix login', 1);
    });
    await closeShell('task-r', shellId);
    expect(showNotification).not.toHaveBeenCalled();
  });

  it('shows no run as running after the task is collapsed', async () => {
    mockTasks['task-r'] = { id: 'task-r', agentIds: [], shellAgentIds: [] };
    await startRunInTask('task-r', web);
    await collapseTask('task-r');
    expect(runState('task-r', 'run-web')).toBeUndefined();
  });

  it('forgets the run when its terminal closes', async () => {
    await startRunInTask('task-r', web);
    await closeShell('task-r', mockTasks['task-r'].shellAgentIds[0]);
    expect(runState('task-r', 'run-web')).toBeUndefined();
    expect(mockTasks['task-r'].shellAgentIds).toEqual([]);
  });
});

describe('closing the last terminal', () => {
  let panels: Record<string, string>;

  beforeEach(() => {
    mockInvoke.mockResolvedValue(undefined);
    mockProjects = [{ id: 'p-c', path: '/p-c' }];
    mockTasks['task-c'] = { projectId: 'p-c', agentIds: ['agent-c'], shellAgentIds: [] };
    panels = {};
    Object.assign(core.harness?.store ?? {}, { focusedPanel: panels });
  });

  afterEach(() => {
    mockProjects = [];
    delete mockTasks['task-c'];
  });

  it('focuses the agent, since the emptied terminal row is left out', async () => {
    await closeShell('task-c', spawnShellForTask('task-c'));
    expect(panels['task-c']).toMatch(/^ai-terminal/);
  });

  it('focuses the terminal row while it still holds a bookmark', async () => {
    mockProjects[0].terminalBookmarks = [{ id: 'b1', command: 'npm test' }];
    await closeShell('task-c', spawnShellForTask('task-c'));
    expect(panels['task-c']).toBe('shell-toolbar:0');
  });
});
