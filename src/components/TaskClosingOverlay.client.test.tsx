import { render } from 'solid-js/web';
import { afterEach, expect, it, vi } from 'vitest';
import { retryCloseTask } from '../store/store';
import type { Task } from '../store/types';
import { TaskClosingOverlay } from './TaskClosingOverlay';

vi.mock('../store/store', () => ({ retryCloseTask: vi.fn() }));
vi.mock('../store/tasks', () => ({}));

let dispose: (() => void) | undefined;

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  vi.clearAllMocks();
});

function show(fields: Partial<Task>): (name: string) => HTMLButtonElement | undefined {
  const task = {
    id: 'one',
    gitIsolation: 'worktree',
    closingStatus: 'error',
    closingError: 'It belongs to another repository',
    ...fields,
  } as Task;
  const host = document.body.appendChild(document.createElement('div'));
  dispose = render(() => <TaskClosingOverlay task={task} />, host);
  return (name) =>
    [...host.querySelectorAll('button')].find((button) => button.textContent?.trim() === name);
}

it('gives the reason, another try, and a way out that keeps the worktree', () => {
  const button = show({});
  expect(document.body.textContent).toContain('It belongs to another repository');
  button('Retry')?.click();
  expect(retryCloseTask).toHaveBeenLastCalledWith('one');
  button('Remove from app')?.click();
  expect(retryCloseTask).toHaveBeenLastCalledWith('one', { keepWorktree: true });
});

it('offers only another try where closing deletes no worktree', () => {
  const button = show({ gitIsolation: 'direct' });
  expect(button('Retry')).toBeDefined();
  expect(button('Remove from app')).toBeUndefined();
});

it('offers nothing while the task closes', () => {
  const button = show({ closingStatus: 'closing', closingError: undefined });
  expect(button('Retry')).toBeUndefined();
  expect(button('Remove from app')).toBeUndefined();
});
