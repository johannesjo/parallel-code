// The one step that lands a task, offered on a row that names it: the Finish card's own
// action once its agent asked to finish, else opening Finish. Shared by the finished tasks
// above Project chat's prompt box and the project page's Threads.

import { untrack, type Accessor } from 'solid-js';
import { openThread } from '../store/agent-threads';
import { store } from '../store/core';
import { setPendingAction } from '../store/focus';
import { hasOwnPrs } from '../store/task-prs';
import type { Task } from '../store/types';
import { createFinishAction } from './finish-request-action';

/** Whether Finish has something to do for the task: changes, or a pull request of its own. */
function canFinish(task: Task): boolean {
  const git = store.taskGitStatus[task.id];
  return (
    task.gitIsolation === 'worktree' &&
    (hasOwnPrs(task) || !!git?.has_committed_changes || !!git?.has_uncommitted_changes)
  );
}

export function createFinishStep(task: Accessor<Task>) {
  // A row belongs to one task, which its merge may remove from the store.
  const id = untrack(() => task().id);
  const openFinish = () => {
    // The dialog opens in the task's panel.
    openThread(id);
    setPendingAction({ type: 'finish', taskId: id });
  };
  const action = createFinishAction(task, openFinish);
  /** What its button says, or nothing when there is nothing to finish. */
  const label = () => (action.request() ? action.label() : canFinish(task()) ? 'Open Finish' : '');
  const busy = () => action.request() !== undefined && !action.enabled();
  const run = async () => {
    if (!action.request()) return openFinish();
    await action.run();
    // A merged pull request whose task could not close asks about it in the task's panel.
    if (store.pendingAction?.taskId === id) openThread(id);
  };
  return { action, label, busy, run };
}
