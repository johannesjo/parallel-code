/**
 * Project chat marks itself as waiting for the user's decision through the
 * `flag_decision` MCP tool, so a question asked only in its reply text still
 * reaches the Board's Needs you lane and the phone. Shared by the MCP server,
 * the remote route and the renderer.
 */

import { parseRememberedNote } from './memory.js';
import { UNSAFE_TEXT } from './task-suggestion.js';

export const DECISION_FLAG_LIMITS = {
  /** One line the Board and the phone can show. */
  questionLength: 200,
  answers: 3,
  answerLength: 80,
  payloadBytes: 2048,
} as const;

export interface DecisionFlagInput {
  question: string;
  answers?: string[];
}

/**
 * The flag names no task or project: the app takes them from the calling session,
 * so Project chat can only flag itself. Unknown keys throw, so a misspelt
 * `question` is not silently dropped.
 */
export function parseDecisionFlag(value: unknown): DecisionFlagInput {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('flag_decision takes an object {question}.');
  const record = value as Record<string, unknown>;
  const unknown = Object.keys(record).filter((key) => key !== 'question' && key !== 'answers');
  if (unknown.length > 0)
    throw new Error(
      `flag_decision takes only question and optional answers. Unknown fields: ${unknown.join(', ')}.`,
    );
  if (typeof record.question !== 'string') throw new Error('question must be a string.');
  // One line: the Board and the phone show it in a single row.
  const question = record.question.replace(/\s+/g, ' ').trim();
  if (!question) throw new Error('question must not be empty.');
  if (question.length > DECISION_FLAG_LIMITS.questionLength)
    throw new Error(
      `question takes at most ${DECISION_FLAG_LIMITS.questionLength} characters; put the detail in your reply.`,
    );
  if (UNSAFE_TEXT.test(question)) throw new Error('The question contains hidden characters.');
  if (record.answers === undefined) return { question };
  const { answers } = record;
  if (!Array.isArray(answers) || answers.length > DECISION_FLAG_LIMITS.answers)
    throw new Error(`Supply at most ${DECISION_FLAG_LIMITS.answers} suggested answers.`);
  const choices = answers.map((value: unknown) => {
    const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
    if (
      !text ||
      text.length > DECISION_FLAG_LIMITS.answerLength ||
      UNSAFE_TEXT.test(text) ||
      /^[!/$]/.test(text) ||
      parseRememberedNote(text)
    )
      throw new Error('Each suggested answer must be short, visible plain text.');
    return text;
  });
  return { question, ...(choices.length && { answers: [...new Set(choices)] }) };
}
