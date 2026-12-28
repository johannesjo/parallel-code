// Takes a project's tasks along when the user links the project to another folder.

import { IPC } from '../../electron/ipc/channels';
import { projectHiddenAgentTaskIds } from '../documents/task-id';
import { invoke } from '../lib/ipc';
import { errMessage, warn as logWarn } from '../lib/log';
import { store } from './core';
import { runsInDocker } from './docker-task';
import { NOTIFICATION_ERROR_MS, showNotification } from './notification';
import type { Project, Task } from './types';

export interface RelinkedTasks {
  /** Each task whose folder changes, with its new folder. */
  moved: { task: Task; place: string }[];
  /** Tasks whose worktree is not in the project's new folder; they keep the old one. */
  lost: Task[];
}

/** Where the main process finds each task's worktree; null where it finds none. */
async function findWorktrees(
  projectRoot: string,
  tasks: Task[],
  dockerCheckout: boolean,
): Promise<(string | null)[]> {
  if (tasks.length === 0 && !dockerCheckout) return [];
  try {
    return await invoke<(string | null)[]>(IPC.RelocateWorktrees, {
      projectRoot,
      worktrees: tasks.map((task) => ({ path: task.worktreePath, docker: runsInDocker(task) })),
      dockerCheckout,
    });
  } catch (err) {
    logWarn('projects', 'could not look up the worktrees of a re-linked project', {
      err: errMessage(err),
    });
    return tasks.map(() => null);
  }
}

/** Finds the folders the tasks shown for a project have once it is linked to `newPath`. */
export async function findRelinkedTasks(project: Project, newPath: string): Promise<RelinkedTasks> {
  const hidden = new Set(projectHiddenAgentTaskIds(project));
  const tasks = Object.values(store.tasks).filter(
    (task) => task.projectId === project.id && !hidden.has(task.id),
  );
  const inWorktree = tasks.filter((task) => task.gitIsolation === 'worktree');
  const inCheckout = tasks.filter(
    (task) => task.gitIsolation !== 'worktree' && task.worktreePath !== newPath,
  );
  const places = await findWorktrees(newPath, inWorktree, inCheckout.some(runsInDocker));

  const result: RelinkedTasks = {
    moved: inCheckout.map((task) => ({ task, place: newPath })),
    lost: [],
  };
  const taken = new Set(Object.values(store.tasks).map((task) => task.worktreePath));
  inWorktree.forEach((task, i) => {
    const place = places[i];
    if (place === task.worktreePath) return;
    // Two tasks in one worktree would delete each other's work on closing.
    if (!place || taken.has(place)) {
      result.lost.push(task);
      return;
    }
    taken.add(place);
    result.moved.push({ task, place });
  });
  return result;
}

/** Tells the user what a re-link did to the project's open tasks, if anything. */
export function reportRelinkedTasks({ moved, lost }: RelinkedTasks): void {
  const parts: string[] = [];
  // shortcut: running agents and the main process keep the folder they started with —
  // move them live if restarting the app turns out to be too much to ask.
  if (moved.length > 0) {
    // Claude keeps its conversations by folder; those from the old one stay on disk.
    parts.push(
      'Restart Parallel Code so that open tasks work in the new folder. ' +
        'Claude starts new conversations there.',
    );
  }
  if (lost.length > 0) {
    const names = lost.map((task) => `“${task.name}”`).join(', ');
    parts.push(`Not found in the new folder, so still linked to the old one: ${names}.`);
  }
  if (parts.length === 0) return;
  showNotification(parts.join(' '), {
    durationMs: NOTIFICATION_ERROR_MS,
    ...(lost.length > 0 && { tone: 'error' as const }),
  });
}
