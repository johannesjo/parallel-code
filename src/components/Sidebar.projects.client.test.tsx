import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { reconcile } from 'solid-js/store';
import { setStore, store } from '../store/core';
import type { Task } from '../store/types';
import { kanbanAgentTaskId } from '../documents/task-id';
import { clearAgentActivity, markAgentBusy } from '../store/taskStatus';
import { forgetWorkingHolds, WORKING_HOLD_MS } from '../store/task-board-hold';
import { libraryView } from '../store/library-page';
import { Sidebar } from './Sidebar';

const { openDocumentWorkspace } = vi.hoisted(() => ({ openDocumentWorkspace: vi.fn() }));
vi.mock('../documents/store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../documents/store')>()),
  openDocumentWorkspace,
}));
vi.mock('../lib/ipc', () => ({
  invoke: vi.fn(() => Promise.resolve(undefined)),
  fireAndForget: vi.fn(),
  Channel: vi.fn(),
}));

let host: HTMLDivElement;
let dispose: () => void;
const row = (id: string) => host.querySelector<HTMLElement>(`#sidebar-project-${id}`);
const menuButton = (name: string) =>
  host.querySelector<HTMLElement>(`button[aria-label="${name} · Project actions"]`);
/** A document's row under Documents, found by its file name. */
const docRow = (name: string) =>
  [...host.querySelectorAll<HTMLElement>('.sidebar-documents-open')].find(
    (el) => el.querySelector('.sidebar-documents-name')?.textContent === name,
  );

beforeEach(() => {
  setStore('projects', [
    { id: 'web', name: 'Website', path: '/repo', color: '#0af' },
    { id: 'gone', name: 'Gone', path: '/gone', color: '#fa0' },
    {
      id: 'notes',
      name: 'Notes',
      path: '/notes',
      color: '#a0f',
      kind: 'document',
      documentPath: 'notes.md',
    },
  ]);
  setStore('documentWorkspacesEnabled', true);
  openDocumentWorkspace.mockClear();
  setStore('missingProjectIds', { gone: true });
  setStore('libraryProjectId', null);
  host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <Sidebar />, host);
});

afterEach(() => {
  dispose();
  document.body.replaceChildren();
  setStore('libraryProjectId', null);
  setStore('missingProjectIds', {});
  setStore('documentWorkspacesEnabled', false);
  setStore('tasks', reconcile({}));
  setStore({ taskOrder: [], collapsedTaskOrder: [], taskProjectFilter: null });
  setStore({ sidebarHidesIdleProjects: false, lastProjectId: null });
  setStore('agents', reconcile({}));
  forgetWorkingHolds();
  vi.useRealTimers();
});

it("opens a code project's page on its open tasks on click", () => {
  row('web')?.click();
  expect(store.libraryProjectId).toBe('web');
  expect(libraryView()).toBe('threads');
  expect(row('web')?.getAttribute('aria-haspopup')).toBeNull();
});

it.each(['Enter', ' '])("opens a code project's page on %j", (key) => {
  row('web')?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  expect(store.libraryProjectId).toBe('web');
  expect(libraryView()).toBe('threads');
});

it('offers the menu instead when the project folder is missing', () => {
  row('gone')?.click();
  expect(store.libraryProjectId).toBeNull();
  expect(document.querySelector('[role="menu"]')?.textContent).toContain('Remove project');
  expect(row('gone')?.getAttribute('aria-haspopup')).toBe('menu');
});

it("lists an older version's document project under Documents, not Projects", () => {
  expect(row('notes')).toBeNull();
  docRow('notes.md')?.click();
  expect(openDocumentWorkspace).toHaveBeenCalledWith('notes', { documentPath: 'notes.md' });
  expect(store.libraryProjectId).toBeNull();
});

it.each([
  [
    'right-click',
    () =>
      row('web')?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })),
  ],
  ['its button', () => menuButton('Website')?.click()],
])("opens a code project's full menu from %s", (_way, open) => {
  expect(menuButton('Website')?.getAttribute('aria-expanded')).toBe('false');
  open();
  const menu = document.querySelector('[role="menu"]')?.textContent ?? '';
  expect(menu).toContain('Project page');
  expect(menu).toContain('Settings');
  expect(menu).toContain('Remove project');
  expect(menuButton('Website')?.getAttribute('aria-expanded')).toBe('true');
  expect(store.libraryProjectId).toBeNull();
});

it("spins on a document's row while its agent works, held over a short pause", () => {
  vi.useFakeTimers();
  setStore('projects', (p) => p.id === 'notes', 'documentTaskId', 'work-notes');
  setStore('tasks', 'work-notes', {
    id: 'work-notes',
    name: 'Plan work',
    projectId: 'notes',
    branchName: '',
    worktreePath: '/notes',
    agentIds: ['agent-doc'],
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
    gitIsolation: 'direct',
  });
  setStore('agents', 'agent-doc', {
    id: 'agent-doc',
    taskId: 'work-notes',
    status: 'running',
  });
  expect(docRow('notes.md')?.querySelector('.status-glyph-spinner')).toBeNull();
  markAgentBusy('agent-doc');
  expect(docRow('notes.md')?.querySelector('.status-glyph-spinner')).not.toBeNull();
  expect(docRow('notes.md')?.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe(
    'Working',
  );
  clearAgentActivity('agent-doc');
  expect(docRow('notes.md')?.querySelector('.status-glyph-spinner')).not.toBeNull();
  vi.advanceTimersByTime(WORKING_HOLD_MS);
  expect(docRow('notes.md')?.querySelector('.status-glyph-spinner')).toBeNull();
});

it("stops a document's held spinner when the board forgets its holds", () => {
  setStore('projects', (p) => p.id === 'notes', 'documentTaskId', 'work-notes');
  setStore('tasks', 'work-notes', {
    id: 'work-notes',
    name: 'Plan work',
    projectId: 'notes',
    branchName: '',
    worktreePath: '/notes',
    agentIds: ['agent-doc'],
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
    gitIsolation: 'direct',
  });
  setStore('agents', 'agent-doc', {
    id: 'agent-doc',
    taskId: 'work-notes',
    status: 'running',
  });
  markAgentBusy('agent-doc');
  clearAgentActivity('agent-doc');
  expect(docRow('notes.md')?.querySelector('.status-glyph-spinner')).not.toBeNull();
  forgetWorkingHolds();
  expect(docRow('notes.md')?.querySelector('.status-glyph-spinner')).toBeNull();
});

it('lists favorite projects first, with a star', () => {
  const rows = () => [...host.querySelectorAll('.project-row')].map((el) => el.id);
  expect(rows()).toEqual(['sidebar-project-web', 'sidebar-project-gone']);
  setStore('projects', 1, 'favorite', true);
  expect(rows()).toEqual(['sidebar-project-gone', 'sidebar-project-web']);
  expect(row('gone')?.querySelector('[aria-label="Favorite"]')).not.toBeNull();
  expect(row('web')?.querySelector('[aria-label="Favorite"]')).toBeNull();
});

const working = (id: string, projectId: string): Task => ({
  id,
  name: id,
  projectId,
  branchName: id,
  worktreePath: `/repo/${id}`,
  agentIds: [],
  shellAgentIds: [],
  notes: '',
  lastPrompt: '',
  gitIsolation: 'worktree',
});
const names = (selector: string) =>
  [...host.querySelectorAll(selector)].map((el) => el.textContent?.trim());

it('lists each project with its tasks, and a project without any with no chevron', () => {
  setStore('tasks', { a: working('a', 'web'), b: working('b', 'web') });
  setStore('taskOrder', ['a', 'b']);

  expect(names('.project-row-name, .task-item-name')).toEqual(['Website', 'a', 'b', 'Gone']);
  expect(host.querySelectorAll('button.project-fold')).toHaveLength(1);

  host.querySelector<HTMLElement>('button.project-fold')?.click();
  expect(names('.project-row-name, .task-item-name')).toEqual(['Website', 'Gone']);
  expect(row('web')?.querySelector('.project-row-meta')?.textContent).toBe('2');
});

it('says on a folded project how many of its tasks wait', () => {
  setStore('tasks', {
    a: { ...working('a', 'web'), needsReview: true },
    b: working('b', 'web'),
  });
  setStore('taskOrder', ['a', 'b']);
  expect(row('web')?.textContent).not.toContain('needs you');

  setStore('projects', 0, 'tasksCollapsed', true);
  expect(row('web')?.querySelector('.project-row-meta')?.textContent).toBe('1 needs you2');
});

it('folds snoozed and minimized tasks into one row until they are asked for', () => {
  setStore('tasks', {
    a: working('a', 'web'),
    away: { ...working('away', 'web'), collapsed: true },
  });
  setStore('taskOrder', ['a']);
  setStore('collapsedTaskOrder', ['away']);

  expect(names('.task-item-name')).toEqual(['a']);
  [...host.querySelectorAll('button')].find((b) => b.textContent === '1 minimized')?.click();
  expect(names('.task-item-name')).toEqual(['a', 'away']);
});

it('shows one project alone from its row, and all of them again from the header', () => {
  host.querySelector<HTMLElement>('button[aria-label="Show only Website"]')?.click();
  expect(names('.project-row-name')).toEqual(['Website']);
  expect(names('.sidebar-projects-header h2')).toEqual(['1 of 2 projects']);

  host.querySelector<HTMLElement>('.sidebar-projects-header .sidebar-text-btn')?.click();
  expect(names('.project-row-name')).toEqual(['Website', 'Gone']);
  expect(names('.sidebar-projects-header h2')).toEqual(['Projects']);
});

it('offers to add a project while there is none to start a task in', () => {
  expect(names('.sidebar-new-task')).toEqual(['New task']);
  setStore('projects', []);
  expect(names('.sidebar-new-task')).toEqual(['Add project']);
  expect(host.textContent).toContain('No projects yet.');
});

it('keeps the keyboard on the project whose row moves as it becomes a favorite', () => {
  setStore('missingProjectIds', reconcile({}));
  // Browsers take the focus from an element that is moved; happy-dom leaves it.
  const insertBefore = Node.prototype.insertBefore;
  const moves = vi.spyOn(Node.prototype, 'insertBefore').mockImplementation(function <
    T extends Node,
  >(this: Node, node: T, before: Node | null): T {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && node.contains(focused)) focused.blur();
    return insertBefore.call(this, node, before) as T;
  });
  row('gone')?.focus();
  row('gone')?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  const add = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (item) => item.textContent === 'Add to favorites',
  );
  add?.click();
  expect(host.querySelector('.project-row')?.id).toBe('sidebar-project-gone');
  expect(document.activeElement).toBe(row('gone'));
  moves.mockRestore();
});

it('hides projects with no task and no Project chat, and shows them again', () => {
  setStore('projects', (projects) => [
    ...projects,
    { id: 'chat', name: 'Chatty', path: '/chat', color: '#0fa' },
    { id: 'idle', name: 'Idle', path: '/idle', color: '#f0a' },
  ]);
  const chatId = kanbanAgentTaskId('chat');
  setStore('tasks', { a: working('a', 'web'), [chatId]: working(chatId, 'chat') });
  setStore('taskOrder', ['a']);
  const toggle = host.querySelector<HTMLButtonElement>(
    'button[aria-label="Hide projects with no task and no Project chat"]',
  );
  const heading = () => host.querySelector('.sidebar-projects-header h2')?.textContent;
  expect(toggle?.getAttribute('aria-pressed')).toBe('false');
  expect(heading()).toBe('Projects');

  toggle?.click();
  expect(toggle?.getAttribute('aria-pressed')).toBe('true');
  expect(store.sidebarHidesIdleProjects).toBe(true);
  expect(row('web')).not.toBeNull();
  expect(row('chat')).not.toBeNull();
  expect(row('idle')).toBeNull();
  expect(row('gone')).toBeNull();
  expect(heading()).toBe('2 of 4 projects');

  // The project on screen stays, task or not.
  setStore('libraryProjectId', 'idle');
  expect(row('idle')).not.toBeNull();
  setStore('libraryProjectId', null);

  toggle?.click();
  expect(toggle?.getAttribute('aria-pressed')).toBe('false');
  expect(row('idle')).not.toBeNull();
  expect(row('gone')).not.toBeNull();
  expect(heading()).toBe('Projects');
});
