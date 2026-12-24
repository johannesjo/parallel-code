/**
 * What a task's Finish card says about the agent's `request_finish`: whether
 * Merge is ready, what it waits for, or why the Finish dialog has to decide.
 * `describeFinish` is the pure rule; `finishView` gathers the facts reactively.
 */

import { createSignal } from 'solid-js';
import { createStore, produce } from 'solid-js/store';
import { VERIFY_CHECK_ID } from '../../electron/shared/checks';
import type { MergeTargetChanges } from '../../electron/ipc/shared-types';
import type { TaskFinishRequest } from '../../electron/shared/finish-request';
import { reusableVerifyRun } from '../lib/check-plan';
import { parseGitHubUrl } from '../lib/github-url';
import { getTaskChecks } from './check-suite-state';
import { store } from './core';
import { finishConflicts, type FinishConflicts } from './finish-conflicts';
import {
  closedPrimaryPrUrl,
  extraPrWatchId,
  getPrChecks,
  getTaskExtraPrs,
  mergeStateUnknown,
  prBoardStatus,
  type PrChecksState,
} from './pr-checks-state';
import { taskGitWork } from './task-git';
import { taskPrUrl } from './task-prs';
import type { Task } from './types';

/** A PR whose checks GitHub has not reported this long after the request has no CI. */
export const NO_CI_GRACE_MS = 2 * 60_000;
/**
 * An approved PR merges only on a report fetched this long after its first
 * green one: a slower workflow or app check may register after fast checks passed.
 */
export const CONFIRM_GREEN_MS = 60_000;

/** An approved PR's first all-green report: when it was fetched, and how many checks it had. */
export interface FirstGreen {
  at: number;
  checks: number;
}

export type FinishVerify = 'none' | 'passed' | 'queued' | 'running' | 'failed' | 'not-run';

export interface FinishFacts {
  request: TaskFinishRequest;
  now: number;
  /** The worktree's HEAD, when read after the request. */
  headSha?: string;
  merging: boolean;
  /** Open pull requests besides the task's own one. */
  otherOpenPrs: number;
  /** The task's own open pull request; absent merges locally. */
  pr?: { number: number; checks?: PrChecksState; onOtherBranch: boolean };
  firstGreen?: FirstGreen;
  verify: FinishVerify;
  /** Conflicts a local merge of the requested commit would stop on; a PR goes by GitHub's. */
  conflicts?: FinishConflicts;
}

/**
 * `ready` offers Merge; `waiting` waits on CI, verify or GitHub; `blocked`,
 * `stale` and `failed` CI need the Finish dialog; `merged` on GitHub leaves
 * nothing to finish.
 */
export interface FinishView {
  kind: 'ready' | 'waiting' | 'blocked' | 'failed' | 'stale' | 'merging' | 'merged';
  text: string;
  /** GitHub may not have reported yet: worth polling the PR again. */
  refresh?: boolean;
  /** The pull request it merges through; absent merges locally. */
  prNumber?: number;
  /** Ready for the user's click only: an approval given earlier does not merge it. */
  needsClick?: boolean;
  /** Ready for a click, but an approved merge waits for a later report to confirm it. */
  confirming?: boolean;
  /** Waiting for verify to get its turn: nothing is at work yet. */
  queued?: boolean;
  /** What the Finish dialog offers here, said under the card's status. */
  next?: string;
  /** Merging would stop on conflicts with the base until the branch takes it in. */
  conflicts?: boolean;
  /** Only a missing or failed check blocks it: the merge itself would go through. */
  overridable?: boolean;
}

/** Whether `c` is a later look than the first green one that still has all its checks. */
function greenHeld(c: PrChecksState, first: FirstGreen | undefined): boolean {
  return (
    !!first &&
    Date.parse(c.checkedAt) >= first.at + CONFIRM_GREEN_MS &&
    c.checks.length >= first.checks
  );
}

/** Holds an approved merge on its first green report; asks GitHub again once that one is old enough. */
function confirmGreen(facts: FinishFacts, c: PrChecksState, view: FinishView): FinishView {
  const first = facts.firstGreen;
  if (!facts.request.userApproved || greenHeld(c, first)) return view;
  const held = { ...view, confirming: true };
  return first && facts.now >= first.at + CONFIRM_GREEN_MS ? { ...held, refresh: true } : held;
}

function describePr(facts: FinishFacts, pr: NonNullable<FinishFacts['pr']>): FinishView {
  // The card's badge names the PR, so a status that needs no subject leaves it out.
  const name = `PR #${pr.number}`;
  if (pr.onOtherBranch)
    return { kind: 'blocked', text: `${name} is on another branch; choose how to finish.` };
  const c = pr.checks;
  // Merged at any head, e.g. after GitHub's "Update branch": the finish is done.
  if (c?.merged) return { kind: 'merged', text: `${name} is merged` };
  // GitHub had the requested commit at request time, so a newer report of another head
  // means the PR moved on, e.g. through "Update branch"; waiting would never end.
  if (
    c &&
    c.headSha !== facts.request.headSha &&
    Date.parse(c.checkedAt) > facts.request.requestedAt
  )
    return { kind: 'stale', text: `${name} has new commits since the agent asked` };
  if (!c || c.headSha !== facts.request.headSha)
    return { kind: 'waiting', text: `Waiting for GitHub to report ${name}`, refresh: true };
  // Before CI: GitHub runs none on a conflicted branch, and no CI result can merge it.
  if (c.mergeable === 'CONFLICTING')
    return { kind: 'blocked', text: `${name} has conflicts with its base branch`, conflicts: true };
  const noCi = c.overall === 'none' && facts.now - facts.request.requestedAt >= NO_CI_GRACE_MS;
  if (c.overall === 'none' && !noCi)
    return { kind: 'waiting', text: 'Waiting for CI to start', refresh: true };
  const status = prBoardStatus(noCi ? { ...c, overall: 'success' } : c);
  // CI that registers late could still come, so only the user decides there is none.
  if (status?.kind === 'ready' && noCi)
    return { kind: 'ready', text: 'No CI checks', needsClick: true };
  if (status?.kind === 'ready')
    return confirmGreen(facts, c, { kind: 'ready', text: 'All checks passed' });
  if (status?.kind === 'failed') {
    const view: FinishView = { kind: 'failed', text: 'CI failed' };
    // UNSTABLE: only checks the repository does not require failed, so GitHub allows the merge.
    // It also allows one a reviewer objects to, which failed CI must not hide.
    const reviewed = !c.reviewDecision || c.reviewDecision === 'APPROVED';
    return c.mergeStateStatus === 'UNSTABLE' && !c.isDraft && reviewed
      ? { ...view, next: 'Open Finish to see why, or merge anyway.', overridable: true }
      : view;
  }
  // The regular PR watcher can pause while the window is hidden.
  if (status?.kind === 'running') return { kind: 'waiting', text: 'CI running', refresh: true };
  if (mergeStateUnknown(c))
    return { kind: 'waiting', text: 'GitHub is checking whether it can merge', refresh: true };
  const label = (status?.label ?? 'Cannot merge yet').replace(/^CI passed · /, '');
  return { kind: 'blocked', text: label };
}

const LOCAL: Record<FinishVerify, FinishView> = {
  none: { kind: 'ready', text: 'Merges locally; this project has no verify command' },
  passed: { kind: 'ready', text: 'Verify passed on this commit' },
  queued: { kind: 'waiting', text: 'Verify queued', queued: true },
  running: { kind: 'waiting', text: 'Verify running' },
  failed: {
    kind: 'blocked',
    text: 'Verify failed on this commit',
    next: 'Open Finish to see why, or merge anyway.',
    overridable: true,
  },
  'not-run': {
    kind: 'blocked',
    text: 'Verify has not run on this commit',
    next: 'Open Finish to run it, or merge anyway.',
    overridable: true,
  },
};

/** Names up to three files, so a long list does not stretch the card. */
function conflictText({ base, files }: FinishConflicts): string {
  const shown =
    files.length <= 3
      ? files.join(', ')
      : `${files.slice(0, 2).join(', ')} and ${files.length - 2} more files`;
  return `Conflicts with ${base} in ${shown}`;
}

/** The card's state, most decisive fact first. */
export function describeFinish(facts: FinishFacts): FinishView {
  if (facts.merging) {
    // Kept while merging, so the card's "Merge anyway" does not go and move its neighbours.
    const { overridable } = describeFinish({ ...facts, merging: false });
    return { kind: 'merging', text: 'Merging…', ...(overridable && { overridable }) };
  }
  if (facts.headSha && facts.headSha !== facts.request.headSha)
    return { kind: 'stale', text: 'New commits since the agent asked' };
  if (facts.otherOpenPrs > 0)
    return { kind: 'blocked', text: 'This task has more than one open pull request' };
  if (facts.pr) return describePr(facts, facts.pr);
  // Before verify: a passing run does not make the merge go through.
  if (facts.conflicts)
    return { kind: 'blocked', text: conflictText(facts.conflicts), conflicts: true };
  return LOCAL[facts.verify];
}

/**
 * Runtime-only state of a task's request: a merge under way, why the last one
 * stopped, or the first green report an approved merge waits to see confirmed.
 */
export interface FinishRuntime {
  merging?: boolean;
  /** The user stopped it; a local merge that has not begun yet then does not. */
  cancelling?: boolean;
  /** Identifies a repeat of the agent's local request, independent of later card clicks. */
  localRequestKey?: string;
  note?: string;
  /** The note says why the last merge failed, rather than that GitHub only queued it. */
  failed?: boolean;
  /** The last merge stopped on conflicts with the base, so merging again would too. */
  conflicts?: boolean;
  /** The last merge stopped on uncommitted changes in the checkout it would land in. */
  target?: MergeTargetChanges;
  // Kept while CI runs again on the same commit: a later green report with as
  // many checks is still the second look, e.g. after a slow check registered.
  firstGreen?: FirstGreen;
}

const [runtime, setRuntime] = createStore<Record<string, FinishRuntime>>({});
const [now, setNow] = createSignal(Date.now());

export function finishRuntime(taskId: string): FinishRuntime {
  return runtime[taskId] ?? {};
}

/** Replaces the task's runtime state; `{}` clears it. */
export function setFinishRuntime(taskId: string, value: FinishRuntime): void {
  setRuntime(
    produce((s) => {
      s[taskId] = value;
    }),
  );
}

/** Remembers the task's current PR report as the first green one, unless one is already kept. */
export function noteFirstGreen(taskId: string): void {
  const c = getPrChecks(taskId);
  const current = finishRuntime(taskId);
  if (!c || current.firstGreen) return;
  setFinishRuntime(taskId, {
    ...current,
    firstGreen: { at: Date.parse(c.checkedAt), checks: c.checks.length },
  });
}

/** The clock the watcher ticks, for ages on the card. */
export function finishClock(): number {
  return now();
}

/** Advances the clock the no-CI grace and the green confirmation are measured on; the watcher calls it. */
export function tickFinishClock(): void {
  setNow(Date.now());
}

/** The finish a task's agent asked for, if one waits. */
export function finishRequest(taskId: string): TaskFinishRequest | undefined {
  return Object.hasOwn(store.tasks, taskId) ? store.tasks[taskId]?.finishRequest : undefined;
}

function verifyState(task: Task, headSha: string): FinishVerify {
  const check = getTaskChecks(task.id).find((c) => c.id === VERIFY_CHECK_ID);
  if (!check) return 'none';
  if (task.verificationRun?.status === 'running')
    return task.verificationRun.queued ? 'queued' : 'running';
  const run = reusableVerifyRun(task.verificationRun, check, headSha);
  if (!run) return 'not-run';
  return run.status === 'passed' ? 'passed' : 'failed';
}

function primaryPr(task: Task): FinishFacts['pr'] {
  const url = taskPrUrl(task);
  if (!url || closedPrimaryPrUrl(task.id) === url) return undefined;
  const checks = getPrChecks(task.id);
  const onOtherBranch = !!checks?.headRefName && checks.headRefName !== task.branchName;
  return { number: Number(parseGitHubUrl(url)?.number), checks, onOtherBranch };
}

/** Whether git merges the task, whoever began that: the card, the Finish dialog or a phone. */
export function mergesLocally(taskId: string): boolean {
  return taskGitWork(taskId).includes('merge');
}

/** The card's state for a task's waiting request; undefined without one. */
export function finishView(taskId: string): FinishView | undefined {
  const request = finishRequest(taskId);
  const task = store.tasks[taskId];
  if (!request || !task) return undefined;
  const git = store.taskGitStatus[taskId];
  const pr = primaryPr(task);
  const view = describeFinish({
    request,
    now: now(),
    // A status read before the request may predate the requested commit.
    headSha:
      (git && !git.error && git.refreshedAt > request.requestedAt && git.head_sha) || undefined,
    merging: finishRuntime(taskId).merging === true || mergesLocally(taskId),
    firstGreen: finishRuntime(taskId).firstGreen,
    otherOpenPrs: getTaskExtraPrs(taskId).filter(
      (pr) => !getPrChecks(extraPrWatchId(taskId, pr.url))?.merged,
    ).length,
    pr,
    verify: verifyState(task, request.headSha),
    conflicts: finishConflicts(taskId, request),
  });
  return pr ? { ...view, prNumber: pr.number } : view;
}
