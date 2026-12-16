// The renderer's answer to the project coordinator's `list_created_tasks`: what
// the Board shows about each task it follows. The main process names the tasks
// and adds session IDs; this side checks each one is followed before answering.

import type { CreatedTaskDetail } from '../../electron/shared/created-tasks';
import { coordinatorFollows } from '../../electron/shared/project-page-agents';
import { boardLaneOf, boardLaneTitle } from '../components/task-board-lanes';
import { taskPrUrl } from '../components/pr-actions';
import { store } from './core';
import { getTaskAttentionState } from './taskStatus';

function taskState(taskId: string): CreatedTaskDetail['state'] {
  const attention = getTaskAttentionState(taskId);
  if (attention === 'active') return 'working';
  if (attention === 'needs_input' || attention === 'error' || attention === 'review')
    return 'needs_user';
  return 'idle';
}

export function createdTaskDetails(
  coordinatorTaskId: string,
  taskIds: readonly string[],
): CreatedTaskDetail[] {
  const coordinator = Object.hasOwn(store.tasks, coordinatorTaskId)
    ? store.tasks[coordinatorTaskId]
    : undefined;
  if (!coordinator) throw new Error('The coordinator is not open in the app.');
  const result: CreatedTaskDetail[] = [];
  for (const taskId of taskIds) {
    const task = Object.hasOwn(store.tasks, taskId) ? store.tasks[taskId] : undefined;
    if (!task || task.projectId !== coordinator.projectId) continue;
    if (!coordinatorFollows(coordinatorTaskId, task)) continue;
    const prUrl = taskPrUrl(task);
    result.push({
      taskId,
      name: task.name,
      lane: boardLaneTitle(boardLaneOf(task)),
      state: taskState(taskId),
      ...(prUrl && { prUrl }),
      finishRequestPending: task.finishRequest !== undefined,
    });
  }
  return result;
}
