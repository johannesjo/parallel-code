import type { TriageKind, TriageSort } from '../shared/github-triage.js';
export type PtyOutput =
  | { type: 'Data'; data: Uint8Array } // raw terminal bytes
  | {
      type: 'Exit';
      data: { exit_code: number | null; signal: string | null; last_output: string[] };
    };

export interface AgentDef {
  id: string;
  name: string;
  command: string;
  args: string[];
  resume_args: string[];
  skip_permissions_args: string[];
  description: string;
  available?: boolean;
  /** Per-agent override for the stability-check delay (ms) used before auto-sending
   *  the initial prompt.  Agents with multi-step init dialogs need a longer wait. */
  prompt_ready_delay_ms?: number;
  /** CLI flag used to pass an MCP config path to this agent. Omit when unsupported. */
  mcp_config_flag?: string;
  /** Flags one pane adds to every launch, set by "Resume with flags…". Only
   *  ever set on a pane's own copy of the def, never on the shared defaults. */
  extra_args?: string[];
}

export interface CreateTaskResult {
  id: string;
  branch_name: string;
  worktree_path: string;
}

export interface SymlinkCandidate {
  name: string;
  isDefault: boolean;
}

/** Legacy name used by renderer IPC consumers. */
export type GitIgnoredEntry = SymlinkCandidate;

export interface ChangedFile {
  path: string;
  /** Original path when Git reports a rename or copy. */
  previous_path?: string;
  lines_added: number;
  lines_removed: number;
  status: string;
  committed: boolean;
}

export type UncommittedFile = Pick<ChangedFile, 'path' | 'previous_path' | 'status'>;

export interface CoverageMetricSummary {
  total: number;
  covered: number;
  skipped: number;
  pct: number;
}

export interface CoverageFileSummary {
  path: string;
  lines: CoverageMetricSummary;
  statements: CoverageMetricSummary;
  functions: CoverageMetricSummary;
  branches: CoverageMetricSummary;
}

export interface CoverageSummary {
  /** Identifies a parsed report, including its checkout-relative source paths, for polling. */
  revision?: string;
  format: 'istanbul-summary' | 'lcov';
  generatedAt: string;
  reportPath: string;
  totals: Omit<CoverageFileSummary, 'path'>;
  files: Record<string, CoverageFileSummary>;
}

export interface WorktreeStatus {
  /** Actual commits ahead of the requested base, including merges. Absent when unchecked or unreadable. */
  has_commits_ahead?: boolean;
  /** Commits only the task's branch has, when asked for a task about to close whose worktree
   *  is on another branch or on none. */
  task_branch_commits?: number;
  has_committed_changes: boolean;
  has_uncommitted_changes: boolean;
  /** The files behind `has_uncommitted_changes`, when asked for a task about to close: what goes
   *  with its worktree. A moved file is there by both its names. Absent when unreadable. */
  uncommitted_files?: UncommittedFile[];
  current_branch: string | null;
  /** Resolved base branch (explicit or detected main); null when the worktree
   *  is unreadable. */
  base_branch: string | null;
  /** HEAD commit sha; lets consumers tell whether a verification run still
   *  describes the current tree. Absent from older senders, null when unreadable. */
  head_sha?: string | null;
  /** Lines added/removed by the branch's commits since the merge base.
   *  Absent from older senders and when unreadable. */
  lines_added?: number;
  lines_removed?: number;
  /** The checked-out branch on origin as of the last fetch or push. Absent
   *  without an origin, on a detached HEAD, and from older senders. */
  remote?: RemoteBranchState;
  /** With `remote: 'differs'`: commits only the branch has, and only origin has. */
  remote_divergence?: RemoteDivergence;
}

export type VerificationRunStatus =
  | 'running'
  | 'passed'
  | 'failed'
  | 'cancelled'
  | 'timed_out'
  | 'error';

/** One execution of a project's verify command inside a task worktree. */
export interface VerificationRun {
  command: string;
  status: VerificationRunStatus;
  /** Set while a `running` run still waits for a free slot. A flag rather than a
   *  status, so everything that treats a run as in flight covers it too. */
  queued?: boolean;
  exitCode: number | null;
  /** HEAD sha when the run started; null outside a git checkout. */
  headSha: string | null;
  /** True when the worktree had uncommitted changes when the run started. */
  dirty: boolean;
  /** HEAD and dirty state once the command ended. A difference from the start
   *  means the code changed during the run, so the result covers neither. */
  headShaAfter?: string | null;
  dirtyAfter?: boolean;
  startedAt: string;
  finishedAt: string | null;
  /** Bounded tail of combined stdout and stderr, ANSI stripped. */
  outputTail: string;
  /** Human-readable reason for `error`, `timed_out` and `cancelled`. */
  message?: string;
}

/** A check card's run: the verify run, plus what a JSON-mode check wrote. */
export interface CardCheckResult {
  run: VerificationRun;
  /** The object a JSON-mode check wrote, still to be checked against the card's slots. */
  output?: Record<string, unknown>;
  /** Why a passed JSON-mode run gave no usable output. */
  error?: string;
}

export interface ImportableWorktree {
  path: string;
  branch_name: string;
  has_committed_changes: boolean;
  has_uncommitted_changes: boolean;
  /** Sits where Parallel Code puts the worktrees it creates, so it is likely a
   *  lost task's; the import dialog then offers cleanup on close by default. */
  app_created: boolean;
}

export interface MergeStatus {
  /** 0 when `already_landed`: nothing the base gained needs bringing in. */
  main_ahead_count: number;
  conflicting_files: string[];
  /** Why conflicts with the base could not be checked, such as git older than
   *  2.38; `conflicting_files` is then empty and proves nothing. Absent when
   *  the check ran and from older senders. */
  conflicts_unknown?: string;
  base_branch: string;
  /** Every commit of the branch is on the base already, e.g. cherry-picked
   *  there, so there is nothing left to merge. Absent otherwise and from
   *  older senders. */
  already_landed?: boolean;
  /** Files both this branch and the base's newer commits changed, without a
   *  conflict. The branch's checks never ran against those base changes.
   *  Absent from older senders. */
  overlapping_files?: string[];
  /** The task branch on origin as of the last fetch or push: never pushed,
   *  at another commit than HEAD, or at HEAD. Absent without an origin, on a
   *  detached HEAD, and from older senders. */
  remote?: RemoteBranchState;
  /** With `remote: 'differs'`: commits only the branch has, and commits only
   *  origin's copy has. Absent otherwise, when they could not be counted, and
   *  from older senders. */
  remote_divergence?: RemoteDivergence;
  /** When the local copy of origin's branch was last fetched or pushed to,
   *  in ms. Absent when it never was, without an origin, and from older senders. */
  remote_seen_at?: number;
  /** The task's uncommitted files the base's newer commits changed too.
   *  Bringing the base in could not put them back cleanly. Absent when there
   *  are none and from older senders. */
  uncommitted_overlap?: string[];
  /** Files in the task's worktree that Git does not track and bringing the
   *  base in would overwrite, which it does without a word. Absent when there
   *  are none and from older senders. */
  ignored_overlap?: IgnoredOverlap;
  /** Uncommitted changes in the checkout the merge runs in, and those of them
   *  the merge changes too. A merge sets the first aside and refuses the
   *  second. Absent when that checkout is clean, with no ignored file in the
   *  merge's way, or was not asked about. */
  target_uncommitted?: MergeTargetChanges;
  /** The base has commits on neither its upstream nor this branch, and is
   *  behind its upstream. Absent otherwise and from older senders. */
  base_upstream?: BaseUpstreamDivergence;
}

/** What merging a task does to another open task on the same base. */
export interface MergeImpact {
  taskId: string;
  /** Files that would conflict only once this task merged; existing conflicts are left out. */
  newConflicts: string[];
  /** The other task's uncommitted files this task changes; merge-tree cannot see them. */
  uncommittedOverlap: string[];
  /** Why this task's conflicts could not be checked. */
  unknown?: string;
}

export interface MergeImpactResult {
  /** `unknown` when the check could not run at all, e.g. this task conflicts with its base. */
  status: 'ok' | 'unknown';
  reason?: string;
  /** Only tasks something happens to; the rest are left out. */
  impacts: MergeImpact[];
}

export interface BaseUpstreamDivergence {
  /** e.g. `origin/main`, as of the last fetch. */
  upstream: string;
  /** The base's commit when checked; a reset refuses if it moved since. */
  head: string;
  behind: number;
  local_count: number;
  /** The newest of the local commits, at most ten. */
  local_commits: { hash: string; subject: string }[];
  /** Files those commits touched whose content differs on the upstream. */
  differing_files: string[];
}

/** The ignored files that each way to bring the base in would overwrite. A folder of them ends with a slash. */
export interface IgnoredOverlap {
  rebase: string[];
  /** None that a rebase would not, but maybe fewer: it also goes to what comes in between. */
  merge: string[];
}

export interface MergeTargetChanges {
  path: string;
  files: string[];
  overlap: string[];
  /** Files there that Git ignores and the merge would overwrite, so it refuses. A folder of them
   *  ends with a slash. */
  ignored?: string[];
  /**
   * Why a merge never stashes these changes, whichever files they are in: a Docker
   * agent can write the checkout, a merge, rebase, cherry-pick or revert is under way
   * (possibly with no uncommitted files), or files have unresolved conflicts. Or why there is
   * no merge at all: the task's worktree belongs to another repository, which `path` then is.
   */
  blocked?: 'docker' | 'operation' | 'conflicts' | 'repository';
}

export type RemoteBranchState = 'unpushed' | 'differs' | 'pushed';

export interface RemoteDivergence {
  ahead: number;
  behind: number;
}

export interface DeleteTaskResult {
  /** Set when the project's teardown script did not pass; the worktree was removed anyway. */
  teardownWarning?: string;
  /**
   * Why a merged task's worktree and branch are still there, a sentence each: they hold
   * work the merge does not. Its agents were stopped to find out. Closing a task never sets it.
   */
  kept?: string[];
  /** Why a merged task's worktree or branch could not be removed. Closing a task fails instead. */
  removalWarning?: string;
}

export interface MergeResult {
  main_branch: string;
  lines_added: number;
  lines_removed: number;
  /** The task's commit that was merged; what its branch has beyond it is not in the merge. */
  merged_head: string;
  /** Why the task's worktree and branch cannot go, a sentence each: they hold work the merge
   *  does not. */
  kept?: string[];
  /** Set when the merge went through but something around it did not. */
  warning?: string;
}

/** Work in a task's worktree that a merge does not take, as the user was told of it when they
 *  chose to remove the worktree. */
export interface ShownWork {
  /** Uncommitted files. */
  files: string[];
  /** What `describeNestedWork` says about repositories inside it. */
  repositories: string[];
}

/**
 * Uncommitted changes in one of a task's extra folders, or why none can be
 * listed: the folder is gone, or it is not the root of a git repository.
 */
export type ExtraFolderChanges =
  | { kind: 'changes'; files: ChangedFile[] }
  | { kind: 'missing' }
  | { kind: 'not-git' };

/** A Git repository inside a task's worktree that the task's own repository does not track. */
export interface NestedRepo {
  /** Top-level folder name in the worktree. */
  name: string;
  /** Checked-out branch, or `HEAD` when detached. */
  branch: string;
  /** Behind a symlink: it lives elsewhere and outlasts the worktree. */
  linked?: boolean;
}

/** A repository inside a worktree with work that goes when the worktree is deleted. */
export interface NestedWork {
  /** Its folder in the worktree. */
  path: string;
  /** The repository around it tracks which of its commits is checked out. */
  submodule?: boolean;
  /** How many of its commits no remote has, how many stashes it holds, and its uncommitted files;
   *  null when git could not tell, or may not run there. */
  work: {
    commits: number;
    stashes: number;
    files: UncommittedFile[];
  } | null;
}

export interface FileDiffResult {
  diff: string;
  oldContent: string;
  newContent: string;
}

export interface CommitInfo {
  hash: string;
  /** Subject line. */
  message: string;
  /** Message after the subject; only filled when requested with `withBody`. */
  body?: string;
}

export type PrCheckBucket = 'pass' | 'fail' | 'pending' | 'skipping' | 'cancel';
export type PrChecksOverall = 'pending' | 'success' | 'failure' | 'none';
export type PrReviewDecision = 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED';

export interface PrCheckRun {
  name: string;
  bucket: PrCheckBucket;
}

export interface PrChecksUpdatePayload {
  taskId: string;
  /** Watcher the update belongs to: the task ID for the task's primary PR,
   *  another ID for an additional PR. */
  watchId: string;
  prUrl?: string;
  /** Actual GitHub merge time, not the time the watcher noticed it. */
  mergedAt?: string;
  overall: PrChecksOverall;
  /** Additive review metadata from GitHub. Absent for older senders and null
   *  when GitHub has no supported review decision. */
  isDraft?: boolean;
  reviewDecision?: PrReviewDecision | null;
  mergeable?: PrMergeable;
  /** GitHub's mergeStateStatus, as in PullRequestDetails. */
  mergeStateStatus?: string;
  passing: number;
  pending: number;
  failing: number;
  checks: PrCheckRun[];
  /** PR head commit the checks belong to. Absent before the first fetch. */
  headSha?: string;
  headRefName?: string;
  checkedAt: string;
  /** True when the main process has stopped watching this task (PR merged or
   *  closed). The renderer should drop its bookkeeping so a later restart of
   *  the watcher (e.g. PR reopened) goes through cleanly. */
  cleared: boolean;
  /** Set with `cleared` when the PR was merged rather than closed. Absent for
   *  older senders. */
  merged?: boolean;
}

/** An open PR of a task besides its primary one. */
export interface TaskExtraPr {
  url: string;
  /** Folder of the nested repository the PR belongs to; absent for the task's own repository. */
  repo?: string;
}

export interface BranchPrDetectionResult {
  url: string | null;
  /** The task's other open PRs: further PRs of its branch and PRs of its nested repositories. */
  extras?: TaskExtraPr[];
  /** Repositories whose PRs could not be listed: nested folder names, `.` for the task's own. */
  failedRepos?: string[];
  unavailable?: 'missing' | 'auth';
}

/** An open issue or pull request offered as a starting point for a task. */
export interface GitHubWorkItem {
  kind: 'issue' | 'pr';
  number: number;
  title: string;
  url: string;
  author: string;
  updatedAt: string;
  labels: string[];
  /** PR-only fields. */
  isDraft?: boolean;
  baseRefName?: string;
  isCrossRepository?: boolean;
}

export interface GitHubIssueDetails {
  number: number;
  title: string;
  body: string;
  url: string;
}

/** Repository issue browser data; full bodies are kept out of task prompts. */
export interface GitHubIssueSummary extends GitHubIssueDetails {
  kind: 'issue' | 'pr';
  baseRefName?: string;
  isCrossRepository?: boolean;
  issueType?: string;
  isDraft: boolean;
  commentCount: number;
  reactionCount: number;
  createdAt: string;
  state: 'open' | 'closed' | 'merged';
  author: string;
  updatedAt: string;
  labels: string[];
  assignees: string[];
}

export interface GitHubIssueQuery {
  kind: TriageKind;
  sort: TriageSort;
  author: string;
  search: string;
  state: 'open' | 'closed' | 'all';
  label: string;
  assignee: string;
  page: number;
}

export interface GitHubIssuePage {
  labels: string[];
  repository: string;
  items: GitHubIssueSummary[];
  total: number;
  hasMore: boolean;
  limited: boolean;
}

export interface GitHubIssueActivity {
  id: string;
  author: string;
  createdAt: string;
  event: string;
  body: string;
}

export interface GitHubIssueActivityPage {
  items: GitHubIssueActivity[];
  hasMore: boolean;
}

export type GitHubIssueChange =
  | { field: 'labels' | 'assignees'; values: string[] }
  | { field: 'state'; value: 'open' | 'closed'; reason?: 'completed' | 'not_planned' };

export interface CreatePrTaskResult extends CreateTaskResult {
  pr_url: string;
  base_branch: string;
}

export type PrMergeMethod = 'squash' | 'merge' | 'rebase';
export type PrMergeable = 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';

export interface PullRequestDetails {
  number: number;
  title: string;
  url: string;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  isDraft: boolean;
  mergeable: PrMergeable;
  /** GitHub's mergeStateStatus, e.g. CLEAN, BLOCKED, BEHIND, DIRTY, UNSTABLE. */
  mergeStateStatus: string;
  baseRefName: string;
  headRefName: string;
  /** Head commit; merging is pinned to it so later pushes are not merged unseen. */
  headRefOid: string;
  /** Repo-allowed merge methods, the viewer's default first. */
  mergeMethods: PrMergeMethod[];
  /** Whether the account gh is signed in as opened the PR; null when that is unknown. */
  authoredByViewer: boolean | null;
  /** When the PR was opened (ISO time); null when that is unknown. */
  createdAt: string | null;
}

export interface PrFailedCheck {
  name: string;
  url: string | null;
  /** Cleaned tail of the GitHub Actions job log, when one was available. */
  logTail: string | null;
}

interface PrFeedbackItem {
  /** GitHub's ID; empty when it did not send one. */
  id: string;
  author: string;
  body: string;
  /** Submitted by a person who can push to the repository. Anyone can comment on a
   *  public one, so nothing else may reach an agent before the user has read it. */
  trusted: boolean;
}

export interface PrReview extends PrFeedbackItem {
  state: string;
}

export interface PrReviewComment extends PrFeedbackItem {
  /** By the account that opened the PR, which is also the one agents reply from. */
  byPrAuthor: boolean;
}

export interface PrReviewThread {
  path: string;
  line: number | null;
  isOutdated: boolean;
  comments: PrReviewComment[];
}

export interface PrReviewFeedback {
  /** Non-empty summary bodies of submitted reviews. */
  reviews: PrReview[];
  /** Unresolved inline review threads. */
  threads: PrReviewThread[];
  /** GitHub has more threads than were fetched. */
  truncated: boolean;
}

export interface EslintQualityFinding {
  id: string;
  source: 'eslint';
  ruleId: string;
  category: 'maintainability';
  severity: 'error' | 'warning';
  location: {
    filePath: string;
    startLine: number;
    startColumn?: number;
    endLine?: number;
    endColumn?: number;
  };
  explanation: string;
}

export type EslintQualityResult =
  | { status: 'available'; findings: EslintQualityFinding[] }
  | { status: 'not-applicable' }
  | { status: 'unavailable'; message: string };

/** Agents whose subscription rate limits the app can read. */
export type UsageProvider = 'claude' | 'codex';

export interface UsageWindow {
  /** Percent of the window consumed, 0–100. */
  usedPercent: number;
  /** Unix ms when the window resets, null when the API omits it. */
  resetsAt: number | null;
}

export interface CreditUsage {
  /** Amount used in standard currency units (e.g. 2.12 for $2.12). */
  used: number;
  /** Spending limit in standard currency units, null if unlimited or not set. */
  limit: number | null;
  /** Currency code, e.g. "USD". */
  currency: string;
  /** Percent of limit used (0–100), null if limit is not set. */
  usedPercent: number | null;
}

export type UsageResult =
  | {
      status: 'ok';
      fiveHour: UsageWindow | null;
      sevenDay: UsageWindow | null;
      creditUsage?: CreditUsage | null;
      fetchedAt: number;
    }
  /** No subscription login to read — the status bar hides itself. */
  | { status: 'unavailable'; reason: string }
  /** Transient failure — the renderer keeps its last good snapshot. */
  | { status: 'error'; message: string };

/** One OS process in the resources panel. */
export interface ResourceProcess {
  pid: number;
  name: string;
  /** Percent of one CPU core; a busy multi-threaded process can exceed 100. */
  cpuPercent: number;
  /** Resident memory. */
  memoryBytes: number;
}

/**
 * An agent's or shell's process tree, what the app runs for a task outside its
 * agents (checks, scripts, servers), a document run, the app itself, or the
 * app's other subprocesses.
 */
export interface ResourceGroup {
  kind: 'agent' | 'shell' | 'task' | 'document-run' | 'app' | 'other';
  agentId: string | null;
  taskId: string | null;
  /** Set for kind 'document-run'. */
  documentRun?: { runId: string; documentPath: string };
  /** Includes `exitedCpuPercent`. */
  cpuPercent: number;
  memoryBytes: number;
  processes: ResourceProcess[];
  /**
   * Percent of one core used by commands in this group that exited since the
   * previous sample (hooks, short shell and test runs). Absent where the
   * platform cannot measure it (macOS).
   */
  exitedCpuPercent?: number;
}

export interface ResourceSnapshot {
  groups: ResourceGroup[];
  cpuCount: number;
  totalMemoryBytes: number;
  sampledAt: number;
}

export type UpdatePhase =
  | 'unsupported'
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'installing'
  | 'error';

export interface UpdateStatus {
  phase: UpdatePhase;
  /** Version this app is currently running. */
  currentVersion: string;
  /** Version offered by the latest check, when newer than `currentVersion`. */
  latestVersion: string | null;
  /** 0–100 while `phase` is `downloading`. */
  downloadPercent: number;
  /** Human-readable message when `phase` is `error`. */
  error: string | null;
}

/** This computer's Tailscale state, as Connect phone explains it. */
export type TailscaleState =
  | { state: 'running' }
  | { state: 'needs-login'; loginUrl: string | null }
  | { state: 'needs-approval' }
  | { state: 'stopped' }
  | { state: 'not-running' }
  | { state: 'not-installed' }
  | { state: 'unknown' };
