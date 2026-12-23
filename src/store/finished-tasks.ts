// The finished tasks listed above Project chat's prompt box. Project chat is told there is
// nothing to do when a task it follows finishes without a question, so this list tells the
// user instead, with no model turn in between. The report watcher keeps what each turn came
// to on its task (`project-chat-reports.ts`); whether the task is listed follows from there.

import { kanbanAgentTaskId } from '../../electron/shared/project-page-agents';
import { boardTaskState, subtaskWaitLabel } from '../components/task-board-lanes';
import { agentThreads } from './agent-threads';
import { isTaskBackgrounded } from './background-tasks';
import { store } from './core';
import { finishRuntime } from './finish-request-state';
import { isLandedTaskState } from './landing';
import { landingLine } from './pr-landing';
import { hasOwnPrs } from './task-prs';
import { taskWrapUp } from './task-wrap-up';
import type { Task } from './types';

const finishedAt = (task: Task) => task.finishedTurn?.at ?? 0;

/** Whether the task's last turn left something for the user, who has not merged or hidden it. */
export function hasFinished(task: Task): boolean {
  const turn = task.finishedTurn;
  if (!turn || turn.hidden || isTaskBackgrounded(task.id)) return false;
  // A merge with a teardown script marks the task closing first, and undoes that if it fails.
  if (task.closingStatus && !finishRuntime(task.id).merging) return false;
  // Prompted since, also when the app closed before that turn ended.
  if ((task.promptHistory?.at(-1)?.sentAt ?? 0) > turn.at) return false;
  const state = boardTaskState(task);
  if (state === 'active' || state === 'needs_input' || state === 'error') return false;
  if (isLandedTaskState(task.landingState) || taskWrapUp(task).merged) return false;
  if (task.finishRequest) return true;
  // Its subtasks or its pull request move on without the user, who hears once they are needed.
  if (subtaskWaitLabel(task) || landingLine(task)) return false;
  // Project chat puts a question to the user; with committed work, there is something to merge
  // too. By the last status read, not the Board's Ready, which drops out while it is re-read.
  return !turn.asks || hasOwnPrs(task) || !!store.taskGitStatus[task.id]?.has_committed_changes;
}

/** The finished tasks of the project's Project chat, the newest first. */
export function finishedTasks(projectId: string): Task[] {
  return agentThreads(kanbanAgentTaskId(projectId))
    .filter(hasFinished)
    .sort((a, b) => finishedAt(b) - finishedAt(a));
}
