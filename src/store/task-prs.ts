import type { PrRefLike } from '../lib/github-prompts';
import { parseGitHubUrl } from '../lib/github-url';
import { headsWithin } from '../lib/pr-babysit';
import {
  closedPrimaryPrUrl,
  extraPrWatchId,
  getPrChecks,
  getTaskExtraPrs,
  isPrReadyToMerge,
  prBoardStatus,
  pullRequestsLane,
  type PrBoardStatusKind,
  type PrChecksState,
} from './pr-checks-state';
import { setStore, store } from './core';
import type { Task } from './types';

// Which PRs a task has and which of them its status describes. Kept apart from
// the PR watcher in pr-checks.ts so task status code can read it without a cycle.

function parsePrUrl(url: string | undefined): string | null {
  if (!url) return null;
  const parsed = parseGitHubUrl(url);
  if (!parsed || parsed.type !== 'pull' || !parsed.number) return null;
  return url;
}

/** The task's pull request URL, from its own PR link or a PR it was started from. */
export function taskPrUrl(task: Task): string | null {
  return parsePrUrl(task.prUrl) ?? parsePrUrl(task.githubUrl);
}

/**
 * Whether the task's worktree may hold code from outside that the user has not
 * vouched for: that of a pull request, or whatever was in one they imported.
 * Such code runs on the host only when they ask for it.
 */
export function holdsForeignCode(
  task: Pick<Task, 'githubUrl' | 'foreignCode' | 'externalWorktree'>,
): boolean {
  return (
    task.foreignCode === true ||
    task.externalWorktree === true ||
    parsePrUrl(task.githubUrl) !== null
  );
}

/** How many branches of closed tasks a project remembers. */
const KEPT_BRANCHES = 200;

/** Has the project remember that the branch of a task that leaves holds such code. */
export function rememberForeignBranch(task: Task): void {
  const index = store.projects.findIndex((project) => project.id === task.projectId);
  if (index < 0 || task.gitIsolation !== 'worktree' || !holdsForeignCode(task)) return;
  const others = store.projects[index].foreignBranches?.filter((name) => name !== task.branchName);
  // Set from the project: at its own path the array would be merged item by item.
  setStore('projects', index, {
    foreignBranches: [...(others ?? []), task.branchName].slice(-KEPT_BRANCHES),
  });
}

/** Whether what starts from `branch` holds such code: it is, or was, the branch of a task that does. */
export function isForeignBranch(projectId: string, branch: string | undefined): boolean {
  const name = branch?.replace(/^origin\//, '');
  if (!name) return false;
  const project = store.projects.find(({ id }) => id === projectId);
  return (
    !!project?.foreignBranches?.includes(name) ||
    Object.values(store.tasks).some(
      (task) =>
        // One without a worktree is on whatever branch the project has checked out.
        task.gitIsolation === 'worktree' &&
        task.projectId === projectId &&
        task.branchName === name &&
        holdsForeignCode(task),
    )
  );
}

/** A task's PRs, each with the watcher ID its checks are stored under: the
 *  primary one first, then its additional ones. A closed primary PR is left
 *  out: its checks are gone, and it no longer holds the task up. */
export function taskPrs(task: Task): { url: string; watchId: string; repo?: string }[] {
  const url = taskPrUrl(task);
  const primary = url && closedPrimaryPrUrl(task.id) !== url ? url : null;
  return [
    ...(primary ? [{ url: primary, watchId: task.id }] : []),
    ...getTaskExtraPrs(task.id).map((pr) => ({
      url: pr.url,
      watchId: extraPrWatchId(task.id, pr.url),
      ...(pr.repo ? { repo: pr.repo } : {}),
    })),
  ];
}

/** Whether the task has PRs of its own. A source link alone may point to the PR
 *  it reviews or builds on, from a separate branch. */
export function hasOwnPrs(task: Task): boolean {
  return (
    !!task.prUrl ||
    getTaskExtraPrs(task.id).length > 0 ||
    getPrChecks(task.id)?.headRefName === task.branchName
  );
}

/** The task's PRs not known to be merged. */
export function openTaskPrs(task: Task): ReturnType<typeof taskPrs> {
  return taskPrs(task).filter((pr) => getPrChecks(pr.watchId)?.merged !== true);
}

/** Whether the task has PRs of its own to merge and all of them can be merged now. */
export function taskPrsReady(task: Task): boolean {
  const open = openTaskPrs(task);
  return (
    hasOwnPrs(task) &&
    open.length > 0 &&
    open.every((pr) => isPrReadyToMerge(getPrChecks(pr.watchId)))
  );
}

/** A PR as the prompts about it name it; null for a URL without a number. */
export function prRef({ url, repo }: { url: string; repo?: string }): PrRefLike | null {
  const number = parseGitHubUrl(url)?.number;
  return number ? { number: Number(number), url, ...(repo ? { repo } : {}) } : null;
}

/** Head commits of the task's open PRs as one key; compare with `headsWithin`. */
export function taskPrHeads(task: Task): string {
  return openTaskPrs(task)
    .flatMap((pr) => getPrChecks(pr.watchId)?.headSha ?? [])
    .join(',');
}

/** Whether the user heard that the task's open PRs can be merged at their commits,
 *  and no trusted reviewer asked for a change since. */
export function toldPrsReady(task: Task): boolean {
  return headsWithin(taskPrHeads(task), task.prFollowUp?.readyHeads);
}

/** The checks of each of a task's PRs; undefined for a PR not reported yet. */
export function taskPrsChecks(task: Task): (PrChecksState | undefined)[] {
  return taskPrs(task).map((pr) => getPrChecks(pr.watchId));
}

/** A landing that needs review, or a landed result to review: it needs you
 *  whatever the task's PRs do. */
export function needsReviewAnyway(task: Task): boolean {
  return !!task.needsReview || task.landingState === 'landed_pending_review';
}

/**
 * Whether a finished task waits on its open PRs (CI, reviewers, Babysit) rather
 * than on you: one is still open and none needs you by the board's PR rules. A
 * PR not reported yet counts as open; once all have merged the result is yours
 * to review again.
 */
export function awaitsOpenPr(task: Task, babysat: boolean): boolean {
  if (needsReviewAnyway(task)) return false;
  const checks = taskPrsChecks(task);
  return checks.some((c) => !c?.merged) && pullRequestsLane(checks, babysat) !== 'needs';
}

// Lower is more urgent. A PR not reported yet ranks above ready ones: it keeps
// the task from being ready too.
const LEAD_RANK: Record<PrBoardStatusKind | 'unreported', number> = {
  failed: 0,
  blocked: 1,
  running: 2,
  unreported: 3,
  ready: 4,
  merged: 5,
};

/** The PR a task's status line describes: the open one that most needs
 *  attention, else a merged one; undefined for a task without PRs. */
export function taskLeadPr(task: Task): { url: string; watchId: string } | undefined {
  const rank = (watchId: string) =>
    LEAD_RANK[prBoardStatus(getPrChecks(watchId))?.kind ?? 'unreported'];
  let lead: { url: string; watchId: string } | undefined;
  for (const { url, watchId } of taskPrs(task)) {
    if (!lead || rank(watchId) < rank(lead.watchId)) lead = { url, watchId };
  }
  return lead;
}

/** The PR a task's card links: the one its status describes, else its own
 *  PR that closed unmerged, so the card still leads to it. */
export function taskLinkedPrUrl(task: Task): string | undefined {
  return taskLeadPr(task)?.url ?? taskPrUrl(task) ?? undefined;
}

/** Watcher ID of the PR a task's status describes; the task ID when it has none,
 *  where any checks would be stored. */
export function taskLeadWatchId(taskId: string): string {
  const task = store.tasks[taskId];
  return (task && taskLeadPr(task)?.watchId) ?? taskId;
}
