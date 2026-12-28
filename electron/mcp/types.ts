import type { VerificationRun } from '../ipc/shared-types.js';
import type { ActivityEvidence } from '../agent-hooks/status.js';
import type { CompletionRecord, SubtaskVerification } from '../shared/completion-report.js';
import type { CloseSuggestion } from '../shared/close-suggestion.js';
export type { SubtaskVerification, SubtaskVerificationCheck } from '../shared/completion-report.js';

// Shared types for the MCP coordinating-agent system.

import type { IntegrationPolicy } from '../shared/delegation-types.js';
import type { PromptDelivery } from './prompt-delivery.js';
export type { IntegrationPolicy } from '../shared/delegation-types.js';

export interface CoordinatedTask {
  integrationPolicy?: IntegrationPolicy;
  id: string;
  name: string;
  projectId: string;
  projectRoot: string; // snapshot at creation; prevents stale root if setDefaultProject is called for another project later
  branchName: string;
  baseBranch?: string; // branch the worktree was forked from; merge target for merge_task
  worktreePath: string;
  agentId: string;
  coordinatorTaskId: string;
  status: 'creating' | 'running' | 'idle' | 'exited' | 'error';
  exitCode: number | null;
  pendingPrompts?: string[];
  initialPrompt?: string;
  automationWriteInFlight?: boolean;
  mcpConfigPath?: string; // path to per-task tmp config, deleted on cleanup
  /** agy reads `.agents/mcp_config.json` in the worktree, so token rewrites must reach it too. */
  antigravityWorkspaceMcp?: boolean;
  doneToken?: string; // per-task token; only the owning sub-task may call /done
  preambleFileExistedBefore?: boolean; // true if the preamble file existed before injection (even if empty)
  signalDoneAt?: Date; // set when sub-task explicitly calls signal_done
  signalDoneConsumed?: boolean; // true after wait_for_signal_done returns this task's signal
  /** Set while the coordinator no longer needs this child; it stops counting as remaining. */
  closeSuggestion?: CloseSuggestion;
  /** Collapsed in the app at the coordinator's request; restoring the task clears it. */
  archived?: boolean;
  completion?: CompletionRecord;
  reviewRevision?: number;
  verification?: SubtaskVerification;
  /** Result of the app running the project's verify command before landing. */
  verificationRun?: VerificationRun;
  landingState?: LandingState;
  landingReason?: string;
  landingSummary?: string;
  landedMetadata?: LandedMetadata;
  /** The commit up to which the user has merged it into its base; unset once later ones begin to
   *  land. */
  mergedByUser?: string;
  // Coordinator notification lifecycle flags
  assignedPromptDelivered?: boolean;
  /** A prompt body was typed but its Enter failed or was held; submit it before the next prompt. */
  unsubmittedPrompt?: boolean;
  /** Since when the oldest undelivered prompt has waited to be typed. */
  promptQueuedAt?: number;
  /** When the latest prompt's Enter was written, and when the agent showed it started. */
  promptSubmittedAt?: number;
  promptStartedAt?: number;
  /** When the agent last wrote output; a rendered prompt counts once output settles. */
  lastOutputAt?: number;
  // Ignore the prompt that was already visible when a coordinator-delivered prompt was sent.
  suppressIdleUntil?: number;
  lastPromptEchoText?: string;
  reviewNotificationQueued?: boolean;
  /** Coordinator Docker container name. Set when the coordinator runs in Docker mode.
   *  Sub-tasks each get their own `docker run` container; this is not used for spawning
   *  sub-tasks but helps identify whether this task is part of a Docker coordinator. */
  dockerContainerName?: string | null;
}

export interface WaitForSignalDoneResult {
  taskId?: string;
  name?: string;
  status?: string;
  signalDoneAt?: string; // ISO timestamp
  completion?: CompletionRecord;
  remaining: number; // unconsumed signals + still-running tasks for this coordinator
  timedOut?: true; // set when no signal arrived before the timeout
  /** On timeout: children whose prompt has not reached their agent for a while. */
  stalled?: StalledChild[];
}

export interface StalledChild {
  taskId: string;
  name: string;
  delivery: PromptDelivery;
}

export interface PendingNotification {
  id: string;
  taskId: string;
  taskName: string;
  branchName: string;
  state: 'idle' | 'exited' | 'landed';
  exitCode: number | null;
  completedAt: Date;
}

export type CoordinatorLifecycle = 'starting' | 'ready' | 'closing' | 'closed';

/** The agent a coordinator's sub-tasks run unless an assignment names another. */
export interface SpawnDefaults {
  command: string;
  args: string[];
  /** `skip_permissions_args` of the agent definition; empty when it names none. */
  skipArgs: string[];
}

export interface CoordinatorState {
  automaticNotifications?: boolean;
  paused?: boolean;
  launchEpoch?: number;
  /** Children a stop took out of the coordinator's hands; resuming gives them back. */
  stoppedChildIds?: Set<string>;
  taskId: string;
  lifecycle: CoordinatorLifecycle;
  projectId: string;
  projectRoot: string;
  branchName?: string;
  worktreePath?: string;
  /** Docker container name for this coordinator (used for identification/cleanup, not for spawning sub-tasks). */
  dockerContainerName?: string | null;
  /** Docker image used by this coordinator. Sub-tasks spawn their own containers using this same image. */
  dockerImage?: string | null;
  /** Per-coordinator MCP server info; set after the remote server starts. */
  mcpServerInfo: {
    serverUrl: string;
    token: string;
    subtaskToken: string;
    serverPath: string;
  } | null;
  /** Per-coordinator agent spawn defaults; set when the coordinator registers. */
  spawnDefaults: SpawnDefaults;
  /** Env file the coordinator's own agent uses; sub-tasks inherit it so they
   *  get the same credentials. Undefined when no env file is configured. */
  agentEnvFile?: string;
  pendingNotifications: PendingNotification[];
  /** batchId → what that batch told, newest last. Replaced batches stay: the renderer may
   *  still be sending one. Empty once nothing is pending; bounded like `ackedBatchIds`. */
  stagedBatches: Map<string, PendingNotification[]>;
  /** Bounded to last 64 to prevent unbounded growth */
  ackedBatchIds: string[];
  restageTimer: ReturnType<typeof setTimeout> | null;
  /** Whether to pass skipPermissions to sub-tasks created by this coordinator. */
  propagateSkipPermissions: boolean;
  /** Enforced ceiling on concurrently in-flight sub-tasks (clamped; default applies when unset). */
  maxConcurrentSubTasks?: number;
  /** Project verify command, run in a sub-task's worktree before it is merged. */
  verifyCommand?: string;
  /** Path to the .mcp.json file written for this coordinator. */
  mcpJsonPath: string;
  /** True if Parallel Code created .mcp.json from scratch; false if it was pre-existing. */
  createdMcpJson: boolean;
  /** Previous value of mcpServers["parallel-code"] before this coordinator wrote its entry, if any. */
  previousMcpParallelCode?: unknown;
  /** The value this coordinator wrote into mcpServers["parallel-code"]; used to detect concurrent edits on deregister. */
  writtenMcpParallelCode?: unknown;
}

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

// --- MCP tool input schemas ---

export interface LandSelfInput {
  verification: SubtaskVerification;
  summary?: string;
}

// --- API request/response types ---

export interface ApiTaskSummary {
  reviewRevision?: number;
  /** Diagnostic evidence for the primary agent, independent of assignment completion. */
  activityEvidence?: ActivityEvidence;
  /** Set while the latest prompt is queued or its receipt is unconfirmed. */
  delivery?: PromptDelivery;
  integrationPolicy?: IntegrationPolicy;
  id: string;
  name: string;
  branchName: string;
  status: string;
  coordinatorTaskId: string;
  signalDoneAt?: string; // ISO timestamp, set when sub-task called signal_done
  closeSuggestion?: CloseSuggestion;
  archived?: boolean;
  completion?: CompletionRecord;
  verification?: SubtaskVerification;
  landingState?: LandingState;
  landingReason?: string;
  landingSummary?: string;
  landedMetadata?: LandedMetadata;
}

export interface ApiTaskDetail extends ApiTaskSummary {
  worktreePath: string;
  projectId: string;
  agentId: string;
  exitCode: number | null;
  pendingPrompt?: string;
  pendingPrompts?: string[];
  pendingPromptCount?: number;
}

export interface ApiDiffResult {
  files: Array<{
    path: string;
    lines_added: number;
    lines_removed: number;
    status: string;
    committed: boolean;
  }>;
  diff: string;
  truncated?: boolean;
  originalSizeBytes?: number;
}

export interface ApiMergeResult {
  mainBranch: string;
  linesAdded: number;
  linesRemoved: number;
  /** What the user has to know of the merge, such as where their set-aside changes are. */
  warning?: string;
}

export interface ApiLandSelfResult extends ApiMergeResult {
  landingState: LandingState;
  landedMetadata: LandedMetadata;
}

/** Why archive_task left a child alone; the parent may retry with force. */
export type ArchiveBlocker =
  | 'agent-working'
  | 'unsent-input'
  | 'recent-input'
  | 'unreviewed-result'
  | 'uncommitted-changes'
  | 'changes-unknown';

export type ArchiveResult =
  | (CloseSuggestion & { archived: true })
  | { archived: false; blockers: ArchiveBlocker[]; changedFiles?: string[] };
