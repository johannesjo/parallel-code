import { beforeEach, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('../lib/ipc', () => ({ invoke: mocks.invoke }));

const { setStore } = await import('./core');
const { checkFinishConflicts, finishConflicts, finishConflictsChecked } =
  await import('./finish-conflicts');

const SHA = 'abc1234def5678';
const status = (files: string[], over: Record<string, unknown> = {}) => ({
  main_ahead_count: 2,
  conflicting_files: files,
  base_branch: 'main',
  ...over,
});
// Checks are kept per request; a fresh one per test keeps them from carrying over.
let request = { headSha: SHA, requestedAt: 0 };
const askAgain = () => {
  request = { ...request, requestedAt: request.requestedAt + 1 };
  setStore('tasks', 't1', 'finishRequest', 'requestedAt', request.requestedAt);
};

beforeEach(() => {
  mocks.invoke.mockReset();
  request = { headSha: SHA, requestedAt: request.requestedAt + 1 };
  setStore('tasks', {
    t1: {
      id: 't1',
      baseBranch: 'dev',
      worktreePath: '/repo/.worktrees/task/t1',
      finishRequest: { closes: [], followUps: [], userApproved: false, ...request },
    },
  } as never);
});

it('checks the worktree against the task’s base and keeps the files for that request', async () => {
  mocks.invoke.mockResolvedValue(status(['a.ts']));
  expect(finishConflictsChecked('t1', request)).toBe(false);
  await checkFinishConflicts('t1');
  expect(mocks.invoke).toHaveBeenCalledWith(IPC.CheckMergeStatus, {
    worktreePath: '/repo/.worktrees/task/t1',
    baseBranch: 'dev',
  });
  expect(finishConflictsChecked('t1', request)).toBe(true);
  expect(finishConflicts('t1', request)).toEqual({ base: 'dev', files: ['a.ts'] });
  // Another commit was never checked.
  expect(finishConflicts('t1', { ...request, headSha: 'fff9999eee8888' })).toBeUndefined();
});

it('forgets conflicts once a later check finds none', async () => {
  mocks.invoke.mockResolvedValue(status(['a.ts']));
  await checkFinishConflicts('t1');
  mocks.invoke.mockResolvedValue(status([]));
  await checkFinishConflicts('t1');
  expect(finishConflicts('t1', request)).toBeUndefined();
  expect(finishConflictsChecked('t1', request)).toBe(true);
});

it('keeps conflicts found earlier when a later check cannot run or cannot tell', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  mocks.invoke.mockResolvedValue(status(['a.ts']));
  await checkFinishConflicts('t1');
  mocks.invoke.mockRejectedValue(new Error('index.lock held'));
  await checkFinishConflicts('t1');
  expect(finishConflicts('t1', request)?.files).toEqual(['a.ts']);
  mocks.invoke.mockResolvedValue(status([], { conflicts_unknown: 'git too old' }));
  await checkFinishConflicts('t1');
  expect(finishConflicts('t1', request)?.files).toEqual(['a.ts']);
  warn.mockRestore();
});

it('counts a first check that cannot run as done without conflicts, so nothing waits on it', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  mocks.invoke.mockRejectedValue(new Error('index.lock held'));
  await checkFinishConflicts('t1');
  warn.mockRestore();
  expect(finishConflictsChecked('t1', request)).toBe(true);
  expect(finishConflicts('t1', request)).toBeUndefined();
});

it('does not carry conflicts over to the agent asking again at the same commit', async () => {
  mocks.invoke.mockResolvedValue(status(['a.ts']));
  await checkFinishConflicts('t1');
  askAgain();
  // The base may have moved since: the new request waits for its own check.
  expect(finishConflicts('t1', request)).toBeUndefined();
  expect(finishConflictsChecked('t1', request)).toBe(false);
});

it('drops a result for a request the agent replaced while git ran', async () => {
  let resolve: (value: unknown) => void = () => undefined;
  mocks.invoke.mockReturnValue(new Promise((r) => (resolve = r)));
  const check = checkFinishConflicts('t1');
  const first = request;
  askAgain();
  resolve(status(['a.ts']));
  await check;
  expect(finishConflictsChecked('t1', first)).toBe(false);
  expect(finishConflictsChecked('t1', request)).toBe(false);
});

it('names the base git reported when the task has none of its own', async () => {
  setStore('tasks', 't1', 'baseBranch', undefined);
  mocks.invoke.mockResolvedValue(status(['a.ts']));
  await checkFinishConflicts('t1');
  expect(finishConflicts('t1', request)?.base).toBe('main');
});
