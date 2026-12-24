/**
 * Where a task's `request_finish` stands and the one step the user takes next, shared by
 * the task's Finish card and its row among Project chat's finished tasks, so Merge means
 * the same in both.
 */

import type { Accessor } from 'solid-js';
import { store } from '../store/core';
import {
  finishRequest,
  finishRuntime,
  finishView,
  type FinishView,
  mergesLocally,
} from '../store/finish-request-state';
import { setFinishAutoMerge } from '../store/finish-requests';
import { reviewHold } from '../store/pr-landing';
import { taskGitCancelling } from '../store/task-git';
import { isTaskWorking } from '../store/taskStatus';
import type { Task } from '../store/types';
import { canSetAside } from '../lib/merge-target';
import { cancelFinishMerge, mergeFinishRequest } from './finish-request-merge';

/** Why an approved merge whose checks passed still waits, beside the status. */
const REVIEW_NOTES: Record<NonNullable<ReturnType<typeof reviewHold>>, string> = {
  open: ' · waiting until review comments are settled',
  'gave-up': ' · reviews open, so Merge PR needs your click',
  unread: ' · checking for open review comments first',
};

/** Where the request stands, so a blocked one never reads as ready. */
const HEADINGS: Record<FinishView['kind'], string> = {
  ready: 'Ready to merge',
  waiting: 'Waiting to merge',
  blocked: 'Needs your decision',
  failed: 'Checks failed',
  stale: 'Out of date',
  merging: 'Merging',
  merged: 'Merged',
};

/** What the second button does while a local merge runs, in place of Dismiss or Hide. */
export const CANCEL_MERGE_TITLE = 'Stop the merge; nothing is merged then';

/** The name of the task's agent, for a sentence about it. */
export function finishAgentName(task: Task): string {
  const agentId = task.agentIds[0];
  return (agentId && store.agents[agentId]?.def.name) || 'Its agent';
}

/** `openFinish` opens the Finish dialog, for a request that needs a decision. */
export function createFinishAction(task: Accessor<Task>, openFinish: () => void) {
  const request = () => finishRequest(task().id);
  const view = () => finishView(task().id);
  const runtime = () => finishRuntime(task().id);
  // Found before merging, or by a merge that stopped on them: merging again would stop
  // on the same conflicts until the branch takes the base in.
  const conflicted = () => runtime().conflicts === true || view()?.conflicts === true;
  // Prompted after it asked (e.g. Ask to fix) and at work again: the request
  // describes code it is changing. Its own turn, still running when it asked,
  // predates the request and does not count.
  const reworking = () => {
    const inputAt = Date.parse(task().lastInputAt ?? '');
    const requestedAt = request()?.requestedAt ?? Infinity;
    return inputAt > requestedAt && isTaskWorking(task().id);
  };
  // Blocked, stale, failed and conflicted requests need the dialog; the button keeps its place.
  // So does one whose agent works again: no one-click merge, yet a stuck agent can't block it.
  const needsDialog = () =>
    reworking() || conflicted() || ['blocked', 'stale', 'failed'].includes(view()?.kind ?? '');
  // Beside Open Finish when only a check stands in the way; on conflicts the merge would stop.
  const offersAnyway = () => view()?.overridable === true && !conflicted();
  // Kept but disabled while the agent works again, so its neighbours do not move.
  const mergesAnyway = () => offersAnyway() && !reworking() && !runtime().merging;
  // While checks run, the click approves merging once they pass, as GitHub's auto-merge does.
  const waiting = () => view()?.kind === 'waiting';
  // Without motion, checks that take minutes look stuck.
  const working = () =>
    !reworking() &&
    !view()?.queued &&
    (waiting() || view()?.kind === 'merging' || view()?.confirming === true);
  // A running merge stays unclickable even when its agent works again.
  const enabled = () =>
    view()?.kind !== 'merging' &&
    (needsDialog() || view()?.kind === 'ready' || (waiting() && !request()?.userApproved));
  // Uncommitted changes that stopped a local merge; a request in any other state has its own next step.
  const target = () =>
    ((offersAnyway() && !reworking()) ||
      (['ready', 'merging'].includes(view()?.kind ?? '') && !needsDialog())) &&
    !view()?.prNumber
      ? runtime().target
      : undefined;
  const setsAside = () => {
    const changes = target();
    return changes !== undefined && canSetAside(changes);
  };
  // GitHub cannot be told to stop a merge it was asked for.
  const cancellable = () =>
    (runtime().merging === true && !view()?.prNumber) ||
    (request() !== undefined && mergesLocally(task().id));
  const cancelling = () => runtime().cancelling === true || taskGitCancelling(task().id);
  const label = () => {
    if (view()?.kind === 'merging') return cancelling() ? 'Cancelling…' : 'Merging…';
    if (needsDialog()) return 'Open Finish';
    if (target()) return setsAside() ? 'Set aside and merge' : 'Try again';
    // Names the route: a pull request merges on GitHub, anything else on this machine.
    const merge = view()?.prNumber ? 'Merge PR' : 'Merge';
    return waiting() ? `${merge} when ready` : merge;
  };
  const anywayLabel = () => {
    if (setsAside()) return 'Set aside and merge';
    return view()?.prNumber ? 'Merge PR anyway' : 'Merge anyway';
  };
  /** What reviewers hold an approved merge for; a click on Merge goes ahead regardless. */
  const heldFor = () =>
    request()?.userApproved && view()?.kind === 'ready' && !view()?.needsClick
      ? reviewHold(task())
      : undefined;
  // Close in length to each other, so the status line keeps its height as they swap.
  const approvalNote = () => {
    if (!request()?.userApproved) return '';
    if (view()?.needsClick) return ' · no CI to wait for, so Merge PR needs your click';
    const held = heldFor();
    if (held) return REVIEW_NOTES[held];
    if (view()?.confirming) return ' · confirming before merging, as you asked';
    return ' · merges by itself once ready, as you asked';
  };
  // A stopped or queued merge leaves a note (which says which); the request's own state would read as ready.
  const heading = () => {
    if (reworking()) return 'Working again';
    if (runtime().note) return 'Not merged yet';
    return HEADINGS[heldFor() === 'open' ? 'waiting' : (view()?.kind ?? 'ready')];
  };
  /** What the request waits for or why it is ready, with what becomes of an approval. */
  const status = () => {
    const now = reworking()
      ? `${finishAgentName(task())} is working on this task again; it asks to finish again when done`
      : (view()?.text ?? '');
    return now + approvalNote();
  };
  // A merge stopped on conflicts failed too; a queued one did not.
  const mergeFailed = () => runtime().failed === true || runtime().conflicts === true;
  // Once its agent works on it again, a stopped merge is history, not an alarm.
  const alarming = () => mergeFailed() && !reworking();
  /** Merges now, whatever the checks say; resolves once the merge has ended. */
  const merge = (): Promise<void> =>
    setsAside() ? mergeFinishRequest(task().id, { setAside: true }) : mergeFinishRequest(task().id);
  /** Resolves once a merge it started has ended. */
  const run = async (): Promise<void> => {
    if (needsDialog()) openFinish();
    else if (waiting()) setFinishAutoMerge(task().id, true);
    else await merge();
  };
  /** Stops the merge while it is `cancellable`. */
  const cancel = (): void => cancelFinishMerge(task().id);
  return {
    request,
    view,
    runtime,
    conflicted,
    reworking,
    needsDialog,
    waiting,
    working,
    enabled,
    target,
    cancellable,
    label,
    offersAnyway,
    mergesAnyway,
    anywayLabel,
    merge,
    heading,
    status,
    alarming,
    run,
    cancel,
  };
}

export type FinishAction = ReturnType<typeof createFinishAction>;
