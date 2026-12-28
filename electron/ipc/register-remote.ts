import { ipcMain } from 'electron';
import { IPC } from './channels.js';
import { notifyAgentListChanged } from './pty.js';
import { sanitizeRemotePr, sanitizeRemoteThreads } from '../remote/task-context.js';
import {
  REMOTE_BOARD_LANES,
  type RemoteAttentionState,
  type RemoteBoardLane,
  type RemoteCiStatus,
} from '../remote/protocol.js';
import type { McpRuntime } from './mcp-runtime.js';
import { readTailscaleState } from '../remote/tailscale-status.js';
import type { RemoteTaskStatus } from './remote-server-options.js';

/** Phone access: pairing, the server switch, and the task status phones see. */
export function registerRemoteHandlers(
  transport: McpRuntime['transport'],
  status: RemoteTaskStatus,
): void {
  const { taskNames, taskAttention, taskContext, suspendedTasks } = status;
  const VALID_ATTENTION: ReadonlySet<RemoteAttentionState> = new Set([
    'idle',
    'active',
    'shell_busy',
    'needs_input',
    'error',
    'ready',
    'review',
  ]);
  const VALID_CI: ReadonlySet<RemoteCiStatus> = new Set(['pending', 'failure', 'success']);
  const VALID_LANE: ReadonlySet<RemoteBoardLane> = new Set(REMOTE_BOARD_LANES);

  // Renderer pushes the full per-task attention snapshot whenever it changes.
  // We replace the cache and re-broadcast the agent list so connected phones
  // update immediately (attention changes don't fire PTY spawn/exit events).
  ipcMain.handle(
    IPC.Remote_UpdateTaskStatus,
    (
      _e,
      args: {
        statuses?: Record<string, string>;
        contexts?: Record<
          string,
          {
            projectName?: unknown;
            projectColor?: unknown;
            projectIcon?: unknown;
            agentName?: unknown;
            lastLine?: unknown;
            taskName?: unknown;
            collapsed?: unknown;
            suspended?: unknown;
            ci?: unknown;
            lane?: unknown;
            pr?: unknown;
            waiting?: unknown;
            waitReason?: unknown;
            threads?: unknown;
          }
        >;
      },
    ) => {
      const statuses = args?.statuses;
      if (!statuses || typeof statuses !== 'object') return;
      taskAttention.clear();
      taskContext.clear();
      suspendedTasks.clear();
      if (args.contexts && typeof args.contexts === 'object') {
        for (const [taskId, context] of Object.entries(args.contexts)) {
          if (!context || typeof context !== 'object') continue;
          const taskName =
            typeof context.taskName === 'string' ? context.taskName.slice(0, 200) : undefined;
          if (taskName) taskNames.set(taskId, taskName);
          if (context.suspended === true) suspendedTasks.add(taskId);
          taskContext.set(taskId, {
            taskName,
            collapsed: Boolean(context.collapsed),
            projectName:
              typeof context.projectName === 'string' ? context.projectName.slice(0, 200) : '',
            projectColor:
              typeof context.projectColor === 'string' ? context.projectColor.slice(0, 200) : '',
            projectIcon:
              typeof context.projectIcon === 'string' ? context.projectIcon.slice(0, 64) : '',
            agentName: typeof context.agentName === 'string' ? context.agentName.slice(0, 200) : '',
            lastLine: typeof context.lastLine === 'string' ? context.lastLine.slice(0, 300) : '',
            ci: VALID_CI.has(context.ci as RemoteCiStatus)
              ? (context.ci as RemoteCiStatus)
              : undefined,
            lane: VALID_LANE.has(context.lane as RemoteBoardLane)
              ? (context.lane as RemoteBoardLane)
              : undefined,
            pr: sanitizeRemotePr(context.pr),
            ...(typeof context.waiting === 'number' &&
              Number.isInteger(context.waiting) &&
              context.waiting > 0 && {
                waiting: Math.min(context.waiting, 99),
                ...(typeof context.waitReason === 'string' &&
                  context.waitReason && { waitReason: context.waitReason.slice(0, 200) }),
              }),
            threads: sanitizeRemoteThreads(context.threads),
          });
        }
      }
      for (const [taskId, value] of Object.entries(statuses)) {
        if (typeof taskId === 'string' && VALID_ATTENTION.has(value as RemoteAttentionState)) {
          taskAttention.set(taskId, value as RemoteAttentionState);
        }
      }
      // Only bother rebroadcasting when a phone could be listening.
      if (transport.current()) notifyAgentListChanged();
    },
  );

  ipcMain.handle(IPC.GeneratePairingPin, () => {
    const server = transport.current();
    if (!server) throw new Error('Remote server is not running');
    return server.generatePairingPin();
  });

  ipcMain.handle(IPC.RevokePairedPhone, (_e, args: { id?: unknown }) => {
    if (typeof args?.id !== 'string') throw new Error('Invalid phone');
    return transport.current()?.revokePairedDevice(args.id) ?? false;
  });

  // --- Remote access ---
  ipcMain.handle(IPC.StartRemoteServer, (_e, args: { port?: number }) =>
    transport.startRemoteAccess(args.port),
  );

  ipcMain.handle(IPC.StopRemoteServer, () => transport.stopRemoteAccess());

  ipcMain.handle(IPC.GetRemoteStatus, () => {
    const server = transport.current();
    if (!server || server.bindHost === '127.0.0.1') {
      return { enabled: false, connectedClients: 0, pairedPhones: [] };
    }
    return {
      enabled: true,
      connectedClients: server.connectedClients(),
      shownAgentIds: server.shownAgentIds(),
      pairedPhones: server.listPairedDevices(),
      url: server.url,
      wifiUrl: server.wifiUrl,
      tailscaleUrl: server.tailscaleUrl,
      port: server.port,
    };
  });

  ipcMain.handle(IPC.GetTailscaleState, () => readTailscaleState());
}
