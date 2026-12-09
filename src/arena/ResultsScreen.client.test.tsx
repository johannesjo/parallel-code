import { render } from 'solid-js/web';
import { afterEach, expect, it, vi } from 'vitest';
import { ResultsScreen } from './ResultsScreen';
import { markBattleSaved, resetForNewMatch, setPrompt, startBattle } from './store';
import { setStore, store } from '../store/core';
import { clearNotification } from '../store/notification';
import { DRAFT_OPEN_MESSAGE } from '../store/navigation';

vi.mock('./persistence', () => ({ saveArenaHistory: vi.fn(() => Promise.resolve()) }));
vi.mock('../lib/ipc', () => ({ invoke: vi.fn(() => Promise.resolve([])) }));

let dispose: (() => void) | undefined;
afterEach(async () => {
  dispose?.();
  document.body.replaceChildren();
  setStore('showNewTaskPanel', false);
  setStore('showArena', false);
  setStore('newTaskPrefillPrompt', null);
  clearNotification();
  await resetForNewMatch();
});

it('shows an open task draft unchanged and says why when comparing results', async () => {
  setPrompt('Add a cache');
  startBattle(
    ['a', 'b'].map((id) => ({
      id,
      name: id,
      command: id,
      agentId: `agent-${id}`,
      status: 'exited' as const,
      startTime: 0,
      endTime: 1_000,
      exitCode: 0,
      worktreePath: null,
      branchName: null,
    })),
  );
  markBattleSaved('saved');
  const draft = {
    prompt: 'Draft text',
    projectId: 'p1',
    githubUrl: 'https://github.com/o/r/issues/1',
  };
  setStore('newTaskPrefillPrompt', draft);
  setStore('showNewTaskPanel', true);
  setStore('showArena', true);
  dispose = render(() => <ResultsScreen />, document.body);

  const compare = [...document.querySelectorAll('button')].find((b) =>
    b.textContent?.includes('Compare All'),
  );
  compare?.click();

  await vi.waitFor(() => expect(store.notification).toBe(DRAFT_OPEN_MESSAGE));
  expect(store.newTaskPrefillPrompt).toEqual(draft);
  expect(store.showNewTaskPanel).toBe(true);
  expect(store.showArena).toBe(false);
});
