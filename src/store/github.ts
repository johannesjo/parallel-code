/** Renderer side of the GitHub integration: issue/PR lookups and PR actions for tasks. */
import { createSignal } from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import { saysGhLoggedOut } from '../../electron/shared/gh-login';
import { invoke } from '../lib/ipc';
import { errMessage, warn as logWarn } from '../lib/log';
import {
  buildFailedChecksPrompt,
  buildReviewFeedbackPrompt,
  hasReviewFeedback,
  buildIssuePrompt,
  buildPrTaskPrompt,
  buildIssueTriagePrompt,
  workItemTaskName,
} from '../lib/github-prompts';
import { setStore, store } from './core';
import { saveState } from './persistence';
import { toggleNewTaskPanel } from './navigation';
import { stageTaskPrompt } from './staged-prompt';
import type {
  GitHubIssueDetails,
  GitHubIssueSummary,
  GitHubIssueQuery,
  GitHubIssuePage,
  GitHubIssueActivityPage,
  GitHubIssueChange,
  GitHubWorkItem,
  PrFailedCheck,
  PrMergeMethod,
  PrReviewFeedback,
  PullRequestDetails,
} from '../ipc/types';

export function listGitHubWorkItems(
  projectRoot: string,
  search?: string,
): Promise<GitHubWorkItem[]> {
  return invoke<GitHubWorkItem[]>(IPC.ListGitHubWorkItems, { projectRoot, search });
}

export function getGitHubIssue(projectRoot: string, number: number): Promise<GitHubIssueDetails> {
  return invoke<GitHubIssueDetails>(IPC.GetGitHubIssue, { projectRoot, number });
}

export function getPullRequestDetails(prUrl: string): Promise<PullRequestDetails> {
  return invoke<PullRequestDetails>(IPC.GetPullRequestDetails, { prUrl });
}

/** Resolves true when GitHub confirms the merge; false when it is still pending. */
export async function mergePullRequestForTask(
  taskId: string,
  merge: { prUrl: string; method: PrMergeMethod; headSha: string; admin?: boolean },
): Promise<boolean> {
  const merged = await invoke<boolean>(IPC.MergePullRequest, merge);
  // Re-poll soon so the watcher sees the merge and drops the PR status.
  refreshPrChecks(taskId);
  return merged;
}

/** Takes the task's draft PR out of draft so it can be merged. */
export async function markPullRequestReadyForTask(taskId: string, prUrl: string): Promise<void> {
  await invoke(IPC.MarkPullRequestReady, { prUrl });
  // The PR chip shows Draft until the watcher polls again.
  refreshPrChecks(taskId);
}

/**
 * Opens a PR for the task's pushed branch and links it to the task, as a
 * printed `gh pr create` link would. `existed` means the branch already had
 * one, which is linked instead.
 */
export async function createPullRequestForTask(
  taskId: string,
  pr: { base: string; title: string; body: string; draft: boolean },
): Promise<{ url: string; existed: boolean }> {
  const task = store.tasks[taskId];
  if (!task) throw new Error('Task no longer exists');
  const created = await invoke<{ url: string; existed: boolean }>(IPC.CreatePullRequest, {
    worktreePath: task.worktreePath,
    head: task.branchName,
    ...pr,
  });
  linkPullRequestToTask(taskId, created.url);
  return created;
}

/** Makes `url` the task's PR, so Finish, the board and the checks watcher follow it. */
export function linkPullRequestToTask(taskId: string, url: string): void {
  if (!store.tasks[taskId]) return;
  setStore('tasks', taskId, 'prUrl', url);
  void saveState();
  refreshPrChecks(taskId);
}

/** Polls the task's PRs now; nothing was pushed, so their checks stay shown. */
export function refreshPrChecks(taskId: string): void {
  void invoke(IPC.RefreshPrChecksWatcher, { taskId, pushed: false }).catch((err: unknown) =>
    logWarn('github', 'Failed to refresh PR checks', { err: String(err) }),
  );
}

/** The "fix CI" prompt for a PR's failed checks, or null when nothing failed. */
export async function loadFailedChecksPrompt(pr: {
  number: number;
  url: string;
  repo?: string;
}): Promise<string | null> {
  const checks = await invoke<PrFailedCheck[]>(IPC.GetPrFailedChecks, { prUrl: pr.url });
  return checks.length === 0 ? null : buildFailedChecksPrompt(pr, checks);
}

/** Stages a "fix CI" prompt in the task's prompt input. Returns false when nothing failed. */
export async function stageFailedChecksPrompt(
  taskId: string,
  pr: { number: number; url: string; repo?: string },
): Promise<boolean> {
  const prompt = await loadFailedChecksPrompt(pr);
  if (prompt === null) return false;
  stagePrompt(taskId, prompt);
  return true;
}

export function getPrReviewFeedback(prUrl: string): Promise<PrReviewFeedback> {
  return invoke<PrReviewFeedback>(IPC.GetPrReviewFeedback, { prUrl });
}

/** Stages an "address review" prompt. Returns false when there is no open feedback. */
export async function stageReviewFeedbackPrompt(
  taskId: string,
  pr: { number: number; url: string },
): Promise<boolean> {
  const feedback = await getPrReviewFeedback(pr.url);
  if (!hasReviewFeedback(feedback)) return false;
  stagePrompt(taskId, buildReviewFeedbackPrompt(pr, feedback));
  return true;
}

// Prefilled rather than sent: GitHub content is untrusted, so the user reads
// and edits it before the agent sees it.
const stagePrompt = stageTaskPrompt;

/** Browser state is separate from the task composer and survives task handoff. */
export function openGitHubIssues(projectId: string | null): void {
  // One project page at a time.
  if (projectId) setStore('libraryProjectId', null);
  setStore('githubIssuesProjectId', projectId);
}

/** Opens the project's issue browser afresh, filtered to one label. */
export function openGitHubIssuesWithLabel(projectId: string, label: string): void {
  // Closing first remounts a page already open on this project, so it starts the new session.
  setStore('githubIssuesProjectId', null);
  setStore('githubIssuesLabel', label);
  setStore('githubIssuesProjectId', projectId);
}

/** The project's github.com repository (`owner/name`) as the GitHub CLI resolves it. */
export function resolveGitHubRepository(projectRoot: string): Promise<string> {
  return invoke<string>(IPC.ResolveGitHubRepository, { projectRoot });
}

// A failed check may be passing trouble (offline, gh logged out), so it is
// asked again once this old, on the next read.
const RECHECK_FAILED_MS = 60_000;
interface RepositoryCheck {
  onGitHub: boolean;
  askAgainAt: number;
}
// shortcut: a success is kept until restart, as a project's remote seldom
// changes and each check runs gh — invalidate per project if remotes get edited in the app.
const [repositoryChecks, setRepositoryChecks] = createSignal<Record<string, RepositoryCheck>>({});
const pendingRepositoryChecks = new Set<string>();

function askRepository(projectRoot: string): void {
  pendingRepositoryChecks.add(projectRoot);
  const record = (check: RepositoryCheck) => {
    pendingRepositoryChecks.delete(projectRoot);
    setRepositoryChecks((checks) => ({ ...checks, [projectRoot]: check }));
  };
  // A failure is an answer too: no gh, no remote, offline, or not github.com.
  void resolveGitHubRepository(projectRoot).then(
    () => record({ onGitHub: true, askAgainAt: Infinity }),
    (err: unknown) =>
      record({
        onGitHub: saysGhLoggedOut(errMessage(err)),
        askAgainAt: Date.now() + RECHECK_FAILED_MS,
      }),
  );
}

/**
 * Whether the folder is a github.com repository, as gh answers; undefined
 * while it is first asked. True as well while gh is logged out and cannot tell:
 * the GitHub page then says so and offers the login.
 */
export function isGitHubProject(projectRoot: string): boolean | undefined {
  const known = repositoryChecks()[projectRoot];
  const asked = pendingRepositoryChecks.has(projectRoot);
  if (!asked && (!known || Date.now() >= known.askAgainAt)) askRepository(projectRoot);
  return known?.onGitHub;
}

export function browseGitHubIssues(
  projectRoot: string,
  query: GitHubIssueQuery,
): Promise<GitHubIssuePage> {
  return invoke(IPC.BrowseGitHubIssues, { projectRoot, ...query });
}

export function readGitHubIssue(url: string): Promise<GitHubIssueSummary> {
  return invoke(IPC.ReadGitHubIssue, { url });
}

export function readGitHubIssueActivity(
  url: string,
  page: number,
): Promise<GitHubIssueActivityPage> {
  return invoke(IPC.ReadGitHubIssueActivity, { url, page });
}

export function updateGitHubIssue(
  url: string,
  change: GitHubIssueChange,
): Promise<GitHubIssueSummary> {
  return invoke(IPC.UpdateGitHubIssue, { url, ...change });
}

/** Never replace an already open composer or its unsent draft. */
export function startGitHubIssueTask(projectId: string, issue: GitHubIssueSummary): boolean {
  if (store.showNewTaskPanel) return false;
  setStore('newTaskPrefillPrompt', {
    projectId,
    name: workItemTaskName(issue),
    prompt: issue.kind === 'pr' ? buildPrTaskPrompt(issue) : buildIssuePrompt(issue),
    githubPr: issue.kind === 'pr' ? { ...issue, kind: 'pr' } : undefined,
    githubUrl: issue.url,
  });
  openGitHubIssues(null);
  toggleNewTaskPanel(true);
  return true;
}

/** Most items one triage or agent-list batch may hold. */
export const GITHUB_BATCH_LIMIT = 25;

export function startGitHubTriageTask(projectId: string, issues: GitHubIssueSummary[]): boolean {
  if (store.showNewTaskPanel || !issues.length || issues.length > GITHUB_BATCH_LIMIT) return false;
  setStore('newTaskPrefillPrompt', {
    projectId,
    name: `Triage ${issues.length} GitHub items`,
    prompt: buildIssueTriagePrompt(issues),
    githubUrl: null,
  });
  openGitHubIssues(null);
  toggleNewTaskPanel(true);
  return true;
}
