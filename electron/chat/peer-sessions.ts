import type { AgentChatState, ChatItem, ChatRequest } from '../shared/agent-chat-types.js';
import type { AgentChat } from './types.js';

/**
 * Chat view sessions that peers can read and prompt, keyed by the agent ID their MCP
 * session calls tools with. That ID is the chat's own canvas credential, never the
 * task agent's ID, so a terminal and a chat of one agent stay separate sessions.
 */
const linked = new Map<string, () => AgentChat | undefined>();
// shortcut: never cleared, a small entry per chat started; clear a task's when it closes if they add up.
const everLinked = new Map<string, () => AgentChat | undefined>();

/**
 * Makes a chat reachable through its tool session. `chat` is read on each use: the
 * session is registered before the chat process exists. Returns the unlink function.
 */
export function linkChatSession(
  sessionAgentId: string,
  chat: () => AgentChat | undefined,
): () => void {
  linked.set(sessionAgentId, chat);
  everLinked.set(sessionAgentId, chat);
  return () => {
    if (linked.get(sessionAgentId) === chat) linked.delete(sessionAgentId);
  };
}

/** The running chat behind a tool session; undefined for terminals and ended chats. */
export function chatForSession(sessionAgentId: string): AgentChat | undefined {
  return ifRunning(linked.get(sessionAgentId)?.());
}

/** Like `chatForSession`, but finds the agent's running chat also when it was restarted, which
 *  gave it another session. */
export function agentChatOfSession(sessionAgentId: string): AgentChat | undefined {
  return ifRunning(everLinked.get(sessionAgentId)?.());
}

function ifRunning(chat: AgentChat | undefined): AgentChat | undefined {
  return chat && chat.state.status !== 'closed' ? chat : undefined;
}

/** Whether a message sent now starts a turn: the chat is idle and asks nothing. */
export function chatAcceptsPrompt(chat: AgentChat): boolean {
  return chat.state.status === 'ready' && chat.state.requests.length === 0;
}

function itemText(item: ChatItem): string {
  if (item.kind === 'user') return `> ${item.text.replace(/\n/g, '\n> ')}`;
  if (item.kind === 'assistant') return item.text;
  // A terminal folds thinking away too; peers act on what the agent said and did.
  if (item.kind === 'thinking') return '';
  const activity = item.activity;
  const head = activity
    ? `[${activity.command ?? activity.label}: ${activity.status}]`
    : `[${item.kind}]`;
  // Tool output can be long and is rarely the answer; the head says what ran.
  return item.kind === 'shell' && item.text ? `${head}\n${item.text}` : head;
}

function requestText(request: ChatRequest): string {
  if (request.kind === 'approval') {
    const head = `[Waiting for the user to approve: ${request.action ?? request.text}]`;
    return request.action ? `${head}\n${request.text}` : head;
  }
  const questions = (request.questions ?? []).map((q) => {
    const options = q.options.map((option) => option.label).join(' / ');
    return options ? `${q.question} (${options})` : q.question;
  });
  return [`[Waiting for the user to answer: ${request.text}]`, ...questions].join('\n');
}

/**
 * The conversation as plain text, oldest first, for peers that read a chat as they read
 * a terminal: user messages quoted with `>`, replies as written, tools as one line each.
 * Open questions and approvals come last, as a terminal would show its prompt, and so
 * does an error, so a failed turn never reads as its previous reply.
 */
export function chatTranscript(
  state: Pick<AgentChatState, 'items' | 'requests' | 'error'>,
): string {
  const error = state.error ? [`[Error: ${state.error}]`] : [];
  return [...state.items.map(itemText), ...state.requests.map(requestText), ...error]
    .filter((text) => text.trim())
    .join('\n\n');
}
