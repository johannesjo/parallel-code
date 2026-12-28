/** Serializable contracts shared by desktop, MCP and main-process coordination. */
export type IntegrationPolicy = 'review' | 'automatic';
/** `page` is a project page's agent: it works in the checkout and may only create independent tasks. */
export type SessionProfile = 'ordinary' | 'child-review' | 'child-automatic' | 'page';
export interface SessionCapabilities {
  profile: SessionProfile;
  canCreate: boolean;
  peers: boolean;
}

export interface SessionCaller {
  taskId: string;
  agentId: string;
  sessionInstanceId: string;
  capabilities: SessionCapabilities;
}

/** A session tool call; `signal` aborts when the agent's HTTP request closes before the reply. */
export interface SessionRequest extends SessionCaller {
  signal?: AbortSignal;
}

export interface TaskAuthorityInput {
  taskId: string;
  name: string;
  projectId: string;
  projectRoot: string;
  worktreePath: string;
  branchName: string;
  gitIsolation: 'worktree' | 'direct' | 'none';
  parentTaskId?: string;
  /** The project-level agent that created this independent task and may follow up on it. */
  createdByTaskId?: string;
  /** The project's Project chat, which the user handed this task to; it follows up on it too. */
  handedToTaskId?: string;
  coordinatorMode?: boolean;
  autoMergeChildren?: boolean;
  autoSendChildUpdates?: boolean;
  delegationParent?: boolean;
  propagateSkipPermissions?: boolean;
  externalWorktree?: boolean;
  integrationPolicy?: IntegrationPolicy;
  delegationPaused?: boolean;
  /** Messages from the project coordinator wait; everything else carries on. */
  coordinatorMessagesHeld?: boolean;
  agentCommand: string;
  agentArgs: string[];
  /** `skip_permissions_args` of the agent definition; absent when it names none. */
  agentSkipArgs?: string[];
  agentEnvFile?: string;
  dockerMode?: boolean;
  dockerImage?: string;
  verifyCommand?: string;
  maxConcurrentTasks?: number;
}

export interface ProjectDelegationPolicy {
  projectId: string;
  /** Shown to agents on peer results and to the user in cross-project read confirmations. */
  projectName: string;
  allowPeerAccess: boolean;
  /**
   * A task Project chat creates without the user asking for it waits as a proposal
   * card, as one in another project or past its open-task cap always does. Whether the
   * user asked is up to the renderer, which knows Project chat's last message. On
   * unless `false`, so a push that leaves it out fails safe.
   */
  confirmTasks?: boolean;
  /**
   * Whether agents elsewhere may name this project to start a task in it: false for
   * document projects and folders without Git, which have no worktree to give a task.
   */
  takesTasks?: boolean;
}

export interface DelegationSnapshot {
  branchName: string;
  headSha: string;
  changedFileCount: number;
}

/** An agent's request for a top-level task that is not its child; the renderer creates it
 *  like the New task dialog would, inheriting the creator's project, agent and sandbox. */
export interface IndependentTaskRequest {
  creatorTaskId: string;
  name: string;
  /** Absent when Project chat only names a proposal still waiting, to start it as it is. */
  prompt?: string;
  /** Another project the user allowed the task in; absent for the creator's own project. */
  projectId?: string;
  /** A card title on the project's KANBAN.md to link the task to, as starting it there would. */
  card?: string;
  /** Asked for by the user through Project chat, unchecked; empty for the agent's own. */
  model?: string;
  effort?: string;
  /** The agent's request ID: the renderer still knows a request Project chat proposed. */
  requestId: string;
  /** Pass to `assertIndependentLaunch` right before the agent starts. */
  launchId: string;
}

/**
 * The renderer's answer to an independent task request: the task it started or, where
 * Project chat's request waits as a proposal for the user or in line for a free place,
 * where it stands, which the main process parses.
 */
export type IndependentTaskResult = { taskId: string } | { proposal: unknown };

/**
 * A create_task call of Project chat that only the user can start: the renderer keeps it
 * as a proposal card on Project chat's task, and a repeated request finds the same card.
 */
export type TaskProposalRequest =
  | {
      action: 'propose';
      creatorTaskId: string;
      requestId: string;
      name: string;
      /** As on IndependentTaskRequest: absent, it can only be about a card still waiting. */
      prompt?: string;
      card?: string;
      /** Another project the task starts in; absent for Project chat's own project. */
      projectId?: string;
      /** As on IndependentTaskRequest. */
      model?: string;
      effort?: string;
    }
  /** The tasks that have not started, for list_created_tasks. */
  | { action: 'list'; creatorTaskId: string };

/**
 * What a task that has not started waits for: the user, who starts its card, or a free
 * place, as `queued`, while as many tasks as Project chat may keep open already are.
 */
export type WaitingTaskStatus = 'awaiting_approval' | 'queued';

/** Where a proposal stands. Once started or dismissed, that is final. */
export type TaskProposalResult =
  | {
      status: WaitingTaskStatus;
      proposalId: string;
      /** The model and effort it starts with; absent for the agent's own. */
      model?: string;
      effort?: string;
      /** What it was to do before this request: another task's work, perhaps, under its name. */
      replacedPrompt?: string;
    }
  | { status: 'started'; proposalId: string; taskId?: string }
  | { status: 'dismissed'; proposalId: string };

/** A task Project chat asked for that has not started, as list_created_tasks shows it. */
export interface WaitingTaskProposal {
  proposalId: string;
  name: string;
  state: WaitingTaskStatus;
  /** The other project's name, for a task that starts there. */
  project?: string;
  /** Why it could not start when its turn came; it stays in line until the user acts. */
  startError?: string;
}

/** An agent's request to bring an existing worktree of its project back as a top-level
 *  task; the renderer imports it like the Import Worktrees dialog does. */
export interface ImportWorktreeRequest {
  creatorTaskId: string;
  path: string;
  /** Resume this recorded session; without it the newest one in the worktree. */
  sessionId?: string;
  cleanupOnClose: boolean;
}

export interface DelegateAssignment {
  parentTaskId: string;
  requestId: string;
  name: string;
  prompt: string;
  expectedBranch: string;
  expectedHeadSha: string;
  useLastCommit: boolean;
  /** Branch from the parent's committed snapshot and land on the parent branch instead of main. */
  baseOnParent?: boolean;
  agentCommand?: string;
  agentArgs?: string[];
  agentSkipArgs?: string[];
  agentEnvFile?: string;
  propagateSkipPermissions?: boolean;
}

export interface DelegationAttempt {
  requestId: string;
  parentTaskId: string;
  name: string;
  status: 'starting' | 'failed' | 'created';
  taskId?: string;
  error?: string;
}

export interface PeerSession {
  agentId: string;
  sessionInstanceId: string;
  taskId: string;
  projectId: string;
  projectName: string;
  name: string;
  agentLabel: string;
  branchName: string;
  status: string;
}

export interface PeerMessage {
  deliveryId: string;
  /** Missing on existing agent-origin peer messages. */
  origin?: 'user';
  sender: PeerSession;
  recipient: PeerSession;
  /**
   * The recipient is a Chat view session. The renderer does not know it, so main alone
   * delivers the message and says in `reason` why it waits.
   */
  toChat?: boolean;
  prompt: string;
  createdAt: string;
  state: 'waiting' | 'delivered' | 'handled' | 'closed';
  reason?: string;
  /** Keep a failed automatic submission visible until the user acknowledges it. */
  deliveryFailed?: boolean;
}

/**
 * What closing a task deletes, and where that is now: linking the project to another folder
 * moves its tasks, while the main process keeps the folders it learned at start.
 */
export interface WorktreeRemoval {
  projectRoot: string;
  worktreePath: string;
  deleteBranch: boolean;
}

/** A failed or timed-out teardown script still removes the worktree; the warning says so. */
export interface CloseParentResult {
  detachedChildIds: string[];
  teardownWarning?: string;
}

export type DelegationRequest =
  | { action: 'register'; task: TaskAuthorityInput }
  | { action: 'unregister'; taskId: string }
  | { action: 'projectPolicy'; policy: ProjectDelegationPolicy }
  /** Agents can no longer name a removed project to start tasks there. */
  | { action: 'projectRemoved'; projectId: string }
  | { action: 'orchestrationSetting'; enabled: boolean }
  | { action: 'crossProjectReadSetting'; enabled: boolean }
  | { action: 'pause'; taskId: string; paused: boolean }
  | { action: 'holdCoordinatorMessages'; taskId: string; held: boolean }
  /** Hands a top-level task to its project's Project chat; `to: null` takes it back. */
  | { action: 'handOver'; taskId: string; to: string | null }
  | { action: 'childLimit'; taskId: string; limit: number }
  | { action: 'inbox'; taskId: string }
  | { action: 'handoffSessions'; taskId: string }
  | {
      action: 'handoff';
      taskId: string;
      sourceAgentId: string;
      sourceSessionInstanceId: string;
      agentId: string;
      sessionInstanceId: string;
      prompt: string;
      requestId: string;
    }
  | { action: 'dismissMessageFailure'; deliveryId: string }
  | {
      action: 'deliverMessage';
      deliveryId: string;
      agentId: string;
      sessionInstanceId: string;
    }
  | {
      action: 'handleMessage';
      deliveryId: string;
      agentId: string;
      sessionInstanceId: string;
      state: 'handled' | 'closed';
    }
  | { action: 'dismissAttempt'; parentTaskId: string; requestId: string }
  | { action: 'state'; taskId: string }
  | { action: 'closeParent'; taskId: string; removal: WorktreeRemoval | null }
  | { action: 'detachChild'; taskId: string }
  | { action: 'assertIndependentLaunch'; launchId: string; taskId?: string };

export interface DelegationState {
  attempts: DelegationAttempt[];
  messages: PeerMessage[];
  paused: boolean;
  coordinatorMessagesHeld?: boolean;
}

export type DelegationChanged =
  | { taskId: string; state: DelegationState }
  | {
      taskId: string;
      detachedChildIds: string[];
      /** Missing means paused: children orphaned by a closed parent need review first. */
      paused?: boolean;
    };
