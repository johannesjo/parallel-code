import { IPC } from '../../electron/ipc/channels';
import type { CommitInfo, WorktreeStatus } from '../ipc/types';
import { summarizeUncommitted, uncommittedLabel } from '../lib/claude-cloud';
import { invoke } from '../lib/ipc';
import { warn as logWarn } from '../lib/log';
import {
  describeUncommitted,
  readNestedWork,
  readUncommittedFiles,
} from '../lib/uncommitted-files';
import { getPrChecks } from './pr-checks-state';
import { getProject } from './projects';
import type { Task } from './types';

const UNCHECKED = 'Could not check the worktree for work that would be lost.';
const UNCHECKED_COMMITS = 'Could not check whether this branch has commits that would be lost.';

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
  const { worktreePath, baseBranch, branchName } = task;
  const [status, files, commits, nestedWork] = await Promise.all([
    // Also finds untracked files a repo hides from `git status` and merges outside the diff base.
    readOr(
      invoke<WorktreeStatus>(IPC.GetWorktreeStatus, {
        worktreePath,
        baseBranch,
        forTaskClose: true,
        taskBranch: branchName,
      }),
      undefined,
    ),
    readOr(readUncommittedFiles(worktreePath), []),
    readOr(
      invoke<CommitInfo[]>(IPC.GetBranchCommits, { worktreePath, baseBranch }).then(
        (list) => list.length,
      ),
      0,
    ),
    readNestedWork(worktreePath),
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

  const branchGoes = getProject(task.projectId)?.deleteBranchOnClose !== false;
  const onNoBranch = status.current_branch === null;
  const pr = getPrChecks(task.id);
  // What GitHub merged is safe, though a squash leaves its commits outside the base's history.
  const merged = !!pr?.merged && !!pr.headSha && pr.headSha === status.head_sha;
  // Commits made while no branch is checked out go with the worktree either way; those on
  // another branch than the task's stay with it.
  if (!merged && (onNoBranch || (status.current_branch === branchName && branchGoes))) {
    const who = onNoBranch ? 'The worktree is on no branch and' : 'This branch';
    const base = status.base_branch ?? 'its base branch';
    if (status.has_commits_ahead ?? status.has_committed_changes) {
      losses.push(
        commits > 0
          ? `${who} has ${commits} commit${commits === 1 ? ' that is' : 's that are'} not in ${base}.`
          : // Only merges, or commits whose changes the base already has.
            `${who} has commits outside the history of ${base}.`,
      );
    } else if (status.has_commits_ahead === undefined && status.head_sha) {
      losses.push(UNCHECKED_COMMITS);
    }
  }
  // The task's branch goes too while the worktree is elsewhere, as in a rebase that stopped.
  const own = branchGoes ? (status.task_branch_commits ?? 0) : 0;
  if (own > 0)
    losses.push(
      `The branch ${branchName} has ${own} commit${own === 1 ? ' that is' : 's that are'} on no other branch.`,
    );
  if (losses.length === 0 && isUnreadable(status)) return [UNCHECKED];
  return [...losses, ...nestedWork];
}

/**
 * Work in a task's worktree that a merge does not take along, a sentence each: it goes when the
 * worktree is deleted afterwards.
 */
export async function readMergeLeftovers(
  task: Pick<Task, 'worktreePath' | 'baseBranch' | 'branchName'>,
): Promise<string[]> {
  const { worktreePath, baseBranch } = task;
  const [status, files, nestedWork] = await Promise.all([
    readOr(
      invoke<WorktreeStatus>(IPC.GetWorktreeStatus, {
        worktreePath,
        baseBranch,
        forTaskClose: true,
      }),
      undefined,
    ),
    readOr(readUncommittedFiles(worktreePath), []),
    readNestedWork(worktreePath),
  ]);
  if (!status || isUnreadable(status)) return [UNCHECKED];
  // Commits made on another branch, or on none, are not in the merge either.
  if (status.current_branch !== task.branchName)
    return ["The worktree is not on this task's branch."];
  return [...describeUncommitted(status, files), ...nestedWork];
}

/** A worktree git cannot read has neither, so finding nothing in it proves nothing. */
const isUnreadable = (status: WorktreeStatus) => status.base_branch === null && !status.head_sha;
