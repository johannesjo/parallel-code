import { afterEach, describe, expect, it, vi } from 'vitest';
import { produce } from 'solid-js/store';
import type { ChatItem } from '../../electron/shared/agent-chat-types';
import { latestAgentMessage, turnAgentReply } from './agent-message';
import { setStore } from './core';
import type { Task } from './types';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(), Channel: vi.fn() }));
vi.mock('./agent-chat', () => ({ isAgentChat: () => true }));

const task = { id: 't', agentIds: ['a'] } as unknown as Task;

function chat(items: Pick<ChatItem, 'kind' | 'text'>[]): void {
  setStore('agents', 'a', {
    chatState: {
      status: 'ready',
      items: items.map((item, i) => ({ id: `i${i}`, ...item })),
      requests: [],
    },
  } as never);
}

afterEach(() => {
  setStore(
    produce((s) => {
      s.agents = {};
    }),
  );
});

describe('latestAgentMessage', () => {
  it('takes the newest chat reply', () => {
    chat([
      { kind: 'user', text: 'Fix the login' },
      { kind: 'assistant', text: 'Fixed the login.' },
      { kind: 'tool', text: 'npm test' },
    ]);
    expect(latestAgentMessage(task, { thisTurn: true })).toEqual({
      text: 'Fixed the login.',
      isReply: true,
    });
  });

  it('with thisTurn, never takes a reply from before the user’s last message', () => {
    chat([
      { kind: 'user', text: 'Fix the login' },
      { kind: 'assistant', text: 'Fixed the login.' },
      { kind: 'user', text: 'Now run the tests' },
      { kind: 'tool', text: 'npm test' },
    ]);
    expect(latestAgentMessage(task, { thisTurn: true }).isReply).toBe(false);
    // Without it, as cards show it: the newest reply, whatever its turn.
    expect(latestAgentMessage(task).text).toBe('Fixed the login.');
  });
});

describe('turnAgentReply', () => {
  it('takes every reply since the user’s last message, newest first', () => {
    chat([
      { kind: 'user', text: 'Fix the login' },
      { kind: 'assistant', text: 'Earlier turn.' },
      { kind: 'user', text: 'Now add a screenshot' },
      { kind: 'assistant', text: 'Took shots/a.png.' },
      { kind: 'tool', text: 'npm test' },
      { kind: 'assistant', text: '  ' },
      { kind: 'assistant', text: 'Done.' },
    ]);
    expect(turnAgentReply(task)?.texts).toEqual(['Done.', 'Took shots/a.png.']);
  });

  it('is empty when the turn has no reply yet', () => {
    chat([
      { kind: 'assistant', text: 'Earlier turn.' },
      { kind: 'user', text: 'Again' },
    ]);
    expect(turnAgentReply(task)).toBeUndefined();
  });
});
