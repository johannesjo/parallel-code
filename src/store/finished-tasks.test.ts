import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { reconcile } from 'solid-js/store';
import { bringTaskToFront, sendTaskToBack } from './background-tasks';
import { setStore } from './core';
import { setFinishRuntime } from './finish-request-state';
import { finishedTasks } from './finished-tasks';
import {
  forgetTaskPrsDetected,
  markTaskPrsDetected,
  removePrChecks,
  setPrChecks,
  type PrChecksState,
} from './pr-checks-state';
import { clearAgentActivity, markAgentBusy } from './taskStatus';
import type { Task } from './types';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(async () => undefined), fireAndForget: vi.fn() }));
vi.mock('./persistence', () => ({ saveState: vi.fn() }));

const CHAT = 'kanban-agent-p1';
const AT = Date.parse('2026-12-20T10:00:00Z');
const PR = { prUrl: 'https://github.com/acme/app/pull/7' };
const REQUEST = {
  finishRequest: {
    closes: [],
    followUps: [],
    userApproved: false,
    headSha: 'abc1234',
    requestedAt: AT,
  },
};

const followed = (id: string, fields: Partial<Task> = {}): Task => ({
  id,
  name: id,
  projectId: 'p1',
  branchName: `task/${id}`,
  worktreePath: `/repo/.worktrees/${id}`,
  agentIds: [`${id}-agent`],
  shellAgentIds: [],
  notes: '',
  lastPrompt: '',
  gitIsolation: 'worktree',
  createdByTaskId: CHAT,
  finishedTurn: { at: AT },
  ...fields,
});

function show(...tasks: Task[]): void {
  setStore('tasks', reconcile(Object.fromEntries(tasks.map((task) => [task.id, task]))));
  setStore(
    'taskOrder',
    tasks.map((task) => task.id),
  );
}

const listed = () => finishedTasks('p1').map((task) => task.id);

const git = (committed: boolean, uncommitted = false) =>
  setStore('taskGitStatus', 't', {
    has_committed_changes: committed,
    has_uncommitted_changes: uncommitted,
    refreshedAt: AT,
  } as never);

const checks = (over: Partial<PrChecksState>): PrChecksState => ({
  overall: 'pending',
  passing: 0,
  pending: 1,
  failing: 0,
  checks: [],
  checkedAt: '2026-12-20T10:01:00Z',
  headRefName: 'task/t',
  ...over,
});

beforeEach(() => {
  setStore('projects', [{ id: 'p1', name: 'Acme', path: '/repo', color: 'red' }]);
});

afterEach(() => {
  bringTaskToFront('t');
  clearAgentActivity('t-agent');
  removePrChecks('t');
  forgetTaskPrsDetected();
  setFinishRuntime('t', {});
  setStore('taskGitStatus', reconcile({}));
  setStore('agents', reconcile({}));
  show();
});

it('lists the tasks Project chat follows that finished, the newest first', () => {
  show(
    followed('older'),
    followed('newer', { finishedTurn: { at: AT + 1 } }),
    followed('handed', {
      createdByTaskId: undefined,
      handedToTaskId: CHAT,
      finishedTurn: { at: AT + 2 },
    }),
    followed('mine', { createdByTaskId: undefined }),
    followed('unfinished', { finishedTurn: undefined }),
    followed('archived', { collapsed: true }),
  );
  expect(listed()).toEqual(['handed', 'newer', 'older']);
  expect(finishedTasks('p2')).toEqual([]);
});

it.each<[string, Partial<Task>]>([
  ['hidden or merged since', { finishedTurn: { at: AT, hidden: true } }],
  [
    'prompted again, though the app closed on it',
    { promptHistory: [{ text: 'x', sentAt: AT + 1 }] },
  ],
  ['being closed', { closingStatus: 'closing' }],
  ['landed', { landingState: 'reviewed' }],
])('leaves out a task %s', (_why, fields) => {
  show(followed('t', { ...fields, ...REQUEST }));
  expect(listed()).toEqual([]);
});

it('keeps a task prompted before its turn ended', () => {
  show(followed('t', { promptHistory: [{ text: 'x', sentAt: AT - 1 }] }));
  expect(listed()).toEqual(['t']);
});

it('leaves out a task at work again, and one whose agent failed', () => {
  show(followed('t', REQUEST));
  setStore('agents', 't-agent', { id: 't-agent', taskId: 't', status: 'running' } as never);
  expect(listed()).toEqual(['t']);
  markAgentBusy('t-agent');
  expect(listed()).toEqual([]);
  clearAgentActivity('t-agent');
  setStore('agents', 't-agent', { status: 'exited', exitCode: 1, signal: null });
  expect(listed()).toEqual([]);
});

it('keeps a task while its merge runs, which the user can still stop there', () => {
  show(followed('t', REQUEST));
  setStore('agents', 't-agent', { id: 't-agent', taskId: 't', status: 'running' } as never);
  setFinishRuntime('t', { merging: true });
  markAgentBusy('t-agent');
  setStore('tasks', 't', 'promptHistory', [{ text: 'x', sentAt: AT + 1 }]);
  expect(listed()).toEqual(['t']);
  setFinishRuntime('t', {});
  expect(listed()).toEqual([]);
});

it('leaves out a snoozed task until it is back', () => {
  show(followed('t', REQUEST));
  sendTaskToBack('t');
  expect(listed()).toEqual([]);
  bringTaskToFront('t');
  expect(listed()).toEqual(['t']);
});

it('leaves a question to Project chat, unless there is committed work to merge', () => {
  show(followed('t', { finishedTurn: { at: AT, asks: true } }));
  expect(listed()).toEqual([]);
  git(false, true);
  expect(listed()).toEqual([]);
  git(true);
  expect(listed()).toEqual(['t']);
  // Being read again, which must not make the row blink.
  setStore('taskGitStatus', 't', 'refreshing', true);
  expect(listed()).toEqual(['t']);
});

it('waits with a pull request that moves on by itself, unless the agent asked to finish', () => {
  show(followed('t', PR));
  git(true);
  setPrChecks('t', checks({}));
  expect(listed()).toEqual([]);
  setPrChecks('t', checks({ overall: 'success', pending: 0, passing: 1 }));
  expect(listed()).toEqual(['t']);
  setPrChecks('t', checks({}));
  setStore('tasks', 't', REQUEST);
  expect(listed()).toEqual(['t']);
});

it('drops a task once its pull request merged', () => {
  show(followed('t', { ...PR, ...REQUEST }));
  markTaskPrsDetected('t');
  setPrChecks('t', checks({ overall: 'none', pending: 0, merged: true }));
  expect(listed()).toEqual([]);
});

it('waits for the subtasks of a task that has some', () => {
  show(
    followed('t'),
    followed('sub', { createdByTaskId: undefined, coordinatedBy: 't', finishedTurn: undefined }),
  );
  expect(listed()).toEqual(['t']);
  setStore('agents', 'sub-agent', { id: 'sub-agent', taskId: 'sub', status: 'running' } as never);
  markAgentBusy('sub-agent');
  expect(listed()).toEqual([]);
  clearAgentActivity('sub-agent');
});
