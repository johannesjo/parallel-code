import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { produce, reconcile } from 'solid-js/store';
import { kanbanAgentTaskId } from '../documents/task-id';
import { setStore, store } from '../store/core';
import { libraryView, openLibrary, setLibraryView } from '../store/library-page';
import { closeProjectThread } from '../store/project-thread';
import type { Task } from '../store/types';
import { LibraryPage } from './LibraryPage';
import { threadLine } from './ProjectThreads';
import { ProjectThreadBack, boardSidePanelBasis } from './BoardSidePanel';
import { deletePanelUserSize, setPanelUserSize } from '../store/ui';
import { threadReplacesPage } from '../store/project-thread-view';

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock('../lib/ipc', () => ({ invoke: mockInvoke, Channel: vi.fn(), fireAndForget: vi.fn() }));

const chat = kanbanAgentTaskId('web');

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
    createdByTaskId: chat,
    ...extra,
  };
}

let host: HTMLDivElement;
let dispose: () => void;

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

const groups = () =>
  [...host.querySelectorAll<HTMLElement>('.threads-group')].map((group) => ({
    title: group.querySelector('h3')?.textContent,
    names: [...group.querySelectorAll('.thread-name')].map((n) => n.textContent),
  }));

beforeEach(() => {
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(() => Promise.resolve(undefined));
  setStore(
    'tasks',
    reconcile({
      review: task('review', 'Fix login redirect', {
        needsReview: true,
        prUrl: 'https://github.com/o/r/pull/599',
      }),
      idle: task('idle', 'Update docs'),
      handed: task('handed', 'Handed over', { createdByTaskId: undefined, handedToTaskId: chat }),
      mine: task('mine', 'Started by hand', { createdByTaskId: undefined }),
      parked: task('parked', 'Archived', { collapsed: true }),
    }),
  );
  setStore('agents', reconcile({}));
  setStore('taskOrder', ['idle', 'review', 'handed', 'mine']);
  setStore('collapsedTaskOrder', ['parked']);
  setStore('activeTaskId', null);
  setStore(
    produce((s) => {
      s.projects = [{ id: 'web', name: 'Website', path: '/repo', color: '#0af' }];
    }),
  );
  openLibrary('web', 'threads');
  host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <LibraryPage />, host);
});

afterEach(() => {
  dispose();
  host.remove();
  setStore('libraryProjectId', null);
  setStore('missingProjectIds', {});
});

it('opens on Threads and calls the overview Context', async () => {
  await settle();
  const tabs = [...host.querySelectorAll('[role="tab"]')].map((t) => t.textContent);
  expect(tabs.slice(0, 2)).toEqual(['Threads', 'Context']);
  expect(host.querySelector('#library-tab-threads')?.getAttribute('aria-selected')).toBe('true');
});

it("lists the tasks Project chat follows, waiting first, and leaves out the user's own and archived ones", async () => {
  await settle();
  expect(groups()).toEqual([
    { title: 'Ready for review · 1', names: ['Fix login redirect'] },
    { title: 'Idle · 2', names: ['Update docs', 'Handed over'] },
  ]);
  const review = host.querySelector('.thread-row');
  expect(review?.querySelector('.thread-line')?.textContent).toMatch(/^Ready for review/);
  expect(review?.querySelector('.thread-pr')?.textContent).toBe('#599');
});

it('opens a thread beside Project chat without leaving the page', async () => {
  await settle();
  const row = [...host.querySelectorAll<HTMLButtonElement>('.thread-row')].find(
    (b) => b.querySelector('.thread-name')?.textContent === 'Update docs',
  );
  row?.click();
  expect(store.libraryProjectId).toBe('web');
  expect(store.projects[0]?.projectChatThreadTaskId).toBe('idle');
  // The task takes the page's place beside the chat.
  expect(threadReplacesPage()).toBe(true);
  expect(host.querySelector('.project-page-split')?.classList.contains('thread-open')).toBe(true);
});

it('goes back to the Threads list from a task open in its place', async () => {
  await settle();
  setStore('projects', 0, 'projectChatThreadTaskId', 'idle');
  // Opened from a link in the chat while another tab showed.
  setLibraryView('tasks');
  const back = document.createElement('div');
  document.body.append(back);
  const disposeBack = render(() => <ProjectThreadBack />, back);
  back.querySelector('button')?.click();
  expect(store.projects[0]?.projectChatThreadTaskId).toBeUndefined();
  expect(host.querySelector('.project-page-split')?.classList.contains('thread-open')).toBe(false);
  expect(libraryView()).toBe('threads');
  disposeBack();
  back.remove();
});

const rowOf = (name: string) =>
  [...host.querySelectorAll<HTMLButtonElement>('.thread-row')].find(
    (b) => b.querySelector('.thread-name')?.textContent === name,
  );

it("keeps the other rows, and the focus on one, when a thread's state changes", async () => {
  await settle();
  const docs = rowOf('Update docs');
  docs?.focus();
  setStore('tasks', 'review', 'needsReview', false);
  await settle();
  expect(groups().map((g) => g.title)).toEqual(['Idle · 3']);
  expect(rowOf('Update docs')).toBe(docs);
  expect(document.activeElement).toBe(docs);
});

it("returns focus to the thread's row when the thread closes", async () => {
  await settle();
  rowOf('Update docs')?.click();
  await settle();
  (document.activeElement as HTMLElement | null)?.blur();
  closeProjectThread();
  await settle();
  expect(document.activeElement).toBe(rowOf('Update docs'));
});

it("sizes a task in the page's place apart from Plan's side panel", async () => {
  await settle();
  setPanelUserSize('board:side-panel', 500);
  expect(boardSidePanelBasis()).toBe('500px');
  rowOf('Update docs')?.click();
  await settle();
  // Plan's width does not carry over; the CSS default (half the room) applies.
  expect(boardSidePanelBasis()).toBeUndefined();
  setPanelUserSize('project-page:thread', 700);
  expect(boardSidePanelBasis()).toBe('700px');
  deletePanelUserSize(['board:side-panel', 'project-page:thread']);
});

it('leads to History for closed tasks', async () => {
  await settle();
  host.querySelector<HTMLButtonElement>('.threads-history')?.click();
  expect(libraryView()).toBe('tasks');
});

it('shows the Overview, not Threads, for a project without Project chat', async () => {
  setStore('missingProjectIds', { web: true });
  await settle();
  const tabs = [...host.querySelectorAll('[role="tab"]')].map((t) => t.textContent);
  expect(tabs[0]).toBe('Overview');
  expect(host.querySelector('.threads-body')).toBeNull();
});

it("says what a working thread is doing from its plan's step in progress", () => {
  setStore('tasks', 'idle', 'agentPlan', {
    steps: [
      { step: 'Read the march renderer', status: 'completed' },
      { step: 'Find what draws the straight line', status: 'in_progress' },
    ],
    updatedAt: 1,
  });
  const idle = store.tasks.idle;
  expect(idle && threadLine(idle, 'active')).toBe('Find what draws the straight line');
  expect(idle && threadLine(idle, 'needs_input')).toMatch(/^Needs input/);
});
