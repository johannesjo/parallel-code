import { render } from 'solid-js/web';
import { reconcile } from 'solid-js/store';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setStore } from '../store/core';
import { startAllTaskProposals, startTaskProposal, taskProposals } from '../store/task-proposals';
import type { Agent, Task } from '../store/types';
import type { TaskSuggestion } from '../../electron/shared/task-suggestion';
import { TaskProposalCards } from './TaskSuggestionCards';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(() => Promise.resolve([])), fireAndForget: vi.fn() }));
vi.mock('../store/persistence', () => ({ saveState: vi.fn(() => Promise.resolve()) }));
vi.mock('../store/notification', () => ({ showNotification: vi.fn(), NOTIFICATION_ERROR_MS: 1 }));
vi.mock('../store/task-proposals', () => ({
  taskProposals: vi.fn(),
  startTaskProposal: vi.fn(() => Promise.resolve('t2')),
  startAllTaskProposals: vi.fn(() => Promise.resolve({ started: [], failed: [] })),
  dismissTaskProposal: vi.fn(),
}));

const proposal = (id: string, title: string): TaskSuggestion => ({
  id,
  title,
  tldr: '',
  prompt: '',
  createdAt: 1,
  status: 'pending',
});

let dispose: (() => void) | undefined;

beforeEach(() => {
  vi.mocked(taskProposals).mockReturnValue([
    proposal('suggestion_aaaaaaaa', 'First'),
    proposal('suggestion_bbbbbbbb', 'Second'),
  ]);
  setStore('agents', {
    chat: {
      def: { id: 'claude', name: 'Claude Code', command: 'claude', args: [], resume_args: [] },
    } as unknown as Agent,
  });
  setStore('tasks', { creator: { id: 'creator', agentIds: ['chat'] } as unknown as Task });
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <TaskProposalCards creatorTaskId="creator" />, host);
});

afterEach(() => {
  dispose?.();
  document.body.innerHTML = '';
  setStore('tasks', reconcile({}));
  setStore('agents', reconcile({}));
  vi.clearAllMocks();
});

/** Picks a row in the model menu of the card titled `title`. */
function pick(title: string, group: string, label: string): void {
  const card = document.querySelector(`article[aria-label$=": ${title}"]`);
  card?.querySelector<HTMLButtonElement>('button[aria-label^="Task model"]')?.click();
  const row = [
    ...document.querySelectorAll<HTMLButtonElement>(
      `[role="group"][aria-label="${group}"] [role="menuitemradio"]`,
    ),
  ].find((item) => item.textContent === label);
  if (!row) throw new Error(`Missing ${group} row ${label}`);
  row.click();
}

function button(label: string): HTMLButtonElement[] {
  return [...document.querySelectorAll('button')].filter((el) => el.textContent?.trim() === label);
}

it('starts a proposal with the model picked on its own card', () => {
  pick('Second', 'Claude Code', 'haiku');
  button('Start task')[1].click();
  expect(startTaskProposal).toHaveBeenCalledWith('creator', 'suggestion_bbbbbbbb', {
    model: 'haiku',
    effort: '',
  });
});

it('starts all proposals, each with the model picked on its card', () => {
  pick('First', 'Claude Code', 'opus');
  pick('First', 'Reasoning', 'Low');
  button('Start all')[0].click();
  const modelFor = vi.mocked(startAllTaskProposals).mock.calls[0][1];
  expect(modelFor?.('suggestion_aaaaaaaa')).toEqual({ model: 'opus', effort: 'low' });
  expect(modelFor?.('suggestion_bbbbbbbb')).toEqual({ model: '', effort: '' });
});
