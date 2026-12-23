import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { setStore } from '../store/core';
import { setTaskViewportVisibility } from '../store/ui';
import type { TaskAttentionState } from '../store/store';
import { Sidebar } from './Sidebar';

const state = vi.hoisted(() => ({ attention: 'idle' as TaskAttentionState }));
vi.mock('../store/store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../store/store')>()),
  getTaskAttentionState: () => state.attention,
}));
vi.mock('../lib/ipc', () => ({
  invoke: vi.fn(() => Promise.resolve(undefined)),
  fireAndForget: vi.fn(),
  Channel: vi.fn(),
}));

let host: HTMLDivElement;
let dispose: (() => void) | undefined;

beforeEach(() => {
  setStore('projects', [{ id: 'web', name: 'Website', path: '/repo', color: '#0af' }]);
  setStore('tasks', {
    far: {
      id: 'far',
      name: 'Far away',
      projectId: 'web',
      branchName: 'task/far',
      worktreePath: '/repo/far',
      agentIds: [],
      shellAgentIds: [],
      notes: '',
      lastPrompt: '',
      gitIsolation: 'worktree',
    },
  });
  setStore('taskOrder', ['far']);
  setStore('activeTaskId', null);
  setTaskViewportVisibility({ far: 'offscreen-right' });
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  setStore('tasks', {});
  setStore('taskOrder', []);
  setTaskViewportVisibility({});
});

/** Whether the row is lifted out of the list. Its tint is a color-mix(), which
 *  happy-dom drops, so this reads the weight that comes with it. */
function rowStandsOut(attention: TaskAttentionState): boolean {
  state.attention = attention;
  dispose = render(() => <Sidebar />, host);
  const row = host.querySelector<HTMLElement>('.task-item');
  expect(row?.textContent).toContain('Far away');
  return row?.style.fontWeight === '500';
}

it('leaves the row of an agent working off-screen untinted', () => {
  expect(rowStandsOut('active')).toBe(false);
});

it('still tints the row of an off-screen agent that asks a question', () => {
  expect(rowStandsOut('needs_input')).toBe(true);
});

it.each([
  ['needs_input', 'Needs input, off-screen to the right'],
  ['error', 'Error, off-screen to the right'],
] as const)(
  'leaves the row to the name: an arrow for %s, its words on hover',
  (attention, words) => {
    state.attention = attention;
    dispose = render(() => <Sidebar />, host);
    const mark = host.querySelector(`.task-item [aria-label="${words}"]`);
    expect(mark?.textContent).toBe('→');
    expect(mark?.getAttribute('title')).toBe(words);
  },
);
