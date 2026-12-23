import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { produce } from 'solid-js/store';
import { setStore } from './core';
import { createdTaskDetails } from './created-tasks';
import type { Task } from './types';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(), Channel: vi.fn() }));

const coordinator = 'kanban-agent-proj';
function task(id: string, fields: Partial<Task> = {}): Task {
  return {
    id,
    name: `Task ${id}`,
    projectId: 'proj',
    branchName: `task/${id}`,
    worktreePath: `/repo/.worktrees/${id}`,
    agentIds: [],
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
    gitIsolation: 'worktree',
    ...fields,
  } as Task;
}

beforeEach(() => {
  setStore(
    produce((s) => {
      s.projects = [{ id: 'proj', name: 'Acme', path: '/repo', color: '#fff' }];
      s.tasks = {
        [coordinator]: task(coordinator, { gitIsolation: 'none' }),
        owned: task('owned', {
          createdByTaskId: coordinator,
          prUrl: 'https://github.com/acme/app/pull/7',
          finishRequest: {
            headSha: 'abc1234',
            requestedAt: 1,
            closes: [],
            followUps: [],
            userApproved: false,
          },
        }),
        other: task('other'),
        elsewhere: task('elsewhere', { projectId: 'other', createdByTaskId: coordinator }),
      };
    }),
  );
});

afterEach(() => {
  setStore(
    produce((s) => {
      s.tasks = {};
      s.projects = [];
    }),
  );
});

it('answers only for tasks the coordinator created in its own project', () => {
  const details = createdTaskDetails(coordinator, ['owned', 'other', 'elsewhere', 'gone']);
  expect(details).toEqual([
    {
      taskId: 'owned',
      name: 'Task owned',
      lane: expect.any(String),
      state: 'idle',
      prUrl: 'https://github.com/acme/app/pull/7',
      finishRequestPending: true,
    },
  ]);
  expect(() => createdTaskDetails('kanban-agent-gone', ['owned'])).toThrow('not open');
});

it('answers for the other tasks of the project too while it allows peer access', () => {
  setStore('projects', 0, 'allowPeerAccess', true);
  const details = createdTaskDetails(coordinator, ['owned', 'other', 'elsewhere']);
  expect(details.map((detail) => detail.taskId)).toEqual(['owned', 'other']);
  expect(details[1]).toMatchObject({ name: 'Task other', state: 'idle' });
});
