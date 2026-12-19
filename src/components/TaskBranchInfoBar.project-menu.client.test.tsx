import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, expect, it, vi } from 'vitest';
import { setStore } from '../store/core';
import type { Task } from '../store/types';
import { TaskBranchInfoBar } from './TaskBranchInfoBar';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(), fireAndForget: vi.fn() }));

const task = {
  id: 'task-1',
  name: 'Fix CI',
  projectId: 'project-1',
  branchName: 'task/fix-ci',
  worktreePath: '/repo/.worktrees/fix-ci',
  agentIds: [],
  shellAgentIds: [],
  notes: '',
  lastPrompt: '',
  gitIsolation: 'worktree',
} as Task;

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
});

const menuItem = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
    (item) => item.textContent === label,
  );

it('opens the project menu from the header chip and its settings entry', () => {
  setStore('projects', [{ id: 'project-1', name: 'App', path: '/repo', color: '#888' }]);
  const onEditProject = vi.fn();
  dispose = render(
    () => <TaskBranchInfoBar task={task} onEditProject={onEditProject} />,
    document.body,
  );
  document.querySelector<HTMLButtonElement>('.task-branch-project')?.click();

  expect(menuItem('Plan')).toBeDefined();
  menuItem('Settings…')?.click();
  expect(onEditProject).toHaveBeenCalledWith('project-1');
  expect(document.querySelector('[role="menu"]')).toBeNull();
});

it('shows the project colour as a mark instead of a left stripe in the title row', () => {
  setStore('projects', [{ id: 'project-1', name: 'App', path: '/repo', color: '#888' }]);
  const [inline, setInline] = createSignal(false);
  dispose = render(
    () => <TaskBranchInfoBar task={task} onEditProject={vi.fn()} inline={inline()} />,
    document.body,
  );
  const bar = document.querySelector<HTMLElement>('.task-branch-info-bar');
  expect(bar?.style.borderLeft).toBe('3px solid #888');
  expect(document.querySelector('.task-branch-project-mark')).toBeNull();

  setInline(true);
  expect(bar?.style.borderLeft).toBe('');
  expect(bar?.classList.contains('task-branch-info-bar--inline')).toBe(true);
  const mark = document.querySelector<HTMLElement>('.task-branch-project-mark');
  expect(mark?.style.background).toBe('#888');
});

it('keeps the folder beside the branch it opens, ahead of the push state', () => {
  setStore('taskGitStatus', 'task-1', {
    remote: 'unpushed',
    has_committed_changes: true,
    has_uncommitted_changes: false,
    current_branch: 'task/fix-ci',
    base_branch: 'main',
  });
  dispose = render(() => <TaskBranchInfoBar task={task} onEditProject={vi.fn()} />, document.body);
  const folder = document.querySelector('.task-branch-path');
  expect(folder?.previousElementSibling?.classList.contains('task-branch-name')).toBe(true);
  expect(folder?.nextElementSibling?.textContent).toBe('local only');
});

it('shows the folder for a task without a branch', () => {
  dispose = render(
    () => <TaskBranchInfoBar task={{ ...task, gitIsolation: 'none' }} onEditProject={vi.fn()} />,
    document.body,
  );
  expect(document.querySelector('.task-branch-name')).toBeNull();
  expect(document.querySelector('.task-branch-path')).not.toBeNull();
});

it('places attention items after the free space, before the routine ones', () => {
  dispose = render(
    () => (
      <TaskBranchInfoBar
        task={task}
        onEditProject={vi.fn()}
        attention={<span class="attention">Review</span>}
        trailing={<span class="routine">Snoozed</span>}
      />
    ),
    document.body,
  );
  const attention = document.querySelector('.attention');
  expect(attention?.previousElementSibling?.classList.contains('task-branch-fill')).toBe(true);
  expect(attention?.nextElementSibling?.classList.contains('routine')).toBe(true);
});
