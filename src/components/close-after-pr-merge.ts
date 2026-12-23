import { IPC } from '../../electron/ipc/channels';
import type { WorktreeStatus } from '../ipc/types';
import { invoke } from '../lib/ipc';
import { readNestedWork } from '../lib/uncommitted-files';
import type { Task } from '../store/types';
import { closeTaskNow } from './CloseTaskDialog';

type MergedTask = Pick<Task, 'id' | 'worktreePath' | 'branchName' | 'baseBranch'>;

/**
 * Whether the task's worktree is the clean checkout of exactly the merged commit and no
 * repository inside it holds work of its own.
 */
export async function isMergedClean(
  task: MergedTask,
  mergedHead: string | undefined,
): Promise<boolean> {
  // Fetched now, not earlier: a running agent may have written files since.
  const status = await invoke<WorktreeStatus>(IPC.GetWorktreeStatus, {
    worktreePath: task.worktreePath,
    baseBranch: task.baseBranch,
    forTaskClose: true,
  }).catch((err: unknown) => {
    console.error('Worktree status before closing failed:', err);
    return undefined;
  });
  return (
    !!mergedHead &&
    status?.current_branch === task.branchName &&
    status.head_sha === mergedHead &&
    status.has_uncommitted_changes === false &&
    (await readNestedWork(task.worktreePath)).length === 0
  );
}

/**
 * Closes a task whose pull request GitHub just merged, without asking, when nothing in its
 * worktree would be lost. Returns false otherwise, so the caller asks with the close dialog
 * instead.
 */
export async function closeIfMergedClean(
  task: MergedTask,
  mergedHead: string | undefined,
): Promise<boolean> {
  if (!(await isMergedClean(task, mergedHead))) return false;
  void closeTaskNow(task.id, 'merged');
  return true;
}
