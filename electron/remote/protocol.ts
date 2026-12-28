import type { AgentChatState } from '../shared/agent-chat-types.js';

/**
 * Task attention state, mirrored from the desktop's TaskAttentionState so the
 * mobile overview can show the same richer status ("needs input", "working",
 * etc.) rather than just running/exited. Kept as a string union at this shared
 * boundary; the renderer maps its TaskAttentionState onto these values.
 */
export type RemoteAttentionState =
  | 'idle'
  | 'active'
  | 'shell_busy'
  | 'needs_input'
  | 'error'
  | 'ready'
  | 'review';

/** Agent summary sent in the agents list. */
export interface RemoteAgent {
  agentId: string;
  taskId: string;
  taskName: string;
  status: 'running' | 'exited';
  exitCode: number | null;
  lastLine: string;
  projectName?: string;
  projectColor?: string;
  /** Project icon id; the phone falls back to the color square for unknown ids. */
  projectIcon?: string;
  agentName?: string;
  /** Richer, renderer-derived task status. Defaults to 'idle' when unknown. */
  attention: RemoteAttentionState;
  /** Set for the app's built-in chat, which has no terminal to stream. */
  kind?: 'chat';
  /** True when the task is collapsed / minimized on the desktop. */
  collapsed?: boolean;
  /** True when the task's agent has no process and waits to be resumed on the desktop. */
  suspended?: boolean;
  /** Overall PR check status; absent without an open PR that reports checks. */
  ci?: RemoteCiStatus;
  /** The desktop board lane the task sits in, so the phone groups tasks the same way. */
  lane?: RemoteBoardLane;
  /** The task's open pull request, as the desktop board card shows it. */
  pr?: RemoteTaskPr;
  /**
   * Set on a project's Project chat, which the phone pins above the tasks: the
   * project's id. Set by the main process from the task id, never by the renderer.
   */
  projectChat?: string;
  /** Messages waiting in Project chat's outbox until it can take them. */
  waiting?: number;
  /** Why they wait, in words for someone away from the computer. */
  waitReason?: string;
  /** What the project's Project chat follows and proposes, as the desktop's Open tasks list. */
  threads?: RemoteThreads;
}

export interface RemoteThread {
  /** Set for a task, which the row leads to; proposals are decided on the computer. */
  taskId?: string;
  name: string;
  line: string;
}

export interface RemoteThreads {
  needYou: number;
  /** What the desktop counts beside it, such as "2 to review · 3 working". */
  others: string;
  /** In the list's order, none of them empty. */
  groups: { name: string; threads: RemoteThread[] }[];
}

/** The longest message a phone sends to Project chat, as its message box allows. */
export const MAX_PROJECT_CHAT_MESSAGE_CHARS = 4000;

/** A paired phone's message for a project's Project chat, as the renderer gets it. */
export interface RemoteProjectChatMessage {
  projectId: string;
  text: string;
  /**
   * Refuse it, saying why, where it would have to wait. For a phone that cannot
   * show what waits: it keeps the text and its user decides.
   */
  onlyNow?: boolean;
}

/** What became of a message a paired phone sent to Project chat. */
export interface RemoteProjectChatSendResult {
  /** `sending`: being written to Project chat now; `waiting`: in its outbox until it can take it. */
  status: 'sending' | 'waiting';
  /** Why it waits, as the desktop puts it. */
  reason?: string;
}

/** Mirrors the board card's PR row (src/components/board/TaskStatus.tsx). */
export interface RemoteTaskPr {
  url: string;
  /** The board's status line, such as "CI failed" or "CI passed · Review needed". */
  label?: string;
  kind?: RemotePrStatusKind;
  /** Babysitting is on: the desktop sends the agent what the PR needs until it is merged. */
  babysit?: boolean;
}

/** Mirrors PrBoardStatusKind in src/store/pr-checks-state.ts. */
export type RemotePrStatusKind = 'merged' | 'ready' | 'blocked' | 'running' | 'failed';

export type RemoteCiStatus = 'pending' | 'failure' | 'success';

/** Mirrors the desktop board's lanes (src/store/task-board-lanes.ts). */
/** The desktop board's lanes; the main process passes on only these. */
export const REMOTE_BOARD_LANES = [
  'needs',
  'stopped',
  'working',
  'pr',
  'ready',
  'done',
  'snoozed',
] as const;
export type RemoteBoardLane = (typeof REMOTE_BOARD_LANES)[number];

/** A model the mobile "New task" screen offers, with the reasoning levels it takes. */
export interface RemoteModelChoice {
  id: string;
  label: string;
  efforts: readonly string[];
}

/** An agent the mobile "New task" screen can launch, with the models it offers. */
export interface RemoteAgentChoice {
  id: string;
  name: string;
  /** The agent the desktop New task dialog would preselect. */
  isDefault: boolean;
  /** Model overrides; empty when the agent only runs with its configured model. */
  models: RemoteModelChoice[];
  /** Reasoning levels that apply while no model is picked; empty when it takes none. */
  efforts: readonly string[];
  /** What the agent's own arguments set, which "Default" keeps; empty when they set none. */
  configuredModel: string;
  configuredEffort: string;
}

/**
 * The desktop's answer to a phone's close request. `closed: false` means
 * nothing was closed because closing would lose work; `warnings` says what.
 */
export type RemoteCloseResult = { closed: true } | { closed: false; warnings: string[] };

/** A merge that went through. Work it would have deleted keeps the task open, a sentence each. */
export interface RemoteMergeResult {
  kept: string[];
}

/** A task's notes. `version` names exactly this text; a phone that saves an edit of it sends it back. */
export interface RemoteTaskNotes {
  notes: string;
  version: string;
}

/** A task's changes against its base branch, as a unified diff; `truncated` when cut short. */
export interface RemoteTaskDiff {
  diff: string;
  truncated: boolean;
  /** True when the task has no branch of its own, so there is nothing to compare. */
  unsupported?: boolean;
}

/** A text file in a task's folder; `truncated` when only its start was sent. */
export interface RemoteTaskFile {
  content: string;
  truncated: boolean;
}

/** An image in a task's folder, for the phone's image list. */
export interface RemoteTaskImage {
  /** Relative to the task folder, with `/` separators. */
  path: string;
  /** Last modified, in ms since the epoch. */
  modifiedAt: number;
}

/** One readiness row in a phone's merge dialog; mirrors the desktop's panel. */
export interface RemoteReadinessCheck {
  label: string;
  status: 'pass' | 'warning' | 'blocked' | 'checking' | 'neutral';
  detail: string;
}

/**
 * Read-only merge readiness, plus the flags a phone's confirm dialog needs.
 * Built by the desktop's own `buildMergeReadiness`, so both surfaces agree on
 * what blocks a merge. `canMerge` is false only for a blocker, never a warning.
 */
export interface RemoteMergeReadiness {
  readiness: {
    overall: 'ready' | 'attention' | 'blocked' | 'checking';
    checks: RemoteReadinessCheck[];
  };
  canMerge: boolean;
  /**
   * Uncommitted changes in the checkout the merge lands in, named in `checks`:
   * the merge can set them aside, or waits until the user clears them.
   */
  targetChanges?: 'set-aside' | 'blocked';
  baseBranch: string;
  branchName: string;
}

/**
 * Whether a task can continue in a claude.ai cloud session, with what the phone's
 * dialog shows: the desktop's default prompt, whether its branch can be pushed first,
 * the uncommitted changes a push would leave behind unless committed, and the link of
 * the task's last cloud session.
 */
export type RemoteCloudHandoff =
  | {
      available: true;
      prompt: string;
      branchName: string;
      canPush: boolean;
      /** Optional: desktops from before it was added leave it out. */
      uncommitted?: { count: number; untracked: number; paths: string[] };
      /** The prompt for each choice about the uncommitted changes; `prompt` is the default one. */
      prompts?: { committing: string; leavingBehind: string };
      sessionUrl?: string;
    }
  | { available: false; reason: string };

/** Metadata attached to a task's remote agent entry. */
export type RemoteTaskContext = Pick<
  RemoteAgent,
  'projectName' | 'projectColor' | 'projectIcon' | 'agentName' | 'lastLine'
> & {
  taskName?: string;
  collapsed?: boolean;
  ci?: RemoteCiStatus;
  lane?: RemoteBoardLane;
  pr?: RemoteTaskPr;
  waiting?: number;
  waitReason?: string;
  threads?: RemoteThreads;
};

/** Conversation actions a paired phone may take on a running chat. */
export const REMOTE_CHAT_ACTIONS = [
  'models',
  'selectModel',
  'send',
  'interrupt',
  'respond',
] as const;
export type RemoteChatAction = (typeof REMOTE_CHAT_ACTIONS)[number];

// --- Server -> Client messages ---

export interface OutputMessage {
  type: 'output';
  agentId: string;
  data: string; // base64
}

export interface StatusMessage {
  type: 'status';
  agentId: string;
  status: 'running' | 'exited';
  exitCode: number | null;
}

export interface AgentsMessage {
  type: 'agents';
  list: RemoteAgent[];
}

export interface ScrollbackMessage {
  type: 'scrollback';
  agentId: string;
  data: string; // base64
  cols: number;
  rows?: number;
}

/** The PTY took a new size; output after this is written for it. */
export interface TerminalSizeMessage {
  type: 'terminal-size';
  agentId: string;
  cols: number;
  rows: number;
}

/** The whole conversation, sent on subscribe and then at most every few hundred ms. */
export interface ChatStateMessage {
  type: 'chat-state';
  agentId: string;
  state: AgentChatState;
}

/** Answers an `input` or `chat-action` that carried a requestId. */
export interface InputResultMessage {
  type: 'input-result';
  requestId: string;
  ok: boolean;
  error?: string;
}

/**
 * The desktop's base URLs (`http://ip:port`) on each network, sent after auth so
 * the phone app can switch between Wi-Fi and Tailscale without scanning again.
 */
export interface AddressesMessage {
  type: 'addresses';
  /** The first of `lan`, kept for phone builds that predate `lan`. */
  wifi: string | null;
  tailscale: string | null;
  /** Every local-network address, such as Wi-Fi and Ethernet on one desktop. */
  lan: string[];
}

export type ServerMessage =
  | AddressesMessage
  | OutputMessage
  | StatusMessage
  | AgentsMessage
  | ScrollbackMessage
  | TerminalSizeMessage
  | ChatStateMessage
  | InputResultMessage;

// --- Client -> Server messages ---

export interface InputCommand {
  type: 'input';
  agentId: string;
  data: string;
  requestId?: string;
  /** Submit a composed message after pasting its text. */
  submit?: boolean;
  /**
   * Keystroke to type before the paste, in its own terminal write. Agent TUIs
   * open their shell prompt only for a `!` that arrives alone; inside a paste
   * it stays literal text.
   */
  prefixKey?: string;
}

export interface ResizeCommand {
  type: 'resize';
  agentId: string;
  cols: number;
  rows: number;
}

/**
 * A paired phone's terminal size for an agent it is viewing: the PTY takes it
 * so full-screen TUIs fill the phone. Without cols/rows it hands the size back
 * to the desktop; so does disconnecting.
 */
export interface ViewSizeCommand {
  type: 'view-size';
  agentId: string;
  cols?: number;
  rows?: number;
}

/** Wheel turns in one scroll message, so each stays a small terminal write. */
export const MAX_SCROLL_LINES = 100;

/**
 * A paired phone's swipe over a full-screen TUI, sent on as mouse-wheel turns
 * so the agent scrolls its own transcript. Negative lines scroll up; col and
 * row are the 1-based cell under the finger.
 */
export interface ScrollCommand {
  type: 'scroll';
  agentId: string;
  lines: number;
  col: number;
  row: number;
}

export interface KillCommand {
  type: 'kill';
  agentId: string;
}

export interface SubscribeCommand {
  type: 'subscribe';
  agentId: string;
}

export interface UnsubscribeCommand {
  type: 'unsubscribe';
  agentId: string;
}

export interface ChatSubscribeCommand {
  type: 'chat-subscribe' | 'chat-unsubscribe';
  agentId: string;
}

export interface ChatActionCommand {
  type: 'chat-action';
  agentId: string;
  requestId: string;
  action: RemoteChatAction;
  /** Action arguments, validated by the same code as the desktop's. */
  params: Record<string, unknown>;
}

export interface AuthCommand {
  type: 'auth';
  token: string;
}

export type ClientMessage =
  | AuthCommand
  | InputCommand
  | ResizeCommand
  | ViewSizeCommand
  | ScrollCommand
  | KillCommand
  | SubscribeCommand
  | UnsubscribeCommand
  | ChatSubscribeCommand
  | ChatActionCommand;

/** Minimal validation for incoming client messages. */
export function parseClientMessage(raw: string): ClientMessage | null {
  try {
    const msg = JSON.parse(raw) as Record<string, unknown>;
    if (typeof msg.type !== 'string') return null;

    // Auth message doesn't require agentId
    if (msg.type === 'auth') {
      if (typeof msg.token !== 'string' || msg.token.length > 200) return null;
      return { type: 'auth', token: msg.token };
    }

    if (typeof msg.agentId !== 'string' || msg.agentId.length > 100) return null;

    switch (msg.type) {
      case 'input':
        if (typeof msg.data !== 'string') return null;
        if (msg.data.length > 4096) return null;
        if (
          msg.requestId !== undefined &&
          (typeof msg.requestId !== 'string' || !msg.requestId.length || msg.requestId.length > 80)
        )
          return null;
        if (msg.submit !== undefined && typeof msg.submit !== 'boolean') return null;
        if (
          msg.prefixKey !== undefined &&
          (typeof msg.prefixKey !== 'string' || !msg.prefixKey.length || msg.prefixKey.length > 4)
        )
          return null;
        return {
          type: 'input',
          agentId: msg.agentId,
          data: msg.data,
          ...(typeof msg.requestId === 'string' ? { requestId: msg.requestId } : {}),
          ...(typeof msg.submit === 'boolean' ? { submit: msg.submit } : {}),
          ...(typeof msg.prefixKey === 'string' ? { prefixKey: msg.prefixKey } : {}),
        };
      case 'resize':
        if (!isTerminalDimension(msg.cols) || !isTerminalDimension(msg.rows)) return null;
        return {
          type: 'resize',
          agentId: msg.agentId,
          cols: msg.cols,
          rows: msg.rows,
        };
      case 'view-size': {
        if (msg.cols === undefined && msg.rows === undefined)
          return { type: 'view-size', agentId: msg.agentId };
        if (!isTerminalDimension(msg.cols) || !isTerminalDimension(msg.rows)) return null;
        return { type: 'view-size', agentId: msg.agentId, cols: msg.cols, rows: msg.rows };
      }
      case 'scroll':
        if (
          typeof msg.lines !== 'number' ||
          !Number.isInteger(msg.lines) ||
          msg.lines === 0 ||
          Math.abs(msg.lines) > MAX_SCROLL_LINES
        )
          return null;
        if (!isTerminalDimension(msg.col) || !isTerminalDimension(msg.row)) return null;
        return {
          type: 'scroll',
          agentId: msg.agentId,
          lines: msg.lines,
          col: msg.col,
          row: msg.row,
        };
      case 'kill':
        return { type: 'kill', agentId: msg.agentId };
      case 'subscribe':
        return { type: 'subscribe', agentId: msg.agentId };
      case 'unsubscribe':
        return { type: 'unsubscribe', agentId: msg.agentId };
      case 'chat-subscribe':
      case 'chat-unsubscribe':
        return { type: msg.type, agentId: msg.agentId };
      case 'chat-action':
        return parseChatAction(msg, msg.agentId);
      default:
        return null;
    }
  } catch {
    return null;
  }
}

function isTerminalDimension(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 500;
}

function parseChatAction(msg: Record<string, unknown>, agentId: string): ChatActionCommand | null {
  if (typeof msg.requestId !== 'string' || !msg.requestId.length || msg.requestId.length > 80)
    return null;
  if (!REMOTE_CHAT_ACTIONS.includes(msg.action as RemoteChatAction)) return null;
  const params = msg.params ?? {};
  if (typeof params !== 'object' || params === null || Array.isArray(params)) return null;
  return {
    type: 'chat-action',
    agentId,
    requestId: msg.requestId,
    action: msg.action as RemoteChatAction,
    params: params as Record<string, unknown>,
  };
}
