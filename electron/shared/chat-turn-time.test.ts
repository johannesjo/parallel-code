import { describe, expect, it } from 'vitest';
import type { ChatItem } from './agent-chat-types.js';
import { lastWrittenAt, markHistoryTurns, markTurnTook } from './chat-turn-time.js';

const user = (id: string, at?: number): ChatItem => ({ id, kind: 'user', text: id, at });
const answer = (id: string, at?: number): ChatItem => ({ id, kind: 'assistant', text: id, at });
const tool = (id: string, at?: number): ChatItem => ({
  id,
  kind: 'tool',
  text: '',
  at,
  activity: { type: 'tool', label: id, status: 'completed' },
});

describe('lastWrittenAt', () => {
  it('is the time of the last message or command, whatever the agent did after it', () => {
    const command: ChatItem = { id: 'ls', kind: 'shell', text: 'ls', at: 3_000 };
    expect(lastWrittenAt([user('ask', 1_000), answer('done', 2_000)])).toBe(1_000);
    expect(lastWrittenAt([user('ask', 1_000), command, tool('read', 4_000)])).toBe(3_000);
  });

  it('is 0 while no message has a time', () => {
    expect(lastWrittenAt([])).toBe(0);
    expect(lastWrittenAt([user('ask'), answer('done', 2_000)])).toBe(0);
  });
});

describe('markTurnTook', () => {
  it('times the answer that closes the turn from the user message, past bookkeeping calls', () => {
    const items = [user('ask', 1_000), tool('read'), answer('done'), tool('publish')];
    markTurnTook(items, 76_000);
    expect(items.map((item) => item.tookMs)).toEqual([undefined, undefined, 75_000, undefined]);
  });

  it('leaves a turn without an answer, or before any timed message, alone', () => {
    const toolsOnly = [user('ask', 1_000), tool('read')];
    markTurnTook(toolsOnly, 5_000);
    expect(toolsOnly.some((item) => item.tookMs !== undefined)).toBe(false);

    const untimed = [user('ask'), answer('done')];
    markTurnTook(untimed, 5_000);
    expect(untimed[1].tookMs).toBeUndefined();
  });

  it("keeps a turn the agent began by itself from re-timing the turn before's answer", () => {
    const items = [user('ask', 1_000), answer('first', 4_000), tool('check', 600_000)];
    markTurnTook(items, 610_000, { startedAt: 600_000 });
    expect(items.map((item) => item.tookMs)).toEqual([undefined, undefined, undefined]);
  });

  it('times only the latest turn', () => {
    const items = [user('one', 1_000), answer('first'), user('two', 9_000), answer('second')];
    markTurnTook(items, 12_000);
    expect(items[1].tookMs).toBeUndefined();
    expect(items[3].tookMs).toBe(3_000);
  });
});

describe('markHistoryTurns', () => {
  it('times each replayed turn up to its last entry', () => {
    const items = [
      user('one', 10_000),
      answer('narration', 12_000),
      tool('edit', 13_000),
      answer('first', 40_000),
      tool('publish', 41_000),
      user('two', 100_000),
      answer('second', 160_000),
    ];
    markHistoryTurns(items);
    expect(items.map((item) => item.tookMs)).toEqual([
      undefined,
      undefined,
      undefined,
      31_000,
      undefined,
      undefined,
      60_000,
    ]);
  });

  it('skips turns whose entries have no times', () => {
    const items = [user('one'), answer('first'), user('two', 5_000), answer('second')];
    markHistoryTurns(items);
    expect(items.every((item) => item.tookMs === undefined)).toBe(true);
  });
});
