/**
 * Child updates: completions of subtasks that the app stages on their coordinator task and
 * types into its agent. The main process owns the queue; this holds what waits in the renderer.
 */
import { produce } from 'solid-js/store';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { warn as logWarn } from '../lib/log';
import type { SentChildUpdate, StagedNotification } from './child-update-types';
import { setStore, store } from './core';
import { concealTaskPromptInput } from './prompt-input-visibility';
import { setTaskPromptDraft, setTaskPromptDraftActive } from './task-input';

export function clearStagedNotification(taskId: string): void {
  setStore('tasks', taskId, 'stagedNotification', undefined);
}

/** `hiddenCompletionCount`: completions in the held batch that its draft does not mention. */
export function setStagedNotificationUserEdited(taskId: string, hiddenCompletionCount = 0): void {
  setStore(
    produce((s) => {
      const n = s.tasks[taskId]?.stagedNotification;
      if (!n) return;
      n.userEdited = true;
      if (hiddenCompletionCount > 0) n.hiddenCompletionCount = hiddenCompletionCount;
    }),
  );
}

/** A copy that stays as it was sent: staging a newer batch merges into the staged object. */
export function sentChildUpdate({
  batchId,
  notificationIds,
  text,
}: SentChildUpdate): SentChildUpdate {
  return { batchId, notificationIds: [...notificationIds], text };
}

/** The child update that a message repeats word for word: the staged one, or the last one pasted. */
export function childUpdateSentAs(
  taskId: string,
  message: string,
  staged: StagedNotification | undefined,
): SentChildUpdate | undefined {
  const pasted = store.tasks[taskId]?.pastedChildUpdate;
  const update = [staged?.userEdited ? undefined : staged, pasted].find(
    (candidate) => candidate?.text.trim() === message,
  );
  return update && sentChildUpdate(update);
}

/** The user sent a child update: acknowledge its batch, so that only newer updates remain. */
export function settleChildUpdate(
  taskId: string,
  { batchId, notificationIds }: SentChildUpdate,
): void {
  // Cleared first: the acknowledgment stages what is left, which a held batch would keep held.
  if (
    store.tasks[taskId]?.stagedNotification?.notificationIds.some((id) =>
      notificationIds.includes(id),
    )
  )
    clearStagedNotification(taskId);
  setStore('tasks', taskId, 'pastedChildUpdate', undefined);
  // On failure the main process stages the update again within minutes.
  void invoke(IPC.MCP_CoordinatorNotificationAck, { coordinatorTaskId: taskId, batchId }).catch(
    (err: unknown) =>
      logWarn('coordinator.notification.renderer', 'failed to acknowledge a sent update', {
        coordinatorTaskId: taskId,
        batchId,
        err: String(err),
      }),
  );
}

/** The held paste went to the agent: settle its child update and drop the unchanged copy. */
export function settlePastedChildUpdate(taskId: string): void {
  const task = store.tasks[taskId];
  const update = task?.pastedChildUpdate;
  if (!update) return;
  if (task.promptDraft?.trim() === update.text.trim()) {
    setTaskPromptDraft(taskId, '');
    setTaskPromptDraftActive(taskId, false);
    concealTaskPromptInput(taskId);
  }
  settleChildUpdate(taskId, update);
}

/** The agent's hooks reported a prompt that told it these batches. */
function noteReportedPrompt(evt: {
  coordinatorTaskId: string;
  agentId: string;
  batchIds: string[];
}): void {
  const task = store.tasks[evt.coordinatorTaskId];
  const batchId = task?.pastedChildUpdate?.batchId;
  // Only the first agent is sent updates; another one may have been told the same by the user.
  if (batchId && evt.agentId === task.agentIds[0] && evt.batchIds.includes(batchId))
    settlePastedChildUpdate(evt.coordinatorTaskId);
}

/** Listens for the updates that the main process stages, takes back, or hears were told. */
export function startChildUpdateStaging(): () => void {
  const stopStaged = window.electron.ipcRenderer.on(
    IPC.MCP_CoordinatorNotificationStaged,
    (data: unknown) => {
      const evt = data as {
        coordinatorTaskId: string;
        batchId: string;
        notificationIds: string[];
        text: string;
        autoFireAt: number;
      };
      const hasCoordinatorTask = Boolean(store.tasks[evt.coordinatorTaskId]);
      if (!hasCoordinatorTask) {
        logWarn('coordinator.notification.renderer', 'staged notification received', {
          coordinatorTaskId: evt.coordinatorTaskId,
          batchId: evt.batchId,
          notificationIds: evt.notificationIds,
          hadTask: false,
        });
        return;
      }
      const existing = store.tasks[evt.coordinatorTaskId].stagedNotification;
      logWarn('coordinator.notification.renderer', 'staged notification received', {
        coordinatorTaskId: evt.coordinatorTaskId,
        batchId: evt.batchId,
        notificationIds: evt.notificationIds,
        previousBatchId: existing?.batchId,
        hadTask: hasCoordinatorTask,
        userEdited: existing?.userEdited ?? false,
      });
      const overlapsHeldNotification =
        existing?.userEdited &&
        evt.notificationIds.some((id) => existing.notificationIds.includes(id));
      if (overlapsHeldNotification && existing) {
        // Re-staging held completions must not re-enable automatic delivery. Keep
        // the draft and count only newly added completions, including mixed batches.
        setStore('tasks', evt.coordinatorTaskId, 'stagedNotification', {
          ...existing,
          batchId: evt.batchId,
          notificationIds: evt.notificationIds,
          autoFireAt: evt.autoFireAt,
          hiddenCompletionCount:
            (existing.hiddenCompletionCount ?? 0) +
            evt.notificationIds.filter((id) => !existing.notificationIds.includes(id)).length,
        });
      } else {
        // Fresh staging or re-stage after user's edited send — reset to clean state
        // so the notification text appears and auto-fire can trigger. setStore
        // merges into the old object, so the held count is cleared explicitly.
        setStore('tasks', evt.coordinatorTaskId, 'stagedNotification', {
          batchId: evt.batchId,
          notificationIds: evt.notificationIds,
          text: evt.text,
          autoFireAt: evt.autoFireAt,
          userEdited: false,
          hiddenCompletionCount: undefined,
        });
      }
    },
  );
  const stopCleared = window.electron.ipcRenderer.on(
    IPC.MCP_CoordinatorNotificationCleared,
    (data: unknown) => {
      const evt = data as { coordinatorTaskId: string };
      logWarn('coordinator.notification.renderer', 'staged notification cleared received', {
        coordinatorTaskId: evt.coordinatorTaskId,
        previousBatchId: store.tasks[evt.coordinatorTaskId]?.stagedNotification?.batchId,
        hadTask: Boolean(store.tasks[evt.coordinatorTaskId]),
      });
      clearStagedNotification(evt.coordinatorTaskId);
    },
  );
  const stopReported = window.electron.ipcRenderer.on(
    IPC.MCP_CoordinatorPromptReported,
    (data: unknown) => noteReportedPrompt(data as Parameters<typeof noteReportedPrompt>[0]),
  );
  return () => {
    stopStaged();
    stopCleared();
    stopReported();
  };
}
