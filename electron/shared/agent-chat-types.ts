import type { PlanStep } from './agent-plan.js';

export interface ChatItem {
  id: string;
  /** 'shell' is a command the user ran with `!`; it carries a command activity.
   *  'thinking' is what the agent shared of its reasoning, shown folded away. */
  kind: 'user' | 'assistant' | 'tool' | 'shell' | 'thinking';
  text: string;
  images?: ChatImage[];
  /** When the item appeared, in ms since the epoch. Absent where history does not say. */
  at?: number;
  /** On the answer that closes a turn: how long the agent worked since the user's
   *  last message, in ms. */
  tookMs?: number;
  activity?: {
    type: 'command' | 'files' | 'tool';
    label: string;
    status: 'running' | 'completed' | 'failed' | 'declined' | 'interrupted';
    exitCode?: number;
    files?: string[];
    /** The command line a command activity ran; `text` then holds only its output. */
    command?: string;
    /** What a files activity changed, one unified diff per file. */
    diffs?: ChatDiff[];
    /** The latest call of the sub-agent this activity started, shown while it runs. */
    progress?: string;
  };
}

/** A shell, sub-agent or workflow the agent started that runs on its own. */
export interface ChatBackgroundTask {
  id: string;
  kind: 'shell' | 'agent' | 'workflow' | 'task';
  label: string;
}

export interface ChatDiff {
  path: string;
  /** Unified diff hunks: `@@` headers and lines prefixed with ' ', '-' or '+'. */
  diff: string;
  /** Lines added and removed by the whole change, even when `diff` is cut short. */
  added: number;
  removed: number;
}

export interface ChatQuestion {
  id: string;
  question: string;
  isSecret: boolean;
  multiSelect?: boolean;
  options: { label: string; description: string }[];
}

/** How the user answered a request. 'accept-always' also stops the agent asking again. */
export type ChatDecision = 'accept' | 'accept-always' | 'decline';

export function isChatDecision(value: unknown): value is ChatDecision {
  return value === 'accept' || value === 'accept-always' || value === 'decline';
}

/** The user's answer to a request. */
export interface ChatReply {
  decision: ChatDecision;
  /** A question's answers, by question ID. */
  answers?: Record<string, string>;
  /** With a decline: what the agent should do instead. It gets these words with the
   *  refusal, so the user need not send them as a message of their own. */
  note?: string;
}

export interface ChatRequest {
  id: string | number;
  since: number;
  kind: 'approval' | 'question';
  /** What the agent wants to do, in the agent's own words. */
  text: string;
  /** Short noun phrase for the action, e.g. "Read file". Heads the card when present. */
  action?: string;
  /** The raw tool name and arguments, folded away unless the text is only `partial`. */
  details?: string;
  /** The text and diffs leave out part of the call, so the card opens on its details:
   *  nobody should approve what they were not shown. */
  partial?: boolean;
  /** The change an edit asks to make, shown on the card so approving never means
   *  opening the raw arguments first. */
  diffs?: ChatDiff[];
  questions?: ChatQuestion[];
  /** The agent asked that approval not be one keystroke away; open the card on Decline. */
  defaultToNo?: boolean;
  /** Approving can be remembered, so this ask does not come back. */
  canAlwaysAllow?: boolean;
  /** What remembering would change, including any settings file it would write. */
  alwaysAllowNote?: string;
  /** The tool call this request holds up, so only that call's run waits for the user. */
  callId?: string;
}

/**
 * Permission modes a chat session can run in. 'bypassPermissions' is missing on
 * purpose: it cannot be switched on mid-session, so it stays the task's own
 * "skip permissions" setting, applied when the session launches.
 */
export const CHAT_PERMISSION_MODES = ['default', 'auto', 'acceptEdits', 'plan'] as const;
export type ChatPermissionMode = (typeof CHAT_PERMISSION_MODES)[number];

export function isChatPermissionMode(value: unknown): value is ChatPermissionMode {
  return CHAT_PERMISSION_MODES.includes(value as ChatPermissionMode);
}

export interface ChatModel {
  model: string;
  displayName: string;
  defaultReasoningEffort?: string;
  supportedReasoningEfforts: { reasoningEffort: string; description: string }[];
}

/** An earlier `/btw` question and its answer, sent along with a follow-up. */
export interface SideExchange {
  question: string;
  response: string;
}

/** A command or skill the agent accepts at the start of a message. */
export interface ChatCommand {
  /** Defaults to `/` for Claude commands; Codex skills use `$`. */
  prefix?: '/' | '$';
  name: string;
  description: string;
  argumentHint: string;
}

export interface AgentChatState {
  /** Latest PR link in completed agent output, pending the task's branch ownership check. */
  printedPrUrl?: string;
  model?: string;
  reasoningEffort?: string;
  models?: ChatModel[];
  modelsError?: string;
  /** What the composer offers after a leading `/` or `$`; absent when the agent lists none. */
  commands?: ChatCommand[];
  threadId?: string;
  status: 'starting' | 'ready' | 'working' | 'closed';
  /** Background sub-agents and commands still running, which keep the task busy
   *  after the turn ends; absent when none. Servers and watchers do not count. */
  backgroundTasks?: number;
  /** Everything the agent left running in the background, servers and watchers
   *  included, so the user can see it; absent when nothing runs. */
  background?: ChatBackgroundTask[];
  items: ChatItem[];
  requests: ChatRequest[];
  error?: string;
  startedAt?: number;
  interrupted?: boolean;
  /** Latest context estimate, separate from cumulative session token usage. */
  contextUsage?: { usedTokens: number; maxTokens: number };
  tokenUsage?: {
    totalTokens: number;
    inputTokens: number;
    outputTokens: number;
    /** Claude's cumulative SDK accounting restarts when the connection resumes. */
    scope: 'conversation' | 'connection';
  };
  plan?: PlanStep[];
  /** The mode the agent reports it is actually running in, once it says so. */
  permissionMode?: string;
  /** Why the running mode differs from the one the user configured, if it does. */
  permissionNote?: string;
  /** Which of the pane's extra CLI flags the chat left out, and why. */
  flagsNote?: string;
}

export function readContextUsage(
  usedTokens: unknown,
  maxTokens: unknown,
): AgentChatState['contextUsage'] {
  if (
    typeof usedTokens !== 'number' ||
    !Number.isSafeInteger(usedTokens) ||
    usedTokens < 0 ||
    typeof maxTokens !== 'number' ||
    !Number.isSafeInteger(maxTokens) ||
    maxTokens <= 0
  )
    return undefined;
  return { usedTokens, maxTokens };
}

/** Images are sent directly to the provider; the app writes no attachment files. */
export interface ChatImage {
  name: string;
  mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  data: string;
}

export interface ChatSession {
  threadId: string;
  provider: 'codex' | 'claude';
  title: string;
  updatedAt: number;
}

export function restoreChatSessions(value: unknown): ChatSession[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (entry): entry is ChatSession =>
      !!entry &&
      typeof entry === 'object' &&
      typeof entry.threadId === 'string' &&
      entry.threadId.length > 0 &&
      (entry.provider === 'codex' || entry.provider === 'claude') &&
      typeof entry.title === 'string' &&
      typeof entry.updatedAt === 'number' &&
      Number.isFinite(entry.updatedAt),
  );
}

/** Base64 length all of a message's images may add up to: about 6 MB of image data. */
export const MAX_CHAT_IMAGES_BASE64 = 8 * 1024 * 1024;
/** Most images one message may carry. */
export const MAX_CHAT_IMAGES = 4;

export function validateChatImages(value: unknown): ChatImage[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_CHAT_IMAGES)
    throw new Error('Attach at most four images.');
  let size = 0;
  return value.map((image: unknown) => {
    if (!image || typeof image !== 'object') throw new Error('Invalid image attachment.');
    const entry = image as Record<string, unknown>;
    if (
      typeof entry.name !== 'string' ||
      entry.name.length > 255 ||
      !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(String(entry.mediaType)) ||
      typeof entry.data !== 'string' ||
      !entry.data.length ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(entry.data) ||
      entry.data.length % 4 !== 0
    )
      throw new Error('Attach a PNG, JPEG, WebP, or GIF image.');
    size += entry.data.length;
    if (size > MAX_CHAT_IMAGES_BASE64) throw new Error('Images must total less than 6 MB.');
    return {
      name: entry.name,
      mediaType: entry.mediaType as ChatImage['mediaType'],
      data: entry.data,
    };
  });
}
