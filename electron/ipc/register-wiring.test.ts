import type { BrowserWindow } from 'electron';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { IPC } from './channels.js';
import { keepsCommitTimes, setKeepCommitTimes } from './commit-times.js';
import type { Notify } from './notify.js';
import { registerAllHandlers } from './register.js';
import { ConsultService } from '../mcp/consult.js';
import { stopTaskCapture } from './task-screens.js';

/**
 * Guards the wiring of `registerAllHandlers` while it is split into modules:
 * every channel is handled exactly once, window and PTY listeners are attached
 * once, and the coordinator handlers stay lazy and register exactly once.
 */

type Handler = (event: unknown, args: Record<string, unknown>) => unknown;

const {
  handlers,
  duplicates,
  coordinatorNotify,
  coordinatorStopBeforeClose,
  onPtyEvent,
  showOpenDialog,
  loadAppState,
} = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, args: Record<string, unknown>) => unknown>(),
  duplicates: [] as string[],
  coordinatorNotify: vi.fn<(notify: Notify) => void>(),
  coordinatorStopBeforeClose: vi.fn<(stop: (taskId: string) => void) => void>(),
  onPtyEvent: vi.fn((_event: string, _listener: (agentId: string) => void) => () => {}),
  showOpenDialog: vi.fn(),
  loadAppState: vi.fn((): string | null => null),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: (
      channel: string,
      handler: (event: unknown, args: Record<string, unknown>) => unknown,
    ) => {
      if (handlers.has(channel)) duplicates.push(channel);
      handlers.set(channel, handler);
    },
  },
  app: { getPath: () => os.tmpdir(), isPackaged: false },
  dialog: { showOpenDialog },
  shell: {},
  clipboard: {},
  BrowserWindow: {},
  Notification: {},
}));
vi.mock('./pty.js', async (original) => ({
  ...(await original<typeof import('./pty.js')>()),
  onPtyEvent,
}));
vi.mock('./persistence.js', async (original) => ({
  ...(await original<typeof import('./persistence.js')>()),
  loadAppState,
  saveAppState: vi.fn(),
}));
vi.mock('./task-screens.js', async (original) => ({
  ...(await original<typeof import('./task-screens.js')>()),
  stopTaskCapture: vi.fn(),
}));
// Only what `ensureCoordinator` calls exists, so StartMCPServer stops right after it.
vi.mock('../mcp/coordinator.js', () => ({
  Coordinator: class {
    setOrchestrationEnabled(): void {}
    setNotify = coordinatorNotify;
    setStopBeforeClose = coordinatorStopBeforeClose;
    setSessionMcpProvider(): void {}
  },
}));

/** Manifest channels `registerAllHandlers` must not handle. */
const NOT_HANDLED_HERE: readonly string[] = [
  // Registered by `electron/main.ts` through other modules.
  IPC.BrowserBounds,
  IPC.BrowserCommand,
  IPC.LogFromRenderer,
  IPC.GetKeepAwake,
  IPC.SetKeepAwake,
  // Main → renderer only.
  IPC.AgentHookEvent,
  IPC.AgentBackgroundWork,
  IPC.ClaudeUsageChanged,
  IPC.BrowserState,
  IPC.ConsultChanged,
  IPC.DelegationChanged,
  IPC.DocumentAnnotationEvent,
  IPC.DocumentChanged,
  IPC.DocumentRunEvent,
  IPC.QuickEditWarning,
  IPC.MCP_CoordinatorNotificationCleared,
  IPC.MCP_CoordinatorNotificationStaged,
  IPC.MCP_CoordinatorOrphanedNotification,
  IPC.MCP_CoordinatorPromptReported,
  IPC.MCP_OpenCanvasRequest,
  IPC.MCP_PublishConfidenceRequest,
  IPC.MCP_ListCardsRequest,
  IPC.MCP_PublishCardRequest,
  IPC.MCP_ReadCardConfigRequest,
  IPC.MCP_ChangeCardConfigRequest,
  IPC.MCP_PublishTourRequest,
  IPC.MCP_PublishGitHubListRequest,
  IPC.MCP_PublishPrDraftRequest,
  IPC.MCP_PublishFinishItemsRequest,
  IPC.MCP_TaskSuggestionRequest,
  IPC.MCP_VisualizationOfferRequest,
  IPC.MCP_FinishRequest,
  IPC.MCP_FlagDecisionRequest,
  IPC.MCP_ProposeScheduleRequest,
  IPC.MCP_ConsultContextRequest,
  IPC.MCP_MemoryContextRequest,
  IPC.MCP_CreatedTasksRequest,
  IPC.MCP_TaskProposalRequest,
  IPC.MCP_MergeImpactRequest,
  IPC.MemoryChanged,
  IPC.Remote_TerminalInput,
  IPC.MCP_CreateIndependentTaskRequest,
  IPC.MCP_ImportWorktreeRequest,
  IPC.MCP_ReadMindMapRequest,
  IPC.MCP_ReadReasoningRequest,
  IPC.MCP_StaleUrlWarning,
  IPC.MCP_TaskCleanupFailed,
  IPC.MCP_TaskClosed,
  IPC.MCP_TaskCreated,
  IPC.MCP_TaskStateSync,
  IPC.MCP_UpdateMindMapRequest,
  IPC.MCP_UpdateReasoningRequest,
  IPC.NotificationClicked,
  IPC.NotificationFailed,
  IPC.PlanContent,
  IPC.PrChecksUpdate,
  IPC.Remote_CloseTaskRequest,
  IPC.Remote_CreateTaskRequest,
  IPC.Remote_GetAgentsRequest,
  IPC.Remote_GetDiffRequest,
  IPC.Remote_GetTaskFolderRequest,
  IPC.Remote_GetNotesRequest,
  IPC.Remote_GetProjectsRequest,
  IPC.Remote_GetMergeReadinessRequest,
  IPC.Remote_GetFixCiPromptRequest,
  IPC.Remote_SendFixCiPromptRequest,
  IPC.Remote_GetCloudHandoffRequest,
  IPC.Remote_StartCloudHandoffRequest,
  IPC.Remote_SendProjectChatRequest,
  IPC.Remote_MergeTaskRequest,
  IPC.Remote_SetNotesRequest,
  IPC.SuperProductivityOpenTaskRequested,
  IPC.TaskOutOfMemory,
  IPC.TaskScreensProgress,
  IPC.UpdateStatusChanged,
  IPC.WindowBlur,
  IPC.WindowCloseRequested,
  IPC.WindowFocus,
  IPC.WindowMoved,
  IPC.WindowResized,
  IPC.WindowVisibilityChanged,
];

/** Registered only once the coordinator is loaded. */
const COORDINATOR_CHANNELS: readonly string[] = [
  IPC.MCP_ControlChanged,
  IPC.MCP_CoordinatedTaskClosed,
  IPC.MCP_CoordinatedTaskPromptDelivered,
  IPC.MCP_CoordinatorDeregistered,
  IPC.MCP_CoordinatorNotificationAck,
  IPC.MCP_CoordinatorNotificationDropAck,
  IPC.MCP_CoordinatorRegistered,
  IPC.MCP_CoordinatorRestageAfterUserSend,
  IPC.MCP_HydrateCoordinatedTask,
  IPC.MCP_TaskLandingReviewCleared,
];

function register() {
  const on = vi.fn();
  const send = vi.fn();
  const win = { on, isDestroyed: () => false, webContents: { send } };
  registerAllHandlers(win as unknown as BrowserWindow);
  return { on, send };
}

/** Loads the coordinator through StartMCPServer; the stub makes the rest of it fail. */
async function startCoordinator(): Promise<void> {
  const start: Handler | undefined = handlers.get(IPC.StartMCPServer);
  const pending = start?.(undefined, {
    coordinatorTaskId: '12345678-1234-4234-8234-123456789abc',
    projectId: 'project',
    projectRoot: os.tmpdir(),
  });
  await Promise.resolve(pending).catch(() => undefined);
}

const sorted = (values: Iterable<string>) => [...values].sort();

afterEach(() => {
  handlers.clear();
  duplicates.length = 0;
  vi.clearAllMocks();
});

describe('registerAllHandlers wiring', () => {
  it('handles every manifest channel exactly once, coordinator channels only when loaded', async () => {
    register();
    const eager = new Set(handlers.keys());
    await startCoordinator();
    await startCoordinator();

    expect(duplicates).toEqual([]);
    expect(sorted(COORDINATOR_CHANNELS.filter((c) => eager.has(c)))).toEqual([]);
    expect(sorted([...handlers.keys()].filter((c) => !eager.has(c)))).toEqual(
      sorted(COORDINATOR_CHANNELS),
    );
    expect(sorted(Object.values(IPC).filter((c) => !handlers.has(c)))).toEqual(
      sorted(NOT_HANDLED_HERE),
    );
    expect(
      sorted([...handlers.keys()].filter((c) => !Object.values<string>(IPC).includes(c))),
    ).toEqual([]);
  });

  it('stops what runs in a sub-task when its close begins, and forgets its consults at the end', async () => {
    const cancelForClose = vi.spyOn(ConsultService.prototype, 'cancelForClose');
    const closeTask = vi.spyOn(ConsultService.prototype, 'closeTask');
    const { send } = register();
    await startCoordinator();
    const notify = coordinatorNotify.mock.lastCall?.[0];
    coordinatorStopBeforeClose.mock.lastCall?.[0]('child');
    expect(cancelForClose).toHaveBeenCalledExactlyOnceWith('child');
    expect(stopTaskCapture).toHaveBeenCalledExactlyOnceWith('child');
    notify?.(IPC.MCP_TaskStateSync, { taskId: 'child' });
    expect(closeTask).not.toHaveBeenCalled();
    notify?.(IPC.MCP_TaskClosed, { taskId: 'child' });
    expect(closeTask).toHaveBeenCalledExactlyOnceWith('child');
    expect(send).toHaveBeenCalledWith(IPC.MCP_TaskClosed, { taskId: 'child' });
  });

  it('attaches window listeners and the PTY exit listener once', () => {
    const { on } = register();

    expect(sorted(on.mock.calls.map(([event]) => String(event)))).toEqual(
      sorted([
        // register.ts
        'blur',
        'close',
        'closed',
        'focus',
        'move',
        'resize',
        // register.ts forwards visibility so UI-only polls can pause
        'hide',
        'minimize',
        'restore',
        'show',
        // pr-checks.ts polls only while the window is visible, and again on focus
        'focus',
        'hide',
        'minimize',
        'restore',
        'show',
        // browser.ts
        'closed',
      ]),
    );
    expect(onPtyEvent.mock.calls.map(([event]) => event)).toEqual(['exit']);
  });
});

it('only sends coverage data when the renderer needs a new snapshot', async () => {
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'coverage-poll-'));
  try {
    const reportPath = 'lcov.info';
    const file = path.join(repoRoot, reportPath);
    fs.writeFileSync(file, 'SF:a.ts\nDA:1,1');
    register();
    const handler = handlers.get(IPC.GetCoverageSummary);
    const poll = (knownRevision?: string) =>
      handler?.(undefined, { repoRoot, reportPath, knownRevision });
    const first = (await poll()) as { revision: string };
    expect(first.revision).toEqual(expect.any(String));
    expect(await poll(first.revision)).toBe('unchanged');

    fs.writeFileSync(file, 'SF:a.ts\nDA:1,0\nDA:2,0');
    expect(await poll(first.revision)).toMatchObject({
      revision: expect.not.stringMatching(first.revision),
      totals: { lines: { covered: 0, total: 2 } },
    });
    fs.unlinkSync(file);
    expect(await poll(first.revision)).toBeNull();
  } finally {
    fs.rmSync(repoRoot, { recursive: true, force: true });
  }
});

describe('Keep original commit times', () => {
  afterEach(() => setKeepCommitTimes(false));

  const save = (state: unknown) =>
    handlers.get(IPC.SaveAppState)?.(undefined, { json: JSON.stringify(state) });

  it('follows the saved setting, for merges the coordinator starts without the renderer', async () => {
    register();
    expect(await keepsCommitTimes()).toBe(false);
    save({ keepCommitTimes: true });
    expect(await keepsCommitTimes()).toBe(true);
    save({ keepCommitTimes: false });
    expect(await keepsCommitTimes()).toBe(false);
  });

  it('applies the setting when the app starts', async () => {
    register();
    loadAppState.mockReturnValueOnce(JSON.stringify({ keepCommitTimes: true }));
    handlers.get(IPC.LoadAppState)?.(undefined, {});
    expect(await keepsCommitTimes()).toBe(true);
  });

  it.each([{}, { keepCommitTimes: 'true' }, { keepCommitTimes: 1 }])(
    'is off unless the saved value is true: %j',
    async (state) => {
      register();
      setKeepCommitTimes(true);
      save(state);
      expect(await keepsCommitTimes()).toBe(false);
    },
  );

  it('tells the settings page that the installed git can keep them', async () => {
    register();
    expect(await handlers.get(IPC.CheckKeepCommitTimes)?.(undefined, {})).toBeNull();
  });
});

describe('DialogOpen', () => {
  it('reopens in the folder last picked from, ignoring cancels', async () => {
    register();
    const open = handlers.get(IPC.DialogOpen);
    const defaultPaths = () => showOpenDialog.mock.calls.map(([, opts]) => opts.defaultPath);

    showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['/home/u/code/app'] });
    expect(await open?.(undefined, { directory: true })).toBe('/home/u/code/app');
    showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    expect(await open?.(undefined, { directory: true })).toBeNull();
    showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    await open?.(undefined, {});

    expect(defaultPaths()).toEqual([undefined, '/home/u/code', '/home/u/code']);
  });

  it('offers only Markdown and HTML when picking a document', async () => {
    register();
    const open = handlers.get(IPC.DialogOpen);
    showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    await open?.(undefined, { documents: true });
    await open?.(undefined, {});

    const filters = showOpenDialog.mock.calls.map(([, opts]) => opts.filters);
    expect(filters).toEqual([
      [{ name: 'Documents', extensions: ['md', 'markdown', 'html', 'htm'] }],
      undefined,
    ]);
  });
});

describe('StartMCPServer for Antigravity', () => {
  it('refuses a linked .agents before touching coordinator state', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'start-mcp-agy-'));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'start-mcp-agy-outside-'));
    try {
      execFileSync('git', ['init', '-q'], { cwd: root });
      fs.symlinkSync(outside, path.join(root, '.agents'));
      register();
      const start = handlers.get(IPC.StartMCPServer);

      await expect(
        Promise.resolve(
          start?.(undefined, {
            coordinatorTaskId: '12345678-1234-4234-8234-123456789abc',
            projectId: 'project',
            projectRoot: root,
            agentCommand: 'agy',
          }),
        ),
      ).rejects.toThrow(/symbolic link/);
      expect(fs.readdirSync(outside)).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it('refuses a tracked config, whose token a commit would publish', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'start-mcp-agy-tracked-'));
    try {
      execFileSync('git', ['init', '-q'], { cwd: root });
      fs.mkdirSync(path.join(root, '.agents'));
      fs.writeFileSync(path.join(root, '.agents', 'mcp_config.json'), '{}');
      execFileSync('git', ['add', '.agents/mcp_config.json'], { cwd: root });
      register();
      const start = handlers.get(IPC.StartMCPServer);

      await expect(
        Promise.resolve(
          start?.(undefined, {
            coordinatorTaskId: '12345678-1234-4234-8234-123456789abc',
            projectId: 'project',
            projectRoot: root,
            agentCommand: 'agy',
          }),
        ),
      ).rejects.toThrow(/tracked/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('StartMCPServer with an existing config file', () => {
  it.each(['null', '[]'])(
    'refuses a config holding %s before touching coordinator state',
    async (content) => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'start-mcp-not-object-'));
      try {
        execFileSync('git', ['init', '-q'], { cwd: root });
        fs.mkdirSync(path.join(root, '.agents'));
        fs.writeFileSync(path.join(root, '.agents', 'mcp_config.json'), content);
        register();
        const start = handlers.get(IPC.StartMCPServer);

        await expect(
          Promise.resolve(
            start?.(undefined, {
              coordinatorTaskId: '12345678-1234-4234-8234-123456789abc',
              projectId: 'project',
              projectRoot: root,
              agentCommand: 'agy',
            }),
          ),
        ).rejects.toThrow(/must hold a JSON object/);
        expect(fs.readFileSync(path.join(root, '.agents', 'mcp_config.json'), 'utf8')).toBe(
          content,
        );
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  );
});

describe('StartMCPServer for a Docker coordinator', () => {
  it('refuses a tracked .mcp.json before touching coordinator state', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'start-mcp-docker-tracked-'));
    try {
      execFileSync('git', ['init', '-q'], { cwd: root });
      fs.writeFileSync(path.join(root, '.mcp.json'), '{}');
      execFileSync('git', ['add', '.mcp.json'], { cwd: root });
      register();
      const start = handlers.get(IPC.StartMCPServer);

      await expect(
        Promise.resolve(
          start?.(undefined, {
            coordinatorTaskId: '12345678-1234-4234-8234-123456789abc',
            projectId: 'project',
            projectRoot: root,
            agentCommand: 'claude',
            dockerContainerName: 'parallel-code-test',
          }),
        ),
      ).rejects.toThrow(/tracked/);
      expect(fs.readFileSync(path.join(root, '.mcp.json'), 'utf8')).toBe('{}');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
