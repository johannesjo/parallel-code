// What a leaving task has the main process delete, and what comes back when that goes wrong.

import { IPC } from '../../electron/ipc/channels';
import type { CloseParentResult, WorktreeRemoval } from '../../electron/shared/delegation-types';
import type { DeleteTaskResult, ShownWork } from '../ipc/types';
import { invoke } from '../lib/ipc';
import { errMessage, warn as logWarn } from '../lib/log';
import { delegationRequest } from './delegation';
import { getProjectPath } from './projects';
import type { Task } from './types';
import { teardownScriptFor } from './worktree-setup';

/** Whether closing the task may delete its worktree: a direct task has none, an imported one stays. */
export function hasOwnWorktree(task: Task): boolean {
  return task.gitIsolation === 'worktree' && !task.externalWorktree;
}

/** What closing a task without its worktree does, for the buttons that offer it. */
export const KEEP_WORKTREE_TITLE =
  'Takes the task out of Parallel Code. Its folder and branch stay on disk.';

const removalOf = (task: Task, deleteBranch: boolean): WorktreeRemoval => ({
  projectRoot: getProjectPath(task.projectId) ?? '',
  // The folder keeps its original branch-derived name even if the task
  // later adopted the branch the agent switched to — pass the real path.
  worktreePath: task.worktreePath,
  deleteBranch,
});

/**
 * Has the main process stop the task's agents and delete its worktree. With the
 * `mergedHead` of a merge it only does so when that merge has all the task's
 * work; `kept` then says why the task stays, also when the request failed.
 */
export async function deleteTaskWorktree(
  task: Task,
  opts: { deleteBranch: boolean; mergedHead?: string; shown?: ShownWork },
): Promise<DeleteTaskResult> {
  try {
    const result = await invoke<DeleteTaskResult | undefined>(IPC.DeleteTask, {
      taskId: task.id,
      agentIds: [...task.agentIds, ...task.shellAgentIds],
      branchName: task.branchName,
      ...opts,
      ...removalOf(task, opts.deleteBranch),
      ...teardownScriptFor(task.projectId),
    });
    return result ?? {};
  } catch (err) {
    if (!opts.mergedHead) throw err;
    logWarn('tasks', 'Failed to remove a merged task', { taskId: task.id, err: String(err) });
    return { kept: [`It could not be removed (${errMessage(err)}).`] };
  }
}

/** Closes a task with sub-tasks. Null if the main process does not know it, see `closeParent` there. */
export function closeParentTask(
  task: Task,
  opts: { deletesWorktree: boolean; deleteBranch: boolean },
): Promise<CloseParentResult | null> {
  return delegationRequest<CloseParentResult | null>({
    action: 'closeParent',
    taskId: task.id,
    removal: opts.deletesWorktree ? removalOf(task, opts.deleteBranch) : null,
  });
}

/** What went wrong with a task's removal, a sentence each. */
export const removalWarnings = ({ teardownWarning, removalWarning }: DeleteTaskResult): string[] =>
  [teardownWarning, removalWarning].flatMap((warning) => warning ?? []);
