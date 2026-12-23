import { assertOptionalString, assertString } from '../ipc/validate.js';
import {
  isChatDecision,
  validateChatImages,
  type SideExchange,
} from '../shared/agent-chat-types.js';
import type { AgentChat } from './types.js';

/**
 * Validate and run one conversation action. Shared by the desktop IPC handler
 * and paired phones, so both accept exactly the same input.
 */
export function runChatAction(chat: AgentChat, args: Record<string, unknown>): unknown {
  if (args.action === 'models') return chat.loadModels();
  if (args.action === 'selectModel') {
    assertString(args.model, 'model');
    assertOptionalString(args.reasoningEffort, 'reasoningEffort');
    return chat.selectModel(args.model, args.reasoningEffort);
  }
  if (args.action === 'send') {
    assertString(args.text, 'text');
    if (!args.text.trim() || args.text.length > 100_000)
      throw new Error('Enter a message of at most 100,000 characters.');
    return chat.send(args.text, validateChatImages(args.images));
  }
  if (args.action === 'interrupt') return chat.interrupt();
  if (args.action === 'respond') return respond(chat, args);
  throw new Error('Unknown agent chat action.');
}

function respond(chat: AgentChat, args: Record<string, unknown>): void {
  if (typeof args.requestId !== 'string' && typeof args.requestId !== 'number')
    throw new Error('Invalid request ID.');
  if (!isChatDecision(args.decision)) throw new Error('Invalid approval decision.');
  assertOptionalString(args.note, 'note');
  if (args.note && args.note.length > 100_000)
    throw new Error('Enter a note of at most 100,000 characters.');
  let answers: Record<string, string> | undefined;
  if (args.answers !== undefined) {
    if (!args.answers || typeof args.answers !== 'object' || Array.isArray(args.answers))
      throw new Error('Invalid answers.');
    answers = {};
    for (const [key, value] of Object.entries(args.answers)) {
      assertString(value, 'answer');
      answers[key] = value;
    }
  }
  // Only a decline says what to do instead; a note on any other answer is dropped.
  const note = args.decision === 'decline' ? args.note?.trim() : undefined;
  chat.respond(args.requestId, {
    decision: args.decision,
    ...(answers ? { answers } : {}),
    ...(note ? { note } : {}),
  });
}

/** Longest follow-up chain a side panel sends; the panel itself is short-lived. */
const MAX_SIDE_HISTORY = 50;

/** Validate and ask a `/btw` side question. Desktop only, like `!` commands. */
export function askSideQuestion(chat: AgentChat, args: Record<string, unknown>): Promise<string> {
  assertString(args.question, 'question');
  if (!args.question.trim() || args.question.length > 100_000)
    throw new Error('Enter a question of at most 100,000 characters.');
  if (!chat.sideQuestion) throw new Error('This agent cannot answer side questions.');
  return chat.sideQuestion(args.question, sideHistory(args.history));
}

function sideHistory(value: unknown): SideExchange[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_SIDE_HISTORY)
    throw new Error('Invalid side question history.');
  return value.map((entry: unknown) => {
    const exchange = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {};
    assertString(exchange.question, 'question');
    assertString(exchange.response, 'response');
    return { question: exchange.question, response: exchange.response };
  });
}
