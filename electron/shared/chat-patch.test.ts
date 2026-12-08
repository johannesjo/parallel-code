import { describe, expect, it } from 'vitest';
import type { AgentChatState } from './agent-chat-types.js';
import { applyChatStatePatch, chatStatePatch, isChatStatePatch } from './chat-patch.js';

const user = { id: 'u1', kind: 'user' as const, text: 'Hi' };
const reply = { id: 'a1', kind: 'assistant' as const, text: 'Hel' };
const state = (items: AgentChatState['items']): AgentChatState =>
  ({ status: 'working', items }) as unknown as AgentChatState;

describe('chat state patches', () => {
  it('carries only the changed items, the order and the rest of the state', () => {
    const patch = chatStatePatch(state([user, { ...reply, text: 'Hello' }]), new Set(['a1']));
    expect(patch).toEqual({
      patch: true,
      state: { status: 'working' },
      items: [{ id: 'a1', kind: 'assistant', text: 'Hello' }],
      itemIds: ['u1', 'a1'],
    });
    expect(isChatStatePatch(patch)).toBe(true);
    expect(isChatStatePatch(state([]))).toBe(false);
  });

  it('rebuilds the full state, keeping unchanged items and adding new ones in place', () => {
    const current = state([user]);
    const next = applyChatStatePatch(current, {
      patch: true,
      state: { status: 'working' } as unknown as AgentChatState,
      items: [reply],
      itemIds: ['u1', 'a1'],
    });
    expect(next).toEqual(state([user, reply]));
    expect(next?.items[0]).toBe(current.items[0]);
  });

  it('gives up when the receiver lacks an item, so the next full state repairs it', () => {
    const patch = chatStatePatch(state([user, reply]), new Set(['a1']));
    expect(applyChatStatePatch(state([]), patch)).toBeUndefined();
    expect(applyChatStatePatch(undefined, patch)).toBeUndefined();
  });
});
