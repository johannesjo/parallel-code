/**
 * Closes the tasks Project chat started once GitHub merged their pull request, as merging
 * from the app does: each holds one of the places Project chat has (Settings > Orchestration),
 * and the next in its line waits for one. Nobody is asked, so a task stays open where anything
 * in it could be missed. Lives with the components for the close dialog's helpers.
 */

import { lastWrittenAt } from '../../electron/shared/chat-turn-time';
import { isKanbanAgentTaskId } from '../../electron/shared/project-page-agents';
import { errMessage, warn } from '../lib/log';
import { agentPromptedAt } from '../store/agentHookStatus';
import { isTaskBackgrounded } from '../store/background-tasks';
import { store } from '../store/core';
import { showNotification } from '../store/notification';
import { getPrChecks } from '../store/pr-checks-state';
import { workspaceCovered } from '../store/project-thread-view';
import { closesTaskOnMerge } from '../store/projects';
import { agentsShownOnPhones } from '../store/remote';
import { hasOwnPrs } from '../store/task-prs';
import { pendingTaskSuggestions } from '../store/task-suggestions';
import { taskWrapUp } from '../store/task-wrap-up';
import { getTaskAttentionState, isTaskTerminalBusy } from '../store/taskStatus';
import type { Task } from '../store/types';
import { isUserVerifyRunning } from '../store/verification';
import { holdsUnsentMessages } from './chat/composer-memory';
import { isMergedClean } from './close-after-pr-merge';
import { closeTaskNow } from './CloseTaskDialog';
import { hasUnsentReply } from './thread-reply-drafts';
import { hasUnsentReviewComments } from './unsent-review-comments';

const LOOK_EVERY_MS = 60_000;
/** After git found something in a worktree: often nothing changes there for days. */
const LOOK_AGAIN_MS = 15 * 60_000;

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

/** Whether the user has it on screen: open, or in a column no page covers. */
function isOnScreen(task: Task): boolean {
  return (
    !workspaceCovered() &&
    (store.activeTaskId === task.id || store.taskViewportVisibility[task.id] === 'visible')
  );
}

/** Whether something runs in it, or someone reads or asks its agent. */
function isInUse(task: Task): boolean {
  const attention = getTaskAttentionState(task.id);
  return (
    isOnScreen(task) ||
    (attention !== 'idle' && attention !== 'ready') ||
    isTaskTerminalBusy(task.id) ||
    task.reviewStatus?.state === 'running' ||
    isUserVerifyRunning(task.id) ||
    // A document sends its comments to this agent, whether it is open now or not.
    store.projects.some((project) => project.documentTaskId === task.id)
  );
}

/** Whether something written for its agent has not gone out, wherever it waits. */
function holdsUnsent(task: Task): boolean {
  return (
    [task.promptDraft, task.prefillPrompt, task.initialPrompt].some((text) => text?.trim()) ||
    !!task.terminalInputPending ||
    task.agentIds.some((id) => store.agents[id]?.terminalInputPending || hasUnsentReply(id)) ||
    !!task.stagedNotification ||
    !!task.coordinatorMessagesHeld ||
    holdsUnsentMessages(task) ||
    hasUnsentReviewComments(task.id)
  );
}

/** Whether something would go with it that History does not keep, or that others build on. */
function holdsMore(task: Task): boolean {
  return (
    !!task.notes?.trim() ||
    !!task.mindMap ||
    !!task.mindMapUnreadable ||
    // Its graph lies in the worktree, where git does not see it.
    !!task.reasoningWorkspaces ||
    !!task.canvasTabs?.some((tab) => tab.kind === 'reasoning') ||
    !!task.cloudSessionId ||
    pendingTaskSuggestions(task).length > 0 ||
    Object.values(store.tasks).some(
      (other) => other?.projectId === task.projectId && other.baseBranch === task.branchName,
    )
  );
}

/** When it was last given something to do: in the app, in its own terminal or on a phone. */
function lastPromptedAt(task: Task): number {
  return Math.max(
    Date.parse(task.lastInputAt ?? '') || 0,
    ...task.agentIds.map(agentPromptedAt),
    ...task.agentIds.map((id) => lastWrittenAt(store.agents[id]?.chatState?.items ?? [])),
  );
}

/** Whether it went on after the merge: it was prompted again, or its agent asked something. */
function wentOn(task: Task): boolean {
  const mergedAt = Date.parse(getPrChecks(task.id)?.mergedAt ?? '');
  const askedAt = task.finishedTurn?.asks ? task.finishedTurn.at : 0;
  // Without the time of the merge, nothing says it did not.
  return !(Math.max(lastPromptedAt(task), askedAt) < mergedAt);
}

function canGo(task: Task | undefined): task is Task {
  return (
    !!task &&
    closesByItself(task) &&
    // A link alone may point to a pull request the task reviews or builds on.
    hasOwnPrs(task) &&
    taskWrapUp(task).done &&
    !isInUse(task) &&
    !holdsUnsent(task) &&
    !holdsMore(task) &&
    !wentOn(task)
  );
}

/** Runs until the returned function is called. */
export function startMergedTaskCloser(): () => void {
  // What could go at the last look: one look may fall into a pause between two steps.
  let found: ReadonlySet<string> = new Set();
  const lookAgainAt = new Map<string, number>();
  let looking = false;

  /** Closes the task if nobody reads it and its worktree holds nothing more; true once it is gone. */
  const closeMerged = async ({ id, agentIds }: Task): Promise<boolean> => {
    const shown = await agentsShownOnPhones();
    if (agentIds.some((agentId) => shown.includes(agentId))) return false;
    const mergedHead = getPrChecks(id)?.headSha;
    if (!(await isMergedClean(store.tasks[id], mergedHead))) {
      lookAgainAt.set(id, Date.now() + LOOK_AGAIN_MS);
      return false;
    }
    // Someone may have turned to the task while git answered.
    if (!canGo(store.tasks[id])) return false;
    await closeTaskNow(id, 'merged', mergedHead);
    const left = store.tasks[id];
    if (!left || left.closingStatus === 'removing') return true;
    // It stays, and a notice or the task itself has said why: not again until someone turns to it.
    lookAgainAt.set(id, Infinity);
    return false;
  };

  const look = async () => {
    if (looking) return;
    looking = true;
    const now = Object.values(store.tasks).filter(canGo);
    const due = now.filter(({ id }) => found.has(id) && (lookAgainAt.get(id) ?? 0) <= Date.now());
    found = new Set(now.map((task) => task.id));
    // Once someone turned to a task, what kept it may be settled.
    for (const id of lookAgainAt.keys()) if (!found.has(id)) lookAgainAt.delete(id);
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
