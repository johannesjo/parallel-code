import { createStore, produce, reconcile, unwrap } from 'solid-js/store';
import type { PrChecksOverall, PrChecksUpdatePayload, PrCheckRun, TaskExtraPr } from '../ipc/types';

export interface PrChecksState {
  overall: PrChecksOverall;
  isDraft?: boolean;
  reviewDecision?: PrChecksUpdatePayload['reviewDecision'];
  /** The PR was merged on GitHub; the main process no longer watches it. */
  merged?: boolean;
  /** When GitHub merged it. */
  mergedAt?: string;
  mergeable?: PrChecksUpdatePayload['mergeable'];
  /** GitHub's mergeStateStatus; undefined until a watcher reports one. */
  mergeStateStatus?: string;
  passing: number;
  pending: number;
  failing: number;
  checks: PrCheckRun[];
  headSha?: string;
  headRefName?: string;
  checkedAt: string;
}

/** A watcher update as stored state. */
export function checksFromUpdate(msg: Partial<PrChecksUpdatePayload>): PrChecksState {
  return {
    overall: msg.overall as PrChecksOverall,
    // Explicit: store writes shallow-merge, so an omitted flag would keep a
    // previous PR's `merged: true`.
    merged: false,
    isDraft: msg.isDraft === true,
    reviewDecision:
      msg.reviewDecision === 'APPROVED' ||
      msg.reviewDecision === 'CHANGES_REQUESTED' ||
      msg.reviewDecision === 'REVIEW_REQUIRED'
        ? msg.reviewDecision
        : null,
    mergeable:
      msg.mergeable === 'MERGEABLE' || msg.mergeable === 'CONFLICTING' ? msg.mergeable : 'UNKNOWN',
    mergeStateStatus: typeof msg.mergeStateStatus === 'string' ? msg.mergeStateStatus : undefined,
    passing: typeof msg.passing === 'number' ? msg.passing : 0,
    pending: typeof msg.pending === 'number' ? msg.pending : 0,
    failing: typeof msg.failing === 'number' ? msg.failing : 0,
    checks: Array.isArray(msg.checks) ? (msg.checks as PrCheckRun[]) : [],
    headRefName: typeof msg.headRefName === 'string' ? msg.headRefName : undefined,
    headSha: typeof msg.headSha === 'string' && msg.headSha ? msg.headSha : undefined,
    checkedAt: typeof msg.checkedAt === 'string' ? msg.checkedAt : new Date().toISOString(),
  };
}

// createStore gives fine-grained per-key reactivity: updating one task's state
// only re-runs accessors that read that task's key, not every PR-aware view.
// Keyed by watcher ID: the task ID for a task's primary PR, `extraPrWatchId`
// for its additional ones.
const [prChecks, setPrChecksStore] = createStore<Record<string, PrChecksState>>({});
// Not persisted: detection finds the open ones again shortly after startup.
const [extraPrs, setExtraPrsStore] = createStore<Record<string, TaskExtraPr[]>>({});

// Closed primary PRs by task, so their watcher is not restarted after every
// probe and the task's other PRs carry on without them. Not persisted either.
const [closedPrimaryPrs, setClosedPrimaryPrs] = createStore<Record<string, string>>({});

/** The task's primary PR URL if it closed without merging. */
export function closedPrimaryPrUrl(taskId: string): string | undefined {
  return closedPrimaryPrs[taskId];
}

/** Records the task's primary PR as closed; undefined forgets it, e.g. once reopened. */
export function markPrimaryPrClosed(taskId: string, url: string | undefined): void {
  if (unwrap(closedPrimaryPrs)[taskId] === url) return;
  setClosedPrimaryPrs(
    produce((s) => {
      if (url) s[taskId] = url;
      else delete s[taskId];
    }),
  );
}

/** Forgets every closed primary PR, as when PR watching stops. */
export function forgetClosedPrimaryPrs(): void {
  setClosedPrimaryPrs(reconcile({}));
}

// Tasks whose branch probe has listed their PRs since PR watching started:
// 'all' when every repository was listed, 'some' when one could not be. Until
// then a task may have open PRs nobody knows of yet, e.g. after a restart.
const [prsDetected, setPrsDetected] = createStore<Record<string, 'all' | 'some'>>({});

// Set once gh cannot probe branches: no probe will list further PRs then.
const [prDetectionUnavailable, setPrDetectionUnavailable] = createStore({ value: false });

/** Whether the task's PRs are as complete as probing can make them: listed by a
 *  branch probe since PR watching started, or no probe can run. */
export function taskPrsDetected(taskId: string): boolean {
  return prDetectionUnavailable.value || prsDetected[taskId] === 'all';
}

/** Whether a branch probe has listed the task's PRs at least in part since PR
 *  watching started, or no probe can run: PRs found from then on are new ones. */
export function taskPrsListed(taskId: string): boolean {
  return prDetectionUnavailable.value || prsDetected[taskId] !== undefined;
}

export function markPrDetectionUnavailable(): void {
  setPrDetectionUnavailable('value', true);
}

export function markTaskPrsDetected(taskId: string): void {
  if (unwrap(prsDetected)[taskId] === 'all') return;
  setPrsDetected(taskId, 'all');
}

/** Records a probe that could not list one of the task's repositories. */
export function markTaskPrsListed(taskId: string): void {
  if (unwrap(prsDetected)[taskId]) return;
  setPrsDetected(taskId, 'some');
}

/** Forgets which tasks were probed, as when PR watching stops. */
export function forgetTaskPrsDetected(): void {
  setPrsDetected(reconcile({}));
  setPrDetectionUnavailable('value', false);
}

/** Watcher ID of a task's additional PR; its checks are stored under this key. */
export function extraPrWatchId(taskId: string, url: string): string {
  return `${taskId}|${url}`;
}

/** A task's open PRs besides its primary one, e.g. those of its nested repositories. */
export function getTaskExtraPrs(taskId: string): TaskExtraPr[] {
  return extraPrs[taskId] ?? [];
}

export function setTaskExtraPrs(taskId: string, next: TaskExtraPr[]): void {
  const current = unwrap(extraPrs)[taskId] ?? [];
  const unchanged =
    current.length === next.length &&
    current.every((pr, i) => pr.url === next[i]?.url && pr.repo === next[i]?.repo);
  if (unchanged) return;
  setExtraPrsStore(
    produce((s) => {
      if (next.length > 0) s[taskId] = next;
      else delete s[taskId];
    }),
  );
}

/** Tasks that currently have additional PRs; read untracked. */
export function taskIdsWithExtraPrs(): string[] {
  return Object.keys(unwrap(extraPrs));
}

export function getPrChecks(taskId: string): PrChecksState | undefined {
  return prChecks[taskId];
}

export function setPrChecks(taskId: string, next: PrChecksState): void {
  setPrChecksStore(taskId, next);
}

export function removePrChecks(taskId: string): void {
  if (!(taskId in unwrap(prChecks))) return;
  setPrChecksStore(
    produce((s) => {
      delete s[taskId];
    }),
  );
}

/** The CI states a task's status glyph surfaces. Passing CI already shows as
 *  the green "Ready to merge" dot, so only running and failed runs appear here. */
export interface CiGlyphState {
  state: 'running' | 'failed';
  done: number;
  total: number;
  failing: number;
  /** Finished share of checks, 0–100. */
  progress: number;
}

export function getCiGlyphState(taskId: string): CiGlyphState | undefined {
  const c = prChecks[taskId];
  // A merged PR's last run no longer matters, even if it ended red.
  if (!c || c.merged) return undefined;
  if (c.overall !== 'pending' && c.overall !== 'failure') return undefined;
  const done = c.passing + c.failing;
  const total = done + c.pending;
  return {
    state: c.overall === 'pending' ? 'running' : 'failed',
    done,
    total,
    failing: c.failing,
    progress: total > 0 ? (done / total) * 100 : 0,
  };
}

/** GitHub's mergeStateStatus values in words, as the PR dialogs and board show them. */
export const MERGE_STATUS_LABELS: Record<string, string> = {
  BEHIND: 'Branch needs updating',
  BLOCKED: 'Merge requirements not met',
  CLEAN: 'Ready to merge',
  DIRTY: 'Conflicts to resolve',
  DRAFT: 'Draft',
  HAS_HOOKS: 'Repository checks required',
  UNKNOWN: 'Checking merge status',
  UNSTABLE: 'Some checks have not passed',
};

/** GitHub has not yet worked out whether the PR can merge, e.g. after its base moved. */
export function mergeStateUnknown(c: PrChecksState): boolean {
  return (
    c.mergeable === 'UNKNOWN' ||
    c.mergeable === undefined ||
    c.mergeStateStatus === 'UNKNOWN' ||
    c.mergeStateStatus === undefined
  );
}

/** CI is green and GitHub would take the merge as Finish offers it by default:
 *  no draft, conflict, outstanding review, or branch protection (BEHIND,
 *  BLOCKED) in the way, and GitHub has settled all of that. An admin can still
 *  bypass BLOCKED in Finish, but that is no routine merge to invite. */
export function isPrReadyToMerge(c: PrChecksState | undefined): boolean {
  return (
    !!c &&
    c.overall === 'success' &&
    !c.merged &&
    !c.isDraft &&
    !mergeStateUnknown(c) &&
    c.mergeable !== 'CONFLICTING' &&
    c.reviewDecision !== 'CHANGES_REQUESTED' &&
    c.reviewDecision !== 'REVIEW_REQUIRED' &&
    c.mergeStateStatus !== 'BEHIND' &&
    c.mergeStateStatus !== 'BLOCKED'
  );
}

/** The board lane a task's pull requests put it in. */
export type PullRequestsLane = 'needs' | 'pr' | 'ready';

/** A task's pull requests wait on you when GitHub says one of the open ones
 *  cannot merge as it is, or when all of them can; otherwise on CI or reviewers.
 *  Babysit sends CI failures and conflicts back to the agent, so `babysat`
 *  ones wait on it. Merged PRs are done, and a PR not reported yet keeps the task waiting. */
export function pullRequestsLane(
  all: readonly (PrChecksState | undefined)[],
  babysat: boolean,
): PullRequestsLane {
  const open = all.filter((c): c is PrChecksState => c !== undefined && !c.merged);
  if (open.length === 0) return 'pr';
  const blocked = (c: PrChecksState) =>
    // Babysit sends a conflict once running checks finish; green CI beside a
    // conflict is a stale run it does not act on.
    (c.mergeable === 'CONFLICTING' && !(babysat && c.overall !== 'success')) ||
    c.reviewDecision === 'CHANGES_REQUESTED';
  if (open.some(blocked)) return 'needs';
  if (!babysat && open.some((c) => c.overall === 'failure')) return 'needs';
  if (!all.includes(undefined) && open.every(isPrReadyToMerge)) return 'ready';
  return 'pr';
}

export type PrBoardStatusKind = 'merged' | 'ready' | 'blocked' | 'running' | 'failed';

/** What a board card says about its task's PR, most decisive state first. */
export function prBoardStatus(
  c: PrChecksState | undefined,
): { kind: PrBoardStatusKind; label: string } | null {
  if (!c) return null;
  if (c.merged) return { kind: 'merged', label: 'Merged' };
  if (isPrReadyToMerge(c)) return { kind: 'ready', label: 'Ready to merge' };
  // The watcher adds a failing check for conflicts, and GitHub runs no CI on a
  // conflicted branch; a lone failure is then the conflict, not the CI.
  if (c.overall === 'failure' && c.mergeable === 'CONFLICTING' && c.failing === 1)
    return { kind: 'blocked', label: 'Conflicts' };
  if (c.overall === 'failure') return { kind: 'failed', label: 'CI failed' };
  if (c.overall === 'pending') return { kind: 'running', label: 'CI running' };
  // Green CI held back by the PR itself: name what still stands in the way.
  if (c.overall === 'success') {
    if (c.mergeable === 'CONFLICTING') return { kind: 'blocked', label: 'CI passed · Conflicts' };
    if (c.isDraft) return { kind: 'blocked', label: 'CI passed · Draft' };
    if (c.reviewDecision === 'CHANGES_REQUESTED')
      return { kind: 'blocked', label: 'CI passed · Changes requested' };
    if (c.reviewDecision === 'REVIEW_REQUIRED')
      return { kind: 'blocked', label: 'CI passed · Review needed' };
    const state = mergeStateUnknown(c) ? 'UNKNOWN' : (c.mergeStateStatus ?? 'UNKNOWN');
    return { kind: 'blocked', label: `CI passed · ${MERGE_STATUS_LABELS[state] ?? state}` };
  }
  return null;
}
