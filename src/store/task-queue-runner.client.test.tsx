import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockCreateTask, mockReport, mockNotify } = vi.hoisted(() => ({
  mockCreateTask: vi.fn(),
  mockReport: vi.fn(),
  mockNotify: vi.fn(),
}));
vi.mock('./tasks', () => ({ createTask: mockCreateTask }));
vi.mock('./navigation', () => ({ toggleNewTaskPanel: vi.fn() }));
vi.mock('./task-git-defaults', () => ({ newTaskGitDefaults: vi.fn(async () => ({})) }));
vi.mock('./github-issue-link', () => ({ linkTaskToIssueReference: vi.fn() }));
vi.mock('./kanban', () => ({ hasKanbanCard: vi.fn(), linkNewTaskToKanbanCard: vi.fn() }));
vi.mock('./project-chat-reports', () => ({ reportToProjectChat: mockReport }));
vi.mock('./notification', () => ({ showNotification: mockNotify }));
vi.mock('./project-chat', () => ({
  projectChatOnScreen: () => true,
  projectChatSettings: () => ({}),
  openProjectChatAction: (projectId: string) => ({ opens: projectId }),
}));

import { setStore, store } from './core';
import { clearQueueFailures, queuedTasks, queueFailure } from './task-queue';
import { startTaskQueueRunner } from './task-queue-runner';
import { holdTaskSuggestion } from './task-suggestions';
import type { TaskSuggestion } from '../../electron/shared/task-suggestion';
import type { Agent, Project, Task } from './types';

const CHAT = 'kanban-agent-p1';
const OTHER_CHAT = 'kanban-agent-p2';

interface Build {
  name: string;
  /** The task is there: its worktree is built and the app let it start. */
  done: () => Promise<void>;
  fail: (reason: string) => Promise<void>;
}

/** The tasks being built now, in the order they were asked for. */
let builds: Build[] = [];
let stop: (() => void) | undefined;

const settled = () => new Promise((resolve) => setTimeout(resolve));
const names = () => builds.map((build) => build.name);
const waiting = (creatorTaskId = CHAT) => queuedTasks(creatorTaskId).map((task) => task.title);

function close(taskId: string): void {
  setStore('tasks', taskId, undefined as unknown as Task);
}

function open(taskId: string, createdByTaskId = CHAT): void {
  setStore('tasks', taskId, { id: taskId, createdByTaskId, agentIds: [] } as unknown as Task);
}

function queued(title: string, queuedAt: number): TaskSuggestion {
  return {
    id: `suggestion_${title.padEnd(8, '0')}`,
    title,
    tldr: title,
    prompt: `Do ${title}.`,
    createdAt: queuedAt,
    status: 'pending',
    requestId: `r-${title}`,
    queuedAt,
  };
}

/** A project's Project chat, as restored with what waits in its line. */
function chat(taskId: string, projectId: string, ...titles: string[]): void {
  setStore('tasks', taskId, {
    id: taskId,
    projectId,
    agentIds: ['agent-chat'],
    lastPrompt: '',
    taskSuggestions: titles.map((title, i) => queued(title, i + 1)),
  } as unknown as Task);
}

function run(): void {
  stop = startTaskQueueRunner();
}

beforeEach(() => {
  vi.clearAllMocks();
  builds = [];
  for (const id of Object.keys(store.tasks)) close(id);
  setStore('mcpOrchestrationEnabled', true);
  setStore('maxIndependentTasksPerCreator', 2);
  setStore('projects', [
    { id: 'p1', path: '/one' },
    { id: 'p2', path: '/two' },
  ] as Project[]);
  setStore('agents', {
    'agent-chat': {
      def: { id: 'claude', name: 'Claude Code', command: 'claude', args: [], resume_args: [] },
    } as unknown as Agent,
  });
  mockCreateTask.mockImplementation(
    ({ name, createdByTaskId, launchGuard, onAdded }) =>
      new Promise<string>((resolve, reject) => {
        const end = async (settle: () => void) => {
          builds = builds.filter((build) => build.name !== name);
          settle();
          await settled();
        };
        builds.push({
          name,
          done: async () => {
            const refused = await launchGuard?.(name).then(
              () => undefined,
              (error: unknown) => error,
            );
            if (!refused) {
              open(name, createdByTaskId);
              onAdded?.(name);
            }
            await end(() => (refused ? reject(refused) : resolve(name)));
          },
          fail: (reason) => end(() => reject(new Error(reason))),
        });
      }),
  );
});

afterEach(async () => {
  stop?.();
  // What is still being built would hold its place in the next test.
  for (const build of builds) await build.fail('the test is over');
  clearQueueFailures(['a', 'b', 'c', 'x'].map((title) => queued(title, 0).id));
});

describe('starting tasks as places free up', () => {
  it('starts the first in line once a task closes, in the order they joined', async () => {
    open('open-1');
    open('open-2');
    chat(CHAT, 'p1', 'a', 'b', 'c');
    run();
    await settled();
    expect(names()).toEqual([]);

    setStore('tasks', 'open-1', 'closingStatus', 'closing');
    await settled();
    // Still there while its worktree is being removed.
    expect(names()).toEqual([]);
    close('open-1');
    await settled();
    expect(names()).toEqual(['a']);
    expect(mockCreateTask).toHaveBeenCalledWith(
      expect.objectContaining({ initialPrompt: 'Do a.', createdByTaskId: CHAT, activate: false }),
    );
    await builds[0].done();
    expect(waiting()).toEqual(['b', 'c']);
    expect(store.tasks[CHAT].taskSuggestions?.[0]).toMatchObject({
      status: 'started',
      startedTaskId: 'a',
    });
    // Full again: the task that started took the place. Project chat knew that it would.
    expect(names()).toEqual([]);
    expect(mockReport).not.toHaveBeenCalled();
    expect(mockNotify).not.toHaveBeenCalled();
    close('open-2');
    await settled();
    expect(names()).toEqual(['b']);
  });

  it('serves a Project chat, and a project, that came after it', async () => {
    setStore('projects', []);
    run();
    chat(CHAT, 'p1');
    setStore('projects', [{ id: 'p1', path: '/one' }] as Project[]);
    await settled();
    setStore('tasks', CHAT, 'taskSuggestions', [queued('a', 1)]);
    await settled();
    expect(names()).toEqual(['a']);
    close(CHAT);
    setStore('projects', 1, { id: 'p2', path: '/two' } as Project);
    await settled();
    chat(OTHER_CHAT, 'p2', 'x');
    await settled();
    expect(names()).toEqual(['a', 'x']);
  });

  it('starts what a raised limit fits, one after another in each project', async () => {
    open('open-1');
    open('open-2');
    chat(CHAT, 'p1', 'a', 'b', 'c');
    open('open-3', OTHER_CHAT);
    open('open-4', OTHER_CHAT);
    chat(OTHER_CHAT, 'p2', 'x');
    run();
    await settled();
    expect(names()).toEqual([]);
    setStore('maxIndependentTasksPerCreator', 4);
    await settled();
    expect(names()).toEqual(['a', 'x']);
    await builds[0].done();
    expect(names()).toEqual(['x', 'b']);
    await builds[1].done();
    expect(names()).toEqual(['x']);
    expect(waiting()).toEqual(['c']);
  });

  it('waits while Project chat may not start tasks, and goes on once it may', async () => {
    chat(CHAT, 'p1', 'a', 'b');
    setStore('tasks', CHAT, 'delegationPaused', true);
    run();
    await settled();
    expect(names()).toEqual([]);
    setStore('tasks', CHAT, 'delegationPaused', false);
    await settled();
    expect(names()).toEqual(['a']);
    // Turned off while the worktree was being built: nothing starts, and nobody loses a turn.
    setStore('mcpOrchestrationEnabled', false);
    await builds[0].done();
    expect('a' in store.tasks).toBe(false);
    expect(waiting()).toEqual(['a', 'b']);
    expect(names()).toEqual([]);
    expect(mockNotify).not.toHaveBeenCalled();
    setStore('mcpOrchestrationEnabled', true);
    await settled();
    expect(names()).toEqual(['a']);
  });

  it('goes on past a task that could not start, says so once, and tries it again when told', async () => {
    chat(CHAT, 'p1', 'a', 'b', 'c');
    run();
    await settled();
    await builds[0].fail('no space left');
    expect(names()).toEqual(['b']);
    await builds[0].fail('no space left');
    expect(mockNotify).toHaveBeenCalledExactlyOnceWith(
      'Could not start “a”, which was next in line: no space left',
      { tone: 'error', action: { opens: 'p1' } },
    );
    await builds[0].done();
    // A place is free, yet neither is tried again by itself.
    expect(waiting()).toEqual(['a', 'b']);
    expect(names()).toEqual([]);
    const failed = queuedTasks(CHAT).map((task) => task.id);
    expect(failed.map(queueFailure)).toEqual(['no space left', 'no space left']);
    clearQueueFailures(failed);
    await settled();
    expect(names()).toEqual(['a']);
  });

  it('passes over a task the user is starting, which takes its own place', async () => {
    chat(CHAT, 'p1', 'a', 'b');
    const release = holdTaskSuggestion(queuedTasks(CHAT)[0].id);
    run();
    await settled();
    expect(names()).toEqual(['b']);
    release();
  });

  it('starts nothing once it is stopped', async () => {
    chat(CHAT, 'p1');
    run();
    stop?.();
    chat(CHAT, 'p1', 'a');
    await settled();
    expect(names()).toEqual([]);
  });
});
