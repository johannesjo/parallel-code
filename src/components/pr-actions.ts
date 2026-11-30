import { createEffect, createResource, createSignal, on, untrack } from 'solid-js';
import { parseGitHubUrl } from '../lib/github-url';
import { errMessage } from '../lib/log';
import {
  getPullRequestDetails,
  markPullRequestReadyForTask,
  mergePullRequestForTask,
  refreshPrChecks,
  stageFailedChecksPrompt,
  stageReviewFeedbackPrompt,
} from '../store/github';
import { getPrChecks, searchTaskPrs, type TaskPrSearch } from '../store/store';
import type { PrMergeMethod, PullRequestDetails } from '../ipc/types';
import type { Task } from '../store/types';

export type PrBusy = 'fix-ci' | 'review' | 'merge' | 'ready' | null;
export type PrMergeOutcome = 'merged' | 'queued' | 'failed';

export const PR_METHOD_LABELS: Record<PrMergeMethod, string> = {
  squash: 'Squash and merge',
  merge: 'Create a merge commit',
  rebase: 'Rebase and merge',
};

/** Footer wording: the action on the PR, where the select wording would read oddly. */
export const PR_MERGE_ACTIONS: Record<PrMergeMethod, string> = {
  squash: 'Squash and merge',
  merge: 'Merge',
  rebase: 'Rebase and merge',
};

/** The task's pull request URL, from its own PR link or a PR it was started from. */
export function taskPrUrl(task: Task): string | undefined {
  return [task.prUrl, task.githubUrl].find((url) => {
    const parsed = url ? parseGitHubUrl(url) : null;
    return parsed?.type === 'pull' && !!parsed.number;
  });
}

/** GitHub withholds the merge until required reviews or checks pass; admins may bypass it. */
export const prIsBlocked = (pr: PullRequestDetails): boolean => pr.mergeStateStatus === 'BLOCKED';

/**
 * Why merging is not offered, or null when GitHub may accept it. With
 * `bypass`, branch protection is left for GitHub to waive (`--admin`); with
 * `allowDraft`, the merge marks a draft ready for review first.
 */
export function prMergeBlocker(
  pr: PullRequestDetails,
  { bypass = false, allowDraft = false } = {},
): string | null {
  if (pr.state === 'MERGED') return 'Already merged.';
  if (pr.state === 'CLOSED') return 'The pull request is closed.';
  if (pr.isDraft && !allowDraft)
    return 'Draft pull requests cannot be merged. Mark it ready for review first.';
  if (pr.mergeable === 'CONFLICTING') return 'The branch has conflicts with its base branch.';
  if (pr.mergeStateStatus === 'BEHIND')
    return 'The branch must be updated with its base branch first.';
  if (prIsBlocked(pr) && !bypass) {
    return 'GitHub blocks merging until required reviews or checks pass.';
  }
  if (pr.mergeMethods.length === 0) return 'The repository allows no merge method you can use.';
  if (!pr.headRefOid) return 'GitHub did not report the head commit; reopen to retry.';
  return null;
}

interface PrActionsProps {
  open: boolean;
  task: Task;
  prUrl: string | undefined;
}

/** A task's PR details plus the actions that merge it or feed GitHub feedback to the agent. */
export function createPrActions(props: PrActionsProps) {
  const [busy, setBusy] = createSignal<PrBusy>(null);
  const [error, setError] = createSignal('');
  const [info, setInfo] = createSignal('');
  const [method, setMethod] = createSignal<PrMergeMethod | null>(null);
  const [details, { refetch }] = createResource(
    () => (props.open ? props.prUrl : undefined),
    (url) => getPullRequestDetails(url),
  );
  // Reading an errored resource throws; callers show `details.error` instead.
  const pr = () => (details.error ? undefined : details());
  const chosenMethod = () => method() ?? pr()?.mergeMethods[0];

  createEffect(
    on(
      () => props.open,
      (open) => {
        if (!open) return;
        setError('');
        setInfo('');
        setMethod(null);
      },
    ),
  );

  function begin(kind: Exclude<PrBusy, null>) {
    setBusy(kind);
    setError('');
    setInfo('');
  }

  /** Resolves true when a prompt was staged in the task input. */
  async function stage(kind: 'fix-ci' | 'review'): Promise<boolean> {
    const url = props.prUrl;
    if (!url) return false;
    begin(kind);
    try {
      const stageFn = kind === 'fix-ci' ? stageFailedChecksPrompt : stageReviewFeedbackPrompt;
      const number = pr()?.number ?? Number(parseGitHubUrl(url)?.number ?? 0);
      if (await stageFn(props.task.id, { number, url })) return true;
      setInfo(kind === 'fix-ci' ? 'No failed checks found.' : 'No open review feedback found.');
    } catch (err) {
      setError(errMessage(err));
    } finally {
      setBusy(null);
    }
    return false;
  }

  /** Why the PR, now out of draft, still cannot merge; draft state can hide a block. */
  async function markReadyForMerge(url: string, admin: boolean): Promise<string | null> {
    await markPullRequestReadyForTask(props.task.id, url);
    // A failed fetch resolves with the resource in error, so `pr()` is undefined.
    await refetch();
    const ready = pr();
    return ready ? prMergeBlocker(ready, { bypass: admin }) : 'Reopen to retry.';
  }

  async function merge(admin = false): Promise<PrMergeOutcome> {
    const chosen = chosenMethod();
    const current = pr();
    if (!chosen || !current || !props.prUrl) return 'failed';
    begin('merge');
    let markedReady = false;
    try {
      // GitHub refuses to merge drafts, so a merge of one takes it out of draft first.
      if (current.isDraft) {
        const blocker = await markReadyForMerge(props.prUrl, admin);
        markedReady = true;
        if (blocker) throw new Error(blocker);
      }
      const merged = await mergePullRequestForTask(props.task.id, {
        prUrl: props.prUrl,
        method: chosen,
        headSha: current.headRefOid,
        ...(admin ? { admin } : {}),
      });
      return merged ? 'merged' : 'queued';
    } catch (err) {
      const message = errMessage(err);
      setError(markedReady ? `Marked ready for review, but not merged: ${message}` : message);
      // The merge state right after `gh pr ready` may be stale; show the block that stopped it.
      if (markedReady) await refetch();
      return 'failed';
    } finally {
      setBusy(null);
    }
  }

  async function markReady(): Promise<void> {
    const url = props.prUrl;
    if (!url) return;
    begin('ready');
    try {
      await markPullRequestReadyForTask(props.task.id, url);
      // Stay busy until the refetch lands, so the merge never acts on the draft state.
      await refetch();
    } catch (err) {
      setError(errMessage(err));
    } finally {
      setBusy(null);
    }
  }

  return {
    details,
    pr,
    refetch,
    busy,
    error,
    info,
    method: chosenMethod,
    setMethod,
    stage,
    merge,
    markReady,
  };
}

interface FinishPrProps {
  open: boolean;
  task: Task;
  /** Worktree HEAD: undefined while loading, null when unreadable. */
  headSha: () => string | null | undefined;
}

/**
 * Decides whether Finish merges locally or through the task's open PR, and
 * why the PR merge is unavailable. An open PR is the only path: a local merge
 * would leave it open with its review bypassed. So Finish also looks the
 * branch's PR up before offering a local merge.
 */
export function createFinishPr(props: FinishPrProps) {
  const actions = createPrActions({
    get open() {
      return props.open;
    },
    get task() {
      return props.task;
    },
    get prUrl() {
      return taskPrUrl(props.task);
    },
  });
  // Opts out of a merged PR that misses local commits, or of a PR search that failed.
  const [mergeLocally, setMergeLocally] = createSignal(false);
  // 'checking' until this opening's PR search answers.
  const [prSearch, setPrSearch] = createSignal<TaskPrSearch | 'checking'>('checking');
  let searchRun = 0;
  const searchPrs = (): void => {
    const run = ++searchRun;
    setPrSearch('checking');
    void searchTaskPrs(props.task.id).then((result) => {
      if (run === searchRun) setPrSearch(result);
    });
  };
  // GitHub confirmed the merge; a refetch that fails or lags must not reopen
  // the local merge path for an already merged branch.
  const [mergedHere, setMergedHere] = createSignal(false);
  // Opt-in per opening, so a bypass is never carried over unseen.
  const [bypassProtection, setBypassProtection] = createSignal(false);
  createEffect(() => {
    if (!props.open) return;
    setMergeLocally(false);
    setMergedHere(false);
    setBypassProtection(false);
    untrack(searchPrs);
    // The dialog fetches its own details; this poll lets the board learn of a
    // merge made in the browser too, instead of at the next settled refresh.
    untrack(() => {
      if (taskPrUrl(props.task)) refreshPrChecks(props.task.id);
    });
  });
  // A new head is unseen code, and a block that lifts and returns may be a
  // different rule; either way the bypass must be confirmed again.
  createEffect(
    on(
      () => {
        const pr = actions.pr();
        return `${pr?.headRefOid}:${pr ? prIsBlocked(pr) : false}`;
      },
      () => setBypassProtection(false),
      { defer: true },
    ),
  );

  const number = () => {
    const url = taskPrUrl(props.task);
    return actions.pr()?.number ?? (url ? Number(parseGitHubUrl(url)?.number) : undefined);
  };
  const merged = () =>
    mergedHere() || actions.pr()?.state === 'MERGED' || Boolean(getPrChecks(props.task.id)?.merged);
  /** Why the PR cannot carry this task's work, so Finish merges locally. */
  const localReason = (): string | undefined => {
    const pr = actions.pr();
    if (pr?.state === 'CLOSED') return `PR #${pr.number} is closed, so this merges locally.`;
    // Push updates only this task's branch, so a PR on another branch, such as
    // a contributor's PR the task started from, carries the work only while its
    // head is the worktree's HEAD. An open PR's merge waits on a loading HEAD in
    // its blocker; a merged one would offer Close task at once, so it waits here.
    // An unreadable HEAD cannot vouch for the PR.
    const head = props.headSha();
    const awaitsHead = head === undefined && pr?.state === 'OPEN';
    if (
      pr?.headRefName &&
      pr.headRefName !== props.task.branchName &&
      !awaitsHead &&
      head !== pr.headRefOid
    ) {
      return `PR #${pr.number} is on ${pr.headRefName}, not this task's branch, so this merges locally.`;
    }
    return undefined;
  };
  /** Which flow the Finish footer runs. A PR that fails to load stays the flow, never a local merge. */
  const mode = (): 'local' | 'pr' | 'merged' => {
    if (!taskPrUrl(props.task)) return 'local';
    // Another branch's PR merging says nothing about this task's own commits.
    if (localReason()) return 'local';
    if (merged()) return mergeLocally() ? 'local' : 'merged';
    // An unloadable PR cannot merge on GitHub either; going local takes an explicit choice.
    if (actions.details.error && mergeLocally()) return 'local';
    return 'pr';
  };

  /** Why a local merge waits: the branch may have a PR the app does not know of yet. */
  const localBlocker = (): string | undefined => {
    if (mode() !== 'local' || mergeLocally()) return undefined;
    if (prSearch() === 'checking') return 'Checking GitHub for a pull request…';
    if (prSearch() === 'failed') return 'Could not check GitHub for a pull request.';
    return undefined;
  };

  /** The PR head is not the worktree HEAD, so CI and a merge would miss local commits. */
  const headDiffers = (): boolean => {
    const head = props.headSha();
    const pr = actions.pr();
    return Boolean(head && pr && head !== pr.headRefOid);
  };

  /** Bypass applies only while GitHub still blocks; a PR that became mergeable merges normally. */
  const bypassing = (): boolean => {
    const pr = actions.pr();
    return bypassProtection() && !!pr && prIsBlocked(pr);
  };

  /** Why merging is unavailable; `asIs` merges the PR at its own head, local commits aside. */
  const blocker = (asIs = false): string | undefined => {
    const pr = actions.pr();
    if (!pr) {
      return actions.details.error
        ? 'Could not load the pull request.'
        : 'Checking the pull request…';
    }
    const github = prMergeBlocker(pr, { bypass: bypassing(), allowDraft: true });
    if (github) return github;
    if (asIs) return undefined;
    if (props.headSha() === undefined) return 'Checking the branch…';
    // Merging is pinned to the PR head, so local commits would be left behind.
    if (headDiffers()) {
      return "The PR is not at this worktree's latest commit. Push the branch first.";
    }
    return undefined;
  };

  async function merge(): Promise<PrMergeOutcome> {
    const outcome = await actions.merge(bypassing());
    if (outcome === 'merged') setMergedHere(true);
    return outcome;
  }

  return {
    ...actions,
    merge,
    number,
    mode,
    localReason,
    localBlocker,
    prSearch,
    searchPrs,
    headDiffers,
    blocker,
    mergeLocally,
    setMergeLocally,
    bypassProtection,
    setBypassProtection,
    bypassing,
  };
}

export type FinishPr = ReturnType<typeof createFinishPr>;
