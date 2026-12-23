import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { reconcile } from 'solid-js/store';
import { render } from 'solid-js/web';
import { IPC } from '../../electron/ipc/channels';
import { setStore, store } from '../store/core';
import { finishRuntime, setFinishRuntime } from '../store/finish-request-state';
import { resetProjectChatSendState } from '../store/project-chat-send';
import { hideFinishedTurn } from '../store/tasks';
import { clearAgentActivity, markAgentBusy } from '../store/taskStatus';
import type { Task } from '../store/types';
import { ProjectChatTray } from './ProjectChatTray';

const mocks = vi.hoisted(() => ({
  cancelFinishMerge: vi.fn(),
  mergeFinishRequest: vi.fn(),
  openThread: vi.fn(),
}));
vi.mock('./finish-request-merge', () => ({
  cancelFinishMerge: mocks.cancelFinishMerge,
  mergeFinishRequest: mocks.mergeFinishRequest,
}));
vi.mock('../store/agent-threads', async (original) => ({
  ...(await original<typeof import('../store/agent-threads')>()),
  openThread: mocks.openThread,
}));
vi.mock('../lib/ipc', () => ({
  // Only the project memory is read, which holds nothing yet.
  invoke: vi.fn(async (channel: string) =>
    channel === IPC.MemoryRead ? { entries: [], staleness: {} } : undefined,
  ),
  fireAndForget: vi.fn(),
}));

const SHA = 'abc1234def5678';
const AT = Date.parse('2026-12-20T10:00:00Z');
const REQUEST = { closes: [], followUps: [], userApproved: false, headSha: SHA, requestedAt: AT };

let host: HTMLDivElement;
let dispose: (() => void) | undefined;

const finished = (id: string, name: string, fields: Partial<Task> = {}): Task => ({
  id,
  name,
  projectId: 'p1',
  branchName: `task/${id}`,
  baseBranch: 'main',
  worktreePath: `/repo/.worktrees/${id}`,
  agentIds: [],
  shellAgentIds: [],
  notes: '',
  lastPrompt: '',
  gitIsolation: 'worktree',
  createdByTaskId: 'kanban-agent-p1',
  finishedTurn: { at: AT, result: `${name} is done.` },
  finishRequest: REQUEST,
  ...fields,
});

function add(...tasks: Task[]): void {
  for (const task of tasks) setStore('tasks', task.id, task);
  setStore('taskOrder', (order) => [...order, ...tasks.map((task) => task.id)]);
}

const rows = () => [...host.querySelectorAll<HTMLElement>('.finished-task')];
const names = () => rows().map((row) => row.querySelector('.finished-task-name')?.textContent);
const status = (row = 0) => rows()[row]?.querySelector('.finished-task-status')?.textContent;
const summary = () => host.querySelector('summary')?.textContent;
const list = () => host.querySelector('.finished-tasks');

function button(name: string): HTMLButtonElement {
  const found = [...host.querySelectorAll('button')].find(
    (b) => b.getAttribute('aria-label') === name || b.textContent?.trim() === name,
  );
  if (!found) throw new Error(`No button ${name}`);
  return found;
}

beforeEach(() => {
  setStore('projects', [{ id: 'p1', name: 'Acme', path: '/repo', color: 'red' }]);
  setStore('pendingAction', null);
  host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <ProjectChatTray projectId="p1" />, host);
});

afterEach(() => {
  dispose?.();
  host.remove();
  vi.clearAllMocks();
  resetProjectChatSendState();
  for (const id of ['a', 'b', 'busy']) setFinishRuntime(id, {});
  setStore('taskOrder', []);
  setStore('tasks', reconcile({}));
  setStore('taskGitStatus', reconcile({}));
  setStore('projects', []);
  setStore('pendingAction', null);
});

it('says what a finished task came to, merges it on one click, and leads to it', () => {
  expect(host.textContent).toBe('');
  add(finished('a', 'Retry logic', { finishedTurn: { at: AT, result: 'Retries back off now.' } }));
  expect(summary()).toBe('Finished tasks (1)');
  expect(host.textContent).toContain('Retries back off now.');
  expect(status()).toBe('Ready to merge · Merges locally; this project has no verify command');
  button('Merge: Retry logic').click();
  expect(mocks.mergeFinishRequest.mock.calls).toEqual([['a']]);
  expect(mocks.openThread).not.toHaveBeenCalled();
  button('Retry logic').click();
  expect(mocks.openThread).toHaveBeenCalledWith('a');
});

it('opens Finish for a task that needs a decision, or whose agent did not ask', () => {
  setStore('projects', 0, 'verifyCommand', 'npm test');
  add(finished('a', 'Retry logic'));
  expect(status()).toBe('Needs your decision · Verify has not run on this commit');
  button('Open Finish: Retry logic').click();
  expect(mocks.openThread).toHaveBeenCalledWith('a');
  expect(store.pendingAction).toEqual({ type: 'finish', taskId: 'a' });

  setStore('pendingAction', null);
  setStore('tasks', 'a', 'finishRequest', undefined);
  setStore('taskGitStatus', 'a', { has_committed_changes: true, refreshedAt: AT } as never);
  expect(status()).toBe('Ready for review');
  button('Open Finish: Retry logic').click();
  expect(store.pendingAction).toEqual({ type: 'finish', taskId: 'a' });
  expect(mocks.mergeFinishRequest).not.toHaveBeenCalled();
});

it('offers nothing to merge for a task that changed nothing', () => {
  add(finished('a', 'Why is it slow?', { finishRequest: undefined }));
  expect(status()).toBe('');
  setStore('taskGitStatus', 'a', { has_committed_changes: false, refreshedAt: AT } as never);
  expect(status()).toBe('No changes');
  expect([...host.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
    'Why is it slow?',
    'Hide',
  ]);
});

it('hides a task on request and leaves the task alone', () => {
  add(finished('a', 'Retry logic'), finished('b', 'Tags', { finishedTurn: { at: AT + 1 } }));
  expect(names()).toEqual(['Tags', 'Retry logic']);
  // Also under the pointer, where rows otherwise stand still.
  list()?.dispatchEvent(new Event('pointermove', { bubbles: true }));
  button('Hide: Tags').click();
  expect(names()).toEqual(['Retry logic']);
  expect(store.tasks.b).toBeDefined();
  button('Hide: Retry logic').click();
  expect(host.textContent).toBe('');
});

it('says why a merge stopped, in the task’s row', () => {
  add(finished('a', 'Retry logic'));
  setFinishRuntime('a', { note: 'The pre-commit hook rejected it.', failed: true });
  expect(status()).toContain('Not merged yet');
  expect(rows()[0]?.querySelector('[role="alert"]')?.textContent).toContain(
    'The pre-commit hook rejected it.',
  );
});

it('stops a local merge from its row, but not one GitHub was asked for', () => {
  add(finished('a', 'Retry logic'));
  const hide = button('Hide: Retry logic');
  setFinishRuntime('a', { merging: true });
  expect(button('Cancel: Retry logic')).toBe(hide);
  hide.click();
  expect(mocks.cancelFinishMerge.mock.calls).toEqual([['a']]);
  expect(names()).toEqual(['Retry logic']);
  setFinishRuntime('a', { merging: true, cancelling: true });
  expect(button('Cancelling…: Retry logic').disabled).toBe(true);
  // Stopped: the row offers the merge again, and says that nothing was merged.
  setFinishRuntime('a', { note: 'Merge cancelled; nothing was merged.' });
  expect(status()).toContain('Not merged yet');
  expect(rows()[0]?.querySelector('[role="status"]')?.textContent).toBe(
    'Merge cancelled; nothing was merged.',
  );
  expect(button('Merge: Retry logic').disabled).toBe(false);

  setStore('tasks', 'a', 'prUrl', 'https://github.com/acme/app/pull/7');
  setFinishRuntime('a', { merging: true });
  expect(button('Hide: Retry logic').disabled).toBe(true);
});

it('keeps rows where they are under the pointer, so no other Merge slides under a click', () => {
  add(finished('a', 'Retry logic'), finished('b', 'Tags', { finishedTurn: { at: AT + 1 } }));
  list()?.dispatchEvent(new Event('pointermove', { bubbles: true }));
  // Merged from its row: the merge runs, then the task goes.
  setFinishRuntime('b', { merging: true });
  expect(status(0)).toBe('Merging');
  hideFinishedTurn('b');
  setFinishRuntime('b', {});
  setStore('taskOrder', ['a']);
  setStore('tasks', 'b', undefined as never);
  add(finished('c', 'Search', { finishedTurn: { at: AT + 2 } }));

  expect(names()).toEqual(['Tags', 'Retry logic']);
  expect(status(0)).toBe('Merged');
  expect([...(rows()[0]?.querySelectorAll('button') ?? [])].every((b) => b.disabled)).toBe(true);
  // The count is current all the same.
  expect(summary()).toBe('Finished tasks (2)');

  list()?.dispatchEvent(new Event('pointerleave'));
  expect(names()).toEqual(['Search', 'Retry logic']);
});

it('lets the user stop a merge whose agent works again, and does not call a failed one merged', () => {
  // Its state stays for a moment after its agent has stopped, so no other test has this task.
  add(finished('busy', 'Retry logic', { agentIds: ['agent'] }));
  setStore('agents', 'agent', { id: 'agent', taskId: 'busy', status: 'running' } as never);
  list()?.dispatchEvent(new Event('pointermove', { bubbles: true }));
  setFinishRuntime('busy', { merging: true });
  markAgentBusy('agent');
  expect(status()).toBe('Merging');
  button('Cancel: Retry logic').click();
  expect(mocks.cancelFinishMerge.mock.calls).toEqual([['busy']]);
  setFinishRuntime('busy', { note: 'The pre-commit hook rejected it.', failed: true });
  expect(names()).toEqual(['Retry logic']);
  expect(status()).toBe('Working');
  clearAgentActivity('agent');
  setStore('agents', reconcile({}));
});

it('opens a task its merge has to ask about, such as one it could not close', async () => {
  add(finished('a', 'Retry logic'));
  mocks.mergeFinishRequest.mockImplementation(async () => {
    hideFinishedTurn('a');
    setStore('pendingAction', { type: 'close', taskId: 'a' });
  });
  button('Merge: Retry logic').click();
  await Promise.resolve();
  await Promise.resolve();
  expect(mocks.openThread).toHaveBeenCalledWith('a');
  expect(finishRuntime('a')).toEqual({});
});
