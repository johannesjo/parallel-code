/**
 * What the user has typed for a task's agent but not sent, and who controls the task because
 * of it: while the user is typing, the coordinator does not type into a subtask's terminal.
 */
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { setStore, store } from './core';
import { saveState } from './persistence';

export function setTaskControl(taskId: string, who: 'coordinator' | 'human'): void {
  const task = store.tasks[taskId];
  if (!task) return;
  const prev = task?.controlledBy;
  // Load-bearing: prevents IPC storms from per-keystroke markTaskUserActivity calls.
  if (prev === who) return;
  setStore('tasks', taskId, 'controlledBy', who);
  // Coordinator tasks manage their own control state in the frontend only.
  // Sub-tasks need to notify the backend Coordinator so it can gate send_prompt.
  if (task.coordinatorMode) {
    void saveState();
    return;
  }

  invoke(IPC.MCP_ControlChanged, { taskId, controlledBy: who })
    .then(() => {
      void saveState();
    })
    .catch((err: unknown) => {
      console.warn('[tasks] setTaskControl IPC failed, rolling back controlledBy', err);
      setStore('tasks', taskId, 'controlledBy', prev);
      void saveState();
    });
}

const USER_ACTIVITY_HOLD_MS = 5_000;
const activityReleaseTimers = new Map<string, ReturnType<typeof setTimeout>>();

function shouldHoldTaskAutomation(taskId: string): boolean {
  const task = store.tasks[taskId];
  if (!task) return false;
  const holdUntil = task.userActivityHoldUntil ?? 0;
  return (
    task.promptDraftActive === true || task.terminalInputPending === true || holdUntil > Date.now()
  );
}

export function cancelTaskAutomationRelease(taskId: string): void {
  clearTimeout(activityReleaseTimers.get(taskId));
  activityReleaseTimers.delete(taskId);
}

function scheduleTaskAutomationRelease(taskId: string): void {
  cancelTaskAutomationRelease(taskId);

  const task = store.tasks[taskId];
  if (!task?.coordinatedBy) return;
  if (task.promptDraftActive || task.terminalInputPending) return;

  const delay = Math.max((task.userActivityHoldUntil ?? 0) - Date.now(), 0);
  const timer = setTimeout(() => {
    activityReleaseTimers.delete(taskId);
    if (shouldHoldTaskAutomation(taskId)) {
      scheduleTaskAutomationRelease(taskId);
      return;
    }
    if (store.tasks[taskId]?.controlledBy === 'human') {
      setTaskControl(taskId, 'coordinator');
    }
  }, delay);
  activityReleaseTimers.set(taskId, timer);
}

export function markTaskUserActivity(taskId: string): void {
  const task = store.tasks[taskId];
  if (!task) return;
  const next = Date.now() + USER_ACTIVITY_HOLD_MS;
  if (next - (task.userActivityHoldUntil ?? 0) > 250) {
    setStore('tasks', taskId, 'userActivityHoldUntil', next);
  }
  if (task.coordinatedBy && task.controlledBy !== 'human' && !task.initialPrompt) {
    setTaskControl(taskId, 'human');
  }
  scheduleTaskAutomationRelease(taskId);
}

/** Store the unsent contents of the task's prompt box so a restart restores it.
 *  Empty text is stored as `undefined` to keep the persisted file free of noise. */
export function setTaskPromptDraft(taskId: string, text: string): void {
  if (!store.tasks[taskId]) return;
  setStore('tasks', taskId, 'promptDraft', text || undefined);
}

export function setTaskPromptDraftActive(taskId: string, active: boolean): void {
  if (!store.tasks[taskId]) return;
  setStore('tasks', taskId, 'promptDraftActive', active || undefined);
  if (active) markTaskUserActivity(taskId);
  else scheduleTaskAutomationRelease(taskId);
}

export function setTaskTerminalInputPending(taskId: string, pending: boolean): void {
  if (!store.tasks[taskId]) return;
  setStore('tasks', taskId, 'terminalInputPending', pending || undefined);
  if (!pending) {
    setStore('tasks', taskId, 'terminalInputPendingFromQuestion', undefined);
    setStore('tasks', taskId, 'interruptedPromptPaste', undefined);
  }
  if (pending) markTaskUserActivity(taskId);
  else scheduleTaskAutomationRelease(taskId);
}
