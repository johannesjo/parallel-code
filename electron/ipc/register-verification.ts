import { type BrowserWindow, ipcMain } from 'electron';
import { IPC } from './channels.js';
import { loadEslintQualityFindings } from './eslint-quality-findings.js';
import { buildVerifyEnv, validateVerifyCommand, verificationRunner } from './verify.js';
import { cardRunKey, runCardCheck, suiteKeyPrefix, suiteRunKey } from './card-check.js';
import { runScheduleCheck } from './schedule-check.js';
import { sandboxedWorktreeOf } from './sandboxed-worktrees.js';
import { closingVerificationRun } from '../shared/verification-run.js';
import { CARD_ID_PATTERN, CARD_PUBLISH_MAX_BYTES } from '../shared/card-publish.js';
import { scanChange } from './change-scan.js';
import { readCheckSources } from './check-sources.js';
import {
  assertOptionalBoolean,
  assertOptionalString,
  assertString,
  assertStringArray,
  validatePath,
} from './validate.js';
import { validateBranchName } from '../mcp/validation.js';
import { optionalBaseBranch, validateRelativePath, worktreePathArg } from './ipc-args.js';
import type { McpRuntime } from './mcp-runtime.js';

/** Lint findings, verify commands, card and schedule checks, and the change scan. */
export function registerVerificationHandlers(win: BrowserWindow, mcp: McpRuntime): void {
  ipcMain.handle(IPC.ReadCheckSources, (_e, args) => {
    validatePath(args.projectRoot, 'projectRoot');
    return readCheckSources(args.projectRoot);
  });

  // --- Local ESLint quality findings ---
  ipcMain.handle(IPC.GetEslintQualityFindings, (_e, args) => {
    validatePath(args.worktreePath, 'worktreePath');
    assertStringArray(args.filePaths, 'filePaths');
    for (const filePath of args.filePaths) validateRelativePath(filePath, 'filePath');
    return loadEslintQualityFindings(args.worktreePath, args.filePaths);
  });

  // --- Project verify command ---
  ipcMain.handle(IPC.RunTaskVerification, (_e, args) => {
    assertString(args.taskId, 'taskId');
    const worktreePath = worktreePathArg(args);
    validateVerifyCommand(args.command);
    assertOptionalString(args.branchName, 'branchName');
    assertString(args.onOutput?.__CHANNEL_ID__, 'channelId');
    assertOptionalString(args.onStart?.__CHANNEL_ID__, 'onStart channelId');
    assertOptionalBoolean(args.checkSuite, 'checkSuite');
    if (args.checkSuite) assertString(args.checkId, 'checkId');
    assertOptionalString(args.expectedHeadSha, 'expectedHeadSha');
    assertOptionalBoolean(args.lowPriority, 'lowPriority');
    const channel = `channel:${args.onOutput.__CHANNEL_ID__}`;
    const startChannel = args.onStart && `channel:${args.onStart.__CHANNEL_ID__}`;
    if (mcp.coordinator()?.isTaskClosing(args.taskId)) return closingVerificationRun(args.command);
    return verificationRunner.start({
      // Check-suite checks have their own keys so they never cancel a manual run.
      key: args.checkSuite ? suiteRunKey(args.taskId, args.checkId) : args.taskId,
      taskId: args.taskId,
      expectedHeadSha: args.expectedHeadSha,
      lowPriority: args.lowPriority === true,
      worktreePath,
      command: args.command,
      env: buildVerifyEnv({ taskId: args.taskId, branchName: args.branchName, worktreePath }),
      onOutput: (chunk) => {
        if (!win.isDestroyed()) win.webContents.send(channel, chunk);
      },
      onStart: (startedAt) => {
        if (startChannel && !win.isDestroyed()) win.webContents.send(startChannel, startedAt);
      },
    });
  });
  ipcMain.handle(IPC.RunCardCheck, (_e, args) => {
    assertString(args.taskId, 'taskId');
    if (
      typeof args.cardId !== 'string' ||
      args.cardId.length > 40 ||
      !CARD_ID_PATTERN.test(args.cardId)
    )
      throw new Error('cardId must be a card id');
    const worktreePath = worktreePathArg(args);
    validateVerifyCommand(args.command);
    if (args.mode !== 'exit-code' && args.mode !== 'json')
      throw new Error('mode must be exit-code or json');
    assertOptionalString(args.branchName, 'branchName');
    const baseBranch = optionalBaseBranch(args);
    assertString(args.diff, 'diff');
    assertOptionalString(args.taskName, 'taskName');
    assertOptionalString(args.previous, 'previous');
    assertOptionalBoolean(args.askedByUser, 'askedByUser');
    assertOptionalString(args.onStart?.__CHANNEL_ID__, 'onStart channelId');
    if ((args.taskName?.length ?? 0) > 500) throw new Error('taskName too long');
    if ((args.previous?.length ?? 0) > CARD_PUBLISH_MAX_BYTES)
      throw new Error('previous too large');
    // The check runs on this computer. In a folder a Docker agent writes it runs
    // only when the user asks, whatever the renderer believes about the task.
    if (args.askedByUser !== true && sandboxedWorktreeOf(worktreePath) !== null)
      throw new Error("A Docker task's checks run only when you ask for them.");
    const startChannel = args.onStart && `channel:${args.onStart.__CHANNEL_ID__}`;
    if (mcp.coordinator()?.isTaskClosing(args.taskId))
      return { run: closingVerificationRun(args.command) };
    return runCardCheck(verificationRunner, {
      key: cardRunKey(args.taskId, args.cardId),
      taskId: args.taskId,
      worktreePath,
      command: args.command,
      mode: args.mode,
      env: {
        ...buildVerifyEnv({ taskId: args.taskId, branchName: args.branchName, worktreePath }),
        PC_TASK_NAME: args.taskName ?? '',
        PC_BASE_BRANCH: baseBranch ?? '',
      },
      previous: args.previous,
      diff: args.diff,
      onStart: (startedAt) => {
        if (startChannel && !win.isDestroyed()) win.webContents.send(startChannel, startedAt);
      },
    });
  });
  // A Project chat schedule's change check, in the project root.
  ipcMain.handle(IPC.RunScheduleCheck, (_e, args) => runScheduleCheck(args));
  ipcMain.handle(IPC.CancelTaskVerification, (_e, args) => {
    assertString(args.taskId, 'taskId');
    assertOptionalBoolean(args.checkSuite, 'checkSuite');
    assertOptionalString(args.checkId, 'checkId');
    if (!args.checkSuite) return verificationRunner.cancel(args.taskId);
    // Without a check id, Stop and Rebuild cancel every suite check of the task.
    return args.checkId
      ? verificationRunner.cancel(suiteRunKey(args.taskId, args.checkId))
      : verificationRunner.cancelPrefix(suiteKeyPrefix(args.taskId));
  });
  ipcMain.handle(IPC.GetChangeScan, (_e, args) => {
    const worktreePath = worktreePathArg(args);
    if (args.baseBranch !== undefined) validateBranchName(args.baseBranch, 'baseBranch');
    return scanChange(worktreePath, args.baseBranch);
  });
}
