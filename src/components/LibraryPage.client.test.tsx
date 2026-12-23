import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { produce } from 'solid-js/store';
import { IPC } from '../../electron/ipc/channels';
import type { LibraryIndexEntry, LibraryItem } from '../../electron/shared/library';
import { setStore, store } from '../store/core';
import { bumpLibraryRevision, setLibraryView } from '../store/library-page';
import { openProjectChat, projectChatOnScreen } from '../store/project-chat';
import { resetProjectPageChat } from '../store/project-page-chat';
import { LibraryPage } from './LibraryPage';

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock('../lib/ipc', () => ({ invoke: mockInvoke, Channel: vi.fn() }));

const entries: LibraryIndexEntry[] = [
  {
    id: '00000000-0000-4000-8000-000000000002',
    taskId: 't2',
    name: 'Offline cache',
    outcome: 'merged',
    closedAt: Date.UTC(2026, 10, 20),
    agent: 'Claude Code',
    prompts: ['Store sync data locally'],
    summary: 'Sync works offline.',
    has: { plan: false, tour: false, report: true, looseEnds: 1 },
  },
  {
    id: '00000000-0000-4000-8000-000000000001',
    taskId: 't1',
    name: 'Fix auth',
    outcome: 'closed',
    closedAt: Date.UTC(2026, 10, 10),
    prompts: ['Refresh tokens expire too early'],
    has: { plan: false, tour: false, report: false, looseEnds: 0 },
  },
];

function item(entry: LibraryIndexEntry): LibraryItem {
  return {
    id: entry.id,
    taskId: entry.taskId,
    name: entry.name,
    outcome: entry.outcome,
    closedAt: entry.closedAt,
    recordedAt: entry.closedAt,
    prompts: entry.prompts,
    ...(entry.summary && { report: { summary: entry.summary } }),
    ...(entry.has.looseEnds && { looseEnds: ['Add a metric'] }),
  };
}

let host: HTMLDivElement;
let dispose: () => void;

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  mockInvoke.mockReset();
  let listed = [...entries];
  mockInvoke.mockImplementation((channel: string, args: { itemId?: string }) => {
    // Fresh objects on every list, as IPC gives.
    if (channel === IPC.LibraryList) return Promise.resolve(structuredClone(listed));
    if (channel === IPC.LibraryRead) {
      const entry = listed.find((e) => e.id === args.itemId);
      return Promise.resolve(entry ? item(entry) : null);
    }
    if (channel === IPC.LibraryDelete) {
      listed = listed.filter((e) => e.id !== args.itemId);
      return Promise.resolve(undefined);
    }
    return Promise.resolve(undefined);
  });
  setStore(
    produce((s) => {
      s.projects = [{ id: 'proj', name: 'Acme', path: '/repo', color: '#fff' }];
      s.libraryProjectId = 'proj';
    }),
  );
  host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <LibraryPage />, host);
});

afterEach(() => {
  dispose();
  host.remove();
  resetProjectPageChat();
  setStore('libraryProjectId', null);
  setLibraryView('tasks');
  vi.unstubAllGlobals();
});

const rows = () => [...host.querySelectorAll('.library-list li > button')];
const chatPane = () => host.querySelector('aside[aria-label="Project chat"]');

const chatButton = () => host.querySelector<HTMLButtonElement>('.library-chat-toggle');
const chatTask = 'kanban-agent-proj';

it('opens without Project chat, and starts it only from its button', async () => {
  await settle();
  expect(chatPane()).toBeNull();
  expect(store.tasks[chatTask]).toBeUndefined();
  expect(chatButton()?.textContent?.trim()).toBe('Start Project chat');
  expect(chatButton()?.hasAttribute('aria-pressed')).toBe(false);

  chatButton()?.click();
  expect(chatPane()).not.toBeNull();
  expect(chatButton()?.textContent?.trim()).toBe('Project chat');
  expect(chatButton()?.getAttribute('aria-pressed')).toBe('true');
});

it('closes the chat from the button and from the pane, and remembers it for the project', () => {
  chatButton()?.click();
  chatButton()?.click();
  expect(chatPane()).toBeNull();
  expect(chatButton()?.getAttribute('aria-pressed')).toBe('false');
  expect(store.projects[0].projectChat).toEqual({ closedOnPage: true });

  chatButton()?.click();
  expect(store.projects[0].projectChat).toBeUndefined();
  chatPane()?.querySelector<HTMLButtonElement>('.github-agent-close')?.click();
  expect(chatPane()).toBeNull();
  expect(store.projects[0].projectChat).toEqual({ closedOnPage: true });
});

it("shows Project chat to the left of a code project's page", () => {
  openProjectChat('proj');
  const page = host.querySelector('.library-page');
  const chat = chatPane();
  expect(page).not.toBeNull();
  expect(chat).not.toBeNull();
  // The chat's column comes first, so it sits left of the page.
  expect(page && chat?.compareDocumentPosition(page)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
});

it('makes Project chat a tab of the page in a narrow window, keeping the same pane', () => {
  // The panel inside observes its own size too; only the split's observer matters.
  const observers = new Map<Element, ResizeObserverCallback>();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(el: Element) {
        observers.set(el, this.callback);
      }
      disconnect() {}
    },
  );
  dispose();
  openProjectChat('proj');
  dispose = render(() => <LibraryPage />, host);
  const pane = chatPane();
  const split = host.querySelector('.project-page-split');
  const resized = split && observers.get(split);
  const narrow = (width: number) =>
    resized?.([{ contentRect: { width } } as ResizeObserverEntry], {} as ResizeObserver);
  expect(resized).toBeDefined();
  const tabs = () => [...host.querySelectorAll<HTMLElement>('[role="tab"]')];
  const labels = () => tabs().map((tab) => tab.textContent);
  const selected = () => host.querySelector('[role="tab"][aria-selected="true"]')?.textContent;
  const chatShown = () => split?.classList.contains('chat-shown');
  narrow(1000);
  expect(labels()[0]).toBe('Open tasks');

  narrow(600);
  expect(labels().slice(0, 3)).toEqual(['Project chat', 'Open tasks', 'Context']);
  // The page's own view stays in front until the user picks the chat.
  expect(selected()).toBe('History');
  expect(chatShown()).toBe(false);
  expect(projectChatOnScreen('proj')).toBe(false);
  // After the page, so the page's header stays at the top of the window.
  const page = host.querySelector('.library-page');
  expect(page && chatPane()?.compareDocumentPosition(page)).toBe(Node.DOCUMENT_POSITION_PRECEDING);

  tabs()[0]?.click();
  expect(selected()).toBe('Project chat');
  expect(chatShown()).toBe(true);
  expect(projectChatOnScreen('proj')).toBe(true);
  // A link to another view leaves the chat.
  setLibraryView('threads');
  expect(selected()).toBe('Open tasks');
  expect(chatShown()).toBe(false);
  // The shortcut that focuses the chat brings it to the front first.
  openProjectChat('proj');
  expect(chatShown()).toBe(true);
  expect(chatPane()).toBe(pane);

  narrow(1000);
  expect(labels()[0]).toBe('Open tasks');
  expect(chatShown()).toBe(false);
  // The same element: the chat's terminal is not remounted by the move.
  expect(chatPane()).toBe(pane);
});

it("leaves Project chat off a document project's page, which has no task flow", () => {
  setStore('projects', 0, { kind: 'document', documentPath: '/repo/notes' });
  expect(chatButton()).toBeNull();
  expect(host.querySelector('.library-page')).not.toBeNull();
  expect(chatPane()).toBeNull();
});

it('lists finished tasks newest first and shows the first one', async () => {
  await settle();

  expect(rows().map((row) => row.querySelector('b')?.textContent)).toEqual([
    'Offline cache',
    'Fix auth',
  ]);
  expect(host.querySelector('.library-count')?.textContent).toBe('2 finished tasks');
  expect(host.querySelector('#library-item-title')?.textContent).toBe('Offline cache');
  expect(host.textContent).toContain('Sync works offline.');
  expect(host.textContent).toContain('Add a metric');
});

it('searches prompts, not only names', async () => {
  await settle();
  const search = host.querySelector<HTMLInputElement>('input[type="search"]');
  if (!search) throw new Error('no search field');
  search.value = 'tokens';
  search.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();

  expect(rows().map((row) => row.querySelector('b')?.textContent)).toEqual(['Fix auth']);
  expect(host.querySelector('#library-item-title')?.textContent).toBe('Fix auth');

  search.value = 'nothing like this';
  search.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
  expect(host.textContent).toContain('Nothing matches.');
});

it('deletes an entry only after a second confirmation', async () => {
  await settle();
  const button = (label: string) =>
    [...host.querySelectorAll<HTMLButtonElement>('.library-actions button')].find(
      (b) => b.textContent === label,
    );
  button('Delete…')?.click();
  expect(mockInvoke).not.toHaveBeenCalledWith(IPC.LibraryDelete, expect.anything());
  button('Delete')?.click();
  await settle();

  expect(mockInvoke).toHaveBeenCalledWith(IPC.LibraryDelete, {
    projectId: 'proj',
    itemId: entries[0].id,
  });
  expect(rows().map((row) => row.querySelector('b')?.textContent)).toEqual(['Fix auth']);
});

it('keeps the open entry as it is when the list reloads', async () => {
  await settle();
  const button = (label: string) =>
    [...host.querySelectorAll<HTMLButtonElement>('.library-actions button')].find(
      (b) => b.textContent === label,
    );
  button('Delete…')?.click();
  const reads = () => mockInvoke.mock.calls.filter(([channel]) => channel === IPC.LibraryRead);
  const before = reads().length;
  // Another task of the project closes.
  bumpLibraryRevision();
  await settle();
  expect(button('Delete')).toBeDefined();
  expect(reads()).toHaveLength(before);
  expect(host.textContent).not.toContain('Loading…');
});

it('drops the empty detail pane while the Library is empty, but not for a search', async () => {
  const body = () => host.querySelector('.library-body');
  await settle();
  const search = host.querySelector<HTMLInputElement>('input[type="search"]');
  if (!search) throw new Error('no search field');
  search.value = 'nothing like this';
  search.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
  expect(body()?.classList.contains('library-body-empty')).toBe(false);

  mockInvoke.mockImplementation(() => Promise.resolve([]));
  bumpLibraryRevision();
  await settle();
  expect(body()?.classList.contains('library-body-empty')).toBe(true);
});

it('goes back to the tasks', async () => {
  await settle();
  host.querySelector<HTMLButtonElement>('button[aria-label="Back to tasks"]')?.click();
  expect(store.libraryProjectId).toBeNull();
});

it('keeps the tabs in place while the view changes, so focus stays put', async () => {
  await settle();
  const memoryTab = host.querySelector<HTMLButtonElement>('#library-tab-memory');
  memoryTab?.focus();
  memoryTab?.click();
  await settle();
  expect(host.querySelector('#library-tab-memory')).toBe(memoryTab);
  expect(document.activeElement).toBe(memoryTab);
  host.querySelector<HTMLButtonElement>('#library-tab-tasks')?.click();
  await settle();
  expect(host.querySelector('#library-tab-tasks')?.getAttribute('aria-selected')).toBe('true');
  expect(host.querySelector('#library-tab-memory')).toBe(memoryTab);
});

it('moves between the views with the arrow keys, wrapping at the ends', async () => {
  await settle();
  const press = (key: string) =>
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  const selected = () => host.querySelector('[role="tab"][aria-selected="true"]')?.id;
  host.querySelector<HTMLButtonElement>('#library-tab-tasks')?.focus();
  press('ArrowRight');
  await settle();
  expect(selected()).toBe('library-tab-schedules');
  expect(document.activeElement?.id).toBe('library-tab-schedules');
  press('End');
  press('ArrowRight');
  await settle();
  expect(selected()).toBe('library-tab-threads');
  press('ArrowLeft');
  await settle();
  expect(document.activeElement?.id).toBe('library-tab-memory');
  press('Home');
  await settle();
  expect(selected()).toBe('library-tab-threads');
  document.activeElement?.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true }),
  );
  await settle();
  expect(selected()).toBe('library-tab-threads');
});
