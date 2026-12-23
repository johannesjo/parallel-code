import { IPC } from '../../electron/ipc/channels';
import type { CommitInfo, WorktreeStatus } from '../ipc/types';
import { summarizeUncommitted, uncommittedLabel } from '../lib/claude-cloud';
import { invoke } from '../lib/ipc';
import { warn as logWarn } from '../lib/log';
import { readUncommittedFiles } from '../lib/uncommitted-files';
import { getPrChecks } from './pr-checks-state';
import { getProject } from './projects';
import type { Task } from './types';

const UNCHECKED = 'Could not check the worktree for work that would be lost.';

/** A failed read must not stop a close: the warnings then say less, or that they cannot tell. */
const readOr = <T>(read: Promise<T>, fallback: T): Promise<T> =>
  read.catch((err: unknown) => {
    logWarn('tasks', 'Reading what closing would lose failed', { err: String(err) });
    return fallback;
  });

/**
 * The work that goes with a task's worktree and branch when it closes, a sentence each,
 * for the Close task dialog and the phone.
 */
export async function readCloseLosses(task: Task): Promise<string[]> {
  // An imported worktree stays.
  if (task.gitIsolation !== 'worktree' || task.externalWorktree) return [];
  const { worktreePath, baseBranch } = task;
  const [status, files, commits] = await Promise.all([
    // Also finds untracked files a repo hides from `git status` and merges outside the diff base.
    readOr(
      invoke<WorktreeStatus>(IPC.GetWorktreeStatus, {
        worktreePath,
        baseBranch,
        forTaskClose: true,
      }),
      undefined,
    ),
    // A repository cloned into the worktree goes with it; a linked one lives elsewhere.
    readOr(
      readUncommittedFiles(worktreePath, (repo) => !!repo.linked),
      [],
    ),
    readOr(
      invoke<CommitInfo[]>(IPC.GetBranchCommits, { worktreePath, baseBranch }).then(
        (list) => list.length,
      ),
      0,
    ),
  ]);
  if (!status) return [UNCHECKED];
  const losses: string[] = [];
  if (files.length > 0) {
    const summary = summarizeUncommitted(files);
    const comma = summary.untracked > 0 ? ',' : '';
    losses.push(`${uncommittedLabel(summary)}${comma} will be permanently lost.`);
  } else if (status.has_uncommitted_changes) {
    losses.push('There are uncommitted changes that will be permanently lost.');
  }
  // Commits made while no branch is checked out go with the worktree either way.
  const kept =
    getProject(task.projectId)?.deleteBranchOnClose === false && status.current_branch !== null;
  const pr = getPrChecks(task.id);
  // What GitHub merged is safe, though a squash leaves its commits outside the base's history.
  const merged =
    !!pr?.merged &&
    !!pr.headSha &&
    pr.headSha === status.head_sha &&
    status.current_branch === task.branchName;
  if (kept || merged) return losses;
  if (status.has_commits_ahead ?? status.has_committed_changes) {
    const base = status.base_branch ?? 'its base branch';
    losses.push(
      commits > 0
        ? `This branch has ${commits} commit${commits === 1 ? ' that is' : 's that are'} not in ${base}.`
        : // Only merges, or commits whose changes the base already has.
          `This branch has commits outside the history of ${base}.`,
    );
  }
  // There is no base for a worktree git cannot read either, so finding nothing proves nothing.
  if (losses.length === 0 && status.base_branch === null) return [UNCHECKED];
  return losses;
}
