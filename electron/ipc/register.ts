import { app, type BrowserWindow } from 'electron';
import { IPC } from './channels.js';
import type { IndependentTaskResult } from '../shared/delegation-types.js';
import { getUserDataDir } from '../user-data-dir.js';
import { windowNotifier } from './window-notifier.js';
import { createMcpRuntime } from './mcp-runtime.js';
import { registerConsultHandlers } from '../mcp/consult-register.js';
import path from 'path';
import { registerDocumentHandlers } from '../documents/register.js';
import { registerProjectDataHandlers } from '../projects/register.js';
import { parseCreatedTaskDetails } from '../shared/created-tasks.js';
import { registerVoiceHandlers } from '../voice/register.js';
import { setKeepAwakePhoneAccess } from '../keep-awake/register.js';
import { registerSuperProductivityHandlers } from '../super-productivity/register.js';
import { registerGitHubHandlers } from '../github/register.js';
import { createCrossProjectDialogs } from './cross-project-dialogs.js';
import { registerAgentHandlers } from './register-agents.js';
import { registerAskCodeHandlers } from './register-ask-code.js';
import { registerChatHandlers } from './register-chat.js';
import { registerCoordinatorHandlers } from './register-coordinator.js';
import { registerDialogHandlers } from './register-dialogs.js';
import { registerDockerHandlers } from './register-docker.js';
import { registerFileHandlers } from './register-files.js';
import { registerGitHandlers } from './register-git.js';
import { registerMcpHandlers } from './register-mcp.js';
import { registerNotificationHandlers } from './register-notifications.js';
import { registerPersistenceHandlers } from './register-persistence.js';
import { registerPrCheckHandlers } from './register-pr-checks.js';
import { registerProjectSettingsHandlers } from './register-project-settings.js';
import { registerReasoningHandlers } from './register-reasoning.js';
import { registerRemoteHandlers } from './register-remote.js';
import { registerShellHandlers } from './register-shell.js';
import { registerSystemHandlers } from './register-system.js';
import { registerTaskHandlers } from './register-tasks.js';
import { registerVerificationHandlers } from './register-verification.js';
import { registerWindowHandlers } from './register-window.js';
import { createRemoteServerOptions, type RemoteTaskStatus } from './remote-server-options.js';
import { createRendererBridge } from './renderer-bridge.js';
import { stopTaskCapture } from './task-screens.js';

/**
 * Registers every IPC handler for the window. Handlers live in `register-*.ts` by subject; this
 * function only builds what they share and connects it.
 */
export function registerAllHandlers(win: BrowserWindow): void {
  const notifyMemoryChanged = (projectId: string) => {
    if (!win.isDestroyed()) win.webContents.send(IPC.MemoryChanged, { projectId });
  };
  const notify = windowNotifier(win);
  const callRenderer = createRendererBridge(win);

  // --- Remote access state ---
  // Keep development phone access and coordinator ports separate from the installed app.
  const defaultRemotePort = app.isPackaged ? 7777 : 8777;
  const mcp = createMcpRuntime({
    notify: (channel, payload) => {
      notify(channel, payload);
      // IPC.DeleteTask forgets a task's consults, but the coordinator deletes sub-tasks without it.
      if (channel === IPC.MCP_TaskClosed)
        consults.closeTask((payload as { taskId: string }).taskId);
    },
    stopBeforeClose: (taskId) => {
      consults.cancelForClose(taskId);
      stopTaskCapture(taskId);
    },
    defaultPort: defaultRemotePort,
    serverOptions: () => remoteServerOptions(),
    rememberedDevicesPath: () => path.join(getUserDataDir(), 'paired-phones.json'),
    onPhoneAccessChange: setKeepAwakePhoneAccess,
    onCoordinatorLoaded: () => {
      if (coordinatorHandlersRegistered) return;
      coordinatorHandlersRegistered = true;
      registerCoordinatorHandlers(mcp);
    },
    createIndependentTask: (request) =>
      callRenderer<IndependentTaskResult>(IPC.MCP_CreateIndependentTaskRequest, { ...request }),
    importWorktree: (request) =>
      callRenderer<{ taskId: string; resumedSessionId: string | null }>(
        IPC.MCP_ImportWorktreeRequest,
        { ...request },
      ),
    createdTaskDetails: async (request) =>
      parseCreatedTaskDetails(
        // A status read: a stalled renderer must not hold the coordinator for minutes.
        await callRenderer<unknown>(IPC.MCP_CreatedTasksRequest, { ...request }, 10_000),
        request.taskIds,
      ),
    // Only a card to add or read, so a stalled renderer gets no long wait either.
    taskProposals: (request) =>
      callRenderer<unknown>(IPC.MCP_TaskProposalRequest, { ...request }, 10_000),
    // Up to 30 in-memory merges in a large repository can take a while.
    mergeImpact: (request) =>
      callRenderer<unknown>(IPC.MCP_MergeImpactRequest, { ...request }, 60_000),
    ...createCrossProjectDialogs(win),
  });
  const { transport, delegation } = mcp;
  const status: RemoteTaskStatus = {
    taskNames: new Map(),
    taskAttention: new Map(),
    taskContext: new Map(),
    suspendedTasks: new Set(),
  };

  // --- MCP coordinator (lazy — only loaded when coordinator mode is enabled) ---
  let coordinatorHandlersRegistered = false;
  const consults = registerConsultHandlers({
    win,
    callRenderer,
    isTaskClosing: (taskId) => mcp.coordinator()?.isTaskClosing(taskId) ?? false,
  });
  const remoteServerOptions = createRemoteServerOptions({
    callRenderer,
    notify,
    mcp,
    consults,
    status,
    notifyMemoryChanged,
  });

  registerChatHandlers({ win, notify, mcp });
  registerAgentHandlers({ win, notify, mcp });
  registerDockerHandlers(notify);
  registerVerificationHandlers(win, mcp);
  registerTaskHandlers({ mcp, consults, taskNames: status.taskNames });
  registerGitHandlers(notify, delegation);
  registerPersistenceHandlers(mcp, status.taskNames);
  registerPrCheckHandlers(win);
  registerReasoningHandlers();
  registerProjectSettingsHandlers();
  registerAskCodeHandlers(win, notify, mcp);
  registerDocumentHandlers(win);
  registerProjectDataHandlers(notifyMemoryChanged);
  registerVoiceHandlers(win);
  registerSuperProductivityHandlers();
  registerGitHubHandlers();
  registerFileHandlers();
  registerSystemHandlers(win);
  registerNotificationHandlers(win);
  registerDialogHandlers(win);
  registerShellHandlers();
  registerRemoteHandlers(transport, status);
  registerMcpHandlers(win, mcp);
  registerWindowHandlers(win);
}
