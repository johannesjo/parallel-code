import type { ChatItem } from './agent-chat-types.js';

/** Whatever the user did starts the agent's next stretch of work: a message, a
 *  decline's note or a `!` command. */
function startsTurn(item: ChatItem): boolean {
  return item.kind === 'user' || item.kind === 'shell';
}

/**
 * Marks the answer that closes the turn ending before `end` with how long the agent
 * worked: from the user's last message to `endedAt`. A turn without an answer, or
 * whose message has no time, is left alone.
 */
export function markTurnTook(items: ChatItem[], endedAt: number, end = items.length): void {
  let answer: ChatItem | undefined;
  for (let i = end - 1; i >= 0; i--) {
    const item = items[i];
    if (startsTurn(item)) {
      if (answer && item.at !== undefined) answer.tookMs = Math.max(0, endedAt - item.at);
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
    if (endedAt) markTurnTook(items, endedAt, index);
    endedAt = 0;
  });
  if (endedAt) markTurnTook(items, endedAt);
}
