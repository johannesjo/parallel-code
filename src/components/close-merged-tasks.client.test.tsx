import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import type { NestedWork } from '../ipc/types';
import type { TaskAttentionState } from '../store/taskStatus';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  closeTaskNow: vi.fn(),
  notify: vi.fn(),
  attention: 'ready' as string,
  terminalBusy: false,
}));
vi.mock('../lib/ipc', async (original) => ({
  ...(await original<typeof import('../lib/ipc')>()),
  invoke: mocks.invoke,
}));
vi.mock('./CloseTaskDialog', () => ({ closeTaskNow: mocks.closeTaskNow }));
vi.mock('../store/notification', () => ({ showNotification: mocks.notify }));
vi.mock('../store/taskStatus', async (original) => ({
  ...(await original<typeof import('../store/taskStatus')>()),
  getTaskAttentionState: () => mocks.attention as TaskAttentionState,
  isTaskTerminalBusy: () => mocks.terminalBusy,
}));

import { bringTaskToFront, sendTaskToBack } from '../store/background-tasks';
import { setStore, store } from '../store/core';
import { markTaskPrsDetected, setPrChecks } from '../store/pr-checks-state';
import { closeProjectThread } from '../store/project-thread';
import type { Agent, Project, Task } from '../store/types';
import { startMergedTaskCloser } from './close-merged-tasks';

const MERGED_HEAD = 'abc1234';
const PROMPTED = Date.parse('2026-12-23T10:00:00Z');
const MERGED = '2026-12-23T10:30:00Z';
const LATER = Date.parse('2026-12-23T11:00:00Z');

let stop: (() => void) | undefined;
let worktree: { head_sha: string; current_branch: string; has_uncommitted_changes: boolean };
let nested: NestedWork[];

const tick = () => vi.advanceTimersByTimeAsync(60_000);
const closed = () => mocks.closeTaskNow.mock.calls.map(([id]) => id);
const change = (patch: Partial<Task>, id = 't1') => setStore('tasks', id, patch);

/** What the polling reads of a worktree that holds exactly what GitHub merged. */
function readGitStatus(id = 't1', patch: Record<string, unknown> = {}): void {
  setStore('taskGitStatus', id, {
    has_committed_changes: true,
    has_uncommitted_changes: false,
    current_branch: `task/${id}`,
    base_branch: 'main',
    head_sha: MERGED_HEAD,
    refreshedAt: Date.now(),
    refreshing: false,
    ...patch,
  } as never);
}

function merged(id = 't1', patch: Record<string, unknown> = {}): void {
  setPrChecks(id, {
    overall: 'none',
    merged: true,
    mergedAt: MERGED,
    headSha: MERGED_HEAD,
    headRefName: `task/${id}`,
    passing: 0,
    pending: 0,
    failing: 0,
    checks: [],
    checkedAt: MERGED,
    ...patch,
  });
  markTaskPrsDetected(id);
}

/** A task Project chat started, whose pull request GitHub merged as the worktree is. */
function mergedTask(id = 't1', patch: Partial<Task> = {}): void {
  setStore('tasks', id, {
    id,
    projectId: 'p1',
    name: `Task ${id}`,
    branchName: `task/${id}`,
    baseBranch: 'main',
    worktreePath: `/repo/.worktrees/task/${id}`,
    gitIsolation: 'worktree',
    agentIds: [`agent-${id}`],
    shellAgentIds: [],
    notes: '',
    lastPrompt: 'Fix it',
    promptHistory: [{ text: 'Fix it', sentAt: PROMPTED }],
    prUrl: 'https://github.com/o/r/pull/1',
    createdByTaskId: 'kanban-agent-p1',
    ...patch,
  } as Task);
  merged(id);
  readGitStatus(id);
}

beforeEach(() => {
  vi.useFakeTimers({ now: LATER });
  worktree = {
    head_sha: MERGED_HEAD,
    current_branch: 'task/t1',
    has_uncommitted_changes: false,
  };
  nested = [];
  mocks.attention = 'ready';
  mocks.terminalBusy = false;
  mocks.invoke.mockImplementation(async (channel: string) => {
    if (channel === IPC.GetWorktreeStatus) return worktree;
    if (channel === IPC.GetNestedWork) return nested;
    return undefined;
  });
  mocks.closeTaskNow.mockImplementation(async (id: string) => {
    setStore('tasks', id, undefined as unknown as Task);
  });
  setStore({
    projects: [{ id: 'p1', name: 'App', path: '/repo', color: 'red' }] as Project[],
    activeTaskId: null,
    libraryProjectId: null,
    boardView: false,
    boardPeek: false,
  });
  stop = startMergedTaskCloser();
});

afterEach(() => {
  stop?.();
  for (const id of Object.keys(store.tasks)) setStore('tasks', id, undefined as unknown as Task);
  setStore('agents', 'agent-t1', undefined as unknown as Agent);
  vi.useRealTimers();
  vi.clearAllMocks();
});

it('closes a merged task that holds nothing more, a minute after it first could go', async () => {
  mergedTask();
  // Another project may have a branch of the same name.
  setStore('tasks', 't2', { id: 't2', projectId: 'p2', baseBranch: 'task/t1' } as Task);
  await tick();
  expect(closed()).toEqual([]);
  await tick();
  expect(mocks.closeTaskNow).toHaveBeenCalledExactlyOnceWith('t1', 'merged');
  expect(mocks.notify).toHaveBeenCalledExactlyOnceWith('Closed “Task t1”: it is merged');
});

it('says how many went at once', async () => {
  mergedTask('t1');
  mergedTask('t2');
  mocks.invoke.mockImplementation(async (channel: string, args: { worktreePath: string }) =>
    channel === IPC.GetNestedWork
      ? []
      : { ...worktree, current_branch: args.worktreePath.replace('/repo/.worktrees/', '') },
  );
  await tick();
  await tick();
  expect(closed()).toEqual(['t1', 't2']);
  expect(mocks.notify).toHaveBeenCalledExactlyOnceWith('Closed 2 merged tasks');
});

describe('stays open', () => {
  it.each<[string, () => void]>([
    ['the user started it', () => change({ createdByTaskId: undefined })],
    ['another task started it', () => change({ createdByTaskId: 't9' })],
    ['the project keeps merged tasks', () => setStore('projects', 0, 'closeTaskOnMerge', false)],
    ['the user merged it to keep it', () => change({ keptAfterMerge: true })],
    ['it has subtasks', () => change({ delegationParent: true })],
    ['it coordinates subtasks', () => change({ coordinatorMode: true })],
    ['it is a subtask', () => change({ coordinatedBy: 't9' })],
    ['closing it failed before', () => change({ closingStatus: 'error' })],
    ['it is minimized', () => change({ collapsed: true })],
    ['its pull request is open', () => merged('t1', { merged: false })],
    [
      'the merged pull request is another branch’s',
      () => {
        change({ prUrl: undefined, githubUrl: 'https://github.com/o/r/pull/1' });
        merged('t1', { headRefName: 'someone/else' });
      },
    ],
    ['it has uncommitted changes', () => readGitStatus('t1', { has_uncommitted_changes: true })],
    ['it has later commits', () => readGitStatus('t1', { head_sha: 'def5678' })],
    ['it is open in front of the user', () => setStore('activeTaskId', 't1')],
    ['its agent works', () => void (mocks.attention = 'active')],
    ['its agent asks something', () => void (mocks.attention = 'needs_input')],
    ['its agent failed', () => void (mocks.attention = 'error')],
    ['a terminal of it runs something', () => void (mocks.terminalBusy = true)],
    ['a prompt is half written', () => change({ promptDraft: 'And then' })],
    ['a prompt waits to be sent', () => change({ prefillPrompt: 'And then' })],
    ['its first prompt was not sent', () => change({ initialPrompt: 'Fix it' })],
    ['the user keeps notes in it', () => change({ notes: 'Tell Sam' })],
    ['something is typed in its terminal', () => change({ terminalInputPending: true })],
    [
      'something is typed in a second agent’s terminal',
      () => {
        change({ agentIds: ['agent-t0', 'agent-t1'] });
        setStore('agents', 'agent-t1', { id: 'agent-t1', terminalInputPending: true } as Agent);
      },
    ],
    [
      'a message to it is about to go',
      () =>
        change({
          stagedNotification: {
            batchId: 'b',
            notificationIds: ['n'],
            text: 'Done',
            autoFireAt: LATER,
            userEdited: false,
          },
        }),
    ],
    ['the user holds messages to it', () => change({ coordinatorMessagesHeld: true })],
    ['it has a map', () => change({ mindMap: {} as never })],
    ['it has a map that could not be read', () => change({ mindMapUnreadable: {} })],
    [
      'it suggested a task nobody answered',
      () =>
        change({
          taskSuggestions: [
            { id: 's1', title: 'S', tldr: 'S', prompt: 'S', createdAt: 1, status: 'pending' },
          ],
        }),
    ],
    [
      'another task builds on its branch',
      () => setStore('tasks', 't2', { id: 't2', projectId: 'p1', baseBranch: 'task/t1' } as Task),
    ],
    [
      'it was prompted after the merge',
      () => change({ promptHistory: [{ text: 'Also this', sentAt: Date.parse(MERGED) + 1 }] }),
    ],
    [
      'its agent asked something after the merge',
      () => change({ finishedTurn: { at: Date.parse(MERGED) + 1, asks: true } }),
    ],
    ['nobody knows when it was merged', () => merged('t1', { mergedAt: undefined })],
    [
      'the worktree changed since the last look at it',
      () => void (worktree.has_uncommitted_changes = true),
    ],
    ['a commit came since the last look at it', () => void (worktree.head_sha = 'def5678')],
    [
      'a repository inside its worktree holds work',
      () => void (nested = [{ path: 'api', work: { commits: 1, stashes: 0, files: [] } }]),
    ],
    [
      'nobody can say what a repository inside its worktree holds',
      () => void (nested = [{ path: 'api', work: null }]),
    ],
  ])('while %s', async (_label, hold) => {
    mergedTask();
    hold();
    await tick();
    await tick();
    await tick();
    expect(closed()).toEqual([]);
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it('while it is put aside', async () => {
    mergedTask();
    setStore('taskOrder', ['t1']);
    sendTaskToBack('t1');
    await tick();
    await tick();
    expect(closed()).toEqual([]);
    bringTaskToFront('t1');
    setStore({ taskOrder: [], activeTaskId: null });
  });
});

it('closes it once the user leaves it', async () => {
  mergedTask();
  setStore('activeTaskId', 't1');
  await tick();
  await tick();
  setStore('activeTaskId', null);
  readGitStatus();
  await tick();
  expect(closed()).toEqual([]);
  await tick();
  expect(closed()).toEqual(['t1']);
});

it('closes it once the user is back from it on the project page', async () => {
  mergedTask();
  setStore({ libraryProjectId: 'p1', activeTaskId: 't1' });
  setStore('projects', 0, 'projectChatThreadTaskId', 't1');
  await tick();
  await tick();
  expect(closed()).toEqual([]);
  closeProjectThread();
  // Behind the page, it is still the active task.
  expect(store.activeTaskId).toBe('t1');
  readGitStatus();
  await tick();
  await tick();
  expect(closed()).toEqual(['t1']);
});

it.each([
  ['stays while it shows beside the Board', true, []],
  ['goes from under the Board, which covers it', false, ['t1']],
])('%s', async (_label, boardPeek, expected) => {
  mergedTask();
  setStore({ boardView: true, boardPeek, activeTaskId: 't1' });
  await tick();
  await tick();
  expect(closed()).toEqual(expected);
});

it('takes a pause between two steps for no end', async () => {
  mergedTask();
  await tick();
  mocks.attention = 'active';
  await tick();
  mocks.attention = 'ready';
  readGitStatus();
  await tick();
  expect(closed()).toEqual([]);
});

it('leaves a task alone that someone turned to while git answered', async () => {
  mergedTask();
  mocks.invoke.mockImplementation(async (channel: string) => {
    if (channel === IPC.GetNestedWork) return nested;
    setStore('activeTaskId', 't1');
    return worktree;
  });
  await tick();
  await tick();
  expect(mocks.invoke).toHaveBeenCalled();
  expect(closed()).toEqual([]);
});

it('does not say it closed a task that would not close, and goes on with the next', async () => {
  mergedTask('t1');
  mergedTask('t2');
  mocks.invoke.mockImplementation(async (channel: string, args: { worktreePath: string }) =>
    channel === IPC.GetNestedWork
      ? []
      : { ...worktree, current_branch: args.worktreePath.replace('/repo/.worktrees/', '') },
  );
  mocks.closeTaskNow.mockImplementation(async (id: string) => {
    if (id === 't1') change({ closingStatus: 'error', closingError: 'locked' });
    else setStore('tasks', id, undefined as unknown as Task);
  });
  await tick();
  await tick();
  expect(closed()).toEqual(['t1', 't2']);
  expect(mocks.notify).toHaveBeenCalledExactlyOnceWith('Closed “Task t2”: it is merged');
  await tick();
  await tick();
  expect(closed()).toEqual(['t1', 't2']);
});

it('tries again after a look that failed', async () => {
  mergedTask();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  let failing = true;
  mocks.invoke.mockImplementation(async (channel: string) => {
    if (channel === IPC.GetWorktreeStatus) return worktree;
    if (failing) throw new Error('no answer');
    return nested;
  });
  await tick();
  await tick();
  expect(closed()).toEqual([]);
  failing = false;
  await tick();
  expect(closed()).toEqual(['t1']);
});

it('stops when told to', async () => {
  mergedTask();
  await tick();
  stop?.();
  await tick();
  expect(closed()).toEqual([]);
});
