import type { DockerSource } from '../lib/docker';
import { store } from './core';
import type { Task } from './types';

/**
 * Whether a task's agent runs in a Docker container. Its worktree then holds
 * files that agent wrote, so nothing runs them on the host unasked. A Docker
 * coordinator's sub-task carries its coordinator's setting (see
 * `dockerSubTaskFields`); one saved before sub-tasks did goes by its
 * coordinator's while it has one.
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
 * a Docker coordinator's sub-task worktrees sit beside its own, and its git
 * dir, so that its agent can commit.
 */
export function dockerMountsWorktreeParent(task: Task): boolean {
  return Boolean(
    (task.dockerMode && (task.coordinatorMode || task.dockerSubTask)) ||
    (task.coordinatedBy && store.tasks[task.coordinatedBy]?.dockerMode),
  );
}

/**
 * What a sub-task records of its coordinator's container: nothing for a
 * coordinator on the host. With these it stays a Docker task, with the same
 * image and mounts, once detached from its coordinator or restored without it.
 */
export function dockerSubTaskFields(
  coordinator: Pick<Task, 'dockerMode' | 'dockerImage' | 'dockerSource'> | undefined,
): { dockerMode?: true; dockerSubTask?: true; dockerImage?: string; dockerSource?: DockerSource } {
  if (!coordinator?.dockerMode) return {};
  return {
    dockerMode: true,
    dockerSubTask: true,
    ...(coordinator.dockerImage !== undefined && { dockerImage: coordinator.dockerImage }),
    ...(coordinator.dockerSource !== undefined && { dockerSource: coordinator.dockerSource }),
  };
}
