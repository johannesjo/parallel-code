import { createEffect, onCleanup, untrack, type Accessor } from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import { fireAndForget } from '../lib/ipc';
import { store } from '../store/core';
import {
  finishRequest,
  finishView,
  tickFinishClock,
  type FinishView,
} from '../store/finish-request-state';
import { clearFinishRequest } from '../store/finish-requests';
import { refreshPrChecks } from '../store/github';
import { showNotification } from '../store/notification';
import { mergeFinishRequest } from './finish-request-merge';

const TICK_MS = 15_000;
/** GitHub is asked again at most this often while a card waits on it. */
const REFRESH_MS = 60_000;

function notifyReady(taskId: string, windowFocused: boolean): void {
  const name = store.tasks[taskId]?.name ?? 'A task';
  if (store.desktopNotificationsEnabled && !windowFocused) {
    fireAndForget(IPC.ShowNotification, {
      title: 'Ready to finish',
      body: `${name} can be merged now`,
      taskIds: [taskId],
    });
  } else {
    showNotification(`${name} can be merged now`);
  }
}

/**
 * Follows every task's finish request: drops it once its PR merged elsewhere,
 * tells the user when Merge unlocks, and merges by itself only when the user
 * approved in the chat and the view allows it. Requests known at startup do not notify.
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
    if (request?.userApproved && !view.needsClick) return void mergeFinishRequest(taskId, true);
    // An arrival ready at once or an unlock notifies; a failed merge does not.
    if (before === 'ready' || before === 'merging' || !request) return;
    if (notifiedFor.get(taskId) === request.requestedAt) return;
    notifiedFor.set(taskId, request.requestedAt);
    notifyReady(taskId, windowFocused());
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
