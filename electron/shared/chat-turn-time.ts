import type { ChatItem } from './agent-chat-types.js';

/** Whatever the user did starts the agent's next stretch of work: a message, a
 *  decline's note or a `!` command. */
function startsTurn(item: ChatItem): boolean {
  return item.kind === 'user' || item.kind === 'shell';
}

/** When something was last written to the agent, on whichever device; 0 when nothing says. */
export function lastWrittenAt(items: readonly ChatItem[]): number {
  return Math.max(0, ...items.filter(startsTurn).map((item) => item.at ?? 0));
}

/**
 * Marks the answer that closes the turn ending before `end` with how long the agent
 * worked: from the user's last message to `endedAt`, or from `startedAt` when the
 * turn began later than that message. A turn without an answer, or whose start has
 * no time, is left alone.
 */
export function markTurnTook(
  items: ChatItem[],
  endedAt: number,
  { end = items.length, startedAt }: { end?: number; startedAt?: number } = {},
): void {
  let answer: ChatItem | undefined;
  for (let i = end - 1; i >= 0; i--) {
    const item = items[i];
    // A live turn names its start, so one Claude begins by itself, when a background
    // task ends, is not timed from the message of the turn before.
    const earlier = startedAt !== undefined && item.at !== undefined && item.at < startedAt;
    if (earlier || startsTurn(item)) {
      const from = earlier ? startedAt : item.at;
      if (answer && from !== undefined) answer.tookMs = Math.max(0, endedAt - from);
      return;
    }
    // The answer is the turn's last word, even when bookkeeping calls follow it.
    if (!answer && item.kind === 'assistant') answer = item;
  }
}

/** Replayed history does not say when each turn ended; its last entry does. */
export function markHistoryTurns(items: ChatItem[]): void {
  let endedAt = 0;
  items.forEach((item, index) => {
    if (!startsTurn(item)) {
      endedAt = Math.max(endedAt, item.at ?? 0);
      return;
    }
    if (endedAt) markTurnTook(items, endedAt, { end: index });
    endedAt = 0;
  });
  if (endedAt) markTurnTook(items, endedAt);
}
