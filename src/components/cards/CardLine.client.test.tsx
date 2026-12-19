import { render } from 'solid-js/web';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('../../lib/model-request', () => ({ startModelRequest: vi.fn() }));
vi.mock('../../lib/ipc', () => ({ invoke: vi.fn() }));
vi.mock('../../store/projects', () => ({ getProjectPath: () => '/repo' }));

import { confidenceCard, type CardDefinition, type CardValues } from '../../lib/cards';
import { setStore, store } from '../../store/core';
import type { Task } from '../../store/types';
import { CardLine } from './CardLine';

const RISKS: CardDefinition = {
  id: 'risks',
  name: 'Risks',
  description: '',
  source: { kind: 'agent' },
  slots: [{ id: 'risks', type: 'items', label: 'Risks' }],
  enabled: true,
};

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  setStore('cardDefinitions', []);
});

function showLine(cards: CardDefinition[], values: Record<string, CardValues>) {
  setStore('cardDefinitions', cards);
  setStore('tasks', {
    t1: { id: 't1', projectId: 'p1', agentIds: [], shellAgentIds: [], cards: values },
  } as unknown as Record<string, Task>);
  dispose = render(() => <CardLine task={store.tasks.t1} />, document.body);
  return {
    label: document.querySelector('.card-line-label'),
    text: document.querySelector('.card-line-text')?.textContent,
  };
}

// The narrow card row hides a name marked optional; see `task-card-row` in styles.css.
it('lets a Confidence line go without its name: its scores say what they are', () => {
  const { label, text } = showLine([confidenceCard(true)], {
    confidence: {
      at: 1,
      values: {
        scores: {
          type: 'scores',
          scores: [
            { label: 'Correct', score: 88, why: 'Tested.' },
            { label: 'Complete', score: 76, why: 'Docs missing.' },
          ],
        },
      },
    },
  });
  expect(text).toBe('Correct 88 · Complete 76');
  expect(label?.textContent).toBe('Confidence');
  expect(label?.hasAttribute('data-optional')).toBe(true);
});

it('keeps the name of a card whose line means nothing without it', () => {
  const { label, text } = showLine([RISKS], {
    risks: { at: 1, values: { risks: { type: 'items', items: [] } } },
  });
  expect(text).toBe('None');
  expect(label?.textContent).toBe('Risks');
  expect(label?.hasAttribute('data-optional')).toBe(false);
});
