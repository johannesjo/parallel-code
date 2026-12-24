import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { reconcile } from 'solid-js/store';
import { render } from 'solid-js/web';
import { setStore, store } from '../store/core';
import { setFinishRuntime } from '../store/finish-request-state';
import type { Project, Task } from '../store/types';
import type { ProjectMemory } from './MemoryPanel';
import { ProjectThreads } from './ProjectThreads';

const mocks = vi.hoisted(() => ({
  mergeFinishRequest: vi.fn(),
  cancelFinishMerge: vi.fn(),
  openThread: vi.fn(),
}));
vi.mock('./finish-request-merge', () => ({
  mergeFinishRequest: mocks.mergeFinishRequest,
  cancelFinishMerge: mocks.cancelFinishMerge,
}));
vi.mock('../store/agent-threads', async (original) => ({
  ...(await original<typeof import('../store/agent-threads')>()),
  openThread: mocks.openThread,
}));
vi.mock('../lib/ipc', () => ({
  invoke: vi.fn(async () => undefined),
  Channel: vi.fn(),
  fireAndForget: vi.fn(),
}));

const SHA = 'abc1234def5678';
const AT = Date.parse('2026-12-20T10:00:00Z');
const REQUEST = { closes: [], followUps: [], userApproved: false, headSha: SHA, requestedAt: AT };

const task = (id: string, fields: Partial<Task> = {}): Task => ({
  id,
  name: id,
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
  ...fields,
});

const noMemory = {
  current: () => null,
  view: { error: undefined },
  refetch: () => undefined,
} as unknown as ProjectMemory;
/** The agent of the task Retry, in a chat that is in the given state. */
const agent = (chat: object) =>
  ({
    id: 'a1',
    taskId: 'Retry',
    status: 'running',
    lastOutput: [],
    def: { id: 'codex', name: 'Codex', command: 'codex' },
    chatState: { status: 'ready', items: [], requests: [], ...chat },
  }) as never;
const REQUESTS = [{ id: 1, since: 1, kind: 'approval', text: 'npm run e2e' }];

let host: HTMLDivElement;
let dispose: () => void;

const row = (name: string) =>
  [...host.querySelectorAll('li')].find(
    (li) => li.querySelector('.thread-name')?.textContent === name,
  );
const steps = (name: string) =>
  [...(row(name)?.querySelectorAll('.thread-finish button') ?? [])].map((b) =>
    b.getAttribute('aria-label'),
  );
const step = (name: string) => row(name)?.querySelector<HTMLButtonElement>('.thread-finish button');
/** Past the time clicks are held after the rows moved. */
const settle = () => vi.advanceTimersByTimeAsync(1000);
/** A click with the pointer; `click()` alone is a key press. */
const press = (el: Element | null | undefined) =>
  el?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));

beforeEach(async () => {
  vi.useFakeTimers();
  setStore('projects', [{ id: 'p1', name: 'Acme', path: '/repo', color: 'red' }]);
  setStore(
    'tasks',
    reconcile({ Retry: task('Retry', { finishRequest: REQUEST }), Docs: task('Docs') }),
  );
  setStore('taskOrder', ['Retry', 'Docs']);
  setStore('pendingAction', null);
  host = document.createElement('div');
  document.body.append(host);
  dispose = render(
    () => <ProjectThreads project={store.projects[0] as Project} memory={noMemory} />,
    host,
  );
  await settle();
});

afterEach(() => {
  dispose();
  host.remove();
  vi.clearAllMocks();
  vi.useRealTimers();
  setFinishRuntime('Retry', {});
  setStore('taskOrder', []);
  setStore('tasks', reconcile({}));
  setStore('taskGitStatus', reconcile({}));
  setStore('projects', []);
  setStore('pendingAction', null);
});

it('merges a finished task from its row, and offers nothing on a task that has nothing to land', () => {
  expect(steps('Retry')).toEqual(['Merge: Retry']);
  expect(row('Retry')?.querySelector('.thread-finish-status')?.textContent).toBe(
    'Ready to merge · Merges locally; this project has no verify command',
  );
  expect(steps('Docs')).toEqual([]);
  press(step('Retry'));
  expect(mocks.mergeFinishRequest.mock.calls).toEqual([['Retry']]);
  // Merged in place: the task did not open.
  expect(mocks.openThread).not.toHaveBeenCalled();
});

it('opens Finish for reviewed work whose agent did not ask to finish', async () => {
  setStore('tasks', 'Docs', 'needsReview', true);
  setStore('taskGitStatus', 'Docs', { has_committed_changes: true, refreshedAt: AT } as never);
  await settle();
  expect(steps('Docs')).toEqual(['Open Finish: Docs']);
  press(step('Docs'));
  expect(mocks.openThread).toHaveBeenCalledWith('Docs');
  expect(store.pendingAction).toEqual({ type: 'finish', taskId: 'Docs' });
  expect(mocks.mergeFinishRequest).not.toHaveBeenCalled();
});

it('opens Finish for a finished task that only left uncommitted changes', async () => {
  setStore('taskGitStatus', 'Docs', { has_uncommitted_changes: true, refreshedAt: AT } as never);
  await settle();
  // Changes alone say nothing: its agent may not have started on them.
  expect(steps('Docs')).toEqual([]);
  setStore('tasks', 'Docs', 'finishedTurn', { at: AT });
  await settle();
  expect(steps('Docs')).toEqual(['Open Finish: Docs']);
});

it('does not merge on a click aimed at what the row offered before', async () => {
  setStore('projects', 0, 'verifyCommand', 'npm test');
  await settle();
  expect(steps('Retry')).toEqual(['Open Finish: Retry']);
  // The button turns into Merge just as the click lands.
  setStore('projects', 0, 'verifyCommand', undefined);
  await vi.advanceTimersByTimeAsync(0);
  expect(steps('Retry')).toEqual(['Merge: Retry']);
  press(step('Retry'));
  expect(mocks.mergeFinishRequest).not.toHaveBeenCalled();
  await settle();
  press(step('Retry'));
  expect(mocks.mergeFinishRequest).toHaveBeenCalledTimes(1);
});

it('says on the row why a merge stopped', async () => {
  setFinishRuntime('Retry', { note: 'The pre-commit hook rejected it.', failed: true });
  await settle();
  expect(row('Retry')?.querySelector('[role="alert"]')?.textContent).toContain(
    'The pre-commit hook rejected it.',
  );
});

it('stops a merge that runs from its row, until it has landed', async () => {
  const git = { has_committed_changes: true, refreshedAt: Date.now() };
  setStore('taskGitStatus', 'Retry', git as never);
  setFinishRuntime('Retry', { merging: true });
  await settle();
  expect(steps('Retry')).toEqual(['Merging…: Retry', 'Cancel: Retry']);
  press(row('Retry')?.querySelector('.thread-finish-cancel'));
  expect(mocks.cancelFinishMerge.mock.calls).toEqual([['Retry']]);
  // Its worktree is being removed.
  setStore('tasks', 'Retry', { finishRequest: undefined, closingStatus: 'closing' });
  await settle();
  expect(steps('Retry')).toEqual([]);
});

it.each([
  ['works again', { status: 'working' }],
  ['asks for something', { requests: REQUESTS }],
])('still stops a merge that runs when the agent %s meanwhile', async (_what, chat) => {
  setStore('tasks', 'Retry', { agentIds: ['a1'], mainAgentView: 'chat' });
  setStore('agents', 'a1', agent({}));
  setFinishRuntime('Retry', { merging: true });
  await settle();
  expect(steps('Retry')).toEqual(['Merging…: Retry', 'Cancel: Retry']);
  setStore('agents', 'a1', agent(chat));
  await settle();
  expect(steps('Retry')).toEqual(['Merging…: Retry', 'Cancel: Retry']);
});

it('offers no merge while the agent works or a question is open', async () => {
  setStore('tasks', 'Retry', { agentIds: ['a1'], mainAgentView: 'chat' });
  setStore('agents', 'a1', agent({ status: 'working' }));
  await settle();
  expect(steps('Retry')).toEqual([]);
  setStore('agents', 'a1', agent({ requests: REQUESTS }));
  await settle();
  expect(steps('Retry')).toEqual([]);
  setStore('agents', 'a1', agent({}));
  await settle();
  expect(steps('Retry')).toEqual(['Merge: Retry']);
});

it('offers the merge beside the reply when finished work ends in a question', async () => {
  setStore('tasks', 'Retry', {
    agentIds: ['a1'],
    mainAgentView: 'chat',
    finishedTurn: { at: AT, asks: true },
  });
  const items = [{ id: '1', kind: 'assistant', text: 'Done.\n\nShould I also update the docs?' }];
  setStore('agents', 'a1', agent({ items }));
  await settle();
  expect(row('Retry')?.querySelector('textarea')).not.toBeNull();
  expect(steps('Retry')).toEqual(['Merge: Retry']);
  setStore('agents', 'a1', agent({ items, requests: REQUESTS }));
  await settle();
  expect(steps('Retry')).toEqual([]);
});
