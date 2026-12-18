import { isHiddenAgentTaskId } from '../documents/task-id';
import { store } from './core';
import { isLandedTaskState } from './landing';
import { getCoordinatorChildren } from './sidebar-order';
import { taskWrapUp } from './task-wrap-up';
import type { Task } from './types';

/**
 * Whether a task another one waits on is done: closed (gone or closing), merged
 * into its coordinator's branch, or every PR of it merged. An agent finishing a turn is not done; it may need you next.
 * A minimized task counts too, unless a timed snooze brings it back: it no longer
 * progresses, so waiting would never end.
 */
export function isWaitedTaskDone(taskId: string): boolean {
  const task = store.tasks[taskId];
  if (!task || task.closingStatus === 'closing' || task.closingStatus === 'removing') return true;
  if (task.collapsed && task.snoozedUntil === undefined) return true;
  return isLandedTaskState(task.landingState) || taskWrapUp(task).merged;
}

/** What a task waits on; a subtask waits with its coordinator, which holds the snooze. */
function waitedBy(taskId: string): string | undefined {
  const task = store.tasks[taskId];
  const parent = task?.coordinatedBy ? store.tasks[task.coordinatedBy] : undefined;
  return task?.snoozedUntilTaskId ?? parent?.snoozedUntilTaskId;
}

/** The waited task's name for "until … is done" labels; it may already be gone. */
export function waitedTaskName(taskId: string): string {
  const name = store.tasks[taskId]?.name;
  return name ? `“${name}”` : 'another task';
}

/** Whether `fromId` already waits, directly or through others, on a task in `family`. */
function waitsOn(fromId: string, family: readonly string[]): boolean {
  const seen = new Set<string>();
  for (let id: string | undefined = fromId; id && !seen.has(id); ) {
    seen.add(id);
    id = waitedBy(id);
    if (id && family.includes(id)) return true;
  }
  return false;
}

/**
 * Open tasks `taskId` can be snoozed until, in board order. Its own coordinator
 * family is left out (a snooze sets the whole family aside), as are tasks already
 * done and tasks waiting on it, which would leave both waiting forever.
 */
export function snoozeUntilTaskTargets(taskId: string): Task[] {
  const root = store.tasks[taskId]?.coordinatedBy ?? taskId;
  const family = [root, ...getCoordinatorChildren(root).active];
  return store.taskOrder.flatMap((id) => {
    const task = store.tasks[id];
    if (!task || family.includes(id) || isHiddenAgentTaskId(id)) return [];
    if (task.closingStatus || isWaitedTaskDone(id) || waitsOn(id, family)) return [];
    return [task];
  });
}
