/**
 * Closes the tasks Project chat started once GitHub merged their pull request, as merging
 * from the app does: each holds one of the places Project chat has (Settings > Agents), and
 * the next in its line waits for one. Nobody is asked, so a task stays open where anything
 * in it could be missed. Lives with the components for the close dialog's helpers.
 */

import { IPC } from '../../electron/ipc/channels';
import { isKanbanAgentTaskId } from '../../electron/shared/project-page-agents';
import type { NestedRepo } from '../ipc/types';
import { invoke } from '../lib/ipc';
import { errMessage, warn } from '../lib/log';
import { promptHistoryOf } from '../lib/prompt-history';
import { isTaskBackgrounded } from '../store/background-tasks';
import { store } from '../store/core';
import { showNotification } from '../store/notification';
import { getPrChecks } from '../store/pr-checks-state';
import { workspaceCovered } from '../store/project-thread-view';
import { closesTaskOnMerge } from '../store/projects';
import { hasOwnPrs } from '../store/task-prs';
import { pendingTaskSuggestions } from '../store/task-suggestions';
import { taskWrapUp } from '../store/task-wrap-up';
import { getTaskAttentionState, isTaskTerminalBusy } from '../store/taskStatus';
import type { Task } from '../store/types';
import { isMergedClean } from './close-after-pr-merge';
import { closeTaskNow } from './CloseTaskDialog';

const LOOK_EVERY_MS = 60_000;

/** Whether closing it is left to the app: Project chat started it, and nobody wants it kept. */
function closesByItself(task: Task): boolean {
  return (
    isKanbanAgentTaskId(task.createdByTaskId ?? null) &&
    closesTaskOnMerge(task.projectId) &&
    !task.keptAfterMerge &&
    // A task with subtasks closes separately, as in the Finish dialog.
    !task.coordinatedBy &&
    !task.delegationParent &&
    !task.coordinatorMode &&
    !task.closingStatus &&
    // Put aside or minimized, it is the user's to bring back.
    !task.collapsed &&
    !isTaskBackgrounded(task.id)
  );
}

/** Whether something runs in it, or the user has it on screen. */
function isInUse(task: Task): boolean {
  const attention = getTaskAttentionState(task.id);
  return (
    (store.activeTaskId === task.id && !workspaceCovered()) ||
    (attention !== 'idle' && attention !== 'ready') ||
    isTaskTerminalBusy(task.id)
  );
}

/** Whether it holds what only closing would lose: the user's words, or a base others build on. */
function holdsMore(task: Task): boolean {
  const words = [task.promptDraft, task.prefillPrompt, task.initialPrompt, task.notes];
  return (
    words.some((text) => text?.trim()) ||
    !!task.terminalInputPending ||
    task.agentIds.some((id) => store.agents[id]?.terminalInputPending) ||
    !!task.stagedNotification ||
    !!task.coordinatorMessagesHeld ||
    !!task.mindMap ||
    !!task.mindMapUnreadable ||
    pendingTaskSuggestions(task).length > 0 ||
    Object.values(store.tasks).some(
      (other) => other?.projectId === task.projectId && other.baseBranch === task.branchName,
    )
  );
}

/** Whether it went on after the merge: it was prompted again, or its agent asked something. */
function wentOn(task: Task): boolean {
  const mergedAt = Date.parse(getPrChecks(task.id)?.mergedAt ?? '');
  const promptedAt = promptHistoryOf(task).at(-1)?.sentAt ?? 0;
  const askedAt = task.finishedTurn?.asks ? task.finishedTurn.at : 0;
  // Without the time of the merge, nothing says it did not.
  return !(Math.max(promptedAt, askedAt) < mergedAt);
}

function canGo(task: Task | undefined): task is Task {
  return (
    !!task &&
    closesByItself(task) &&
    // A link alone may point to a pull request the task reviews or builds on.
    hasOwnPrs(task) &&
    taskWrapUp(task).done &&
    !isInUse(task) &&
    !holdsMore(task) &&
    !wentOn(task)
  );
}

/** Closes the task if its worktree, read now, holds nothing more; true once it is gone. */
async function closeMerged(task: Task): Promise<boolean> {
  const { id, worktreePath } = task;
  if (!(await isMergedClean(task, getPrChecks(id)?.headSha))) return false;
  // The worktree's status leaves out ignored repositories, which may hold work of their own.
  const repos = await invoke<NestedRepo[]>(IPC.GetNestedRepos, { worktreePath });
  // Someone may have turned to the task while git answered.
  if (repos.length > 0 || !canGo(store.tasks[id])) return false;
  await closeTaskNow(id, 'merged');
  // A close that failed keeps the task and says why there.
  return store.tasks[id]?.closingStatus !== 'error';
}

/** Runs until the returned function is called. */
export function startMergedTaskCloser(): () => void {
  // What could go at the last look: one look may fall into a pause between two steps.
  let found: ReadonlySet<string> = new Set();
  let looking = false;
  const look = async () => {
    if (looking) return;
    looking = true;
    const now = Object.values(store.tasks).filter(canGo);
    const due = now.filter((task) => found.has(task.id));
    found = new Set(now.map((task) => task.id));
    const closed: string[] = [];
    for (const task of due) {
      const { id, name } = task;
      try {
        if (await closeMerged(task)) closed.push(name);
      } catch (err) {
        warn('finish', 'Could not close a merged task', { taskId: id, err: errMessage(err) });
      }
    }
    if (closed.length)
      showNotification(
        closed.length === 1
          ? `Closed “${closed[0]}”: it is merged`
          : `Closed ${closed.length} merged tasks`,
      );
    looking = false;
  };
  const timer = setInterval(() => void look(), LOOK_EVERY_MS);
  return () => clearInterval(timer);
}
