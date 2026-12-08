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
}

export interface DelegationSnapshot {
  branchName: string;
  headSha: string;
  changedFileCount: number;
}

/** An agent's request for a top-level task that is not its child; the renderer creates it
 *  like the New Task dialog would, inheriting the creator's project, agent and sandbox. */
export interface IndependentTaskRequest {
  creatorTaskId: string;
  name: string;
  prompt: string;
  /** Pass to `assertIndependentLaunch` right before the agent starts. */
  launchId: string;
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
  prompt: string;
  createdAt: string;
  state: 'waiting' | 'delivered' | 'handled' | 'closed';
  reason?: string;
  /** Keep a failed automatic submission visible until the user acknowledges it. */
  deliveryFailed?: boolean;
}

export type DelegationRequest =
  | { action: 'register'; task: TaskAuthorityInput }
  | { action: 'unregister'; taskId: string }
  | { action: 'projectPolicy'; policy: ProjectDelegationPolicy }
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
  | { action: 'closeParent'; taskId: string; deleteBranch?: boolean }
  | { action: 'detachChild'; taskId: string }
  | { action: 'assertIndependentLaunch'; launchId: string };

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
