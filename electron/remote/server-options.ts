import type { PairedDeviceInfo } from './paired-devices.js';
import type {
  RemoteAgentChoice,
  RemoteAttentionState,
  RemoteCloseResult,
  RemoteCloudHandoff,
  RemoteMergeReadiness,
  RemoteMergeResult,
  RemoteProjectChatMessage,
  RemoteProjectChatSendResult,
  RemoteTaskContext,
  RemoteTaskDiff,
  RemoteTaskFile,
  RemoteTaskImage,
} from './protocol.js';
import type { RemoteChatSource } from './chat-bridge.js';
import type { MindMapDocument, MindMapUpdate } from '../shared/mindmap.js';
import type { CanvasRequest } from '../shared/canvas-view.js';
import type { AgentTourPayload } from '../shared/agent-tour.js';
import type { ConfidencePayload } from '../shared/task-confidence.js';
import type { GitHubCustomList } from '../shared/github-list.js';
import type { DecisionFlagInput } from '../shared/project-chat-decision.js';
import type { ScheduleProposalInput, ScheduleProposalResult } from '../shared/schedule-proposal.js';
import type { CardPublishRequest } from '../shared/card-publish.js';
import type { CardConfigChange } from '../shared/card-config.js';
import type { PrDraft } from '../shared/pr-draft.js';
import type { TaskSuggestionRequest, TaskSuggestionResult } from '../shared/task-suggestion.js';
import type { VisualizationOffer, VisualizationOfferResult } from '../shared/visualization.js';
import type { FinishRequestInput, FinishRequestResult } from '../shared/finish-request.js';
import type { MemoryProposalInput } from '../shared/memory.js';
import type {
  SessionCaller,
  SessionCapabilities,
  SessionRequest,
} from '../shared/delegation-types.js';
import type { ReasoningDocument } from '../shared/reasoning.js';
import type { ReasoningUpdate } from '../shared/reasoning-state.js';
import type { Coordinator } from '../mcp/coordinator.js';
import type { ConsultCaller } from '../mcp/consult.js';

export interface RemoteServer {
  /** Stop transport; explicit desktop disconnect also revokes remembered phones. */
  stop: (forgetDevices?: boolean) => Promise<void>;
  registerCanvasAgent: (
    taskId: string,
    agentId: string,
    isActive?: () => boolean,
    session?: { sessionInstanceId: string; capabilities: SessionCapabilities },
  ) => string;
  unregisterCanvasAgent: (agentId: string) => void;
  getSessionAgents: () => SessionCaller[];
  hasCanvasAgents: () => boolean;
  /** Move the listener to another interface; rejects and keeps the old one when the new
   *  bind fails, or rejects with a dead handle (`listening` false) when neither binds. */
  rebind: (host: string) => Promise<void>;
  /** False once the handle has nothing listening and must be dropped by its owner. */
  readonly listening: boolean;
  /** Enable remembered phones only when the desktop explicitly enables remote access. */
  enableRememberedDevices: (filePath: string) => void;
  /**
   * Revoke every phone credential, paired tokens and the QR code's view-only token,
   * while the server keeps running for canvas agents.
   */
  forgetRememberedDevices: () => void;
  /** Paired phones, oldest first, without credentials or anything derived from them. */
  listPairedDevices: () => PairedDeviceInfo[];
  /** Revoke one paired phone; false when no phone has this ID. */
  revokePairedDevice: (id: string) => boolean;
  /** The token a coordinator's agent authenticates with; it is valid only with that task ID. */
  coordinatorTokenFor: (coordinatorTaskId: string) => string;
  /** App-wide coordinator credential; main process only, never written into an agent config. */
  token: string;
  subtaskToken: string;
  mobileToken: string;
  port: number;
  /** Mobile-scoped URL (embedded mobileToken). Safe to send to the renderer. */
  url: string;
  tailscaleUrl: string | null;
  wifiUrl: string | null;
  connectedClients: () => number;
  /** The agents whose terminal or chat a connected phone has open. */
  shownAgentIds: () => string[];
  bindHost: string;
  /** Mint a fresh pairing PIN (shown on the desktop) for a phone to enter. */
  generatePairingPin: () => { pin: string; expiresAt: number };
}

/** A project the mobile "New task" screen can target. */
export interface RemoteProject {
  id: string;
  name: string;
  color?: string;
  icon?: string;
  /** The project the desktop last created a task in. */
  lastUsed?: boolean;
  agentName?: string;
  /** Reasoning levels the project's agent takes; empty when it takes none. */
  efforts?: readonly string[];
  /** The level the agent's own arguments set, which "Default" keeps. */
  configuredEffort?: string;
}

/** The task a paired phone asked for; agent, model and reasoning fall back to the desktop default. */
export type MobileTaskRequest = {
  projectId: string;
  name: string;
  prompt: string;
  agentId?: string;
  model?: string;
  effort?: string;
};

/** What the server needs from the app. A route whose function is missing answers 503. */
export interface StartRemoteServerOptions {
  port: number;
  host?: string;
  staticDir: string;
  getTaskName: (taskId: string) => string;
  getAgentStatus: (agentId: string) => {
    status: 'running' | 'exited';
    exitCode: number | null;
    lastLine: string;
  };
  /** Hears what a client typed into an agent's prompt, once it is written there. */
  onTerminalInput?: (agentId: string, data: string) => void;
  getCoordinator: () => Coordinator | null;
  isOrchestrationEnabled?: () => boolean;
  callSessionTool?: (
    caller: SessionRequest,
    name: string,
    params: Record<string, unknown>,
  ) => Promise<unknown>;
  /** List projects the mobile "New task" screen can target (renderer-backed). */
  getProjects?: () => Promise<RemoteProject[]>;
  /** List agents and models the mobile "New task" screen offers (renderer-backed). */
  getAgentChoices?: () => Promise<RemoteAgentChoice[]>;
  /** Create a top-level task on behalf of a paired phone (renderer-backed). */
  createTaskFromMobile?: (req: MobileTaskRequest) => Promise<{ taskId: string }>;
  readMindMap?: (taskId: string) => Promise<MindMapDocument>;
  readReasoning?: (taskId: string) => Promise<ReasoningDocument>;
  updateReasoning?: (taskId: string, update: ReasoningUpdate) => Promise<ReasoningDocument>;
  updateMindMap?: (taskId: string, update: MindMapUpdate) => Promise<MindMapDocument>;
  /** Open or focus a canvas view for the agent's own task, optionally at a node (renderer-backed). */
  openCanvas?: (taskId: string, request: CanvasRequest) => Promise<void>;
  /** Show a tour the agent wrote for its own task (renderer-backed). */
  publishTour?: (taskId: string, payload: AgentTourPayload) => Promise<unknown>;
  /** Show a confidence rating the agent published for its own task (renderer-backed). */
  publishConfidence?: (taskId: string, payload: ConfidencePayload) => Promise<unknown>;
  /** List the cards the agent may fill on its own task (renderer-backed). */
  listCards?: (taskId: string) => Promise<unknown>;
  /** Replace a card's values with what the agent published for its own task (renderer-backed). */
  publishCard?: (taskId: string, request: CardPublishRequest) => Promise<unknown>;
  /** Read every card definition for an agent that edits them (renderer-backed). */
  readCardConfig?: (taskId: string) => Promise<unknown>;
  /** Save or remove a card definition for an agent; some changes wait for the user (renderer-backed). */
  changeCardConfig?: (taskId: string, change: CardConfigChange) => Promise<unknown>;
  /** Fill the Create pull request dialog with a draft the agent wrote for its own task (renderer-backed). */
  publishPrDraft?: (taskId: string, draft: PrDraft) => Promise<unknown>;
  /** Store the loose ends the agent recorded for its own task's Finish dialog (renderer-backed). */
  publishFinishItems?: (taskId: string, items: string[]) => Promise<unknown>;
  /** Queue or withdraw a separate task the agent suggests from its own task (renderer-backed). */
  changeTaskSuggestions?: (
    taskId: string,
    request: TaskSuggestionRequest,
  ) => Promise<TaskSuggestionResult>;
  /** Offer a page for Visualizations from the agent's own task; the user adds it (renderer-backed). */
  offerVisualization?: (
    taskId: string,
    offer: VisualizationOffer,
  ) => Promise<VisualizationOfferResult>;
  /** Ask to finish the agent's own top-level task; the user merges from its card unless
   *  they approved merging, in the chat or on the card (renderer-backed). */
  requestFinish?: (taskId: string, input: FinishRequestInput) => Promise<FinishRequestResult>;
  /** Mark Project chat as waiting for the user's decision (renderer-backed). */
  flagDecision?: (
    taskId: string,
    input: DecisionFlagInput,
  ) => Promise<{ ok: true; message: string }>;
  /** Save a schedule Project chat proposes, off until the user turns it on (renderer-backed). */
  proposeSchedule?: (
    taskId: string,
    input: ScheduleProposalInput,
  ) => Promise<ScheduleProposalResult>;
  /** Start, read or cancel a consult the agent asks another agent; the caller is its own agent. */
  consult?: (caller: ConsultCaller, body: unknown) => Promise<unknown>;
  /** The active project memory the agent's task may see (renderer resolves the project). */
  readMemory?: (taskId: string) => Promise<unknown>;
  /** Propose a memory entry from the agent's task; the user reviews it in the app. */
  proposeMemory?: (taskId: string, input: MemoryProposalInput) => Promise<unknown>;
  /** Search the Library of the agent's own project (the renderer resolves the project). */
  searchLibrary?: (taskId: string, input: { query: string; limit: number }) => Promise<unknown>;
  /** Read one Library entry of the agent's own project; another project's id is not found. */
  readLibrary?: (taskId: string, id: string) => Promise<unknown>;
  /** Show an issue list the agent ordered and grouped on its project's GitHub page. */
  publishGitHubList?: (taskId: string, list: GitHubCustomList) => Promise<unknown>;
  /** Read a task's notes (renderer-backed). */
  getTaskNotes?: (taskId: string) => Promise<string>;
  /** Read merge readiness for the phone's merge dialog (renderer-backed). */
  getMergeReadiness?: (taskId: string) => Promise<RemoteMergeReadiness>;
  /** The failed-checks prompt for a task's PR, or null when nothing failed (renderer-backed). */
  getFixCiPrompt?: (taskId: string) => Promise<string | null>;
  /** Send a phone-reviewed Fix CI prompt to the task's agent (renderer-backed). */
  sendFixCiPrompt?: (taskId: string, prompt: string) => Promise<void>;
  /** Whether a task can continue in a cloud session, with its default prompt (renderer-backed). */
  getCloudHandoff?: (taskId: string) => Promise<RemoteCloudHandoff>;
  /** Optionally push, then start a cloud session for a paired phone (renderer-backed). */
  startCloudHandoff?: (req: {
    taskId: string;
    prompt: string;
    push: boolean;
    commit: boolean;
  }) => Promise<void>;
  /** Merge a task on behalf of a paired phone (renderer-backed). */
  mergeTaskFromMobile?: (req: {
    taskId: string;
    squash: boolean;
    cleanup: boolean;
    setAside: boolean;
  }) => Promise<RemoteMergeResult>;
  /** Persist a task's notes (renderer-backed). */
  setTaskNotes?: (taskId: string, notes: string) => Promise<void>;
  /** Close a task (renderer-backed); unless `force`, refuses when work would be lost. */
  closeTaskFromMobile?: (taskId: string, force: boolean) => Promise<RemoteCloseResult>;
  /** A task's diff against its base branch (renderer-backed). */
  getTaskDiff?: (taskId: string) => Promise<RemoteTaskDiff>;
  /** An image in a task's folder as a data URL; refuses paths outside it. */
  getTaskImage?: (taskId: string, filePath: string) => Promise<string>;
  /** A text file in a task's folder; refuses paths outside it and files that hold secrets. */
  getTaskFile?: (taskId: string, filePath: string) => Promise<RemoteTaskFile>;
  /** The newest images in a task's folder (renderer-backed folder lookup). */
  listTaskImages?: (taskId: string) => Promise<RemoteTaskImage[]>;
  /** Renderer-derived task attention state (needs input, working, ready, …). */
  getTaskAttention?: (taskId: string) => RemoteAttentionState;
  getTaskContext?: (taskId: string) => RemoteTaskContext | undefined;
  getCollapsedTaskIds?: () => string[];
  /** Tasks whose agent was not started at launch and waits to be resumed. */
  getSuspendedTaskIds?: () => string[];
  /** The Project chat tasks the desktop describes, pinned above the tasks on phones. */
  getProjectChatTaskIds?: () => string[];
  /** Hand a paired phone's message to a project's Project chat (renderer-backed). */
  sendToProjectChatFromMobile?: (
    req: RemoteProjectChatMessage,
  ) => Promise<RemoteProjectChatSendResult>;
  /** The desktop's built-in chats; without it phones only see terminals. */
  chats?: RemoteChatSource;
  /** Ping interval for dropping silent sockets; tests shorten it. */
  heartbeatMs?: number;
}
