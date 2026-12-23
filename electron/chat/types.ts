import type {
  AgentChatState,
  ChatImage,
  ChatPermissionMode,
  ChatReply,
  SideExchange,
} from '../shared/agent-chat-types.js';

import type { ChatStateMessage } from '../shared/chat-patch.js';
export interface AgentChat {
  readonly state: AgentChatState;
  /** Receives full states, and item patches while a reply streams. */
  subscribe(publish: (state: ChatStateMessage) => void): void;
  observe(listener: (state: AgentChatState) => void): () => void;
  send(text: string, images?: ChatImage[]): Promise<void>;
  interrupt(): Promise<void>;
  respond(id: string | number, reply: ChatReply): void;
  loadModels(): Promise<void>;
  selectModel(model: string, reasoningEffort?: string): void | Promise<void>;
  /**
   * Run a `!` command in the worktree and add it and its output to the
   * conversation for the agent to answer. Only agents that can record one offer this.
   */
  runShell?(command: string): Promise<void>;
  /** Answers a `/btw` question without adding it to the conversation; Claude only. */
  sideQuestion?(question: string, history: SideExchange[]): Promise<string>;
  /** Only agents whose CLI can change mode mid-session offer this. */
  setPermissionMode?(mode: ChatPermissionMode): Promise<void>;
  /** Whether Codex's automatic review answers its requests in place of the user; Codex only. */
  setAutoReview?(on: boolean): Promise<void>;
  /** `immediate` is for app shutdown: no process may outlive Electron waiting on a timer. */
  stop(immediate?: boolean): void;
  /**
   * Stop, and resolve only once the CLI has let go of the conversation, so the
   * terminal can resume the same session without two processes writing it.
   * Rejects while a turn or a request is still open.
   */
  release(): Promise<Pick<AgentChatState, 'threadId' | 'model' | 'reasoningEffort'>>;
}

export interface ChatStartOptions {
  provider: 'codex' | 'claude';
  agentId: string;
  /** The task this chat belongs to; only chats with one are offered to paired phones. */
  taskId?: string;
  command: string;
  cwd: string;
  env: Record<string, string>;
  threadId?: string;
  skipPermissions?: boolean;
  /** The mode the user picked for this task, overriding their settings' defaultMode. */
  permissionMode?: ChatPermissionMode;
  /** App-owned, task-scoped MCP configuration generated at session startup. */
  mcpArgs?: string[];
  /** The pane's extra CLI flags, such as --chrome, set with "Resume with flags…". Claude only. */
  extraArgs?: string[];
  /** The task's extra folders the agent may also edit. */
  extraFolders?: string[];
  /** As `setAutoReview`; unset, the user's own Codex settings decide. Codex only. */
  autoReview?: boolean;
  /** The model and reasoning level the session starts with; the CLI's own when unset. */
  model?: string;
  effort?: string;
}
