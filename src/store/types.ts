import type { PrBabysit } from '../lib/pr-babysit';
import type { PrFollowUp } from '../lib/pr-feedback';
import type { ProjectIconId } from '../lib/project-icon';
import type { ProjectChatSettings } from '../lib/project-chat';
import type { ProjectChatModels } from '../lib/project-chat-models';
import type { ProjectChatOutboxItem, StagedTaskReports } from '../lib/project-chat-outbox';
import type { ProjectSchedule } from '../lib/schedules';
import type { TeleportTarget } from '../lib/claude-session-url';
import type {
  CompletionRecord,
  SubtaskVerification,
} from '../../electron/shared/completion-report';
export type {
  SubtaskVerification,
  SubtaskVerificationCheck,
} from '../../electron/shared/completion-report';
import type {
  IntegrationPolicy,
  SessionCapabilities,
} from '../../electron/shared/delegation-types';
import type { AgentTourPayload } from '../../electron/shared/agent-tour';
import type { CanvasView } from '../../electron/shared/canvas-view';
import type { CanvasTaskLink, CanvasTaskSource } from '../lib/canvas-task-links';
import type {
  AgentDef,
  CreditUsage,
  UsageProvider,
  UsageWindow,
  VerificationRun,
  WorktreeStatus,
} from '../ipc/types';
import type { ChatPermissionMode, ChatSession } from '../../electron/shared/agent-chat-types';
import type { AskCodeProvider, ModelChoice } from '../../electron/shared/ask-code-models';
import type {
  SpBlockChoice,
  SpGrouping,
  SpPlacement,
  SpTag,
} from '../../electron/shared/super-productivity-blocks';
import type { BriefModelId, TaskNameModelId } from '../../electron/shared/task-name-model';
import type { CardDefinition, CardValues } from '../lib/cards';
import type { VizPage } from '../viz/types';
import type { TaskFacts } from '../lib/app-facts';
import type { PlanStep } from '../../electron/shared/agent-plan';
import type { CloseSuggestion } from '../../electron/shared/close-suggestion';
import type { TaskVisit } from '../lib/task-visit';
import type { TaskFinishItems } from '../lib/finish-items';
import type { TaskFinishRequest } from '../../electron/shared/finish-request';
import type { FinishedTurn } from '../lib/finished-turn';
import type { TaskSuggestion } from '../../electron/shared/task-suggestion';
import type { ReviewDismissal } from '../lib/review-summary';
import type { ReviewModelSettings } from '../lib/task-review';
import type { CheckSuite, ProjectCheck } from '../../electron/shared/checks';
import type { DockerSource } from '../lib/docker';
import type { LookPreset, AppearanceMode } from '../lib/look';
import type { ShellLayoutMode } from '../lib/shellLayout';
import type { KeyBinding } from '../lib/keybindings';
import type { FeatureHintId } from '../lib/feature-hints';
import type { CustomTheme } from '../lib/custom-theme';
import type { ReasoningProfile } from '../investigation/profiles';
import type { MindMapDocument } from '../graph/model';
import type { ReasoningWorkspace } from '../investigation/editing';

/** A user override for a binding: partial key/modifiers to apply, or null to unbind. */
export type KeybindingOverride = Partial<Pick<KeyBinding, 'key' | 'modifiers'>> | null;

export type GitIsolationMode = 'worktree' | 'direct' | 'none';

export interface StagedNotification {
  batchId: string;
  notificationIds: string[];
  text: string;
  autoFireAt: number;
  userEdited: boolean;
  hiddenCompletionCount?: number;
}

/** One batch of child updates as it was sent, whatever is staged since. */
export type SentChildUpdate = Pick<StagedNotification, 'batchId' | 'notificationIds' | 'text'>;

export type LandingState =
  | 'landing_escalated'
  | 'landing_failed'
  | 'landed_pending_review'
  | 'landed_cleanup_failed'
  | 'reviewed';

export interface LandedMetadata {
  taskId: string;
  taskName: string;
  coordinatorTaskId: string;
  targetBranch: string;
  landedCommit: string;
  landedAt: string;
  landedOrder: number;
  summary?: string;
  verification: SubtaskVerification;
}

export interface TaskGitStatusSnapshot extends WorktreeStatus {
  refreshedAt: number;
  error?: string;
  refreshing?: boolean;
  stale?: boolean;
}

export type TaskViewportVisibility = 'visible' | 'offscreen-left' | 'offscreen-right';

export interface VerifyPassRecord {
  command: string;
  headSha: string;
  finishedAt: string;
}

export interface TerminalBookmark {
  id: string;
  command: string;
}

/** A named dev server a task can start, stop and open in its browser preview. */
export interface RunCommand {
  id: string;
  name: string;
  command: string;
  /** Address to open in the preview; `$PARALLEL_CODE_PORT` is filled in per task. */
  url?: string;
}

/** How a saved include-list entry reaches a new worktree. */
export type WorktreeIncludeMode = 'symlink' | 'copy';

export interface WorktreeInclude {
  /** Root-level name in the main checkout, e.g. `node_modules` or `.env`. */
  name: string;
  mode: WorktreeIncludeMode;
}

export interface Project {
  allowPeerAccess?: boolean;
  id: string;
  name: string;
  path: string;
  color: string;
  /** Optional glyph shown instead of the color square, tinted with `color`. */
  icon?: ProjectIconId;
  /** Plain prefix ("task") or full pattern with {name}, {date}, {id}; default "task". */
  branchPrefix?: string;
  deleteBranchOnClose?: boolean; // default true if unset
  /** Branches kept from closed tasks that held code from outside (see `holdsForeignCode`). */
  foreignBranches?: string[];
  /**
   * Merging a task also closes it; default true if unset. Where deleteBranchOnClose is off,
   * a PR merge closes the task and keeps the branch, but a local merge leaves the task open.
   */
  closeTaskOnMerge?: boolean;
  defaultGitIsolation?: GitIsolationMode;
  defaultBaseBranch?: string;
  /** New tasks branch from the local base as is. Unset: the app fetches the
   *  base's upstream first and starts from it when the local base is behind. */
  startFromLocalBase?: boolean;
  /** Coverage artifact path relative to the repo root. */
  coverageReportPath?: string;
  /** Shell command the app runs in a task worktree to verify it (exit 0 = pass).
   *  Lives in app state on purpose: a repo file could make opening a hostile
   *  clone run arbitrary commands on the host. */
  verifyCommand?: string;
  /** Env vars for agents and shells in this project's tasks, sub-tasks
   *  included, and for the app's one-off agent calls there (cards, reviews,
   *  tours, code questions, task screens, chat), but not inside Docker
   *  containers. Values may be secrets: they stay out of logs and the phone
   *  API, and reach the main process only through `SetProjectAgentEnv`.
   *  Unset when the project has none. */
  agentEnv?: Record<string, string>;
  /** Checks the check suite runs besides the verify command. App state,
   *  for the same reason as `verifyCommand`. Named `evidence*` from before the
   *  rename; kept so saved projects load without a migration. */
  evidenceChecks?: ProjectCheck[];
  /** Run the verify command in the background after an agent turn that added
   *  commits. Only `false` is stored; unset means on. */
  verifyAutoRun?: boolean;
  /** Ids of the checks a review runs besides the reviewer. Unset until the
   *  user first picks; empty means the reviewer alone. */
  reviewChecks?: string[];
  terminalBookmarks?: TerminalBookmark[];
  /** Dev servers offered in each task's shell toolbar. App state, for the
   *  same reason as `verifyCommand`. */
  runCommands?: RunCommand[];
  /** Commands run in a visible terminal of each new worktree task, right
   *  after the worktree exists. App state, for the same reason as
   *  `verifyCommand`. Unset means no setup step at all. */
  worktreeSetupScript?: string;
  /** Commands run in a task's worktree before the app removes it. */
  worktreeTeardownScript?: string;
  /** Commands run headless in a task's worktree when the task is minimized
   *  with its agents stopped, e.g. to stop services it started. */
  worktreeSuspendScript?: string;
  /** Commands run headless in the worktree when a task the suspend script
   *  ran for is restored. */
  worktreeResumeScript?: string;
  /** Saved choice of git-ignored root entries to bring into new worktrees.
   *  Unset keeps the per-task picker with its built-in defaults. */
  worktreeIncludes?: WorktreeInclude[];
  /** Absolute paths of other folders, such as sibling repos, that new tasks'
   *  agents may also edit. They are not copied per task: every task that
   *  uses them edits the real folder. Unset when the project has none. */
  extraFolders?: string[];
  isGitRepo?: boolean; // undefined treated as true for backward compat
  tasksCollapsed?: boolean; // sidebar task group, defaults to expanded
  /** The sidebar shows the project's snoozed and minimized tasks; folded into one row by default. */
  restingTasksShown?: boolean;
  /** Listed first in the sidebar, the tiles and the command palette. Only `true` is stored. */
  favorite?: boolean;
  /** Document workspaces (experimental): a project whose surface is one
   *  rendered document rather than task terminals. Undefined means 'code'. */
  kind?: ProjectKind;
  /** Repo-relative path of the document a document project opens. */
  documentPath?: string;
  /** Quick edit: the original file this document project's private copy syncs
   *  to. The project path is then the copy's folder under the app's data. */
  quickEditSource?: string;
  /** A quick edit opened just to read or tweak a file: not listed under Documents
   *  and, once closed, deleted unless it holds work of its own. */
  quickEditTransient?: boolean;
  /**
   * When the document was last opened (epoch ms); orders the Documents list.
   * Named for quick edits, which had it first; persisted, so the name stays.
   */
  quickEditOpenedAt?: number;
  /** Last file read in the document workspace, relative to the project. */
  documentOpenPath?: string;
  /** Files opened most recently in the document workspace, newest first. */
  documentRecentPaths?: string[];
  /** Preview scale; independent of the app and terminal zoom. */
  documentZoom?: number;
  /** Keep the agent, notes and files panel out of the reading area until needed. */
  documentPanelCollapsed?: boolean;
  documentPanelTab?: 'comments' | 'terminal' | 'history';
  /** Agent that owns the project's warm main session. */
  documentMainAgentId?: string;
  /** Resumable main sessions per agent id, with the base sha each last saw. */
  documentSessions?: Record<string, DocumentSessionRef>;
  /** Model and reasoning level last chosen in the run composer, per agent id
   *  and candidate slot: the agent's first candidate, its second, and so on. */
  documentModels?: Record<string, DocumentModelChoice[]>;
  /** Agent running in the workspace's interactive terminal. */
  documentTerminalAgentId?: string;
  /** The task whose terminal this document borrows and whose agent receives
   *  what it sends. The task a document is opened from replaces it. */
  documentTaskId?: string;
  /** False: new tasks' first prompts leave out the project memory. Unset means on. */
  memoryInPrompts?: boolean;
  /** Project chat (the Plan page's coordinator); unset when every choice is the default. */
  projectChat?: ProjectChatSettings;
  /** When Babysit began to start by itself for Project chat's tasks (epoch ms);
   *  PRs opened before are left alone. Unset while the project has that off. */
  babysitSince?: number;
  /** Project chat's front desk and strategist models; unset uses the defaults. */
  projectChatModels?: ProjectChatModels;
  /** What waits until Project chat can take it, oldest first. */
  projectChatOutbox?: ProjectChatOutboxItem[];
  /** A task report batch waiting for the user above Project chat's prompt box. */
  projectChatReports?: StagedTaskReports;
  /** Last visible Project chat visit. Only change markers, never replies or check output. */
  projectChatVisit?: {
    id: string;
    result: string;
    event?: string;
    head?: string;
    ci?: Record<string, string>;
  }[];
  /** The task open to the right of Project chat on Plan and the project page. */
  projectChatThreadTaskId?: string;
  /** Recurring prompts that start a task. App state, for the same reason as `verifyCommand`. */
  schedules?: ProjectSchedule[];
  /** Super Productivity project that tasks of this project are tracked in. */
  superProductivityProjectId?: string;
  /** Super Productivity task this project's tasks are created under while
   *  grouping is on (see superProductivityGrouping): the project's group, or its
   *  Unplanned task. */
  superProductivityGroupTaskId?: string;
  /** False keeps this project's prompts and block titles from the model that picks blocks. */
  superProductivityPickBlock?: false;
}

/** The Kanban card a new task was started from; see src/store/kanban.ts. */
export interface KanbanNewTaskSource {
  projectId: string;
  title: string;
  /** Where the card was when the task was started there; an agent names a card by title only. */
  column?: string;
  ref?: { column: number; card: number };
}

/** A Super Productivity task the New task form was opened from. */
export interface SpNewTaskSource {
  taskId: string;
  title: string;
  projectId: string | null;
  /** The block it is a subtask of, if any. */
  parentId?: string;
}

/** The Super Productivity task a Parallel Code task tracks time on. */
export interface SuperProductivityLink {
  taskId: string;
  /** Last title both apps agreed on — the base for the three-way title sync. */
  syncedTitle: string;
  /** The task the linked task is a subtask of, if any: the project's group task or a block. */
  groupTaskId?: string;
  /** True when groupTaskId is a block the user planned, not a task Parallel Code made. */
  isPlannedBlock?: boolean;
  /** Set while the task is set aside (minimized or snoozed) once that was
   *  handled: true when Parallel Code took it off Super Productivity's Today
   *  (and puts it back on restore), false when it wasn't there. */
  offToday?: boolean;
}

export interface DocumentModelChoice {
  model?: string;
  effort?: string;
}

export type ProjectKind = 'code' | 'document';

export interface DocumentSessionRef {
  sessionId: string;
  lastSha: string;
}

export interface Agent {
  /** Unsubmitted raw input in a secondary pane. The primary uses the task's draft flag. */
  terminalInputPending?: boolean;
  capabilities?: SessionCapabilities;
  sessionInstanceId?: string;
  requireResumeSuccess?: boolean;
  /** Runtime launch capability; never inferred from the selected CLI. */
  canvasTools?: boolean;
  chatState?: import('../../electron/shared/agent-chat-types').AgentChatState;
  id: string;
  taskId: string;
  def: AgentDef;
  resumed: boolean;
  status: 'running' | 'exited';
  exitCode: number | null;
  signal: string | null;
  lastOutput: string[];
  generation: number;
  /** The session generation that already received the canvas tool guidance with a prompt. */
  canvasGuidanceGeneration?: number;
  /** The session generation that `/remote-control` was sent to; a restart ends Remote Control. */
  remoteControlGeneration?: number;
  spawnDelayMs?: number;
  /** False while the next launch must replace a process that may still run (see
   *  markAgentLaunched); otherwise a mount attaches to the agent's live session. */
  attachExisting?: boolean;
}

export interface TaskAgentPlan {
  steps: PlanStep[];
  /** A shell command that failed during the step in progress; cleared by the next list. */
  failedCommand?: string;
  updatedAt: number;
}

/** A task side panel can show a worktree document, the browser preview, a mind map, or its reasoning graph. */
export type CanvasTab =
  | { kind: 'markdown'; path: string }
  | { kind: 'browser'; path: 'preview' }
  | { kind: 'reasoning' }
  | { kind: 'mindmap' };
export type CanvasTabKind = CanvasTab['kind'];

export interface PromptHistoryEntry {
  text: string;
  sentAt?: number;
  agentId?: string;
}

/** The session a plan was planned in, kept when the plan is handed to a fresh
 *  session. `command` guards against resuming it with a different CLI. */
export interface PlanHandoff {
  sessionId: string;
  command: string;
}

export interface Task {
  mainAgentView?: 'terminal' | 'chat';
  codexChatThreadId?: string;
  codexChatHandoff?: {
    threadId?: string;
    model?: string;
    reasoningEffort?: string;
  };
  claudeChatSessionId?: string;
  chatSessions?: ChatSession[];
  /** Permission mode chosen in the chat view, overriding the agent's own settings. */
  chatPermissionMode?: ChatPermissionMode;
  id: string;
  name: string;
  nameIsAutoGenerated?: boolean;
  projectId: string;
  branchName: string;
  worktreePath: string;
  agentIds: string[];
  /** Session id each agent pane owns, for CLIs that accept one (see
   *  electron/shared/session-resume.ts). Persisted, because its whole purpose
   *  is to reattach the right conversation after a restart instead of taking
   *  whichever session in the worktree happens to be newest. */
  agentSessionIds?: Record<string, string>;
  /** Claude web session the first pane teleports on its first launch
   *  (`claude --teleport [id]`; no id lets the user pick one in the CLI); see
   *  buildTaskAgentArgs. Not persisted: after a restart the pane resumes instead. */
  teleport?: TeleportTarget;
  selectedAgentId?: string;
  /** Layout for a task's AI terminals when it has more than one agent.
   *  'split' (default) tiles them side by side; 'tabs' shows only the selected
   *  agent, using the header agent chips as tabs. */
  aiTerminalLayout?: 'split' | 'tabs';
  shellAgentIds: string[];
  notes: string;
  lastPrompt: string;
  promptHistory?: PromptHistoryEntry[];
  promptedAgentIds?: string[];
  initialPrompt?: string; // auto-sends when agent is ready
  savedInitialPrompt?: string;
  prefillPrompt?: string; // fills prompt input without sending
  closingStatus?: 'closing' | 'removing' | 'error';
  closingError?: string;
  gitIsolation: GitIsolationMode;
  baseBranch?: string;
  /** Worktree branch the user declined to adopt as the task branch (the
   *  adoption banner's Undo). Persisted — auto-adoption must not re-apply a
   *  choice the user reverted, even across restarts while the worktree still
   *  sits on that branch. */
  branchOfferDismissed?: string;
  /** Branch tracked before the app auto-adopted the one the agent switched
   *  the worktree to (the adopted branch is `branchName` itself — the field
   *  is cleared on any later branch change). Drives the info banner on the
   *  task; persisted so a restart doesn't hide that the branch changed. */
  branchAdoptedFrom?: string;
  externalWorktree?: boolean;
  /** The user merged it with "Close task after merge" off, so it never closes by itself. */
  keptAfterMerge?: boolean;
  skipPermissions?: boolean;
  /** The project's extra folders this task's agents may also edit, copied
   *  when the task was created. Never set for a Docker task. */
  extraFolders?: string[];
  /** Who answers what this task's Codex asks: its automatic review, or the user once that was
   *  unticked (`false`); unset, the user's own Codex settings decide. Project chat's choice,
   *  for itself and the tasks it starts; other agents ignore it. */
  codexAutoReview?: boolean;
  dockerMode?: boolean;
  dockerSource?: DockerSource;
  dockerImage?: string;
  /** Made as a Docker coordinator's sub-task: its container also mounts the
   *  folder its worktree is in and its git dir, as the coordinator's does, so
   *  its agent can commit. Kept once it is detached from the coordinator. */
  dockerSubTask?: boolean;
  githubUrl?: string;
  /** Imported, or made as a sub-task or from the branch of one that holds code
   *  from outside (see `holdsForeignCode`), so its worktree does too. Kept once
   *  that one is gone. */
  foreignCode?: boolean;
  prUrl?: string;
  /** claude.ai session the latest cloud handoff started, read from its terminal.
   *  Persisted: it is the only way back to that session after a restart. */
  cloudSessionId?: string;
  superProductivity?: SuperProductivityLink;
  /** Where its Super Productivity task goes when grouping by block; unset until decided. */
  superProductivityPlacement?: SpPlacement;
  /** Absolute return time for a timed snooze, retained across app restarts. */
  snoozedUntil?: number;
  /** Backgrounded until the PR checks stop pending, retained across app restarts. */
  snoozedUntilCi?: boolean;
  /** Backgrounded until this other task is merged or closed, retained across app restarts. */
  snoozedUntilTaskId?: string;
  /** Auto-sends the PR's CI failures, merge conflicts and trusted review feedback to the agent while set. */
  prBabysit?: PrBabysit;
  /** Set from the first time Babysit is on. A babysat task without it is from
   *  before Babysit read review feedback. */
  prFollowUp?: PrFollowUp;
  /** PR URLs auto-babysit already turned Babysit on for (or tried to), so each gets one try. */
  autoBabysatPrs?: string[];
  collapsed?: boolean;
  savedAgentDef?: AgentDef;
  savedAgentDefs?: AgentDef[];
  /** Session ownership in savedAgentDefs order while pane IDs are absent. */
  savedAgentSessionIds?: (string | null)[];
  /** A collapsed coordinated child's pane IDs, reused on restore so its coordinator keeps tracking them. */
  savedAgentIds?: string[];
  /** Sidebar shows this coordinator's archived (collapsed) children; UI-only, not persisted. */
  archivedChildrenShown?: boolean;
  savedSelectedAgentIndex?: number;
  savedPromptedAgentIndexes?: number[];
  /** The project's suspend script ran when this task was minimized, so
   *  restoring it runs the resume script. Persisted, so a restore after a
   *  restart resumes only the tasks that were suspended. */
  worktreeSuspended?: boolean;
  planContent?: string;
  planFileName?: string;
  /** Worktree-relative path of the plan file, for opening it on the canvas. Not persisted. */
  planPath?: string;
  /** The planning conversation an approved plan was handed away from, so the
   *  user can go back to it. Always about the first pane. */
  planHandoff?: PlanHandoff;
  /** What is open in the task's canvas column, one tab each, in strip order. */
  canvasTabs?: CanvasTab[];
  /** Key (see canvasTabKey) of the tab in front. */
  canvasActiveTab?: string;
  browserUrl?: string;
  /** First port of the task's block (see src/lib/task-ports.ts); kept so servers keep their address. */
  portBase?: number;
  /** Task references are independent of authored graph content and execution state. */
  canvasTaskLinks?: CanvasTaskLink[];
  mindMap?: MindMapDocument;
  /** Runtime-only: a saved map that failed validation, written back as is so nothing is lost. */
  mindMapUnreadable?: unknown;
  reasoningProfile?: ReasoningProfile;
  /** Runtime-only: bypass setup when this agent session opens the graph from chat. */
  reasoningCanvasRequest?: { agentId: string; generation: number };
  /** Runtime-only: the node an agent pointed at; seq lets the same node be shown again. */
  canvasFocusRequest?: { view: CanvasView; nodeId: string; seq: number };
  /**
   * The tour the agent last published through `tour_publish`. The revision
   * bumps on every publish so the panel opens the viewer again even when the
   * payload is unchanged. Only the payload is persisted; a restored tour has
   * revision 0, so it waits for its button instead of opening at startup.
   */
  agentTour?: { revision: number; payload: AgentTourPayload };
  reasoningWorkspaces?: Record<string, ReasoningWorkspace>;
  /** Column shown without a tab (the user asked for it). Not persisted. */
  canvasOpen?: boolean;
  lastInputAt?: string;
  stagedNotification?: StagedNotification;
  userActivityHoldUntil?: number;
  promptDraftActive?: boolean;
  /** Unsent text sitting in the task's "Send a prompt" box. Persisted so a
   *  restart (app or machine) doesn't discard what the user typed but never
   *  sent. Cleared on send. */
  promptDraft?: string;
  /** Shows the prompt box for a staged draft while the user keeps it hidden
   *  in Settings; cleared on send. Restored from a non-empty draft. */
  promptInputRevealed?: boolean;
  terminalInputPending?: boolean;
  terminalInputPendingFromQuestion?: boolean;
  /** A pasted prompt awaiting review in its original terminal launch. `sendsChildUpdate`: its
   *  Enter tells the agent `pastedChildUpdate`; dropped once keys may have changed that. */
  interruptedPromptPaste?: { agentId: string; generation: number; sendsChildUpdate: boolean };
  /** The child update last pasted without its Enter. Outlives the paste: once the
   *  terminal is cleared, the composer can still send its copy. */
  pastedChildUpdate?: SentChildUpdate;
  delegationParent?: boolean;
  delegationPaused?: boolean;
  /** Messages from the project coordinator wait; the task and its sub-tasks carry on. */
  coordinatorMessagesHeld?: boolean;
  integrationPolicy?: IntegrationPolicy;
  autoMergeChildren?: boolean;
  autoSendChildUpdates?: boolean;
  /** @deprecated Retained to restore tasks created with legacy coordinator transport. */
  coordinatorMode?: boolean;
  propagateSkipPermissions?: boolean;
  maxConcurrentTasks?: number;
  coordinatedBy?: string;
  /** The task whose agent created this independent task: it counts against that
   *  creator's cap, and the project coordinator (the Plan page's agent) follows up
   *  on the ones it created; see coordinatorFollows. Unlike coordinatedBy, not a parent. */
  createdByTaskId?: string;
  /** The project's Project chat (the Plan page's agent), which the user handed this
   *  task to: it follows up on it as on the tasks it created, outside their cap. */
  handedToTaskId?: string;
  /** The project schedule that started this task; see src/store/schedules.ts. */
  scheduleId?: string;
  controlledBy?: 'coordinator' | 'human';
  automationWriteInFlight?: boolean;
  mcpConfigPath?: string;
  mcpLaunchArgs?: string[];
  preambleFileExistedBefore?: boolean;
  completion?: CompletionRecord;
  reviewRevision?: number;
  signalDoneReceived?: boolean;
  signalDoneAt?: string;
  signalDoneConsumed?: boolean;
  /** The coordinator no longer needs this child and asks the user to close it. */
  closeSuggestion?: CloseSuggestion;
  needsReview?: boolean;
  verification?: SubtaskVerification;
  /** Latest app-run verify command result. Distinct from `verification`,
   *  which is the agent's self-report through land_self. */
  verificationRun?: VerificationRun;
  /** Latest app-run verify pass on a clean commit; a later failure points back to it. */
  lastVerifyPass?: VerifyPassRecord;
  /** Latest check suite: the change scan and the check runs. Keeps its old
   *  persisted name so saved state loads without a migration. */
  evidence?: CheckSuite;
  /** The lead agent's own to-do list, from its last TodoWrite. */
  agentPlan?: TaskAgentPlan;
  /** Card values, keyed by card id. */
  cards?: Record<string, CardValues>;
  /** Runtime-only: newest diff fingerprint read, which ratings are compared against. */
  codeFingerprint?: { fingerprint: string; at: number };
  /** Runtime-only: what the fingerprint tracker gathered for app-fact cards. */
  facts?: TaskFacts;
  /** When the user last had this task open, the baseline for "since you looked". */
  lastVisit?: TaskVisit;
  /** Loose ends the agent recorded through `finish_items_publish`, shown in the Finish dialog. */
  finishItems?: TaskFinishItems;
  /** The agent's `request_finish`: the commit it declared ready, shown as a Finish card. */
  finishRequest?: TaskFinishRequest;
  /** What its last finished turn came to, while Project chat follows it; see `finished-tasks.ts`. */
  finishedTurn?: FinishedTurn;
  /** Separate tasks the agent suggested through `suggest_task`, previewed before anything starts. */
  taskSuggestions?: TaskSuggestion[];
  /** Runtime-only: a review is running, or the last one failed. */
  reviewStatus?: { state: 'running'; startedAt: number } | { state: 'failed'; message: string };
  /** Review risks the user set aside, keyed by review item id, with their reason. */
  reviewDismissed?: Record<string, ReviewDismissal>;
  /** The reviewer picked for this task; unset uses Settings › Tasks. */
  reviewModel?: ReviewModelSettings;
  landingState?: LandingState;
  landingReason?: string;
  landingSummary?: string;
  landedMetadata?: LandedMetadata;
  mcpStartupStatus?: 'pending' | 'ready' | 'error';
  mcpStartupError?: string;
}

export interface Terminal {
  id: string;
  name: string;
  agentId: string;
  closingStatus?: 'closing' | 'removing';
}

export interface PersistedTask {
  mainAgentView?: 'terminal' | 'chat';
  codexChatThreadId?: string;
  codexChatHandoff?: {
    threadId?: string;
    model?: string;
    reasoningEffort?: string;
  };
  claudeChatSessionId?: string;
  chatSessions?: ChatSession[];
  chatPermissionMode?: ChatPermissionMode;
  id: string;
  name: string;
  nameIsAutoGenerated?: boolean;
  projectId: string;
  branchName: string;
  worktreePath: string;
  notes: string;
  promptDraft?: string;
  lastPrompt: string;
  promptHistory?: PromptHistoryEntry[];
  promptedAgentIds?: string[];
  initialPrompt?: string;
  shellCount: number;
  agentDef: AgentDef | null;
  agentDefs?: AgentDef[];
  agentIds?: string[];
  agentSessionIds?: Record<string, string>;
  selectedAgentId?: string;
  aiTerminalLayout?: 'split' | 'tabs';
  gitIsolation: GitIsolationMode;
  baseBranch?: string;
  externalWorktree?: boolean;
  keptAfterMerge?: boolean;
  skipPermissions?: boolean;
  /** Validated on load. */
  extraFolders?: string[];
  codexAutoReview?: unknown;
  dockerMode?: boolean;
  dockerSource?: DockerSource;
  dockerImage?: string;
  dockerSubTask?: boolean;
  githubUrl?: string;
  foreignCode?: boolean;
  prUrl?: string;
  /** Validated on load. */
  cloudSessionId?: unknown;
  /** Validated on load. */
  superProductivity?: unknown;
  /** Validated on load. */
  superProductivityPlacement?: unknown;
  savedInitialPrompt?: string;
  /** Absolute return time for a timed snooze, retained across app restarts. */
  snoozedUntil?: number;
  /** Backgrounded until the PR checks stop pending, retained across app restarts. */
  snoozedUntilCi?: boolean;
  /** Backgrounded until this other task is merged or closed, retained across app restarts. */
  snoozedUntilTaskId?: string;
  /** Auto-sends the PR's CI failures, merge conflicts and trusted review feedback to the agent while set. */
  prBabysit?: PrBabysit;
  /** Set from the first time Babysit is on. A babysat task without it is from
   *  before Babysit read review feedback. */
  prFollowUp?: PrFollowUp;
  /** PR URLs auto-babysit already turned Babysit on for (or tried to), so each gets one try. */
  autoBabysatPrs?: string[];
  collapsed?: boolean;
  savedAgentSessionIds?: (string | null)[];
  savedSelectedAgentIndex?: number;
  savedPromptedAgentIndexes?: number[];
  worktreeSuspended?: boolean;
  planFileName?: string;
  /** Before tabs the canvas held one file; read for migration, no longer written. */
  canvasPath?: string;
  canvasTabs?: CanvasTab[];
  canvasActiveTab?: string;
  browserUrl?: string;
  portBase?: number;
  canvasTaskLinks?: CanvasTaskLink[];
  /** Validated on load; an unreadable value is kept and written back unchanged. */
  mindMap?: unknown;
  /** The published tour's payload; validated on load, dropped if unreadable. */
  agentTour?: unknown;
  reasoningProfile?: ReasoningProfile;
  reasoningWorkspaces?: Record<string, ReasoningWorkspace>;
  branchAdoptedFrom?: string;
  branchOfferDismissed?: string;
  delegationParent?: boolean;
  delegationPaused?: boolean;
  /** Messages from the project coordinator wait; the task and its sub-tasks carry on. */
  coordinatorMessagesHeld?: boolean;
  integrationPolicy?: IntegrationPolicy;
  autoMergeChildren?: boolean;
  autoSendChildUpdates?: boolean;
  /** @deprecated Retained to restore tasks created with legacy coordinator transport. */
  coordinatorMode?: boolean;
  propagateSkipPermissions?: boolean;
  maxConcurrentTasks?: number;
  coordinatedBy?: string;
  /** The task whose agent created this independent task: it counts against that
   *  creator's cap, and the project coordinator (the Plan page's agent) follows up
   *  on the ones it created; see coordinatorFollows. Unlike coordinatedBy, not a parent. */
  createdByTaskId?: string;
  /** The project's Project chat (the Plan page's agent), which the user handed this
   *  task to: it follows up on it as on the tasks it created, outside their cap. */
  handedToTaskId?: string;
  /** The project schedule that started this task; see src/store/schedules.ts. */
  scheduleId?: string;
  controlledBy?: 'coordinator' | 'human';
  mcpConfigPath?: string;
  preambleFileExistedBefore?: boolean;
  completion?: CompletionRecord;
  reviewRevision?: number;
  signalDoneReceived?: boolean;
  signalDoneAt?: string;
  signalDoneConsumed?: boolean;
  /** The coordinator no longer needs this child and asks the user to close it. */
  closeSuggestion?: CloseSuggestion;
  needsReview?: boolean;
  verification?: SubtaskVerification;
  verificationRun?: VerificationRun;
  /** Validated on load. */
  lastVerifyPass?: unknown;
  /** Validated on load. */
  evidence?: unknown;
  /** Validated on load. */
  cards?: unknown;
  /** Validated on load. */
  agentPlan?: unknown;
  /** Validated on load. */
  planHandoff?: unknown;
  /** A rating saved before the Confidence card held it; restored into `cards.confidence`. */
  confidence?: unknown;
  /** Validated on load. */
  lastVisit?: unknown;
  /** Validated on load. */
  finishItems?: unknown;
  /** Validated on load. */
  finishRequest?: unknown;
  /** Validated on load. */
  finishedTurn?: unknown;
  /** Validated on load. */
  taskSuggestions?: unknown;
  /** Validated on load. */
  reviewDismissed?: unknown;
  /** Validated on load. */
  reviewModel?: unknown;
  landingState?: LandingState;
  landingReason?: string;
  landingSummary?: string;
  landedMetadata?: LandedMetadata;
}

export interface PersistedTerminal {
  id: string;
  name: string;
}

export interface PersistedWindowState {
  x: number;
  y: number;
  width: number;
  height: number;
  maximized: boolean;
}

/** A thought kept on the board until it is started as a task. */
export interface TaskIdea {
  id: string;
  text: string;
  /** Null for an idea not tied to any project. */
  projectId: string | null;
  createdAt: number;
}

export interface PersistedState {
  projects: Project[];
  lastProjectId: string | null;
  /** Project of the last teleported web session; Claude links do not name their repo. */
  lastTeleportProjectId?: string | null;
  lastAgentId: string | null;
  taskOrder: string[];
  collapsedTaskOrder?: string[];
  tasks: Record<string, PersistedTask>;
  terminals?: Record<string, PersistedTerminal>;
  activeTaskId: string | null;
  sidebarVisible: boolean;
  sidebarInNarrowWindow?: boolean;
  panelUserSize?: Record<string, number>;
  /** Marks that panelUserSize has been migrated past v1-style flex-weight
   *  values. Absent = pre-v2 data, wipe task:* entries on load. */
  panelUserSizeMigratedV2?: boolean;
  globalScale?: number;
  completedTaskDate?: string;
  completedTaskCount?: number;
  countedMergedPrs?: string[];
  mergedLinesAdded?: number;
  mergedLinesRemoved?: number;
  terminalFont?: string;
  terminalScreenReaderMode?: boolean;
  themePreset?: LookPreset;
  showPromptInput?: boolean;
  shellLayoutOverride?: ShellLayoutMode;
  fontSmoothing?: boolean;
  windowState?: PersistedWindowState;
  autoTrustFolders?: boolean;
  showPlans?: boolean;
  kanbanHideDetails?: boolean;
  docTourCards?: boolean;
  agentTourFocus?: boolean;
  modelTaskNames?: boolean;
  autoBabysit?: boolean;
  taskNameModel?: TaskNameModelId;
  taskSideCollapsed?: boolean;
  briefModel?: BriefModelId;
  showCards?: boolean;
  cards?: unknown;
  cardsOfferPending?: boolean;
  /** Set once the Links card was added; a user who removes it keeps it removed. */
  linksCardAdded?: boolean;
  reviewGuidance?: string;
  showSidebarProgress?: boolean;
  showUsageAsUsed?: boolean;
  sidebarNeedsInputFirst?: boolean;
  documentsCollapsed?: boolean;
  sidebarHidesIdleProjects?: boolean;
  desktopNotificationsEnabled?: boolean;
  keepCommitTimes?: boolean;
  inactiveColumnOpacity?: number;
  /** Set once a saved 60%, the former default, was raised; a user who picks 60% again keeps it. */
  inactiveColumnOpacityRaised?: boolean;
  editorCommand?: string;
  dockerImage?: string;
  shareDockerAgentAuth?: boolean;
  consultEnabled?: boolean;
  askCodeProvider?: AskCodeProvider;
  askCodeModel?: string;
  askCodeEffort?: Partial<Record<AskCodeProvider, string>>;
  customAgents?: AgentDef[];
  agentEnvFiles?: Record<string, string>;
  keybindingMigrationDismissed?: boolean;
  featureHintsEnabled?: boolean;
  seenFeatureHints?: FeatureHintId[];
  superProductivityGrouping?: SpGrouping;
  superProductivityPickBlock?: boolean;
  superProductivityUnplannedTag?: SpTag;
  superProductivityCategoryTags?: SpTag[];
  superProductivityMinFocusMs?: number;
  taskIdeas?: TaskIdea[];
  lastIdeaProjectId?: string | null;
  visualizations?: VizPage[];
  activeVisualizationId?: string;
  focusMode?: boolean;
  /** Saved only once chosen, on or off, so a later default reaches just those who never chose. */
  tilesEnabled?: boolean;
  boardView?: boolean;
  boardSidePanelLeft?: boolean;
  verboseLogging?: boolean;
  activeCustomThemeId?: string | null;
  appearanceMode?: AppearanceMode;
  lightThemePreset?: LookPreset;
  lightThemeCustomId?: string | null;
  darkThemePreset?: LookPreset;
  darkThemeCustomId?: string | null;
  mcpOrchestrationEnabled?: boolean;
  allowCrossProjectReads?: boolean;
  documentWorkspacesEnabled?: boolean;
  voiceToursEnabled?: boolean;
  voiceSpeed?: number;
  documentFullWidth?: boolean;
  coordinatorNotificationDelayMs?: number;
  maxIndependentTasksPerCreator?: number;
  coordinatorControlHintDismissed?: boolean;
  preferUiMode?: boolean;
  disableClaudeUiMode?: boolean;
  showChatToolCalls?: boolean;
  defaultSkipPermissions?: boolean;
  defaultPropagateSkipPermissions?: boolean;
  /** Show which canvas nodes the user owns (agents cannot edit them without override). */
  canvasOwnershipBadges?: boolean;
  /** Offer a review line in the Finish dialog. */
  finishReview?: boolean;
  /** Start every restored agent when the app opens; `false` leaves them suspended. */
  resumeAgentsOnLaunch?: boolean;
  /** Which model reviews a task's work. */
  reviewModel?: ReviewModelSettings;
  autoStartRemoteAccess?: boolean;
}

export interface MCPStatus {
  running: boolean;
  port: number | null;
  coordinatorTaskId: string | null;
  mcpConfigPath: string | null;
}

export interface UsageState {
  fiveHour: UsageWindow | null;
  sevenDay: UsageWindow | null;
  creditUsage?: CreditUsage | null;
  /** When the current windows were fetched; null until the first success. */
  fetchedAt: number | null;
  /** `unavailable` means no subscription login — the bar hides. `error` keeps the last snapshot. */
  status: 'idle' | 'ok' | 'error' | 'unavailable';
  error: string | null;
}

// Panel cell IDs. Shell terminals use "shell:0", "shell:1", etc.
// Shell toolbar buttons use "shell-toolbar:0", "shell-toolbar:1", etc.
export type PanelId = string;

export interface PendingAction {
  /** `create-pr` creates a draft PR in one click; `write-pr` opens Finish's form for it. */
  type: 'close' | 'finish' | 'create-pr' | 'write-pr';
  taskId: string;
  /** Finish with "delete branch and worktree after merge" pre-checked. */
  closeAfter?: boolean;
}

export interface RemoteAccess {
  enabled: boolean;
  token: string | null;
  port: number;
  url: string | null;
  wifiUrl: string | null;
  tailscaleUrl: string | null;
  connectedClients: number;
  pairedPhones: PairedPhone[];
}

/** A phone paired with the PIN, as the main process lists it; carries no credential. */
export interface PairedPhone {
  id: string;
  /** Null for phones paired before names were recorded. */
  name: string | null;
  pairedAt: number | null;
  /** False when the phone chose not to stay authenticated across restarts. */
  remembered: boolean;
  connected: boolean;
}

export type SettingsTab =
  | 'general'
  | 'appearance'
  | 'terminal'
  | 'agents'
  | 'orchestration'
  | 'tasks'
  | 'cards'
  | 'questions'
  | 'integrations'
  | 'experimental';

export interface AppStore {
  projects: Project[];
  lastProjectId: string | null;
  lastTeleportProjectId: string | null;
  lastAgentId: string | null;
  taskOrder: string[];
  collapsedTaskOrder: string[];
  tasks: Record<string, Task>;
  terminals: Record<string, Terminal>;
  agents: Record<string, Agent>;
  activeTaskId: string | null;
  activeAgentId: string | null;
  availableAgents: AgentDef[];
  customAgents: AgentDef[];
  /** Agent id → path of a `KEY=VALUE` file merged into that agent's environment
   *  at spawn. Only the path is stored here; secrets stay in the file on disk. */
  agentEnvFiles: Record<string, string>;
  showNewTaskPanel: boolean;
  newTaskPanelFocused: boolean;
  /** The user's choice for a window wide enough for the sidebar. */
  sidebarVisible: boolean;
  /** Their choice in a window too narrow for it, which hides it until they open it there.
   *  Off again once the window is wide. */
  sidebarInNarrowWindow: boolean;
  /** User-dragged sizes keyed by `${persistKey}:${childId}`. Presence of an
   *  entry means that panel is pinned; absence means it's content-sized or
   *  flex-absorbing. */
  panelUserSize: Record<string, number>;
  globalScale: number;
  taskGitStatus: Record<string, TaskGitStatusSnapshot>;
  taskViewportVisibility: Record<string, TaskViewportVisibility>;
  focusedPanel: Record<string, PanelId>;
  sidebarFocused: boolean;
  sidebarFocusedProjectId: string | null;
  sidebarFocusedTaskId: string | null;
  placeholderFocused: boolean;
  /** DOM focus is on the task board or kanban page, so no task pane has the keyboard. */
  boardFocused: boolean;
  placeholderFocusedButton: 'add-task' | 'add-terminal';
  showHelpDialog: boolean;
  showSettingsDialog: boolean;
  /** A tab asked for by whoever opened Settings; the dialog switches to it and clears this. */
  settingsTabRequest: SettingsTab | null;
  pendingAction: PendingAction | null;
  notification: string | null;
  /** The notice describes ongoing work (see showProgressNotification). */
  notificationBusy: boolean;
  /** A success notice confirms finished work with a check, e.g. a merge; an error says
   *  that something failed or got stuck. */
  notificationTone: 'success' | 'error' | null;
  completedTaskDate: string;
  completedTaskCount: number;
  countedMergedPrs: string[];
  mergedLinesAdded: number;
  mergedLinesRemoved: number;
  terminalFont: string;
  terminalScreenReaderMode: boolean;
  themePreset: LookPreset;
  showPromptInput: boolean;
  /** Shell arrangement the user pinned; null lets each task pick by size. */
  shellLayoutOverride: ShellLayoutMode | null;
  fontSmoothing: boolean;
  windowState: PersistedWindowState | null;
  autoTrustFolders: boolean;
  showPlans: boolean;
  /** Plan cards leave out their description and checklist. */
  kanbanHideDetails: boolean;
  /** A task's plan and document tours show as cards, not on the text itself. */
  docTourCards: boolean;
  /** An agent's tour plays on a page of its own cards, not as cards. */
  agentTourFocus: boolean;
  /** Opt-in: ask a cheap model for a short title when a task is named from its prompt. */
  modelTaskNames: boolean;
  /** Opt-in: turn Babysit on by itself once for each new PR of a task. */
  autoBabysit: boolean;
  taskNameModel: TaskNameModelId;
  /** The side column of a two-column task (changed files, notes, shells) is hidden. */
  taskSideCollapsed: boolean;
  /** The default AI model: AI cards set to "default", and PR drafts. */
  briefModel: BriefModelId;
  /** Master switch for cards: off, none run or show. */
  showCards: boolean;
  /** Card definitions in display order, built-in ones included. */
  cardDefinitions: CardDefinition[];
  /** An install from before cards has not yet answered the offer to turn the free ones on. */
  cardsOfferPending: boolean;
  /** The user's own notes for the task reviewer, added to its instructions. */
  reviewGuidance: string;
  showSidebarProgress: boolean;
  showUsageAsUsed: boolean;
  /** Pin tasks that are waiting on an answer to the top of the sidebar task
   *  list, newest question first. */
  sidebarNeedsInputFirst: boolean;
  /** Leave projects with no task and no Project chat out of the sidebar. */
  sidebarHidesIdleProjects: boolean;
  /** Session-only project filter for task navigation and panels. */
  taskProjectFilter: string | null;
  documentsCollapsed: boolean;
  desktopNotificationsEnabled: boolean;
  /** Merging a task, or updating it from its base, keeps its commits' own times. */
  keepCommitTimes: boolean;
  inactiveColumnOpacity: number;
  editorCommand: string;
  dockerImage: string;
  dockerAvailable: boolean;
  shareDockerAgentAuth: boolean;
  /** Agents may consult Claude Code or Codex through Parallel Code; off by default. */
  consultEnabled: boolean;
  askCodeProvider: AskCodeProvider;
  /** CLI model alias or slug used for code Q&A and tours; empty lets the CLI choose. */
  askCodeModel: string;
  /** Reasoning level per provider for new reviewers; unset runs the CLI's own default. */
  askCodeEffort: Partial<Record<AskCodeProvider, string>>;
  newTaskDropUrl: string | null;
  newTaskPrefillPrompt: {
    prompt: string;
    projectId: string | null;
    name?: string;
    /** URL that supplied an automatic dropped-link name; absent for a custom name. */
    droppedNameUrl?: string;
    baseBranch?: string;
    canvasSource?: CanvasTaskSource;
    /** null marks a batch without a single issue association. */
    githubUrl?: string | null;
    githubPr?: import('../ipc/types').GitHubWorkItem;
    /** Set when the form was opened from a Super Productivity task. */
    superProductivity?: SpNewTaskSource;
    /** The block to preselect: one the form was opened from, or a kept draft's choice. */
    superProductivityBlock?: SpBlockChoice;
    /** Set when the form was opened from a Kanban card. */
    kanban?: KanbanNewTaskSource;
    /** Set when the form was opened from a board idea; the idea goes once the task exists. */
    ideaId?: string;
    /** Set when the form was opened from a document's task picker; the document uses the task once it exists. */
    documentProjectId?: string;
    /** Set when the form was opened from an agent's task suggestion; it counts as started once the task exists. */
    taskSuggestion?: { taskId: string; suggestionId: string };
    /** Model and reasoning level to start with, for the agent they were chosen for. */
    taskModel?: ModelChoice & { agentId: string };
    /** Settings of a draft offered again after its creation failed. */
    agentId?: string;
    gitIsolation?: GitIsolationMode;
    dockerMode?: boolean;
    skipPermissions?: boolean;
    browserAccess?: boolean;
    /** False when the project's extra folders were unticked. */
    useExtraFolders?: boolean;
  } | null;
  missingProjectIds: Record<string, true>;
  remoteAccess: RemoteAccess;
  /** Persisted: start the remote (Connect phone) server automatically on launch. */
  autoStartRemoteAccess: boolean;
  githubIssuesProjectId: string | null;
  /** Project whose page (overview, Library, memory, schedules) covers the task area. */
  libraryProjectId: string | null;
  /** Label the next issue browser session starts filtered by; consumed when the page opens. */
  githubIssuesLabel: string | null;
  /** Project whose Kanban board occupies the task area. */
  kanbanProjectId: string | null;
  /** The Visualizations view covers the window. */
  showVisualizations: boolean;
  /** The Visualizations view shows the active task beside its page; never persisted. */
  vizSidePanel: boolean;
  /** Visualizations the user added, oldest first; the built-in ones are not stored. */
  visualizations: VizPage[];
  /** The visualization last shown; null, or an id no longer known, means the built-in one. */
  activeVisualizationId: string | null;
  /** The thinking space: how it opens, or null when closed. */
  thinkingSpace: 'list' | 'new' | null;
  keybindingPreset: string;
  /** Per-preset user overrides. Outer key = preset ID, inner = binding ID → override. */
  keybindingOverridesByPreset: Record<string, Record<string, KeybindingOverride>>;
  keybindingMigrationDismissed: boolean;
  /** One-time feature tips; on for new installs, off for installs that predate them. */
  featureHintsEnabled: boolean;
  seenFeatureHints: FeatureHintId[];
  /** Create Super Productivity tasks under one task per project, or under the
   *  blocks planned for today and one Unplanned task per project. Off by default. */
  superProductivityGrouping: SpGrouping;
  /** Ask the task-naming model which block a new task belongs to. Off by default. */
  superProductivityPickBlock: boolean;
  /** Marks Unplanned tasks over there; optional. */
  superProductivityUnplannedTag: SpTag | undefined;
  /** Kinds of work. With any picked, only tasks carrying one count as blocks. */
  superProductivityCategoryTags: SpTag[];
  /** How long a task must have had focus, added up across visits, before it is
   *  added to Super Productivity (one of SP_MIN_FOCUS_CHOICES_MS). */
  superProductivityMinFocusMs: number;
  /** Ideas waiting in the board's Ideas lane, newest first. */
  taskIdeas: TaskIdea[];
  /** The project the last idea went to; the add-idea dialog starts there while no project is on screen. */
  lastIdeaProjectId: string | null;
  focusMode: boolean;
  /** Whether tasks can be shown side by side; when false, focusMode stays on. */
  tilesEnabled: boolean;
  /** Whether the user set tilesEnabled, rather than it being the default. */
  tilesChosen: boolean;
  /** The all-tasks board covers the workspace; focusMode is kept for when it closes. */
  boardView: boolean;
  /** The board's side panel sits left of the board rather than right. */
  boardSidePanelLeft: boolean;
  /** The board shows the active task in a side panel; never persisted. */
  boardPeek: boolean;
  /** Per-task flag: true when the task is rendering its focus-mode two-column layout. */
  taskSplitMode: Record<string, boolean>;
  /** Per-task shell arrangement picked from the available size; never persisted. */
  taskShellAutoLayout: Record<string, ShellLayoutMode>;
  verboseLogging: boolean;
  customThemes: Record<string, CustomTheme>;
  activeCustomThemeId: string | null;
  appearanceMode: AppearanceMode;
  lightThemePreset: LookPreset;
  lightThemeCustomId: string | null;
  darkThemePreset: LookPreset;
  darkThemeCustomId: string | null;
  mcpOrchestrationEnabled: boolean;
  /** Opt-in: top-level agents may read (never prompt) tasks in other projects, confirmed per session. */
  allowCrossProjectReads: boolean;
  documentWorkspacesEnabled: boolean;
  /** Tours can be narrated aloud and, on the page, asked by voice. On unless turned off. */
  voiceToursEnabled: boolean;
  /** Narration speed, one of VOICE_SPEEDS; 1 is the voice's natural pace. */
  voiceSpeed: number;
  /** Let the rendered document take the whole column instead of a reading width. */
  documentFullWidth: boolean;
  /** Project whose document workspace is open in the task area. */
  activeDocumentProjectId: string | null;
  coordinatorNotificationDelayMs: number;
  /** How many independent tasks one task may keep open at once. */
  maxIndependentTasksPerCreator: number;
  coordinatorControlHintDismissed: boolean;
  preferUiMode: boolean;
  /** Keep Claude Code out of the chat view; its tasks run in the terminal only. */
  disableClaudeUiMode: boolean;
  /** Chats list every tool call, not just what the calls produced. */
  showChatToolCalls: boolean;
  defaultSkipPermissions: boolean;
  defaultPropagateSkipPermissions: boolean;
  canvasOwnershipBadges: boolean;
  finishReview: boolean;
  resumeAgentsOnLaunch: boolean;
  reviewModel: ReviewModelSettings;
  mcpStatus: MCPStatus;
  usage: Record<UsageProvider, UsageState>;
}
