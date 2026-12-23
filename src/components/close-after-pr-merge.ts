import { IPC } from '../../electron/ipc/channels';
import type { WorktreeStatus } from '../ipc/types';
import { invoke } from '../lib/ipc';
import { readNestedWork } from '../lib/uncommitted-files';
import { store } from '../store/core';
import type { Task } from '../store/types';
import { closeTaskNow } from './CloseTaskDialog';

/**
 * Closes a task whose pull request GitHub just merged, without asking, when its
 * worktree is the clean checkout of exactly the merged commit and no repository
 * inside it holds work of its own. Returns false otherwise, so the caller asks
 * with the close dialog instead.
 */
export async function closeIfMergedClean(
  task: Pick<Task, 'id' | 'worktreePath' | 'branchName' | 'baseBranch'>,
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
  if (
    !mergedHead ||
    status?.current_branch !== task.branchName ||
    status.head_sha !== mergedHead ||
    status.has_uncommitted_changes !== false ||
    (await readNestedWork(task.worktreePath)).length > 0
  )
    return false;
  // It started sub-tasks meanwhile, which a close detaches.
  const current = store.tasks[task.id];
  if (current?.delegationParent || current?.coordinatorMode) return false;
  // Checked once more when its agents have stopped: they may be writing right now.
  closeTaskNow(task.id, 'merged', mergedHead);
  return true;
}
