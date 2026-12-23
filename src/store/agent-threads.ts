// An agent's threads: the tasks it started, or was handed, which its
// conversation can link to so the user can jump from the mention to the task.

import { coordinatorFollows, kanbanAgentTaskId } from '../../electron/shared/project-page-agents';
import {
  boardChatOpen,
  boardChatProjectId,
  pickBoardChatProject,
  runningBoardShown,
} from './board-chat';
import { openBesideBoard } from './board-side-panel';
import { store } from './core';
import { activateTaskFromPointer } from './navigation';
import { openProjectThread } from './project-thread';
import { isCoordinatedChild } from './sidebar-order';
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

/** The project page's Open tasks, in board order: the project's own, whether or not Project chat
 *  follows them, and what the chat follows elsewhere. Sub-tasks stay with their coordinator. */
export function openProjectTasks(projectId: string): Task[] {
  const chat = kanbanAgentTaskId(projectId);
  return store.taskOrder.flatMap((id) => {
    const task = store.tasks[id];
    if (!task || task.collapsed) return [];
    const own = task.projectId === projectId && !isCoordinatedChild(id);
    return own || isThreadOf(chat, task) ? [task] : [];
  });
}

/** Opens a thread's task without leaving the view: to the right of the project
 *  page's or Plan's Project chat, or in the Board's side panel. Where neither
 *  can show it, it opens where it lives, leaving the page that showed the mention. */
export function openThread(taskId: string): void {
  if (store.tasks[taskId]?.collapsed) return;
  if (openProjectThread(taskId)) return;
  const chat = boardChatOpen() ? boardChatProjectId() : null;
  const open = () => activateTaskFromPointer(taskId);
  if (runningBoardShown()) openBesideBoard(open);
  else open();
  // Showing a task of another project clears the filter, which picks the chat.
  if (chat) pickBoardChatProject(chat);
}
