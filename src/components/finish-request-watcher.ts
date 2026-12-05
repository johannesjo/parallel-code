import { createEffect, onCleanup, untrack, type Accessor } from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import { fireAndForget } from '../lib/ipc';
import { store } from '../store/core';
import {
  finishRequest,
  finishRuntime,
  finishView,
  noteFirstGreen,
  tickFinishClock,
  type FinishView,
} from '../store/finish-request-state';
import { clearFinishRequest } from '../store/finish-requests';
import { refreshPrChecks } from '../store/github';
import { NOTIFICATION_ERROR_MS, showNotification } from '../store/notification';
import { mergeFinishRequest } from './finish-request-merge';

const TICK_MS = 15_000;
/** GitHub is asked again at most this often while a card waits on it. */
const REFRESH_MS = 60_000;

const taskName = (taskId: string) => store.tasks[taskId]?.name ?? 'A task';

interface Message {
  title: string;
  body: string;
  /** How long the toast stays; desktop notifications ignore it. */
  durationMs?: number;
}

/** A desktop notification when the window is in the background, else a toast. */
function notify(taskId: string, message: Message, focused: boolean): void {
  const { durationMs, ...shown } = message;
  if (store.desktopNotificationsEnabled && !focused) {
    fireAndForget(IPC.ShowNotification, { ...shown, taskIds: [taskId] });
  } else if (durationMs) {
    showNotification(shown.body, { durationMs });
  } else {
    showNotification(shown.body);
  }
}

/**
 * Follows every task's finish request: drops it once its PR merged elsewhere,
 * tells the user when Merge unlocks, and merges by itself only when the user
 * approved (in the chat or with "Merge when ready") and the view allows it,
 * a PR once a later report confirms its green checks, then says how it ended.
 * Requests known at startup do not notify.
 */
export function startFinishRequestWatcher(windowFocused: Accessor<boolean>): () => void {
  const previous = new Map<string, FinishView['kind']>();
  const refreshedAt = new Map<string, number>();
  // The request (by its time) each task last notified about: once per request.
  const notifiedFor = new Map<string, number>();
  let started = false;

  createEffect(() => {
    const seen = new Set<string>();
    for (const taskId of [...store.taskOrder, ...store.collapsedTaskOrder]) {
      const view = finishView(taskId);
      if (!view) continue;
      seen.add(taskId);
      // The first run finds saved requests, which count as already seen ready.
      const before = started ? previous.get(taskId) : 'ready';
      previous.set(taskId, view.kind);
      untrack(() => react(taskId, view, before));
    }
    for (const taskId of previous.keys()) {
      if (seen.has(taskId)) continue;
      previous.delete(taskId);
      notifiedFor.delete(taskId);
    }
    started = true;
  });

  /** `before` is undefined for a request that just arrived. */
  function react(taskId: string, view: FinishView, before: FinishView['kind'] | undefined): void {
    if (view.kind === 'merged') return clearFinishRequest(taskId);
    if (view.kind !== 'ready') return;
    const request = finishRequest(taskId);
    if (request?.userApproved && !view.needsClick) {
      // The tick asks GitHub again once this green report is old enough to confirm.
      if (view.confirming) return noteFirstGreen(taskId);
      return void mergeUnattended(taskId);
    }
    // An arrival ready at once or an unlock notifies; a failed merge does not.
    if (before === 'ready' || before === 'merging' || !request) return;
    if (notifiedFor.get(taskId) === request.requestedAt) return;
    notifiedFor.set(taskId, request.requestedAt);
    const body = `${taskName(taskId)} can be merged now`;
    notify(taskId, { title: 'Ready to finish', body }, windowFocused());
  }

  /** The user may have walked away after approving: say how the merge ended. */
  async function mergeUnattended(taskId: string): Promise<void> {
    // Read first: a local merge's cleanup removes the task.
    const name = taskName(taskId);
    await mergeFinishRequest(taskId, true);
    const note = finishRequest(taskId) && finishRuntime(taskId).note;
    const focused = windowFocused();
    // Shown as long as errors are: it explains why nothing merged.
    const stopped = { title: 'Automatic merge', body: `${name} — ${note}` };
    if (note) return notify(taskId, { ...stopped, durationMs: NOTIFICATION_ERROR_MS }, focused);
    // In a focused window, the merge's own message already says so.
    if (!finishRequest(taskId) && !focused && store.desktopNotificationsEnabled)
      notify(taskId, { title: 'Automatic merge', body: `Merged ${name}` }, focused);
  }

  const timer = window.setInterval(() => {
    tickFinishClock();
    const now = Date.now();
    for (const taskId of previous.keys()) {
      if (!finishView(taskId)?.refresh || now - (refreshedAt.get(taskId) ?? 0) < REFRESH_MS)
        continue;
      refreshedAt.set(taskId, now);
      refreshPrChecks(taskId);
    }
  }, TICK_MS);

  const stop = (): void => window.clearInterval(timer);
  onCleanup(stop);
  return stop;
}
