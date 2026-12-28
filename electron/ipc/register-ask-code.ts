import { type BrowserWindow, ipcMain } from 'electron';
import { IPC } from './channels.js';
import { askAboutCode, cancelAskAboutCode } from './ask-code.js';
import { approveTaskScreens, cancelTaskScreens, captureTaskScreens } from './task-screens.js';
import { setMinimaxApiKey } from './ask-code-minimax.js';
import { isStructuredPurpose } from './ask-code-purpose.js';
import {
  type AskCodeProvider,
  isAskCodeEffort,
  isAskCodeModel,
  isChatModelId,
} from '../shared/ask-code-models.js';
import { listCodexModels } from './codex-models.js';
import { readClaudeLaunchModel } from './claude-launch-model.js';
import path from 'path';
import { assertOptionalString, assertString, validatePath } from './validate.js';
import { CLOSING_RUN_MESSAGE } from '../shared/verification-run.js';
import type { McpRuntime } from './mcp-runtime.js';
import type { Notify } from './notify.js';

/** Anything the renderer did not name falls back to the Claude Code CLI. */
function askCodeProvider(value: unknown): AskCodeProvider {
  if (value === 'minimax' || value === 'codex') return value;
  return 'claude';
}

/** Questions about code, task screenshots, and the models that the CLIs offer or start with. */
export function registerAskCodeHandlers(win: BrowserWindow, notify: Notify, mcp: McpRuntime): void {
  ipcMain.handle(IPC.SetMinimaxApiKey, (_e, args) => {
    assertString(args.key, 'key');
    setMinimaxApiKey(args.key);
  });

  ipcMain.handle(IPC.AskAboutCode, (_e, args) => {
    // A consult runs only through the consult service, which owns its caps and notice.
    if (
      args.purpose !== undefined &&
      (!isStructuredPurpose(args.purpose) || args.purpose === 'consult')
    )
      throw new Error('Invalid code Q&A purpose');
    assertString(args.requestId, 'requestId');
    assertString(args.prompt, 'prompt');
    assertString(args.onOutput?.__CHANNEL_ID__, 'channelId');
    // Resource samples are app-wide and need no repository context.
    const cwd = args.purpose === 'resources' ? path.dirname(process.execPath) : args.cwd;
    validatePath(cwd, 'cwd');
    const provider = askCodeProvider(args.provider);
    // Validate provider-specific model values before they reach a CLI or API backend.
    if (args.model !== undefined && !isAskCodeModel(provider, args.model))
      throw new Error('Invalid code Q&A model');
    if (args.effort !== undefined && !isAskCodeEffort(provider, args.effort))
      throw new Error('Invalid code Q&A reasoning level');
    assertOptionalString(args.envFile, 'envFile');
    assertOptionalString(args.projectId, 'projectId');
    assertOptionalString(args.taskId, 'taskId');
    // Its CLI would run in the worktree that is being deleted. A card even asks on its own once
    // the task's agents stop, and closing the task stops them.
    if (args.taskId && mcp.coordinator()?.isTaskClosing(args.taskId))
      throw new Error(CLOSING_RUN_MESSAGE);
    askAboutCode(win, {
      purpose: args.purpose,
      requestId: args.requestId,
      channelId: args.onOutput.__CHANNEL_ID__,
      prompt: args.prompt,
      cwd,
      provider,
      model: args.model,
      effort: args.effort,
      envFile: args.envFile,
      projectId: args.projectId,
      taskId: args.taskId,
    });
  });

  ipcMain.handle(IPC.CancelAskAboutCode, (_e, args) => {
    assertString(args.requestId, 'requestId');
    cancelAskAboutCode(args.requestId);
  });

  ipcMain.handle(IPC.CaptureTaskScreens, (_e, args) => {
    assertString(args.taskId, 'taskId');
    validatePath(args.worktreePath, 'worktreePath');
    assertOptionalString(args.baseBranch, 'baseBranch');
    assertOptionalString(args.envFile, 'envFile');
    assertOptionalString(args.projectId, 'projectId');
    if (mcp.coordinator()?.isTaskClosing(args.taskId)) throw new Error(CLOSING_RUN_MESSAGE);
    return captureTaskScreens({
      taskId: args.taskId,
      worktreePath: args.worktreePath,
      baseBranch: args.baseBranch,
      envFile: args.envFile,
      projectId: args.projectId,
      onStep: (step) => notify(IPC.TaskScreensProgress, { taskId: args.taskId, step }),
      onAsk: (commands) => notify(IPC.TaskScreensProgress, { taskId: args.taskId, commands }),
    });
  });

  ipcMain.handle(IPC.CancelTaskScreens, (_e, args) => {
    assertString(args.taskId, 'taskId');
    cancelTaskScreens(args.taskId);
  });

  ipcMain.handle(IPC.ApproveTaskScreens, (_e, args) => {
    assertString(args.taskId, 'taskId');
    assertString(args.after, 'after');
    assertOptionalString(args.before, 'before');
    approveTaskScreens(args.taskId, { after: args.after, before: args.before });
  });

  ipcMain.handle(IPC.ListCodexModels, () => listCodexModels());

  ipcMain.handle(IPC.ReadClaudeLaunchModel, (_e, args) => {
    assertString(args.command, 'command');
    validatePath(args.cwd, 'cwd');
    if (args.model !== undefined && !isChatModelId(args.model)) throw new Error('Invalid model');
    assertOptionalString(args.envFile, 'envFile');
    assertOptionalString(args.projectId, 'projectId');
    return readClaudeLaunchModel({
      command: args.command,
      cwd: args.cwd,
      model: args.model,
      envFile: args.envFile,
      projectId: args.projectId,
    });
  });
}
