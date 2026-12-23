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
import { checkFinishConflicts, finishConflictsChecked } from '../store/finish-conflicts';
import { clearFinishRequest } from '../store/finish-requests';
import { refreshPrChecks } from '../store/github';
import { NOTIFICATION_ERROR_MS, showNotification } from '../store/notification';
import { reviewHold } from '../store/pr-landing';
import { toldPrsReady } from '../store/task-prs';
import { mergeFinishRequest } from './finish-request-merge';

const TICK_MS = 15_000;
/** How often to retry after a request arrives or the user approves it. */
const REFRESH_MS = 60_000;
/**
 * A local request is checked for conflicts again this often: other tasks merging
 * move the base on. shortcut: polling — re-check when the base ref changes if
 * a minute's lag matters.
 */
const CONFLICT_CHECK_MS = 60_000;

const taskName = (taskId: string) => store.tasks[taskId]?.name ?? 'A task';

interface Message {
  title: string;
  body: string;
  /** How the toast shows; desktop notifications ignore it. */
  toast?: { tone: 'error' } | { durationMs: number };
}

/** A desktop notification when the window is in the background, else a toast. */
function notify(taskId: string, message: Message, focused: boolean): void {
  const { toast, ...shown } = message;
  if (store.desktopNotificationsEnabled && !focused) {
    fireAndForget(IPC.ShowNotification, { ...shown, taskIds: [taskId] });
  } else if (toast) {
    showNotification(shown.body, toast);
  } else {
    showNotification(shown.body);
  }
}

function notifyReady(taskId: string, focused: boolean): void {
  const body = `${taskName(taskId)} can be merged now`;
  notify(taskId, { title: 'Ready to merge', body }, focused);
}

/**
 * Follows every task's finish request: drops it once its PR merged elsewhere,
 * checks a local one for conflicts with its base and says when it has them,
 * tells the user when Merge unlocks, and merges by itself only when the user
 * approved (in the chat or with "Merge when ready") and the view allows it,
 * a PR once a later report confirms its green checks and no review holds it
 * (see `reviewHold`), then says how it ended.
 * Requests known at startup do not notify. Also tells the user when Babysit
 * finds a task's PRs ready; while it is on, a request for them leaves that to it.
 */
export function startFinishRequestWatcher(windowFocused: Accessor<boolean>): () => void {
  const previous = new Map<string, FinishView['kind']>();
  const refreshedAt = new Map<string, { requestedAt: number; approved: boolean; at: number }>();
  // The request each task was last checked for conflicts at, and when.
  const conflictsCheckedAt = new Map<string, { request: string; at: number }>();
  // The request (by its time) each task last notified about: once per request.
  const notifiedFor = new Map<string, number>();
  // Likewise for conflicts, so finding them does not use up the later "can be merged".
  const conflictsNotifiedFor = new Map<string, number>();
  let started = false;

  tickFinishClock();
  createEffect(() => {
    const seen = new Set<string>();
    for (const taskId of [...store.taskOrder, ...store.collapsedTaskOrder]) {
      const view = finishView(taskId);
      const request = finishRequest(taskId);
      if (!view || !request) continue;
      seen.add(taskId);
      // The first run finds saved requests, which count as already seen ready.
      const before = started ? previous.get(taskId) : 'ready';
      if (!started) conflictsNotifiedFor.set(taskId, request.requestedAt);
      // A local request is not announced or merged until its first conflict check is back.
      const held =
        view.kind === 'ready' && !view.prNumber && !finishConflictsChecked(taskId, request);
      previous.set(taskId, held && started ? 'waiting' : view.kind);
      const now = Date.now();
      // A new card can inherit stale checks, even on the same commit. A click
      // asks again immediately and starts a fresh interval for retries.
      if (!view.refresh) refreshedAt.delete(taskId);
      else {
        const last = refreshedAt.get(taskId);
        const { requestedAt, userApproved } = request;
        if (
          last?.requestedAt !== requestedAt ||
          (userApproved && !last.approved) ||
          now - last.at >= REFRESH_MS
        ) {
          refreshedAt.set(taskId, { requestedAt, approved: userApproved, at: now });
          untrack(() => refreshPrChecks(taskId));
        } else if (!userApproved) last.approved = false;
      }
      untrack(() => {
        checkConflicts(taskId, view, now);
        if (!held) react(taskId, view, before);
      });
    }
    for (const taskId of previous.keys()) {
      if (seen.has(taskId)) continue;
      previous.delete(taskId);
      refreshedAt.delete(taskId);
      notifiedFor.delete(taskId);
      conflictsNotifiedFor.delete(taskId);
      conflictsCheckedAt.delete(taskId);
    }
    started = true;
  });

  // The commits Babysit last found ready, by task. Those it found before the app
  // started were announced then.
  const readyHeads = new Map<string, string | undefined>();
  createEffect(() => {
    for (const taskId of [...store.taskOrder, ...store.collapsedTaskOrder]) {
      const heads = store.tasks[taskId]?.prFollowUp?.readyHeads;
      const isNew = readyHeads.has(taskId) && heads !== readyHeads.get(taskId);
      readyHeads.set(taskId, heads);
      if (heads && isNew) untrack(() => reactToReadyPrs(taskId));
      // Taken back for new feedback: news again once settled, also after the Finish card.
      if (!heads && isNew) notifiedFor.delete(taskId);
    }
  });

  /** Silent when the task merges by itself, or the Finish card said it already. */
  function reactToReadyPrs(taskId: string): void {
    const kind = finishView(taskId)?.kind;
    const request = finishRequest(taskId);
    const isSaid = request?.userApproved || notifiedFor.get(taskId) === request?.requestedAt;
    if (kind === 'merging' || (kind === 'ready' && isSaid)) return;
    notifyReady(taskId, windowFocused());
  }

  /** Checks a local request once when it arrives, then every CONFLICT_CHECK_MS. */
  function checkConflicts(taskId: string, view: FinishView, now: number): void {
    // GitHub decides for a PR; stale, merging and merged requests have nothing left to check.
    if (view.prNumber || !['ready', 'waiting', 'blocked'].includes(view.kind)) return;
    const request = finishRequest(taskId);
    if (!request) return;
    const key = `${request.headSha}@${request.requestedAt}`;
    const last = conflictsCheckedAt.get(taskId);
    if (last?.request === key && now - last.at < CONFLICT_CHECK_MS) return;
    conflictsCheckedAt.set(taskId, { request: key, at: now });
    void checkFinishConflicts(taskId);
  }

  /** Once per request: an approved merge now waits on the fix, and the user may have walked away. */
  function notifyConflicts(taskId: string, view: FinishView): void {
    const request = finishRequest(taskId);
    if (!request || conflictsNotifiedFor.get(taskId) === request.requestedAt) return;
    conflictsNotifiedFor.set(taskId, request.requestedAt);
    const body = `${taskName(taskId)}: ${view.text}`;
    notify(taskId, { title: 'Merge conflicts', body, toast: { tone: 'error' } }, windowFocused());
  }

  /** `before` is undefined for a request that just arrived. */
  function react(taskId: string, view: FinishView, before: FinishView['kind'] | undefined): void {
    if (view.kind === 'merged') return clearFinishRequest(taskId);
    if (view.conflicts) return notifyConflicts(taskId, view);
    if (view.kind !== 'ready') return;
    const request = finishRequest(taskId);
    const task = store.tasks[taskId];
    if (!request || !task) return;
    // Asked again at the next tick.
    const waitForReviews = () => void previous.set(taskId, 'waiting');
    if (request.userApproved && !view.needsClick) {
      // The tick asks GitHub again once this green report is old enough to confirm.
      if (view.confirming) return noteFirstGreen(taskId);
      if (reviewHold(task)) return waitForReviews();
      return void mergeUnattended(taskId);
    }
    // An arrival ready at once or an unlock notifies; a failed merge does not.
    if (before === 'ready' || before === 'merging') return;
    if (notifiedFor.get(taskId) === request.requestedAt) return;
    // While Babysit is on, only it says so: it reads the reviews.
    if (toldPrsReady(task)) return;
    if (reviewHold(task)) return waitForReviews();
    notifiedFor.set(taskId, request.requestedAt);
    notifyReady(taskId, windowFocused());
  }

  /** The user may have walked away after approving: say how the merge ended. */
  async function mergeUnattended(taskId: string): Promise<void> {
    // Read first: a local merge's cleanup removes the task.
    const name = taskName(taskId);
    await mergeFinishRequest(taskId, { unattended: true });
    const { note, failed } = finishRuntime(taskId);
    const focused = windowFocused();
    const title = 'Automatic merge';
    if (finishRequest(taskId) && note) {
      const unmerged: Message = {
        title,
        body: `${name} — ${note}`,
        // One that GitHub only queued stays as long: it explains why nothing merged yet.
        toast: failed ? { tone: 'error' } : { durationMs: NOTIFICATION_ERROR_MS },
      };
      return notify(taskId, unmerged, focused);
    }
    // In a focused window, the merge's own message already says so.
    if (!finishRequest(taskId) && !focused && store.desktopNotificationsEnabled)
      notify(taskId, { title, body: `Merged ${name}` }, focused);
  }

  // finishView reads this clock, so the effect also runs when no reports arrive.
  const timer = window.setInterval(tickFinishClock, TICK_MS);

  const stop = (): void => window.clearInterval(timer);
  onCleanup(stop);
  return stop;
}
