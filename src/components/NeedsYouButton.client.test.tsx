import { reconcile } from 'solid-js/store';
import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { documentAgentTaskId } from '../documents/task-id';
import { setStore, store } from '../store/core';
import { documentFocused } from '../store/project-pages';
import { toggleSidebar } from '../store/store';
import { resizeWindow } from '../store/test-helpers';
import type { Task } from '../store/types';
import { NeedsYouButton } from './NeedsYouButton';

vi.mock('../lib/ipc', () => ({
  invoke: vi.fn(() => Promise.resolve(undefined)),
  fireAndForget: vi.fn(),
  Channel: vi.fn(),
}));

const task = (id: string, extra: Partial<Task> = {}): Task => ({
  id,
  name: id,
  projectId: 'web',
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
const count = () => host.querySelector('button');

beforeEach(() => {
  setStore({
    projects: [{ id: 'web', name: 'my-website', path: '/web', color: '#0af' }],
    tasks: { a: task('a', { needsReview: true }), b: task('b'), c: task('c') },
    taskOrder: ['a', 'b', 'c'],
    activeTaskId: 'b',
    sidebarNeedsInputFirst: true,
    sidebarVisible: false,
  });
  host = document.body.appendChild(document.createElement('div'));
  dispose = render(() => <NeedsYouButton />, host);
});

afterEach(() => {
  dispose();
  document.body.replaceChildren();
  resizeWindow({ width: 1400 });
  setStore('tasks', reconcile({}));
  setStore({
    projects: [],
    taskOrder: [],
    activeTaskId: null,
    activeDocumentProjectId: null,
    focusMode: false,
    sidebarVisible: true,
    sidebarInNarrowWindow: false,
  });
});

it('opens one waiting task after the other', () => {
  setStore('tasks', 'c', 'needsReview', true);
  expect(count()?.textContent).toBe('2');
  expect(count()?.getAttribute('aria-label')).toBe('2 need you: open the next one');
  const opened = [0, 1, 2].map(() => {
    count()?.click();
    return store.activeTaskId;
  });
  expect(new Set(opened)).toEqual(new Set(['a', 'c']));
  expect(opened[2]).toBe(opened[0]);
});

it('shows only while the sidebar, which lists the same, is hidden', () => {
  expect(count()).not.toBeNull();
  toggleSidebar();
  expect(count()).toBeNull();
  resizeWindow({ width: 1000 });
  expect(count()).not.toBeNull();
});

it('counts nothing where the user turned Needs you off, and hides at zero', () => {
  setStore('sidebarNeedsInputFirst', false);
  expect(count()).toBeNull();
  setStore('sidebarNeedsInputFirst', true);
  setStore('tasks', 'a', 'needsReview', false);
  expect(count()).toBeNull();
});

it('leaves a focused document in peace', () => {
  const id = documentAgentTaskId('doc');
  setStore('tasks', id, task(id));
  setStore({ activeTaskId: id, activeDocumentProjectId: 'doc', focusMode: true });
  expect(documentFocused()).toBe(true);
  expect(count()).toBeNull();
});
