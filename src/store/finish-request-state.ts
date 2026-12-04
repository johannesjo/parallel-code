/**
 * What a task's Finish card says about the agent's `request_finish`: whether
 * Merge is ready, what it waits for, or why the Finish dialog has to decide.
 * `describeFinish` is the pure rule; `finishView` gathers the facts reactively.
 */

import { createSignal } from 'solid-js';
import { createStore, produce } from 'solid-js/store';
import { VERIFY_CHECK_ID } from '../../electron/shared/checks';
import type { TaskFinishRequest } from '../../electron/shared/finish-request';
import { reusableVerifyRun } from '../lib/check-plan';
import { parseGitHubUrl } from '../lib/github-url';
import { getTaskChecks } from './check-suite-state';
import { store } from './core';
import {
  closedPrimaryPrUrl,
  extraPrWatchId,
  getPrChecks,
  getTaskExtraPrs,
  mergeStateUnknown,
  prBoardStatus,
  type PrChecksState,
} from './pr-checks-state';
import { taskPrUrl } from './task-prs';
import type { Task } from './types';

/** A PR whose checks GitHub has not reported this long after the request has no CI. */
export const NO_CI_GRACE_MS = 2 * 60_000;

export type FinishVerify = 'none' | 'passed' | 'running' | 'failed' | 'not-run';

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
  verify: FinishVerify;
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
}

function describePr(facts: FinishFacts, pr: NonNullable<FinishFacts['pr']>): FinishView {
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
  const noCi = c.overall === 'none' && facts.now - facts.request.requestedAt >= NO_CI_GRACE_MS;
  if (c.overall === 'none' && !noCi)
    return { kind: 'waiting', text: `${name}: waiting for CI to start`, refresh: true };
  const status = prBoardStatus(noCi ? { ...c, overall: 'success' } : c);
  // CI that registers late could still come, so only the user decides there is none.
  if (status?.kind === 'ready' && noCi)
    return { kind: 'ready', text: `${name}: no CI checks`, needsClick: true };
  if (status?.kind === 'ready') return { kind: 'ready', text: `${name}: all checks passed` };
  if (status?.kind === 'failed') return { kind: 'failed', text: `${name}: CI failed` };
  if (status?.kind === 'running') return { kind: 'waiting', text: `${name}: CI running` };
  if (mergeStateUnknown(c))
    return { kind: 'waiting', text: `${name}: GitHub is checking whether it can merge` };
  const label = (status?.label ?? 'cannot merge yet').replace(/^CI passed · /, '');
  return { kind: 'blocked', text: `${name}: ${label}` };
}

const LOCAL: Record<FinishVerify, FinishView> = {
  none: { kind: 'ready', text: 'Merges locally; this project has no verify command' },
  passed: { kind: 'ready', text: 'Verify passed on this commit' },
  running: { kind: 'waiting', text: 'Verify running' },
  failed: { kind: 'blocked', text: 'Verify failed on this commit' },
  'not-run': { kind: 'blocked', text: 'Verify has not run on this commit' },
};

/** The card's state, most decisive fact first. */
export function describeFinish(facts: FinishFacts): FinishView {
  if (facts.merging) return { kind: 'merging', text: 'Merging…' };
  if (facts.headSha && facts.headSha !== facts.request.headSha)
    return { kind: 'stale', text: 'New commits since the agent asked' };
  if (facts.otherOpenPrs > 0)
    return { kind: 'blocked', text: 'This task has more than one open pull request' };
  return facts.pr ? describePr(facts, facts.pr) : LOCAL[facts.verify];
}

/** Runtime-only state of a task's request: a merge under way, or why the last one stopped. */
export interface FinishRuntime {
  merging?: boolean;
  note?: string;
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

/** Advances the clock the no-CI grace is measured on; the watcher calls it. */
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
  if (task.verificationRun?.status === 'running') return 'running';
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
    merging: finishRuntime(taskId).merging === true,
    otherOpenPrs: getTaskExtraPrs(taskId).filter(
      (pr) => !getPrChecks(extraPrWatchId(taskId, pr.url))?.merged,
    ).length,
    pr,
    verify: verifyState(task, request.headSha),
  });
  return pr ? { ...view, prNumber: pr.number } : view;
}
