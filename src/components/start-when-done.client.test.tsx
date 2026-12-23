import { produce, reconcile } from 'solid-js/store';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { mockCreateTask, mockNotify } = vi.hoisted(() => ({
  mockCreateTask: vi.fn(),
  mockNotify: vi.fn(),
}));
vi.mock('../lib/ipc', () => ({ invoke: vi.fn(() => Promise.resolve([])), fireAndForget: vi.fn() }));
vi.mock('../store/persistence', () => ({ saveState: vi.fn(() => Promise.resolve()) }));
vi.mock('../store/tasks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../store/tasks')>()),
  createTask: mockCreateTask,
}));
vi.mock('../store/task-git-defaults', () => ({ newTaskGitDefaults: vi.fn(async () => ({})) }));
vi.mock('../store/github-issue-link', () => ({ linkTaskToIssueReference: vi.fn() }));
vi.mock('../store/notification', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../store/notification')>()),
  showNotification: mockNotify,
}));

import { setStore, store } from '../store/core';
import { markTaskPrsDetected, setPrChecks } from '../store/pr-checks-state';
import { noteTaskMerged } from '../store/task-done';
import { editTaskSuggestion, startTaskSuggestion } from '../store/task-suggestions';
import { toggleNewTaskPanel } from '../store/navigation';
import { forgetTask } from '../store/tasks';
import type { TaskSuggestion } from '../../electron/shared/task-suggestion';
import type { Agent, Project, Task } from '../store/types';
import { startWhenDoneRunner } from './start-when-done';

function waiting(title: string, extra: Partial<TaskSuggestion> = {}): TaskSuggestion {
  return {
    id: `suggestion_${title.padEnd(8, '0')}`,
    title,
    tldr: title,
    prompt: `Do ${title}.`,
    createdAt: 1,
    status: 'pending',
    startWhenDone: true,
    ...extra,
  };
}

function addTask(id: string, ...taskSuggestions: TaskSuggestion[]): void {
  setStore('tasks', id, {
    id,
    name: id,
    projectId: 'p1',
    agentIds: ['agent-1'],
    shellAgentIds: [],
    gitIsolation: 'worktree',
    taskSuggestions,
  } as unknown as Task);
}

/** What the runner asked to build, in order; each waits for `finish`. */
let builds: { name: string; finish: () => void; fail: () => void }[] = [];
let stop: (() => void) | undefined;
const settled = () => new Promise((resolve) => setTimeout(resolve));
const names = () => builds.map((build) => build.name);

beforeEach(() => {
  vi.clearAllMocks();
  builds = [];
  setStore('tasks', reconcile({}));
  setStore('taskIdeas', []);
  setStore('projects', [{ id: 'p1', path: '/repo' } as Project]);
  setStore('agents', {
    'agent-1': {
      def: { id: 'claude', name: 'Claude Code', command: 'claude', args: [], resume_args: [] },
    } as unknown as Agent,
  });
  mockCreateTask.mockImplementation(
    ({ name, onAdded }) =>
      new Promise<string>((resolve, reject) => {
        builds.push({
          name,
          finish: () => {
            onAdded?.(`new-${name}`);
            resolve(`new-${name}`);
          },
          fail: () => reject(new Error('Worktree failed.')),
        });
      }),
  );
  stop = startWhenDoneRunner();
});

afterEach(async () => {
  stop?.();
  // A suggestion still being started would stay in hand for the next test.
  for (const build of builds) build.fail();
  await settled();
});

it('starts what waits for a task once it closes, though the task is gone by then', async () => {
  addTask('closing-1', waiting('a'), waiting('b'), waiting('c', { startWhenDone: undefined }));
  setStore('tasks', 'closing-1', 'dockerMode', true);
  setStore('tasks', 'closing-1', 'closingStatus', 'closing');
  await settled();
  // A close can still fail, which leaves the task open.
  expect(names()).toEqual([]);

  setStore('tasks', 'closing-1', 'closingStatus', 'removing');
  forgetTask('closing-1', ['agent-1']);
  await settled();
  // Until each is there, an idea keeps it safe.
  expect(names()).toEqual(['a', 'b']);
  expect(store.taskIdeas).toHaveLength(3);
  builds[0].finish();
  builds[1].finish();
  await settled();
  expect(names()).toEqual(['a', 'b']);
  // Only the one the user did not set to start stays, as an idea.
  expect(store.taskIdeas.map((idea) => idea.id)).toEqual([waiting('c').id]);
  expect(mockCreateTask.mock.calls[0][0]).toMatchObject({
    projectId: 'p1',
    initialPrompt: 'Do a.',
    agentDef: { command: 'claude' },
    dockerMode: true,
    activate: false,
  });
});

it('starts it once after a merge that keeps the task open', async () => {
  addTask('merged-1', waiting('a'));
  await settled();
  expect(names()).toEqual([]);
  noteTaskMerged('merged-1');
  await settled();
  builds[0].finish();
  await settled();
  expect(names()).toEqual(['a']);
  expect(store.tasks['merged-1'].taskSuggestions?.[0]).toMatchObject({
    status: 'started',
    startedTaskId: 'new-a',
  });
  expect(mockNotify).toHaveBeenCalledWith('Started “a”', expect.anything());
});

it('tries a failed start once and leaves the card to the user', async () => {
  addTask('merged-2', waiting('a'));
  noteTaskMerged('merged-2');
  await settled();
  builds[0].fail();
  await settled();
  expect(names()).toEqual(['a']);
  const [card] = store.tasks['merged-2'].taskSuggestions ?? [];
  expect(card.status).toBe('pending');
  expect(card.startWhenDone).toBeUndefined();
  expect(mockNotify).toHaveBeenCalledExactlyOnceWith(
    'Could not start “a”: Worktree failed.',
    expect.objectContaining({ tone: 'error' }),
  );
});

it('says that a failed start of a closed task is kept as an idea', async () => {
  addTask('closing-2', waiting('a'));
  setStore('tasks', 'closing-2', 'closingStatus', 'removing');
  forgetTask('closing-2', ['agent-1']);
  await settled();
  builds[0].fail();
  await settled();
  expect(mockNotify).toHaveBeenCalledExactlyOnceWith(
    'Could not start “a”: Worktree failed. It is kept as an idea on the board.',
    expect.anything(),
  );
  expect(store.taskIdeas).toHaveLength(1);
});

it('reports a start that cannot even begin, once', async () => {
  addTask('merged-3', waiting('a'));
  setStore(
    produce((s) => {
      s.tasks['merged-3'].agentIds = [];
    }),
  );
  noteTaskMerged('merged-3');
  await settled();
  expect(mockCreateTask).not.toHaveBeenCalled();
  expect(mockNotify).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining('no agent'),
    expect.anything(),
  );
});

it('starts it for a minimized task, whose agent is only saved', async () => {
  addTask('minimized-1', waiting('a'));
  setStore(
    produce((s) => {
      const task = s.tasks['minimized-1'];
      task.collapsed = true;
      task.savedAgentDef = { ...s.agents['agent-1'].def, id: 'codex', command: 'codex' };
      task.agentIds = [];
    }),
  );
  await settled();
  // Minimizing is not finishing.
  expect(names()).toEqual([]);
  setStore('tasks', 'minimized-1', 'closingStatus', 'removing');
  await settled();
  expect(names()).toEqual(['a']);
  expect(mockCreateTask.mock.calls[0][0]).toMatchObject({ agentDef: { command: 'codex' } });
});

it('leaves one alone that the user is starting already', async () => {
  addTask('merged-4', waiting('a'));
  const clicked = startTaskSuggestion('merged-4', waiting('a').id);
  noteTaskMerged('merged-4');
  await settled();
  builds[0].finish();
  await clicked;
  await settled();
  expect(names()).toEqual(['a']);
  expect(mockNotify).not.toHaveBeenCalled();
});

it('starts nothing unedited when the user cancels Edit first after the merge', async () => {
  addTask('merged-5', waiting('a'));
  editTaskSuggestion('merged-5', waiting('a').id);
  noteTaskMerged('merged-5');
  await settled();
  toggleNewTaskPanel(false);
  await settled();
  expect(names()).toEqual([]);
  expect(store.tasks['merged-5'].taskSuggestions?.[0].status).toBe('pending');
});

/** GitHub reports the pull request of the task merged, from the branch named. */
function mergePr(taskId: string, headRefName: string): void {
  setPrChecks(taskId, {
    overall: 'none',
    merged: true,
    headSha: 'abc',
    headRefName,
    passing: 0,
    pending: 0,
    failing: 0,
    checks: [],
    checkedAt: '2026-11-06T10:00:00.000Z',
  } as unknown as Parameters<typeof setPrChecks>[1]);
  markTaskPrsDetected(taskId);
}

it('starts it once the pull request of its task merged, not one the task only links to', async () => {
  const url = 'https://github.com/o/r/pull/1';
  addTask('pr-linked', waiting('a'));
  setStore('tasks', 'pr-linked', { githubUrl: url, branchName: 'task/review' });
  mergePr('pr-linked', 'someone/else');
  await settled();
  expect(names()).toEqual([]);

  addTask('pr-own', waiting('b'));
  setStore('tasks', 'pr-own', { prUrl: url, branchName: 'task/own' });
  await settled();
  expect(names()).toEqual([]);
  mergePr('pr-own', 'task/own');
  await settled();
  expect(names()).toEqual(['b']);
});

it.each(['closing', 'error'] as const)(
  'waits for the task to be gone when its merge is reported while its close is %s',
  async (closingStatus) => {
    const id = `pr-${closingStatus}`;
    addTask(id, waiting('a'));
    setStore('tasks', id, {
      prUrl: 'https://github.com/o/r/pull/1',
      branchName: 'task/own',
      closingStatus,
    });
    mergePr(id, 'task/own');
    await settled();
    expect(names()).toEqual([]);
    expect(mockNotify).not.toHaveBeenCalled();

    setStore('tasks', id, 'closingStatus', 'removing');
    forgetTask(id, ['agent-1']);
    await settled();
    expect(names()).toEqual(['a']);
  },
);
