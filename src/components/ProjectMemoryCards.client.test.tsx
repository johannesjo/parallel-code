import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { produce } from 'solid-js/store';
import { IPC } from '../../electron/ipc/channels';
import type { MemoryEntry } from '../../electron/shared/memory';
import { setStore, store } from '../store/core';
import { libraryView, openLibrary } from '../store/library-page';
import { bumpMemoryRevision } from '../store/memory';
import type { Task } from '../store/types';
import { createProjectMemory } from './MemoryPanel';
import { ProjectThreadList } from './ProjectThreadList';

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock('../lib/ipc', () => ({ invoke: mockInvoke, Channel: vi.fn() }));

function entry(id: string, fields: Partial<MemoryEntry>): MemoryEntry {
  return {
    id: `mem_${id.padStart(16, '0')}`,
    text: `Text of ${id}.`,
    summary: `Summary ${id}`,
    kind: 'fact',
    status: 'active',
    source: { kind: 'user' },
    createdAt: '2026-12-01T10:00:00.000Z',
    ...fields,
  };
}

const fromTask = { kind: 'agent', taskId: 'task-1', taskName: 'Fix login' } as const;
const OLD = entry('1', { summary: 'Use the v1 API' });
const RULE = entry('2', {
  status: 'proposed',
  kind: 'constraint',
  summary: 'Use the v2 API',
  text: 'Call the v2 API only.\nv1 is switched off in March.',
  source: fromTask,
  supersedes: [OLD.id],
});
const GOAL = entry('3', {
  status: 'proposed',
  kind: 'goal',
  summary: 'Ship the beta',
  text: 'Ship the beta in January.',
  source: { kind: 'agent', taskId: 'kanban-agent-proj', taskName: 'Acme' },
});

let entries: MemoryEntry[];
/** Set to make the next review action fail, as the main process would. */
let refusal: string | null;
/** Set to make reading the memory fail. */
let unreadable: string | null;
let host: HTMLDivElement;
let dispose: () => void;

const settle = () => vi.waitFor(() => expect(mockInvoke).toHaveBeenCalled());
const cards = () => [...host.querySelectorAll<HTMLElement>('article')];
const card = (name: string) => cards().find((c) => c.getAttribute('aria-label') === name);
const button = (within: Element | undefined, label: string) => {
  const found = [...(within?.querySelectorAll('button') ?? [])].find(
    (b) => b.textContent?.trim() === label,
  );
  if (!found) throw new Error(`No button ${label}`);
  return found;
};
const changes = () =>
  mockInvoke.mock.calls.filter(([channel]) => channel === IPC.MemoryChange).map(([, args]) => args);

beforeEach(async () => {
  entries = [OLD, RULE, GOAL];
  refusal = null;
  unreadable = null;
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(
    async (channel: string, args: { change: { action: string; id: string } }) => {
      if (channel === IPC.MemoryRead) {
        if (unreadable) throw new Error(unreadable);
        return { entries, staleness: {}, base: 'main' };
      }
      if (channel !== IPC.MemoryChange) return undefined;
      if (refusal) throw new Error(refusal);
      const status = args.change.action === 'accept' ? 'active' : 'archived';
      entries = entries.map((e) => (e.id === args.change.id ? { ...e, status } : e));
      bumpMemoryRevision();
      return null;
    },
  );
  setStore(
    produce((s) => {
      s.projects = [{ id: 'proj', name: 'Acme', path: '/repo', color: '#fff' }];
      s.notification = null;
      s.tasks = {
        'kanban-agent-proj': {
          id: 'kanban-agent-proj',
          projectId: 'proj',
          agentIds: [],
          shellAgentIds: [],
        },
      } as unknown as Record<string, Task>;
    }),
  );
  host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => {
    const memory = createProjectMemory(() => store.projects[0]);
    return <ProjectThreadList projectId="proj" memory={memory} watching />;
  }, host);
  await settle();
  await vi.waitFor(() => expect(cards()).toHaveLength(2));
});

afterEach(() => {
  dispose();
  host.remove();
  openLibrary(null);
});

it('shows each proposed memory in full, with its kind, its task and what it replaces', () => {
  const rule = card('Proposed memory: Use the v2 API');
  expect(rule?.textContent).toContain('Standing instruction to remember · From Fix login');
  expect(rule?.textContent).toContain('Call the v2 API only.\nv1 is switched off in March.');
  expect(rule?.textContent).toContain('Replaces: Use the v1 API');
  const goal = card('Proposed memory: Ship the beta')?.textContent;
  expect(goal).toContain('Current goal to remember · From Project chat');
  expect(goal).not.toContain('Replaces');
});

it('puts what Project chat proposes to remember before its tasks, which read it as they start', () => {
  setStore('tasks', 'kanban-agent-proj', 'taskSuggestions', [
    {
      id: 'suggestion_aaaaaaaa',
      title: 'Write the guide',
      tldr: 'The guide is missing.',
      prompt: 'Write it.',
      createdAt: 1,
      status: 'pending',
      requestId: 'request-1',
    },
  ]);
  expect(cards().map((c) => c.getAttribute('aria-label'))).toEqual([
    'Proposed memory: Ship the beta',
    'Proposed by Project chat: Write the guide',
    'Proposed memory: Use the v2 API',
  ]);
});

it('saves only the proposal whose Save was clicked, and its card leaves', async () => {
  button(card('Proposed memory: Use the v2 API'), 'Save').click();
  await vi.waitFor(() => expect(cards()).toHaveLength(1));
  expect(changes()).toEqual([
    { projectId: 'proj', projectPath: '/repo', change: { action: 'accept', id: RULE.id } },
  ]);
  expect(card('Proposed memory: Ship the beta')).toBeDefined();
  expect(store.notification).toContain('Saved to project memory: Use the v2 API');
});

it('dismisses a proposal without saving it', async () => {
  button(card('Proposed memory: Ship the beta'), 'Dismiss').click();
  await vi.waitFor(() => expect(cards()).toHaveLength(1));
  expect(changes()).toEqual([
    { projectId: 'proj', projectPath: '/repo', change: { action: 'dismiss', id: GOAL.id } },
  ]);
});

it('keeps the card usable and says why when a save is refused', async () => {
  refusal = 'The active memory is full.';
  const save = button(card('Proposed memory: Ship the beta'), 'Save');
  save.click();
  expect(save.disabled).toBe(true);
  await vi.waitFor(() => expect(store.notification).toContain('The active memory is full.'));
  expect(cards()).toHaveLength(2);
  expect(save.disabled).toBe(false);
});

it('does not claim to have saved a proposal the user decided on elsewhere', async () => {
  entries = entries.map((e) => (e.id === GOAL.id ? { ...e, status: 'archived' } : e));
  button(card('Proposed memory: Ship the beta'), 'Save').click();
  await vi.waitFor(() => expect(cards()).toHaveLength(1));
  expect(changes()).toEqual([]);
  expect(store.notification).toBe('Already decided in project memory: Ship the beta');
});

it('says so when the memory cannot be read, instead of dropping what waits', async () => {
  unreadable = 'EACCES: permission denied';
  bumpMemoryRevision();
  await vi.waitFor(() =>
    expect(host.textContent).toContain('Could not read the project memory: EACCES'),
  );
  unreadable = null;
  button(host, 'Try again').click();
  await vi.waitFor(() => expect(card('Proposed memory: Ship the beta')).toBeDefined());
  expect(host.textContent).not.toContain('Could not read');
});

it('opens the Memory tab to change a proposal first', () => {
  button(card('Proposed memory: Ship the beta'), 'Edit').click();
  expect(store.libraryProjectId).toBe('proj');
  expect(libraryView()).toBe('memory');
  expect(changes()).toEqual([]);
});

it('shows no Proposed group when nothing is proposed', async () => {
  entries = [OLD];
  bumpMemoryRevision();
  await vi.waitFor(() => expect(host.querySelector('.threads-group')).toBeNull());
});
