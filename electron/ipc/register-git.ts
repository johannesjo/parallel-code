import { ipcMain } from 'electron';
import { IPC } from './channels.js';
import { readCoverageSummary } from './coverage.js';
import {
  checkMergeStatus,
  checkoutBranch,
  commitAll,
  discardUncommitted,
  getAllFileDiffsFromBranch,
  getBranchCommitMessages,
  getBranchCommits,
  getBranches,
  getBranchLog,
  getBranchWorktreePath,
  getChangedFilesFromBranch,
  getCommitChangedFiles,
  getCommitDiffs,
  getCurrentBranch,
  getFileDiffFromBranch,
  getMainBranch,
  getSymlinkCandidates,
  getWorktreeStatus,
  isGitRepo,
  listImportableWorktrees,
  mergeBaseIntoTask,
  mergeTask,
  pushTask,
  readDiffSource,
  rebaseTask,
  resetBaseToUpstream,
} from './git.js';
import { cancelGitOperations } from './git-operations.js';
import { getMergeImpact } from './git-merge-impact.js';
import {
  findNestedRepos,
  getAllFileDiffsWithNested,
  getChangedFilesWithNested,
  getFileDiffWithNested,
  getUncommittedChangedFilesWithNested,
  getUncommittedFileDiffsWithNested,
} from './nested-repos.js';
import { findNestedWork } from './nested-work.js';
import { getExtraFolderChanges } from './extra-folder-changes.js';
import { markSandboxedCheckout } from './sandboxed-worktrees.js';
import { requirePushable, requireReadable } from './worktree-owner.js';
import { relocateWorktrees, type TaskWorktree } from './worktree-relink.js';
import type { McpRuntime } from './mcp-runtime.js';
import {
  assertBoolean,
  assertOptionalBoolean,
  assertOptionalString,
  assertString,
  assertStringArray,
  validatePath,
} from './validate.js';
import { listSessionsForCwd } from '../sessions/scan.js';
import { validateBranchName } from '../mcp/validation.js';
import { errMessage, warn as logWarn } from '../log.js';
import type { Notify } from './notify.js';
import {
  absolutePathArg,
  branchNameArg,
  fullCommitArg,
  type IpcArgs,
  optionalBaseBranch,
  optionalShownWork,
  optionalWorktreePath,
  projectRootArg,
  validateRelativePath,
  worktreePathArg,
} from './ipc-args.js';

/** Other open tasks one merge-impact check compares; each costs two in-memory merges. */
const MAX_MERGE_IMPACT_CANDIDATES = 30;

/** The branch to read for a task whose worktree cannot be read, which has to be the task's own. */
async function taskBranchArgs(args: IpcArgs): Promise<{ projectRoot: string; branchName: string }> {
  const projectRoot = projectRootArg(args);
  const branchName = branchNameArg(args);
  const worktreePath = optionalWorktreePath(args);
  if (worktreePath) await requireReadable(projectRoot, worktreePath);
  return { projectRoot, branchName };
}

/** Reject commit hashes that are not valid hex strings. */
function validateCommitHash(hash: unknown, label: string): void {
  if (typeof hash !== 'string') throw new Error(`${label} must be a string`);
  if (!/^[0-9a-f]{4,40}$/i.test(hash)) throw new Error(`${label} must be a valid hex commit hash`);
}

function taskWorktreesArg(args: IpcArgs): TaskWorktree[] {
  if (!Array.isArray(args.worktrees)) throw new Error('worktrees must be an array');
  return args.worktrees.map((entry: unknown) => {
    const { path: folder, docker } = (entry ?? {}) as Record<string, unknown>;
    assertString(folder, 'worktrees.path');
    validatePath(folder, 'worktrees.path');
    assertBoolean(docker, 'worktrees.docker');
    return { path: folder, docker };
  });
}

/** Diffs, branches, merges and pushes in a task’s worktree or the project checkout. */
export function registerGitHandlers(notify: Notify, delegation: McpRuntime['delegation']): void {
  ipcMain.handle(IPC.GetChangedFiles, (_e, args) => {
    const worktreePath = worktreePathArg(args);
    return getChangedFilesWithNested(worktreePath, optionalBaseBranch(args));
  });
  ipcMain.handle(IPC.GetChangedFilesFromBranch, async (_e, args) => {
    const { projectRoot, branchName } = await taskBranchArgs(args);
    return getChangedFilesFromBranch(projectRoot, branchName, optionalBaseBranch(args));
  });
  ipcMain.handle(IPC.GetAllFileDiffs, (_e, args) => {
    const worktreePath = worktreePathArg(args);
    return getAllFileDiffsWithNested(worktreePath, optionalBaseBranch(args));
  });
  ipcMain.handle(IPC.GetUncommittedChangedFiles, (_e, args) => {
    return getUncommittedChangedFilesWithNested(worktreePathArg(args), args.forCommit === true);
  });
  ipcMain.handle(IPC.GetAllFileDiffsFromBranch, async (_e, args) => {
    const { projectRoot, branchName } = await taskBranchArgs(args);
    return getAllFileDiffsFromBranch(projectRoot, branchName, optionalBaseBranch(args));
  });
  ipcMain.handle(IPC.ReadDiffSource, (_e, args) => {
    const worktreePath = worktreePathArg(args);
    assertString(args.filePath, 'filePath');
    return readDiffSource(worktreePath, args.filePath);
  });
  ipcMain.handle(IPC.GetFileDiff, (_e, args) => {
    const worktreePath = worktreePathArg(args);
    validateRelativePath(args.filePath, 'filePath');
    return getFileDiffWithNested(worktreePath, args.filePath, optionalBaseBranch(args));
  });
  ipcMain.handle(IPC.GetFileDiffFromBranch, async (_e, args) => {
    const { projectRoot, branchName } = await taskBranchArgs(args);
    validateRelativePath(args.filePath, 'filePath');
    return getFileDiffFromBranch(projectRoot, branchName, args.filePath, optionalBaseBranch(args));
  });
  ipcMain.handle(IPC.GetGitignoredDirs, (_e, args) => {
    return getSymlinkCandidates(projectRootArg(args));
  });
  ipcMain.handle(IPC.ListImportableWorktrees, (_e, args) => {
    return listImportableWorktrees(projectRootArg(args));
  });
  ipcMain.handle(IPC.GetBranchWorktreePath, (_e, args) => {
    return getBranchWorktreePath(projectRootArg(args), branchNameArg(args));
  });
  ipcMain.handle(IPC.RelocateWorktrees, (_e, args) => {
    const projectRoot = projectRootArg(args);
    const worktrees = taskWorktreesArg(args);
    assertBoolean(args.dockerCheckout, 'dockerCheckout');
    // Before anything runs Git there: a Docker agent could write the checkout.
    if (args.dockerCheckout) markSandboxedCheckout(projectRoot);
    return relocateWorktrees(projectRoot, worktrees);
  });
  ipcMain.handle(IPC.GetWorktreeStatus, (_e, args) => {
    const worktreePath = worktreePathArg(args);
    return getWorktreeStatus(
      worktreePath,
      optionalBaseBranch(args),
      args.forTaskClose === true,
      args.taskBranch ? validateBranchName(args.taskBranch, 'taskBranch') : undefined,
    );
  });
  ipcMain.handle(IPC.CommitAll, (_e, args) => {
    const worktreePath = worktreePathArg(args);
    assertString(args.message, 'message');
    if (args.shownPaths !== undefined) assertStringArray(args.shownPaths, 'shownPaths');
    return commitAll(worktreePath, args.message, args.shownPaths);
  });
  ipcMain.handle(IPC.DiscardUncommitted, (_e, args) => {
    return discardUncommitted(worktreePathArg(args));
  });
  ipcMain.handle(IPC.CheckMergeStatus, (_e, args) => {
    const worktreePath = worktreePathArg(args);
    const projectRoot = args.projectRoot ? projectRootArg(args) : undefined;
    return checkMergeStatus(worktreePath, optionalBaseBranch(args), projectRoot);
  });
  ipcMain.handle(IPC.GetMergeImpact, (_e, args) => {
    const projectRoot = projectRootArg(args);
    const branch = branchNameArg(args);
    const base = validateBranchName(args.baseBranch, 'baseBranch');
    assertOptionalBoolean(args.viaPullRequest, 'viaPullRequest');
    if (!Array.isArray(args.candidates)) throw new Error('candidates must be an array');
    if (args.candidates.length > MAX_MERGE_IMPACT_CANDIDATES) {
      throw new Error(`candidates has more than ${MAX_MERGE_IMPACT_CANDIDATES} entries`);
    }
    const candidates = (args.candidates as unknown[]).map((raw, i) => {
      if (!raw || typeof raw !== 'object') throw new Error(`candidates[${i}] must be an object`);
      const candidate = raw as IpcArgs;
      assertString(candidate.taskId, `candidates[${i}].taskId`);
      const worktreePath = optionalWorktreePath(candidate);
      // One unusual branch name, which git may accept, leaves only that task unchecked.
      try {
        const branch = validateBranchName(candidate.branch, `candidates[${i}].branch`);
        return { taskId: candidate.taskId, branch, worktreePath };
      } catch {
        return {
          taskId: candidate.taskId,
          branch: '',
          unusable: 'its branch name could not be used',
        };
      }
    });
    return getMergeImpact({
      projectRoot,
      branch,
      base,
      viaPullRequest: args.viaPullRequest === true,
      candidates,
    });
  });
  ipcMain.handle(IPC.MergeTask, async (_e, args) => {
    const projectRoot = projectRootArg(args);
    const branchName = branchNameArg(args);
    assertBoolean(args.squash, 'squash');
    assertOptionalString(args.message, 'message');
    assertOptionalBoolean(args.cleanup, 'cleanup');
    assertOptionalBoolean(args.allowDirtyTarget, 'allowDirtyTarget');
    // Removing the worktree is a request of its own (DeleteTask), sent once the merge
    // has landed; asked for here, it is refused up front where it could not follow.
    const cleanup = args.cleanup ?? false;
    await delegation.assertDirectMergeAllowed(projectRoot, branchName, cleanup);
    const approved =
      args.expectedHead === undefined ? undefined : { head: fullCommitArg(args, 'expectedHead') };
    return mergeTask(
      projectRoot,
      branchName,
      args.squash,
      args.message ?? null,
      cleanup,
      optionalBaseBranch(args),
      optionalWorktreePath(args),
      undefined,
      args.allowDirtyTarget ?? false,
      { shown: optionalShownWork(args) },
      {
        approved,
        // The merge already happened; failing to tell the parent must not report it as failed.
        onLanded: (landed) =>
          delegation
            .recordDirectMerge(projectRoot, branchName, landed)
            .catch((err: unknown) => logWarn('mcp', `Could not record merge: ${errMessage(err)}`)),
      },
    );
  });
  // Also stops an update of the task's branch from its base. False when neither has begun.
  ipcMain.handle(IPC.CancelMerge, (_e, args) => {
    return cancelGitOperations(worktreePathArg(args));
  });
  ipcMain.handle(IPC.GetBranchLog, (_e, args) => {
    const worktreePath = worktreePathArg(args);
    return getBranchLog(worktreePath, optionalBaseBranch(args));
  });
  ipcMain.handle(IPC.GetBranchCommits, (_e, args) => {
    const worktreePath = worktreePathArg(args);
    if (args.withBody === true)
      return getBranchCommitMessages(worktreePath, optionalBaseBranch(args));
    const recentFallback =
      typeof args.recentFallback === 'number' && args.recentFallback > 0
        ? args.recentFallback
        : undefined;
    return getBranchCommits(worktreePath, optionalBaseBranch(args), recentFallback);
  });
  ipcMain.handle(IPC.GetCommitChangedFiles, (_e, args) => {
    const worktreePath = worktreePathArg(args);
    validateCommitHash(args.commitHash, 'commitHash');
    return getCommitChangedFiles(worktreePath, args.commitHash);
  });
  ipcMain.handle(IPC.GetCommitDiffs, (_e, args) => {
    const worktreePath = worktreePathArg(args);
    validateCommitHash(args.commitHash, 'commitHash');
    return getCommitDiffs(worktreePath, args.commitHash);
  });
  ipcMain.handle(IPC.GetUncommittedFileDiffs, (_e, args) => {
    return getUncommittedFileDiffsWithNested(worktreePathArg(args));
  });
  ipcMain.handle(IPC.GetNestedRepos, (_e, args) => {
    return findNestedRepos(worktreePathArg(args));
  });
  ipcMain.handle(IPC.GetNestedWork, (_e, args) => {
    return findNestedWork(worktreePathArg(args));
  });
  ipcMain.handle(IPC.GetExtraFolderChanges, (_e, args) => {
    return getExtraFolderChanges(absolutePathArg(args, 'folder'));
  });
  ipcMain.handle(IPC.GetCoverageSummary, async (_e, args) => {
    validatePath(args.repoRoot, 'repoRoot');
    assertOptionalString(args.reportPath, 'reportPath');
    const reportPath = args.reportPath?.trim() || undefined;
    if (reportPath) validateRelativePath(reportPath, 'reportPath');
    assertOptionalString(args.knownRevision, 'knownRevision');
    const summary = await readCoverageSummary(args.repoRoot, reportPath);
    return summary?.revision && summary.revision === args.knownRevision ? 'unchanged' : summary;
  });
  ipcMain.handle(IPC.ListSessions, (_e, args) => {
    validatePath(args.cwd, 'cwd');
    return listSessionsForCwd(args.cwd);
  });
  ipcMain.handle(IPC.PushTask, async (_e, args) => {
    const projectRoot = projectRootArg(args);
    const branchName = branchNameArg(args);
    assertString(args.onOutput?.__CHANNEL_ID__, 'channelId');
    await requirePushable(projectRoot, worktreePathArg(args));
    return pushTask(notify, projectRoot, branchName, args.onOutput.__CHANNEL_ID__);
  });
  ipcMain.handle(IPC.RebaseTask, (_e, args) => {
    const worktreePath = worktreePathArg(args);
    return rebaseTask(worktreePath, optionalBaseBranch(args));
  });
  ipcMain.handle(IPC.MergeBaseIntoTask, (_e, args) => {
    const worktreePath = worktreePathArg(args);
    return mergeBaseIntoTask(worktreePath, optionalBaseBranch(args));
  });
  ipcMain.handle(IPC.ResetBaseToUpstream, (_e, args) => {
    const projectRoot = projectRootArg(args);
    const baseBranch = validateBranchName(args.baseBranch, 'baseBranch');
    return resetBaseToUpstream(projectRoot, baseBranch, fullCommitArg(args, 'expectedHead'));
  });
  ipcMain.handle(IPC.GetMainBranch, (_e, args) => {
    return getMainBranch(projectRootArg(args));
  });
  ipcMain.handle(IPC.GetCurrentBranch, (_e, args) => {
    return getCurrentBranch(projectRootArg(args));
  });
  ipcMain.handle(IPC.CheckoutBranch, (_e, args) => {
    const projectRoot = projectRootArg(args);
    const branchName = branchNameArg(args);
    return checkoutBranch(projectRoot, branchName);
  });
  ipcMain.handle(IPC.CheckIsGitRepo, (_e, args) => {
    validatePath(args.path, 'path');
    return isGitRepo(args.path);
  });
  ipcMain.handle(IPC.GetBranches, (_e, args) => {
    return getBranches(projectRootArg(args));
  });
}
