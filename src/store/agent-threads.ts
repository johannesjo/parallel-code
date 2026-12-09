// An agent's threads: the tasks it started, or was handed, which its
// conversation can link to so the user can jump from the mention to the task.

import { coordinatorFollows } from '../../electron/shared/project-page-agents';
import { store } from './core';
import { activateTaskFromPointer } from './navigation';
import { openProjectThread } from './project-thread';
import type { Task } from './types';

/** Whether `task` is one of `ownerTaskId`'s threads: a subtask it coordinates or,
 *  for Project chat, a task it created or the user handed to it. */
export function isThreadOf(
  ownerTaskId: string,
  task: Pick<Task, 'coordinatedBy' | 'createdByTaskId' | 'handedToTaskId'>,
): boolean {
  return task.coordinatedBy === ownerTaskId || coordinatorFollows(ownerTaskId, task);
}

/** The owner's open threads in board order. Archived tasks are left out: opening
 *  one would restart its agent, which a click on a mention should not do. */
export function agentThreads(ownerTaskId: string): Task[] {
  return store.taskOrder.flatMap((id) => {
    const task = store.tasks[id];
    return task && !task.collapsed && isThreadOf(ownerTaskId, task) ? [task] : [];
  });
}

/** Opens a thread's task to the right of Project chat when that is on screen;
 *  otherwise where it lives, leaving whichever page showed the mention. */
export function openThread(taskId: string): void {
  if (store.tasks[taskId]?.collapsed) return;
  if (!openProjectThread(taskId)) activateTaskFromPointer(taskId);
}
