import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import { setStore, store } from '../store/core';
import { dismissMergeRequest, requestMerge } from '../store/merge-requests';
import type { Task } from '../store/types';
import { MergeRequestCard } from './MergeRequestCard';

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), mergeTask: vi.fn() }));
vi.mock('../lib/ipc', () => ({ invoke: mocks.invoke }));
vi.mock('../store/tasks', () => ({ mergeTask: mocks.mergeTask }));
vi.mock('../store/kanban', () => ({ advanceKanbanCard: vi.fn(async () => undefined) }));

let dispose: (() => void) | undefined;
const button = (label: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === label);

beforeEach(() => {
  setStore({
    projects: [{ id: 'p1', name: 'App', path: '/repo', color: 'red' }],
    agents: { a1: { def: { name: 'Codex' } } },
    tasks: {
      t1: {
        id: 't1',
        projectId: 'p1',
        branchName: 'task/t1',
        baseBranch: 'main',
        worktreePath: '/repo/.worktrees/task/t1',
        gitIsolation: 'worktree',
        agentIds: ['a1'],
      },
    },
  } as never);
  mocks.invoke.mockImplementation(async (channel: string) =>
    channel === IPC.GetChangeScan
      ? { headSha: 'abc1234def', baseSha: 'b', dirty: false, files: [{ path: 'a.ts' }], flags: [] }
      : undefined,
  );
  mocks.mergeTask.mockResolvedValue(undefined);
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <MergeRequestCard task={store.tasks.t1 as Task} />, host);
});

afterEach(() => {
  dispose?.();
  dismissMergeRequest('t1');
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

it('shows nothing until the task’s agent asks to merge', () => {
  expect(document.body.textContent).toBe('');
});

it('says who asks to merge which commit where, and merges on one click', async () => {
  await requestMerge('t1');
  expect(document.body.textContent).toContain('Codex asks to merge commit abc1234 into main.');
  button('Merge')?.click();
  await vi.waitFor(() => expect(document.body.textContent).toBe(''));
  expect(mocks.mergeTask).toHaveBeenCalledWith('t1', { cleanup: true, allowDirtyTarget: true });
});

it('merges nothing on Dismiss', async () => {
  await requestMerge('t1');
  button('Dismiss')?.click();
  expect(document.body.textContent).toBe('');
  expect(mocks.mergeTask).not.toHaveBeenCalled();
});
