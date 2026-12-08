import { store } from './core';
import type { Task } from './types';

/**
 * Whether a task's agent runs in a Docker container: by its own setting or,
 * for a sub-task, by its coordinator's, since a sub-task's record carries no
 * `dockerMode`. Its worktree then holds files that agent wrote, so nothing
 * runs them on the host unasked.
 */
export function runsInDocker(task: Task): boolean {
  return Boolean(
    task.dockerMode || (task.coordinatedBy && store.tasks[task.coordinatedBy]?.dockerMode),
  );
}

/** The image a task's agent runs in: its own, or for a sub-task its coordinator's. */
export function dockerImageOf(task: Task): string | undefined {
  if (task.dockerMode) return task.dockerImage;
  return task.coordinatedBy ? store.tasks[task.coordinatedBy]?.dockerImage : undefined;
}

/**
 * Whether a task's container also mounts the folder its worktree is in, where
 * a Docker coordinator's sub-task worktrees sit beside its own.
 */
export function dockerMountsWorktreeParent(task: Task): boolean {
  return Boolean(
    (task.coordinatorMode && task.dockerMode) ||
    (task.coordinatedBy && store.tasks[task.coordinatedBy]?.dockerMode),
  );
}
