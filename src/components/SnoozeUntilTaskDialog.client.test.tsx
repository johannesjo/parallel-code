import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { reconcile } from 'solid-js/store';
import { render } from 'solid-js/web';
import { MoreMenu } from './chat/MoreMenu';
import { laterMenuItems } from './task-later-menu';
import { openSnoozeUntilTask, SnoozeUntilTaskDialog } from './SnoozeUntilTaskDialog';
import { setStore, store } from '../store/core';
import { bringTaskToFront, isTaskBackgrounded } from '../store/background-tasks';
import { removePrChecks, setPrChecks } from '../store/pr-checks-state';
import type { Task } from '../store/types';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(async () => ({})), fireAndForget: vi.fn() }));

function task(id: string, name: string, projectId: string): Task {
  return {
    id,
    name,
    projectId,
    branchName: `task/${id}`,
    worktreePath: `/repo/${id}`,
    agentIds: [],
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
    gitIsolation: 'worktree',
  };
}

let dispose: () => void;
const dialog = () => document.querySelector('[role="dialog"]');
const input = () => document.querySelector<HTMLInputElement>('[role="combobox"]');
const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')];
const names = () => options().map((o) => o.querySelector('.task-switcher-name')?.textContent);
const type = (value: string) => {
  const el = input();
  if (!el) throw new Error('search field missing');
  el.value = value;
  el.dispatchEvent(new InputEvent('input', { bubbles: true }));
};
const press = (key: string) =>
  input()?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

beforeEach(() => {
  setStore('projects', [
    { id: 'api', name: 'api', path: '/api', color: '#f00', icon: 'rocket' },
    { id: 'web', name: 'web', path: '/web', color: '#0f0' },
  ]);
  setStore(
    'tasks',
    reconcile({
      login: task('login', 'Fix login', 'api'),
      dark: task('dark', 'Dark mode', 'web'),
      copy: task('copy', 'Login copy', 'web'),
    }),
  );
  setStore('taskOrder', ['login', 'dark', 'copy']);
  setStore('activeTaskId', 'login');
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <SnoozeUntilTaskDialog />, host);
  openSnoozeUntilTask('dark');
});

afterEach(() => {
  press('Escape');
  dispose();
  bringTaskToFront('dark');
  document.body.replaceChildren();
});

it("names the task being snoozed and lists the others, its own project's first", () => {
  expect(dialog()?.textContent).toContain('Snooze “Dark mode” until');
  expect(names()).toEqual(['Login copy', 'Fix login']);
});

it("shows each task's project icon, or its color where it has none", () => {
  const [copy, login] = options();
  expect(login.querySelector('.project-swatch-icon svg')).not.toBeNull();
  expect(copy.querySelector('.project-swatch')).not.toBeNull();
  expect(copy.querySelector('.project-swatch-icon')).toBeNull();
  expect(login.querySelector('.task-switcher-detail')?.textContent).toBe('api · task/login');
});

it('filters by project while typing and snoozes until the chosen task on Enter', () => {
  type('api');
  expect(names()).toEqual(['Fix login']);
  press('Enter');
  expect(store.tasks.dark.snoozedUntilTaskId).toBe('login');
  expect(isTaskBackgrounded('dark')).toBe(true);
  expect(dialog()).toBeNull();
});

it('snoozes until the clicked task', () => {
  options()[0].click();
  expect(store.tasks.dark.snoozedUntilTaskId).toBe('copy');
});

it('leaves the task alone on Escape and starts the next search empty', () => {
  type('login');
  press('Escape');
  expect(dialog()).toBeNull();
  expect(isTaskBackgrounded('dark')).toBe(false);
  openSnoozeUntilTask('dark');
  expect(input()?.value).toBe('');
});

it('says when nothing matches, and drops a task that closes while open', () => {
  type('nothing like this');
  expect(dialog()?.textContent).toContain('No open task matches.');
  type('');
  setStore('tasks', 'login', 'closingStatus', 'closing');
  expect(names()).toEqual(['Login copy']);
});

it('keeps the highlight on its task when one above it closes', () => {
  setStore('tasks', 'audit', task('audit', 'Audit log', 'api'));
  setStore('taskOrder', ['login', 'audit', 'dark', 'copy']);
  expect(names()).toEqual(['Login copy', 'Fix login', 'Audit log']);
  press('ArrowDown');
  setStore('tasks', 'copy', 'closingStatus', 'closing');
  press('Enter');
  expect(store.tasks.dark.snoozedUntilTaskId).toBe('login');
});

it('scrolls the highlighted row back into view when typing narrows the list', () => {
  const scroll = vi.spyOn(Element.prototype, 'scrollIntoView');
  type('login copy');
  expect(scroll.mock.contexts).toEqual([options()[0]]);
  scroll.mockRestore();
});

it('keeps the rows in place while other tasks update', () => {
  const row = options()[1];
  setPrChecks('login', {
    overall: 'pending',
    passing: 0,
    pending: 1,
    failing: 0,
    checks: [],
    checkedAt: '2026-10-10T00:00:00Z',
  });
  expect(options()[1]).toBe(row);
  removePrChecks('login');
});

it('closes when the task being snoozed goes away', () => {
  setStore('tasks', reconcile({ login: task('login', 'Fix login', 'api') }));
  expect(dialog()).toBeNull();
  // Its return, such as a close being undone, must not reopen the question.
  setStore('tasks', 'dark', task('dark', 'Dark mode', 'web'));
  expect(dialog()).toBeNull();
});

it('gives focus back to the menu button it was opened from on Escape', async () => {
  press('Escape');
  const disposeMenu = render(
    () => <MoreMenu label="Later" items={laterMenuItems(store.tasks.dark)} />,
    document.body.appendChild(document.createElement('div')),
  );
  const menuItem = (name: string) =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent?.trim() === name,
    );
  const later = document.querySelector<HTMLElement>('button[aria-label="Later"]');
  later?.click();
  menuItem('Snooze · keep running')?.click();
  menuItem('Until a task is done…')?.click();
  await vi.waitFor(() => expect(document.activeElement).toBe(input()));
  press('Escape');
  await vi.waitFor(() => expect(document.activeElement).toBe(later));
  disposeMenu();
});
