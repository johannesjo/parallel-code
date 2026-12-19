import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockHook } = vi.hoisted(() => ({ mockHook: { reply: undefined as string | undefined } }));
vi.mock('./agentHookStatus', async (importOriginal) => {
  const hooks = await importOriginal<typeof import('./agentHookStatus')>();
  return {
    ...hooks,
    getAgentHookStatus: (agentId: string) =>
      mockHook.reply === undefined
        ? hooks.getAgentHookStatus(agentId)
        : { lastAssistantMessage: mockHook.reply, updatedAt: 1 },
  };
});
vi.mock('../lib/ipc', () => ({ invoke: vi.fn() }));

import { linksCard } from '../lib/app-facts';
import { invoke } from '../lib/ipc';
import { shownCards } from '../lib/card-display';
import { cardTaskState, collectTaskLinks } from './app-facts';
import { removeCardItem } from './card-values';
import { setStore, store } from './core';
import type { Task } from './types';

const links = () => store.tasks.t1.cards?.links?.values.links;

function sendPrompt(text: string) {
  setStore('tasks', 't1', 'promptHistory', (history = []) => [...history, { text, sentAt: 1 }]);
}

beforeEach(() => {
  mockHook.reply = undefined;
  vi.mocked(invoke).mockReset();
  setStore('showCards', true);
  setStore('cardDefinitions', [linksCard()]);
  setStore('tasks', {
    t1: {
      id: 't1',
      name: 'Fix header',
      projectId: 'p1',
      worktreePath: '/wt',
      agentIds: ['a1'],
      shellAgentIds: [],
      promptHistory: [{ text: 'fix the header', sentAt: 1 }],
    } as unknown as Task,
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('collectTaskLinks', () => {
  it('stays empty and hidden until a reply names a link', async () => {
    mockHook.reply = 'Done, nothing to link.';
    await collectTaskLinks('t1');
    expect(store.tasks.t1.cards?.links).toBeUndefined();
    const task = store.tasks.t1;
    expect(shownCards(store.cardDefinitions, cardTaskState(task))).toEqual([]);
  });

  it('adds up links across turns, newest first, each once with the turn and time it came in', async () => {
    vi.useFakeTimers({ now: 1_000, toFake: ['Date'] });
    mockHook.reply = 'Screenshot at /wt/shots/header.png, see https://example.com/spec.';
    await collectTaskLinks('t1');
    sendPrompt('again');
    vi.setSystemTime(2_000);
    mockHook.reply = 'Wrote docs/header.md:12; shots/header.png still applies.';
    await collectTaskLinks('t1');
    expect(links()).toEqual({
      type: 'items',
      items: [
        { text: 'docs/header.md', severity: 'info', file: 'docs/header.md', turn: 2, at: 2_000 },
        {
          text: 'shots/header.png',
          severity: 'info',
          file: 'shots/header.png',
          turn: 1,
          at: 1_000,
        },
        { text: 'https://example.com/spec', severity: 'info', turn: 1, at: 1_000 },
      ],
    });
    const task = store.tasks.t1;
    expect(shownCards(store.cardDefinitions, cardTaskState(task)).map((c) => c.id)).toEqual([
      'links',
    ]);
  });

  it('leaves out a file that is not there', async () => {
    vi.mocked(invoke).mockImplementation(
      async (_channel, args) => (args as { path: string }).path !== '/wt/shots/never.png',
    );
    mockHook.reply = 'Saved shots/never.png and shots/real.png.';
    await collectTaskLinks('t1');
    expect(links()).toMatchObject({ items: [{ text: 'shots/real.png' }] });
  });

  it('keeps a removed link out when the same reply is read again', async () => {
    mockHook.reply = 'See https://example.com/a and https://example.com/b.';
    await collectTaskLinks('t1');
    const value = links();
    const first = value?.type === 'items' ? value.items[0] : undefined;
    expect(first?.text).toBe('https://example.com/a');
    if (first) removeCardItem('t1', 'links', 'links', first);
    await collectTaskLinks('t1');
    expect(links()).toMatchObject({ items: [{ text: 'https://example.com/b' }] });
    expect(store.tasks.t1.cards?.links?.removed).toEqual(['https://example.com/a']);
  });

  it('collects nothing while the card is off', async () => {
    setStore('cardDefinitions', [{ ...linksCard(), enabled: false }]);
    mockHook.reply = 'See src/a.ts.';
    await collectTaskLinks('t1');
    expect(store.tasks.t1.cards?.links).toBeUndefined();
  });
});
