import { beforeEach, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import { cancelTaskGit, runTaskGit, taskGitCancelling, taskGitWork } from './task-git';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('../lib/ipc', () => ({ invoke }));

const TASK = { id: 't1', worktreePath: '/repo/.worktrees/t1' };

/** A git request that ends when the test says so. */
function request() {
  let end = () => {};
  const done = new Promise<void>((resolve) => (end = resolve));
  return { ask: () => done, end };
}

beforeEach(() => {
  invoke.mockReset();
  vi.useFakeTimers();
  return () => void vi.useRealTimers();
});

it('asks again until the main process knows the request, and says so until it has ended', async () => {
  invoke.mockResolvedValueOnce(false).mockResolvedValue(true);
  const merge = request();
  const merged = runTaskGit(TASK, 'merge', merge.ask);
  expect(taskGitWork('t1')).toEqual(['merge']);

  const cancelled = cancelTaskGit('t1');
  void cancelTaskGit('t1');
  await vi.advanceTimersByTimeAsync(1_000);
  await cancelled;
  expect(invoke.mock.calls).toEqual([
    [IPC.CancelMerge, { worktreePath: TASK.worktreePath }],
    [IPC.CancelMerge, { worktreePath: TASK.worktreePath }],
  ]);
  expect(taskGitCancelling('t1')).toBe(true);

  merge.end();
  await merged;
  expect(taskGitWork('t1')).toEqual([]);
  expect(taskGitCancelling('t1')).toBe(false);
});

it('stops asking once the request has ended, even if the next one has begun by then', async () => {
  invoke.mockResolvedValue(false);
  const merge = request();
  const merged = runTaskGit(TASK, 'merge', merge.ask);
  const cancelled = cancelTaskGit('t1');
  await vi.advanceTimersByTimeAsync(50);
  merge.end();
  await merged;
  const rebase = request();
  const rebased = runTaskGit(TASK, 'rebase', rebase.ask);
  await vi.advanceTimersByTimeAsync(1_000);
  await cancelled;
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(taskGitCancelling('t1')).toBe(false);
  rebase.end();
  await rebased;
});

it('ends with the last of several requests, also when one fails', async () => {
  const merge = request();
  const merged = runTaskGit(TASK, 'merge', merge.ask);
  await expect(
    runTaskGit(TASK, 'rebase', () => Promise.reject(new Error('conflict'))),
  ).rejects.toThrow('conflict');
  expect(taskGitWork('t1')).toEqual(['merge']);
  merge.end();
  await merged;
  expect(taskGitWork('t1')).toEqual([]);
});

it('begins nothing while what was cancelled is undone', async () => {
  invoke.mockResolvedValue(true);
  const merge = request();
  const merged = runTaskGit(TASK, 'merge', merge.ask);
  await cancelTaskGit('t1');
  const ask = vi.fn(async () => {});
  await expect(runTaskGit(TASK, 'rebase', ask)).rejects.toThrow('still undoing');
  expect(ask).not.toHaveBeenCalled();
  merge.end();
  await merged;
  await runTaskGit(TASK, 'rebase', ask);
  expect(ask).toHaveBeenCalledOnce();
});

it('asks nothing for a task git does nothing for', async () => {
  await cancelTaskGit('t1');
  expect(invoke).not.toHaveBeenCalled();
});

it('can be asked again when cancelling failed', async () => {
  invoke.mockRejectedValueOnce(new Error('no handler')).mockResolvedValue(true);
  const merge = request();
  const merged = runTaskGit(TASK, 'merge', merge.ask);
  await cancelTaskGit('t1');
  expect(taskGitCancelling('t1')).toBe(false);
  await cancelTaskGit('t1');
  expect(taskGitCancelling('t1')).toBe(true);
  merge.end();
  await merged;
});
