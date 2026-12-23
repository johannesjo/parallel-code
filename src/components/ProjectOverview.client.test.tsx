import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { produce, reconcile } from 'solid-js/store';
import { IPC } from '../../electron/ipc/channels';
import type { LibraryIndexEntry } from '../../electron/shared/library';
import type { MemoryEntry, MemoryView } from '../../electron/shared/memory';
import { bumpMemoryRevision } from '../store/memory';
import type { ProjectSchedule } from '../lib/schedules';
import { setStore, store } from '../store/core';
import { openLibrary } from '../store/library-page';
import type { Task } from '../store/types';
import { LibraryPage } from './LibraryPage';

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock('../lib/ipc', () => ({ invoke: mockInvoke, Channel: vi.fn(), fireAndForget: vi.fn() }));

function task(id: string, name: string, extra: Partial<Task> = {}): Task {
  return {
    id,
    name,
    projectId: 'web',
    branchName: id,
    worktreePath: `/repo/${id}`,
    agentIds: [],
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
    gitIsolation: 'worktree',
    ...extra,
  };
}

function memoryEntry(id: string, fields: Partial<MemoryEntry>): MemoryEntry {
  return {
    id: `mem_${id.padStart(16, '0')}`,
    text: `Text of ${id}.`,
    summary: `Summary ${id}`,
    kind: 'fact',
    status: 'active',
    source: { kind: 'user' },
    createdAt: '2026-11-01T00:00:00.000Z',
    ...fields,
  };
}

function finished(id: string, name: string, closedAt: number): LibraryIndexEntry {
  return {
    id: `00000000-0000-4000-8000-00000000000${id}`,
    taskId: `t${id}`,
    name,
    outcome: 'merged',
    closedAt,
    prompts: [`Prompt of ${name}`],
    has: { plan: false, tour: false, report: false, looseEnds: 0 },
  };
}

const schedule: ProjectSchedule = {
  id: 'sched_00000001',
  name: 'Morning triage',
  preset: { kind: 'weekdays', time: '09:00' },
  prompt: 'Triage.',
  agentId: 'claude',
  skipPermissions: false,
  closeIfUnchanged: false,
  enabled: true,
  activeSince: '2026-12-01T00:00:00.000Z',
  missedAt: '2026-12-07T09:00:00.000Z',
};
const nightly: ProjectSchedule = {
  ...schedule,
  id: 'sched_00000002',
  name: 'Nightly',
  enabled: false,
};
delete nightly.missedAt;

const library = [
  finished('2', 'Offline cache', Date.UTC(2026, 10, 20)),
  finished('1', 'Fix auth', Date.UTC(2026, 10, 10)),
];
let memory: MemoryView;
let host: HTMLDivElement;
let dispose: () => void;

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

const card = (title: string) => host.querySelector<HTMLElement>(`section[aria-label="${title}"]`);
/** A row's name, without the detail line under it. */
const rowName = (element: Element | null | undefined) =>
  element?.querySelector('.overview-row-text > span')?.textContent;
const button = (scope: HTMLElement | null, label: string) =>
  [...(scope?.querySelectorAll('button') ?? [])].find(
    (b) => (rowName(b) ?? b.textContent?.trim()) === label,
  );

beforeEach(() => {
  memory = {
    entries: [
      memoryEntry('1', {}),
      memoryEntry('2', { status: 'proposed', summary: 'Tokens refresh early' }),
      memoryEntry('3', { status: 'archived' }),
    ],
    staleness: {},
  };
  mockInvoke.mockReset();
  mockInvoke.mockImplementation((channel: string, args: { itemId?: string }) => {
    if (channel === IPC.LibraryList) return Promise.resolve(structuredClone(library));
    if (channel === IPC.MemoryRead) return Promise.resolve(memory);
    if (channel === IPC.LibraryRead) {
      const entry = library.find((e) => e.id === args.itemId);
      return Promise.resolve(entry && { ...entry, recordedAt: entry.closedAt });
    }
    return Promise.resolve(undefined);
  });
  setStore(
    'tasks',
    reconcile({
      review: task('review', 'Fix login redirect', { needsReview: true }),
      idle: task('idle', 'Update docs'),
      other: task('other', 'Elsewhere', { projectId: 'api' }),
    }),
  );
  setStore('agents', reconcile({}));
  setStore('taskOrder', ['idle', 'review', 'other']);
  setStore('collapsedTaskOrder', []);
  setStore('activeTaskId', null);
  setStore(
    produce((s) => {
      s.projects = [
        {
          id: 'web',
          name: 'Website',
          path: '/repo',
          color: '#0af',
          schedules: [schedule, nightly],
        },
        { id: 'api', name: 'API', path: '/api', color: '#fa0' },
      ];
    }),
  );
  openLibrary('web', 'overview');
  host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <LibraryPage />, host);
});

afterEach(() => {
  dispose();
  host.remove();
  setStore('libraryProjectId', null);
});

it('shows only accepted and current brief entries and opens their editor', async () => {
  const removed = memoryEntry('8', { kind: 'goal', text: 'Old goal' });
  memory = {
    entries: [
      memoryEntry('4', { kind: 'goal', text: 'Ship the beta' }),
      memoryEntry('5', { kind: 'constraint', text: 'No new dependencies' }),
      memoryEntry('6', { kind: 'open-decision', text: 'Support offline mode?' }),
      memoryEntry('7', { kind: 'goal', status: 'proposed', text: 'Unreviewed goal' }),
      removed,
    ],
    staleness: { [removed.id]: { state: 'removed', files: ['gone.ts'] } },
  };
  await settle();
  bumpMemoryRevision();
  await settle();
  const brief = card('Project brief');
  expect([...(brief?.querySelectorAll('.brief-entry') ?? [])].map((e) => e.textContent)).toEqual([
    'Ship the beta',
    'No new dependencies',
    'Support offline mode?',
  ]);
  button(brief, 'Edit in Memory')?.click();
  expect(host.querySelector('#library-tab-memory')?.getAttribute('aria-selected')).toBe('true');
});

it('titles the page with the project and selects the Overview tab', async () => {
  await settle();
  expect(host.querySelector('#library-title')?.textContent?.trim()).toBe('Website');
  expect(host.querySelector('#library-tab-overview')?.getAttribute('aria-selected')).toBe('true');
});

it("groups the project's open tasks as the board does and leaves other projects' out", async () => {
  await settle();
  const tasks = card('Open tasks');
  expect(tasks?.querySelector('h3')?.textContent).toBe('Open tasks · 2');
  expect([...(tasks?.querySelectorAll('h4') ?? [])].map((h) => h.textContent)).toEqual([
    'Needs you',
    'Stopped',
  ]);
  expect(tasks?.textContent).not.toContain('Elsewhere');
});

it('opens a task from the overview', async () => {
  await settle();
  button(card('Open tasks'), 'Update docs')?.click();
  expect(store.activeTaskId).toBe('idle');
  expect(store.libraryProjectId).toBeNull();
});

it('brings a minimized task back when it is opened from the overview', async () => {
  setStore('tasks', 'parked', task('parked', 'Parked idea', { collapsed: true }));
  setStore('collapsedTaskOrder', ['parked']);
  await settle();
  button(card('Open tasks'), 'Parked idea')?.click();
  expect(store.activeTaskId).toBe('parked');
  expect(store.tasks.parked?.collapsed).toBe(false);
  expect(store.taskOrder).toContain('parked');
});

it('says how much memory waits for review and leads to the Memory view', async () => {
  await settle();
  const memoryCard = card('Memory');
  expect(memoryCard?.querySelector('h3')?.textContent).toBe('Memory · 1 active, 1 to review');
  expect(memoryCard?.textContent).toContain('Tokens refresh early');
  button(memoryCard, 'Review proposals')?.click();
  await settle();
  expect(host.querySelector('#library-tab-memory')?.getAttribute('aria-selected')).toBe('true');
});

it('says so when the memory cannot be read', async () => {
  const listed = mockInvoke.getMockImplementation();
  mockInvoke.mockImplementation((channel: string, args: unknown) =>
    channel === IPC.MemoryRead ? Promise.reject(new Error('EACCES')) : listed?.(channel, args),
  );
  dispose();
  dispose = render(() => <LibraryPage />, host);
  await settle();
  expect(card('Memory')?.textContent).toContain('Could not read the memory.');
});

it('names a missed run and a schedule that is off', async () => {
  await settle();
  const items = [...(card('Schedules')?.querySelectorAll('li') ?? [])].map((li) => [
    rowName(li),
    li.querySelector('.overview-row-text > small')?.textContent,
  ]);
  expect(items[0]?.[0]).toBe('Morning triage');
  expect(items[0]?.[1]).toMatch(/^Missed /);
  expect(items[1]).toEqual(['Nightly', 'Off']);
  // Only the missed run asks for the user.
  const details = card('Schedules')?.querySelectorAll('.overview-row-text > small');
  expect([...(details ?? [])].map((d) => d.classList.contains('overview-row-urgent'))).toEqual([
    true,
    false,
  ]);
});

it('opens the Schedules view from a schedule', async () => {
  await settle();
  button(card('Schedules'), 'Nightly')?.click();
  await settle();
  expect(host.querySelector('#library-tab-schedules')?.getAttribute('aria-selected')).toBe('true');
});

it('opens the chosen finished task in the Library, not the newest one', async () => {
  await settle();
  const rows = [...(card('Recently finished')?.querySelectorAll('li > button') ?? [])];
  expect(rows.map(rowName)).toEqual(['Offline cache', 'Fix auth']);
  (rows[1] as HTMLButtonElement).click();
  await settle();
  expect(host.querySelector('#library-tab-tasks')?.getAttribute('aria-selected')).toBe('true');
  expect(host.querySelector('#library-item-title')?.textContent).toBe('Fix auth');
});

it('opens the issue browser in place of the page', async () => {
  await settle();
  button(card('Plan'), 'GitHub issues')?.click();
  expect(store.githubIssuesProjectId).toBe('web');
  expect(store.libraryProjectId).toBeNull();
});

it('opens the plan board in place of the page', async () => {
  await settle();
  button(card('Plan'), 'Plan')?.click();
  expect(store.kanbanProjectId).toBe('web');
  expect(store.libraryProjectId).toBeNull();
  setStore('kanbanProjectId', null);
  setStore('boardView', false);
});

it('says so when the Library cannot be read', async () => {
  const listed = mockInvoke.getMockImplementation();
  mockInvoke.mockImplementation((channel: string, args: unknown) =>
    channel === IPC.LibraryList ? Promise.reject(new Error('disk gone')) : listed?.(channel, args),
  );
  dispose();
  dispose = render(() => <LibraryPage />, host);
  await settle();
  expect(card('Recently finished')?.textContent).toContain('Could not read History.');
  expect(card('Open tasks')).not.toBeNull();
});
