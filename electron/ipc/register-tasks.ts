import { ipcMain } from 'electron';
import { IPC } from './channels.js';
import { projectAgentEnv } from './project-env.js';
import { readPlanForWorktree, stopPlanWatcher } from './plans.js';
import { verificationRunner } from './verify.js';
import { cancelTaskRuns } from './card-check.js';
import { optionalWorktreeScript } from './worktree-scripts.js';
import { createPrTask, createTask, deleteTask } from './tasks.js';
import { taskStartPoint } from './git-start-point.js';
import type { McpRuntime } from './mcp-runtime.js';
import {
  assertBoolean,
  assertOptionalBoolean,
  assertOptionalString,
  assertString,
  assertStringArray,
  validatePath,
} from './validate.js';
import { validateBranchName } from '../mcp/validation.js';
import { errMessage, warn as logWarn } from '../log.js';
import type { ConsultService } from '../mcp/consult.js';
import {
  fullCommitArg,
  optionalShownWork,
  optionalWorktreePath,
  validateRelativePath,
} from './ipc-args.js';

export interface TaskHandlerDeps {
  mcp: McpRuntime;
  consults: ConsultService;
  /** Names of tasks this run knows, for the phone's list. */
  taskNames: Map<string, string>;
}

/**
 * Closes a parent; its consults stop first, and are forgotten only once it is closed. A null
 * result means that it still has to close like any other task.
 */
async function closingConsults<T>(
  consults: ConsultService,
  taskId: string,
  close: () => Promise<T>,
): Promise<T> {
  consults.cancelForClose(taskId);
  const result = await close();
  if (result !== null) consults.closeTask(taskId);
  return result;
}

/** Creates and deletes tasks, answers delegation requests, and reads plans. */
export function registerTaskHandlers({ mcp, consults, taskNames }: TaskHandlerDeps): void {
  const { delegation, pendingSpawns } = mcp;
  ipcMain.handle(IPC.CreateTask, async (_e, args) => {
    assertString(args.name, 'name');
    validatePath(args.projectRoot, 'projectRoot');
    assertStringArray(args.symlinkDirs, 'symlinkDirs');
    if (args.copyDirs !== undefined) assertStringArray(args.copyDirs, 'copyDirs');
    assertOptionalString(args.branchPrefix, 'branchPrefix');
    assertOptionalString(args.baseBranch, 'baseBranch');
    assertOptionalBoolean(args.startFromLocalBase, 'startFromLocalBase');
    const baseBranch = args.baseBranch || undefined;
    if (baseBranch) validateBranchName(baseBranch, 'baseBranch');
    const startPoint = await taskStartPoint(
      args.projectRoot,
      baseBranch,
      args.startFromLocalBase === true,
    );
    const result = createTask(
      args.name,
      args.projectRoot,
      args.symlinkDirs,
      args.branchPrefix ?? 'task',
      baseBranch,
      startPoint,
      args.copyDirs ?? [],
    );
    result
      .then((r: { id: string }) => taskNames.set(r.id, args.name))
      .catch((err: unknown) => {
        logWarn('tasks', 'createTask resolution failed', { err: errMessage(err) });
      });
    return result;
  });
  ipcMain.handle(IPC.CreatePrTask, (_e, args) => {
    assertString(args.name, 'name');
    validatePath(args.projectRoot, 'projectRoot');
    assertStringArray(args.symlinkDirs, 'symlinkDirs');
    if (args.copyDirs !== undefined) assertStringArray(args.copyDirs, 'copyDirs');
    assertOptionalString(args.branchPrefix, 'branchPrefix');
    if (!Number.isInteger(args.prNumber) || args.prNumber <= 0) {
      throw new Error('prNumber must be a positive integer');
    }
    const result = createPrTask(
      args.projectRoot,
      args.prNumber,
      args.symlinkDirs,
      args.branchPrefix ?? 'task',
      args.copyDirs ?? [],
    );
    result
      .then((r: { id: string }) => taskNames.set(r.id, args.name))
      .catch((err: unknown) => {
        logWarn('tasks', 'createPrTask resolution failed', { err: errMessage(err) });
      });
    return result;
  });
  ipcMain.handle(IPC.DeleteTask, async (_e, args) => {
    assertStringArray(args.agentIds, 'agentIds');
    validatePath(args.projectRoot, 'projectRoot');
    validateBranchName(args.branchName, 'branchName');
    assertBoolean(args.deleteBranch, 'deleteBranch');
    assertOptionalString(args.taskId, 'taskId');
    // Validated before anything is killed or removed.
    const teardownScript = optionalWorktreeScript(args.teardownScript, 'teardownScript');
    const mergedHead =
      args.mergedHead === undefined ? undefined : fullCommitArg(args, 'mergedHead');
    const shown = optionalShownWork(args);
    const authority = args.taskId ? delegation.getTask(args.taskId) : undefined;
    if (authority?.delegationParent || authority?.coordinatorMode) {
      // It started children during the merge; only a close detaches them.
      if (mergedHead) return { kept: ['It has sub-tasks. Close it to detach them.'] };
      return closingConsults(consults, authority.taskId, () =>
        delegation.closeParent(authority.taskId, {
          projectRoot: args.projectRoot,
          worktreePath: optionalWorktreePath(args) ?? authority.worktreePath,
          deleteBranch: args.deleteBranch,
        }),
      );
    }
    // A parent has returned above: closeParent stops its runs, unless closing is refused.
    if (args.taskId) {
      cancelTaskRuns(verificationRunner, args.taskId);
      consults.cancelForClose(args.taskId);
    }
    for (const agentId of args.agentIds) pendingSpawns.delete(agentId);
    const result = await deleteTask({
      taskId: args.taskId,
      agentIds: args.agentIds,
      branchName: args.branchName,
      deleteBranch: args.deleteBranch,
      projectRoot: args.projectRoot,
      worktreePath: optionalWorktreePath(args),
      teardownScript,
      teardownEnv: teardownScript ? projectAgentEnv(args.projectId) : undefined,
      mergedHead,
      shown,
    });
    // A task whose worktree is still there stays, to be closed again.
    if (args.taskId && !result.kept && !result.removalWarning) {
      consults.closeTask(args.taskId);
      delegation.unregister(args.taskId);
    }
    return result;
  });

  ipcMain.handle(IPC.DelegationRequest, async (_event, request) => {
    const { action, taskId } = request as { action?: unknown; taskId?: unknown };
    if (action === 'closeParent' && typeof taskId === 'string')
      return closingConsults(consults, taskId, () => delegation.request(request));
    const result = await delegation.request(request);
    if (action === 'unregister' && typeof taskId === 'string') consults.closeTask(taskId);
    return result;
  });

  // --- Plan watcher cleanup ---
  ipcMain.handle(IPC.StopPlanWatcher, (_e, args) => {
    assertString(args.taskId, 'taskId');
    stopPlanWatcher(args.taskId);
  });

  // --- Plan content (one-shot read) ---
  ipcMain.handle(IPC.ReadPlanContent, (_e, args) => {
    validatePath(args.worktreePath, 'worktreePath');
    const fileName = typeof args.fileName === 'string' ? args.fileName : undefined;
    if (fileName) validateRelativePath(fileName, 'fileName');
    return readPlanForWorktree(args.worktreePath, fileName);
  });
}
