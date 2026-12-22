// What the last finished turn of a task Project chat follows came to. Kept with the task,
// so the list of finished tasks above Project chat's prompt box survives a restart, when
// the agent's reply is no longer at hand.

import { quotableText } from '../../electron/shared/memory';

export interface FinishedTurn {
  /** When the turn ended (epoch ms); a prompt sent later makes it an earlier turn's. */
  at: number;
  /** The result as the task's agent put it, in plain text. */
  result?: string;
  /** The reply ends in a question, which Project chat puts to the user. */
  asks?: true;
  /** Merged, or hidden by the user: not listed until the task finishes another turn. */
  hidden?: true;
}

/** The longest result kept, about what two lines of the list hold. */
export const FINISHED_RESULT_CHARS = 300;

/** A saved turn; undefined when absent or malformed. */
export function restoreFinishedTurn(value: unknown): FinishedTurn | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const { at, result, asks, hidden } = value as Record<string, unknown>;
  if (typeof at !== 'number' || !Number.isFinite(at)) return undefined;
  const text = typeof result === 'string' ? quotableText(result, FINISHED_RESULT_CHARS) : '';
  return {
    at,
    ...(text && { result: text }),
    ...(asks === true && { asks }),
    ...(hidden === true && { hidden }),
  };
}
