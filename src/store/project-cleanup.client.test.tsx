import { beforeEach, expect, it, vi } from 'vitest';
import { produce } from 'solid-js/store';
import { IPC } from '../../electron/ipc/channels';
import { store, setStore } from './core';
import { armSpCompletion, fireSpCompletion } from './superProductivity';
import { fireLibrarySnapshot } from './library';
import { removeProjectWithTasks } from './project-cleanup';
import { closeTask } from './tasks';
import { removeProject } from './projects';
import { nextQueuedTask } from './task-queue';
import type { Task } from './types';

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock('../lib/ipc', () => ({ invoke: mockInvoke, Channel: vi.fn() }));
vi.mock('./tasks', () => ({ closeTask: vi.fn() }));
vi.mock('./projects', () => ({ removeProject: vi.fn() }));

beforeEach(() => {
  vi.mocked(removeProject).mockClear();
  mockInvoke.mockReset();
  mockInvoke.mockResolvedValue({ ok: true, value: null });
  setStore(
    produce((s) => {
      s.tasks = {
        a: {
          id: 'a',
          name: 'Task a',
          projectId: 'proj',
          branchName: 'task/a',
          worktreePath: '/tmp/a',
          agentIds: [],
          shellAgentIds: [],
          notes: '',
          lastPrompt: '',
          gitIsolation: 'worktree',
          superProductivity: { taskId: 'sp-a', syncedTitle: 'Task a' },
        } satisfies Task,
      };
      s.taskOrder = ['a'];
      s.collapsedTaskOrder = [];
    }),
  );
  // Stands in for a successful close of the only task: removeTaskFromStore
  // fires any armed completion.
  vi.mocked(closeTask).mockImplementation(async (taskId) => {
    fireSpCompletion(taskId);
    setStore(
      produce((s) => {
        delete s.tasks.a;
      }),
    );
  });
});

it('does not complete a linked task armed by an earlier failed close', async () => {
  armSpCompletion('a', { kind: 'closed' });
  await removeProjectWithTasks('proj');
  await Promise.resolve();

  expect(closeTask).toHaveBeenCalledWith('a');
  expect(store.tasks.a).toBeUndefined();
  expect(removeProject).toHaveBeenCalledWith('proj');
  expect(mockInvoke).not.toHaveBeenCalledWith(IPC.SuperProductivityCompleteTask, expect.anything());
});

it('records no Library snapshot for the tasks a project removal closes', async () => {
  setStore('projects', [{ id: 'proj', name: 'Proj', path: '/repo', color: '#fff' }]);
  vi.mocked(closeTask).mockImplementation(async (taskId) => {
    fireLibrarySnapshot(taskId);
    setStore(
      produce((s) => {
        delete s.tasks.a;
      }),
    );
  });
  setStore('tasks', 'a', 'promptHistory', [{ text: 'Fix it' }]);

  await removeProjectWithTasks('proj');

  expect(mockInvoke).not.toHaveBeenCalledWith(IPC.LibraryRecordSnapshot, expect.anything());
});

it('records a later close of a task a failed project removal kept', async () => {
  setStore('projects', [{ id: 'proj', name: 'Proj', path: '/repo', color: '#fff' }]);
  setStore('tasks', 'a', 'promptHistory', [{ text: 'Fix it' }]);
  // The close fails: the task stays and so does the project.
  vi.mocked(closeTask).mockResolvedValue(undefined);

  await removeProjectWithTasks('proj');
  fireLibrarySnapshot('a');

  expect(mockInvoke).toHaveBeenCalledWith(
    IPC.LibraryRecordSnapshot,
    expect.objectContaining({ projectId: 'proj', projectPath: '/repo' }),
  );
});

it('removes the project while closed tasks still play their exit animation', async () => {
  // As removeTaskFromStore leaves it: marked removing, deleted after the animation.
  vi.mocked(closeTask).mockImplementation(async (taskId) => {
    setStore('tasks', taskId, 'closingStatus', 'removing');
  });

  await removeProjectWithTasks('proj');

  expect(removeProject).toHaveBeenCalledWith('proj');
});

it('starts nothing from Project chat’s line meanwhile, which goes on if the project stays', async () => {
  const chat = 'kanban-agent-proj';
  setStore('projects', [{ id: 'proj', name: 'Proj', path: '/repo', color: '#fff' }]);
  setStore('tasks', chat, {
    id: chat,
    projectId: 'proj',
    agentIds: [],
    taskSuggestions: [
      {
        id: 'suggestion_nextnext',
        title: 'Next',
        tldr: 'Next',
        prompt: 'Next',
        createdAt: 1,
        status: 'pending',
        requestId: 'r1',
        queuedAt: 1,
      },
    ],
  } as unknown as Task);
  const next = () => nextQueuedTask(chat)?.title;
  expect(next()).toBe('Next');

  const whileClosing: (string | undefined)[] = [];
  vi.mocked(closeTask).mockImplementation(async () => {
    whileClosing.push(next());
  });
  await removeProjectWithTasks('proj');
  expect(whileClosing).toEqual([undefined]);
  // The task would not close, so the project stays, and its line with it.
  expect(removeProject).not.toHaveBeenCalled();
  expect(next()).toBe('Next');
});

it('starts no suggestion that waits for a task the project removal closes', async () => {
  setStore('tasks', 'a', 'taskSuggestions', [
    {
      id: 'suggestion_waiting0',
      title: 'Next',
      tldr: 'Next',
      prompt: 'Next',
      createdAt: 1,
      status: 'pending',
      startWhenDone: true,
    },
  ]);
  const armed = () => store.tasks.a.taskSuggestions?.[0].startWhenDone === true;
  let armedAtClose: boolean | undefined;
  // The close fails, so the task stays, and so does what the user set.
  vi.mocked(closeTask).mockImplementation(async () => {
    armedAtClose = armed();
  });
  await removeProjectWithTasks('proj');
  expect(armedAtClose).toBe(false);
  expect(armed()).toBe(true);

  vi.mocked(closeTask).mockImplementation(async (taskId) => {
    setStore('tasks', taskId, 'closingStatus', 'removing');
  });
  await removeProjectWithTasks('proj');
  expect(armed()).toBe(false);
});
