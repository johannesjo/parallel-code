import { ipcMain, type BrowserWindow } from 'electron';
import { IPC } from '../ipc/channels.js';
import { cancelConsult, runConsult } from '../ipc/ask-code.js';
import type { CallRenderer } from '../ipc/renderer-bridge.js';
import { assertOptionalString, assertString, validatePath } from '../ipc/validate.js';
import { isAskCodeEffort, isAskCodeModel } from '../shared/ask-code-models.js';
import type { ConsultAgent } from '../shared/consult.js';
import {
  ConsultError,
  ConsultService,
  type ConsultCaller,
  type ConsultContext,
} from './consult.js';
import { deliverConsultNotice } from './consult-notice.js';

function parseContext(value: unknown, asked: ConsultAgent): ConsultContext {
  if (!value || typeof value !== 'object') throw new Error('Invalid consult context');
  const { cwd, projectId, envFile, provider, model, effort } = value as Record<string, unknown>;
  validatePath(cwd, 'cwd');
  assertString(cwd, 'cwd');
  assertOptionalString(projectId, 'projectId');
  assertOptionalString(envFile, 'envFile');
  if (provider !== undefined && provider !== 'claude' && provider !== 'codex')
    throw new Error('Invalid consult provider');
  const answers = provider ?? asked;
  // Both become CLI arguments.
  if (model !== undefined && !isAskCodeModel(answers, model))
    throw new Error('Invalid consult model');
  if (effort !== undefined && !isAskCodeEffort(answers, effort))
    throw new Error('Invalid consult effort');
  return { cwd, projectId, envFile, provider, model, effort };
}

/**
 * Creates the consult service and its renderer channel. The renderer resolves where a
 * consult runs and refuses when the setting is off or the task cannot host one.
 */
export function registerConsultHandlers({
  win,
  callRenderer,
  isTaskClosing,
}: {
  win: BrowserWindow;
  callRenderer: CallRenderer;
  isTaskClosing: (taskId: string) => boolean;
}): ConsultService {
  const service = new ConsultService({
    run: runConsult,
    cancel: cancelConsult,
    resolve: async (taskId, agent) => {
      const context = parseContext(
        await callRenderer(IPC.MCP_ConsultContextRequest, { taskId, agent }, 10_000),
        agent,
      );
      // shortcut: Codex's read-only sandbox is unchecked on Windows — lift once verified there.
      if ((context.provider ?? agent) === 'codex' && process.platform === 'win32')
        throw new Error('Codex consults are not available on Windows yet.');
      return context;
    },
    isTaskClosing,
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
  return async (caller: ConsultCaller, body: unknown): Promise<unknown> => {
    if (!body || typeof body !== 'object') throw new ConsultError('Invalid consult request.');
    const input = body as Record<string, unknown>;
    switch (input.action) {
      case 'start':
        return service.start(caller, input);
      case 'result': {
        const result = await service.result(caller, input.consultId, input.waitMs);
        // A long review may take several waits. Skip partial output between waits.
        return input.waitMs && result.state === 'running'
          ? { id: result.id, state: result.state }
          : result;
      }
      case 'cancel':
        return { state: service.cancel(caller.taskId, input.consultId, 'agent') };
      default:
        throw new ConsultError('Unknown consult action.');
    }
  };
}
