import { ipcMain, type BrowserWindow } from 'electron';
import { IPC } from '../ipc/channels.js';
import { cancelConsult, runConsult } from '../ipc/ask-code.js';
import { assertOptionalString, assertString, validatePath } from '../ipc/validate.js';
import { ConsultError, ConsultService, type ConsultContext } from './consult.js';
import { deliverConsultNotice } from './consult-notice.js';

type CallRenderer = <T>(
  channel: IPC,
  payload: Record<string, unknown>,
  timeoutMs?: number,
) => Promise<T>;

function parseContext(value: unknown): ConsultContext {
  if (!value || typeof value !== 'object') throw new Error('Invalid consult context');
  const { cwd, projectId, envFile } = value as Record<string, unknown>;
  validatePath(cwd, 'cwd');
  assertString(cwd, 'cwd');
  assertOptionalString(projectId, 'projectId');
  assertOptionalString(envFile, 'envFile');
  return { cwd, projectId, envFile };
}

/**
 * Creates the consult service and its renderer channel. The renderer resolves where a
 * consult runs and refuses when the setting is off or the task cannot host one.
 */
export function registerConsultHandlers(
  win: BrowserWindow,
  callRenderer: CallRenderer,
): ConsultService {
  const service = new ConsultService({
    run: runConsult,
    cancel: cancelConsult,
    resolve: async (taskId, agent) => {
      // shortcut: Codex's read-only sandbox is unchecked on Windows — lift once verified there.
      if (agent === 'codex' && process.platform === 'win32')
        throw new Error('Codex consults are not available on Windows yet.');
      return parseContext(
        await callRenderer(IPC.MCP_ConsultContextRequest, { taskId, agent }, 10_000),
      );
    },
    changed: (taskId, consults) => {
      if (!win.isDestroyed()) win.webContents.send(IPC.ConsultChanged, { taskId, consults });
    },
  });
  ipcMain.handle(IPC.ConsultRequest, (_e, request: unknown) => rendererRequest(service, request));
  return service;
}

function rendererRequest(service: ConsultService, request: unknown): unknown {
  if (!request || typeof request !== 'object') throw new Error('Invalid consult request');
  const { action, taskId, consultId } = request as Record<string, unknown>;
  switch (action) {
    case 'list':
      assertString(taskId, 'taskId');
      return service.list(taskId);
    case 'cancel':
      assertString(taskId, 'taskId');
      return service.cancel(taskId, consultId, 'user');
    case 'deliver':
      assertString(consultId, 'consultId');
      return deliverConsultNotice(service, consultId);
    default:
      throw new Error('Unknown consult action');
  }
}

/** The agent-facing side: start, read or cancel the caller's own task's consults. */
export function consultBridge(service: ConsultService) {
  return async (taskId: string, agentId: string, body: unknown): Promise<unknown> => {
    if (!body || typeof body !== 'object') throw new ConsultError('Invalid consult request.');
    const input = body as Record<string, unknown>;
    switch (input.action) {
      case 'start':
        return service.start({ taskId, agentId }, input);
      case 'result':
        return service.result(taskId, input.consultId);
      case 'cancel':
        return { state: service.cancel(taskId, input.consultId, 'agent') };
      default:
        throw new ConsultError('Unknown consult action.');
    }
  };
}
