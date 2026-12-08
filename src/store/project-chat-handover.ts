// Handing a task to Project chat: the user gives Project chat a task it did not
// start, and it follows up on it as on its own: it gets reports, may message
// it, and lists it with list_created_tasks, until the user takes it back. The
// main process records the hand-over too, since it decides what Project chat
// may reach; see `coordinatorFollows`.

import { coordinatorFollows, kanbanAgentTaskId } from '../../electron/shared/project-page-agents';
import { isHiddenAgentTaskId } from '../documents/task-id';
import type { TaskReportEvent } from '../lib/project-chat-outbox';
import { setStore, store } from './core';
import { delegationRequest } from './delegation';
import { saveState } from './persistence';
import { reportToProjectChat, taskReport } from './project-chat-reports';
import { isPlannableProject } from './projects';
import type { Task } from './types';

/** Why the task cannot be handed to Project chat, or null. */
export function handOverBlocker(task: Task): string | null {
  if (isHiddenAgentTaskId(task.id)) return 'A page agent cannot be handed over.';
  if (task.coordinatedBy) return 'A sub-task belongs to its parent task.';
  if (!isPlannableProject(task.projectId)) return 'This project has no Project chat.';
  if (task.closingStatus) return 'The task is closing.';
  if (coordinatorFollows(kanbanAgentTaskId(task.projectId), task))
    return 'Project chat already follows this task.';
  return null;
}

/** The user handed the task to Project chat, so they can take it back. */
export function handedToProjectChat(task: Task): boolean {
  return task.handedToTaskId === kanbanAgentTaskId(task.projectId);
}

// Apart from the task's own reports, so a turn ending right after does not replace it.
function report(task: Task, event: TaskReportEvent): void {
  reportToProjectChat(task.projectId, { ...taskReport(task, event), key: `handover:${task.id}` });
}

/** Hands the task to its project's Project chat; rejects with the reason it cannot. */
export async function handTaskToProjectChat(taskId: string): Promise<void> {
  const task = store.tasks[taskId];
  if (!task) return;
  const blocked = handOverBlocker(task);
  if (blocked) throw new Error(blocked);
  const to = kanbanAgentTaskId(task.projectId);
  await delegationRequest({ action: 'handOver', taskId, to });
  // Closed while the main process answered.
  if (!store.tasks[taskId]) return;
  setStore('tasks', taskId, 'handedToTaskId', to);
  report(store.tasks[taskId], 'handed-over');
  void saveState();
}

/** Takes a handed task back: Project chat stops following it, and what it queued for it is dropped. */
export async function takeTaskBack(taskId: string): Promise<void> {
  const task = store.tasks[taskId];
  if (!task || !handedToProjectChat(task)) return;
  await delegationRequest({ action: 'handOver', taskId, to: null });
  if (!store.tasks[taskId]) return;
  setStore('tasks', taskId, 'handedToTaskId', undefined);
  report(store.tasks[taskId], 'taken-back');
  void saveState();
}
