import { createSignal } from 'solid-js';
import { hasOwnPrs } from './task-prs';
import { taskWrapUp } from './task-wrap-up';
import type { Task } from './types';

// Runtime-only: tasks merged from the app that stayed open. Without a pull request nothing
// else says so. After a restart such a task counts as done once it closes.
const [mergedHere, setMergedHere] = createSignal<ReadonlySet<string>>(new Set());

export function noteTaskMerged(taskId: string): void {
  setMergedHere((prev) => new Set(prev).add(taskId));
}

/**
 * Whether what waits for this task can start: it is merged, or closed for good. Unlike
 * `isWaitedTaskDone`, minimizing it is not enough, nor a close that can still fail.
 */
export function isTaskDone(task: Task): boolean {
  // While it closes, only the end of that counts: nothing can start from it until then.
  if (task.closingStatus) return task.closingStatus === 'removing';
  return (
    mergedHere().has(task.id) ||
    // A link alone may point to a pull request the task reviews or builds on.
    (hasOwnPrs(task) && taskWrapUp(task).merged)
  );
}
