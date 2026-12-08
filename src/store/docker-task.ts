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
