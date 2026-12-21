/**
 * Project chat marks itself as waiting for the user's decision through the
 * `flag_decision` MCP tool, so a question asked only in its reply text still
 * reaches the Board's Needs you lane and the phone. Shared by the MCP server,
 * the remote route and the renderer.
 */

export const DECISION_FLAG_LIMITS = {
  /** One line the Board and the phone can show. */
  questionLength: 200,
  payloadBytes: 2048,
} as const;

export interface DecisionFlagInput {
  question: string;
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
  const unknown = Object.keys(record).filter((key) => key !== 'question');
  if (unknown.length > 0)
    throw new Error(`flag_decision takes only question, not ${unknown.join(', ')}.`);
  if (typeof record.question !== 'string') throw new Error('question must be a string.');
  // One line: the Board and the phone show it in a single row.
  const question = record.question.replace(/\s+/g, ' ').trim();
  if (!question) throw new Error('question must not be empty.');
  if (question.length > DECISION_FLAG_LIMITS.questionLength)
    throw new Error(
      `question takes at most ${DECISION_FLAG_LIMITS.questionLength} characters; put the detail in your reply.`,
    );
  return { question };
}
