import { render } from 'solid-js/web';
import { reconcile } from 'solid-js/store';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { store, setStore } from '../store/core';
import type { Task } from '../store/types';
import { FocusModeTaskIndicators } from './FocusModeTaskIndicators';

// One plain project with plain tasks, so the tile order mirrors `taskOrder` and
// the pills count equals the open-task count (no coordinator nesting involved).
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

let host: HTMLDivElement;
let dispose: () => void;

const pills = () => host.querySelectorAll('.focus-mode-task-indicator');
const compactPill = () =>
  host.querySelector<HTMLButtonElement>('.focus-mode-task-indicator-compact');

/** Give a task a failed agent, so its attention state reads `error` — one of
 *  the urgent states the compact pill must surface. */
function failTask(taskId: string): void {
  const agentId = `${taskId}-agent`;
  setStore('tasks', taskId, 'agentIds', [agentId]);
  setStore('agents', agentId, {
    id: agentId,
    taskId,
    def: {
      id: 'claude',
      name: 'Claude',
      command: 'claude',
      args: [],
      resume_args: [],
      skip_permissions_args: [],
      description: '',
    },
    resumed: false,
    status: 'exited',
    exitCode: 1,
    signal: null,
    lastOutput: [],
    generation: 0,
  });
}

function renderWithSwitcher(onOpenTaskSwitcher: () => void): void {
  dispose();
  host.replaceChildren();
  dispose = render(() => <FocusModeTaskIndicators onOpenTaskSwitcher={onOpenTaskSwitcher} />, host);
}

function openTasks(count: number): void {
  const tasks: Record<string, Task> = {};
  const order: string[] = [];
  for (let index = 0; index < count; index++) {
    tasks[`t${index}`] = task(`t${index}`, `Task ${index}`);
    order.push(`t${index}`);
  }
  setStore('tasks', reconcile(tasks));
  setStore('taskOrder', order);
}

beforeEach(() => {
  setStore('tasks', reconcile({}));
  setStore('agents', reconcile({}));
  setStore('taskGitStatus', reconcile({}));
  setStore('projects', [{ id: 'web', name: 'Website', path: '/repo', color: '#0af' }]);
  setStore('taskOrder', []);
  setStore('collapsedTaskOrder', []);
  setStore('taskProjectFilter', null);
  setStore('activeTaskId', null);
  setStore('sidebarFocused', false);
  setStore('boardView', false);
  host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <FocusModeTaskIndicators />, host);
});

afterEach(() => {
  dispose();
  document.body.replaceChildren();
});

it('keeps one pill per open item up to the collapse threshold', () => {
  openTasks(12);
  setStore('activeTaskId', 't0');
  expect(pills()).toHaveLength(12);
  expect(compactPill()).toBeNull();
});

it('collapses past the threshold to one name + current/total pill for the active item', () => {
  openTasks(13);
  setStore('activeTaskId', 't2');
  expect(host.querySelectorAll('button')).toHaveLength(1);
  expect(pills()).toHaveLength(1);
  // The active task's name stays visible (the issue's own complaint) with the
  // current/total figures; the name span ellipsizes within the pill's 180px
  // cap, so the figures never clip against the window controls.
  const text = compactPill()?.textContent ?? '';
  expect(text).toContain('Task 2');
  expect(text).toContain('· 3 / 13');
  expect(compactPill()?.querySelector('.focus-mode-task-indicator-name')).not.toBeNull();
  expect(compactPill()?.classList.contains('focus-mode-task-indicator')).toBe(true);
  expect(compactPill()?.getAttribute('aria-current')).toBe('true');
  expect(compactPill()?.getAttribute('aria-label')).toContain('Task 2');
  expect(compactPill()?.getAttribute('aria-label')).toContain('current item (3 of 13)');
  // No other task needs attention, so no hint crowds the pill.
  expect(compactPill()?.querySelector('.focus-mode-task-indicator-attention')).toBeNull();
});

it('keeps the active task status glyph in the compact pill', () => {
  openTasks(13);
  // A failed agent makes the glyph readable: uncollapsed, this pill would
  // show the error badge; collapsed, it must not lose it.
  failTask('t2');
  setStore('activeTaskId', 't2');
  const glyph = compactPill()?.querySelector('.status-glyph');
  expect(glyph).not.toBeNull();
  expect(glyph?.getAttribute('aria-label')).toContain('Error');
});

it('hints at other tasks needing attention in the compact pill', () => {
  openTasks(13);
  setStore('activeTaskId', 't0');
  expect(compactPill()?.querySelector('.focus-mode-task-indicator-attention')).toBeNull();
  failTask('t5');
  failTask('t9');
  const hint = compactPill()?.querySelector('.focus-mode-task-indicator-attention');
  expect(hint?.textContent).toContain('2 need attention');
  expect(compactPill()?.getAttribute('aria-label')).toContain('2 other tasks need attention');
  expect(compactPill()?.getAttribute('title')).toContain('2 other tasks need attention');
});

it('does not count the active task in the attention hint', () => {
  openTasks(13);
  // The active task failed: its own glyph on the pill already says so, so
  // the hint (for *other* tasks) stays away.
  failTask('t5');
  setStore('activeTaskId', 't5');
  expect(compactPill()?.querySelector('.status-glyph')).not.toBeNull();
  expect(compactPill()?.querySelector('.focus-mode-task-indicator-attention')).toBeNull();
});

it('opens the task switcher on click when the host provides an opener', () => {
  const onOpenTaskSwitcher = vi.fn();
  renderWithSwitcher(onOpenTaskSwitcher);
  openTasks(13);
  setStore('activeTaskId', 't2');
  compactPill()?.click();
  expect(onOpenTaskSwitcher).toHaveBeenCalledTimes(1);
  expect(store.activeTaskId).toBe('t2');
  expect(compactPill()?.getAttribute('aria-label')).toContain('open the task switcher');
});

it('activates the current item on click and takes focus off the sidebar when no switcher is plumbed', () => {
  openTasks(13);
  setStore('activeTaskId', 't2');
  setStore('sidebarFocused', true);
  compactPill()?.click();
  expect(store.sidebarFocused).toBe(false);
  expect(store.activeTaskId).toBe('t2');
});

it('falls back to the pill strip when the active item is missing from it', () => {
  openTasks(13);
  setStore('activeTaskId', null);
  expect(pills()).toHaveLength(13);
  expect(compactPill()).toBeNull();
  setStore('activeTaskId', 'not-open');
  expect(pills()).toHaveLength(13);
  expect(compactPill()).toBeNull();
});

it('renders nothing while the board shows', () => {
  openTasks(13);
  setStore('activeTaskId', 't2');
  setStore('boardView', true);
  expect(host.querySelector('button')).toBeNull();
});
