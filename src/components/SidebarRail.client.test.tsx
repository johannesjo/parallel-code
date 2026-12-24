import { reconcile } from 'solid-js/store';
import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { setStore, store } from '../store/core';
import { registerFocusFn, toggleSidebar, unregisterFocusFn } from '../store/store';
import type { Task } from '../store/types';
import { SidebarRail } from './SidebarRail';

vi.mock('../lib/ipc', () => ({
  invoke: vi.fn(() => Promise.resolve(undefined)),
  fireAndForget: vi.fn(),
  Channel: vi.fn(),
}));

const task = (id: string, projectId: string, extra: Partial<Task> = {}): Task => ({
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
  ...extra,
});

let host: HTMLDivElement;
let dispose: () => void;
const labels = () =>
  [...host.querySelectorAll('button')].map((button) => button.getAttribute('aria-label'));
const button = (label: string) =>
  host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

beforeEach(() => {
  setStore({
    projects: [
      { id: 'web', name: 'my-website', path: '/web', color: '#0af' },
      { id: 'api', name: 'API', path: '/api', color: '#fa0' },
      {
        id: 'doc',
        name: 'Doc',
        path: '/doc',
        color: '#0f0',
        kind: 'document',
        documentPath: 'a.md',
      },
    ],
    tasks: { a: task('a', 'web', { needsReview: true }), b: task('b', 'web'), c: task('c', 'api') },
    taskOrder: ['a', 'b', 'c'],
    activeTaskId: 'b',
    sidebarNeedsInputFirst: true,
  });
  host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <SidebarRail />, host);
});

afterEach(() => {
  dispose();
  document.body.replaceChildren();
  setStore('tasks', reconcile({}));
  setStore({
    projects: [],
    taskOrder: [],
    activeTaskId: null,
    taskProjectFilter: null,
    libraryProjectId: null,
    showNewTaskPanel: false,
  });
});

it('shows a new task, the code projects and how much waits', () => {
  expect(labels()).toEqual([
    'New task',
    'my-website: 1 needs you',
    'API',
    '1 needs you: open the next one',
  ]);
  expect(host.querySelector('.sidebar-rail-tile')?.textContent).toBe('MW');
  expect(host.querySelectorAll('.sidebar-rail-dot')).toHaveLength(1);
});

it("opens a project's page on click and its menu on right-click", () => {
  button('API')?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  expect(document.querySelector('[role="menu"]')?.textContent).toContain('Settings');
  button('API')?.click();
  expect(store.libraryProjectId).toBe('api');
  expect(button('API')?.getAttribute('aria-current')).toBe('page');
});

it('opens one waiting task after the other', () => {
  setStore('tasks', 'c', 'needsReview', true);
  const next = () => host.querySelector<HTMLButtonElement>('.sidebar-rail-waiting');
  expect(next()?.textContent).toBe('2');
  const opened = [0, 1, 2].map(() => {
    next()?.click();
    return store.activeTaskId;
  });
  expect(new Set(opened)).toEqual(new Set(['a', 'c']));
  expect(opened[2]).toBe(opened[0]);
});

it('counts nothing where the user turned Needs you off, and hides the count at zero', () => {
  setStore('sidebarNeedsInputFirst', false);
  expect(host.querySelector('.sidebar-rail-waiting')).toBeNull();
  setStore('sidebarNeedsInputFirst', true);
  setStore('tasks', 'a', 'needsReview', false);
  expect(host.querySelector('.sidebar-rail-waiting')).toBeNull();
});

it('keeps to the filtered project, with a way back to all of them', () => {
  setStore('taskProjectFilter', 'api');
  expect(labels()).toEqual([
    'New task',
    'API',
    'Show all projects',
    '1 needs you: open the next one',
  ]);
  button('Show all projects')?.click();
  expect(store.taskProjectFilter).toBeNull();
});

it('hands the keyboard to the title bar button that brings the sidebar', () => {
  const focused = vi.fn();
  registerFocusFn('sidebar-button', focused);
  onTestFinished(() => {
    unregisterFocusFn('sidebar-button');
    setStore('sidebarVisible', true);
  });
  setStore('sidebarVisible', false);
  button('API')?.focus();
  toggleSidebar();
  expect(store.sidebarVisible).toBe(true);
  expect(focused).toHaveBeenCalledOnce();
});

it('opens the form for a new task', () => {
  button('New task')?.click();
  expect(store.showNewTaskPanel).toBe(true);
});
