import { type BrowserWindow, ipcMain } from 'electron';
import { IPC } from './channels.js';
import {
  initPrChecks,
  isGhAuthError,
  isGhMissingError,
  isPrUrl,
  refreshPrChecksWatcher,
  startPrChecksWatcher,
  stopPrChecksWatcher,
} from './pr-checks.js';
import { detectTaskPrs } from './task-prs.js';
import { assertBoolean, assertOptionalString, assertString, validatePath } from './validate.js';
import { validateBranchName } from '../mcp/validation.js';

/** The watcher for a pull request’s CI status. */
export function registerPrCheckHandlers(win: BrowserWindow): void {
  initPrChecks(win);
  ipcMain.handle(IPC.StartPrChecksWatcher, (_e, args) => {
    assertString(args.taskId, 'taskId');
    assertString(args.prUrl, 'prUrl');
    assertString(args.taskName, 'taskName');
    assertString(args.watchId, 'watchId');
    if (!isPrUrl(args.prUrl)) return; // defense in depth — also re-checked downstream
    const branch = args.branch ?? null;
    if (branch !== null) {
      validatePath(branch.worktreePath, 'branch.worktreePath');
      validateBranchName(branch.branchName, 'branch.branchName');
    }
    startPrChecksWatcher({
      taskId: args.taskId,
      prUrl: args.prUrl,
      taskName: args.taskName,
      watchId: args.watchId,
      babysit: args.babysit === true,
      branch: branch && { worktreePath: branch.worktreePath, branchName: branch.branchName },
    });
  });
  ipcMain.handle(IPC.StopPrChecksWatcher, (_e, args) => {
    assertString(args.watchId, 'watchId');
    stopPrChecksWatcher(args.watchId);
  });
  ipcMain.handle(IPC.DetectPrForBranch, (_e, args) => {
    validatePath(args.worktreePath, 'worktreePath');
    validateBranchName(args.branchName, 'branchName');
    assertOptionalString(args.printedPrUrl, 'printedPrUrl');
    // Only compared to branch names, never passed to git.
    assertOptionalString(args.baseBranch, 'baseBranch');
    return detectTaskPrs(args.worktreePath, args.branchName, {
      printedPrUrl: args.printedPrUrl || undefined,
      baseBranch: args.baseBranch || undefined,
    }).catch((err: unknown) => {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (isGhMissingError(err)) {
        return { url: null, unavailable: 'missing' };
      }
      if (code === 'ENOENT') return { url: null };
      if (isGhAuthError(err)) {
        return { url: null, unavailable: 'auth' };
      }
      console.warn('[pr-checks] branch PR detection failed:', (err as Error)?.message ?? err);
      // Unlisted, not PR-less: Finish then asks before merging locally.
      return { url: null, failedRepos: ['.'] };
    });
  });
  ipcMain.handle(IPC.RefreshPrChecksWatcher, (_e, args) => {
    assertString(args.taskId, 'taskId');
    assertBoolean(args.pushed, 'pushed');
    refreshPrChecksWatcher(args.taskId, args.pushed);
  });
}
