import { beforeEach, expect, it, vi } from 'vitest';

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock('../lib/ipc', () => ({ invoke: mockInvoke }));

import { setStore } from './core';
import type { Project, Task } from './types';
import { projectChatMergeImpact } from './project-chat-merge-impact';

const CHAT = 'kanban-agent-p1';

function task(id: string, extra: Partial<Task> = {}): Task {
  return {
    id,
    name: `Name of ${id}`,
    projectId: 'p1',
    gitIsolation: 'worktree',
    branchName: `task/${id}`,
    worktreePath: `/worktrees/${id}`,
    agentIds: [],
    ...extra,
  } as unknown as Task;
}

beforeEach(() => {
  mockInvoke.mockReset();
  setStore('projects', [{ id: 'p1', path: '/repo' } as Project]);
  setStore('tasks', {
    owned: task('owned', { createdByTaskId: CHAT }),
    handed: task('handed', { handedToTaskId: CHAT }),
    other: task('other'),
    elsewhere: task('elsewhere', { projectId: 'p2' }),
    sub: task('sub', { coordinatedBy: 'owned' }),
  });
});

it('checks a followed task against the project’s other open tasks, as the Finish dialog does', async () => {
  const conflicts = Array.from({ length: 60 }, (_, i) => `src/file-${i}.ts`);
  mockInvoke.mockImplementation(async (channel: string) => {
    if (channel === 'get_main_branch') return 'main';
    return {
      status: 'ok',
      impacts: [
        { taskId: 'handed', newConflicts: conflicts, uncommittedOverlap: [] },
        {
          taskId: 'other',
          newConflicts: [],
          uncommittedOverlap: ['README.md'],
          unknown: 'its branch is gone',
        },
      ],
    };
  });

  await expect(projectChatMergeImpact(CHAT, 'owned')).resolves.toEqual({
    taskId: 'owned',
    name: 'Name of owned',
    base: 'main',
    checked: 2,
    unchecked: 0,
    status: 'ok',
    impacts: [
      {
        taskId: 'handed',
        name: 'Name of handed',
        followed: true,
        newConflictCount: 60,
        newConflicts: conflicts.slice(0, 50),
        uncommittedOverlapCount: 0,
        uncommittedOverlap: [],
      },
      {
        taskId: 'other',
        name: 'Name of other',
        followed: false,
        newConflictCount: 0,
        newConflicts: [],
        uncommittedOverlapCount: 1,
        uncommittedOverlap: ['README.md'],
        unknown: 'its branch is gone',
      },
    ],
  });
  // Other open worktree tasks of the project only: no other project, no sub-task.
  expect(mockInvoke).toHaveBeenCalledWith('get_merge_impact', {
    projectRoot: '/repo',
    branchName: 'task/owned',
    baseBranch: 'main',
    viaPullRequest: false,
    candidates: [
      { taskId: 'handed', branch: 'task/handed', worktreePath: '/worktrees/handed' },
      { taskId: 'other', branch: 'task/other', worktreePath: '/worktrees/other' },
    ],
  });
});

it('refuses a task Project chat does not follow, or one without a branch', async () => {
  await expect(projectChatMergeImpact(CHAT, 'other')).rejects.toThrow(
    'only an open task you follow',
  );
  setStore('tasks', 'owned', 'gitIsolation', 'direct');
  await expect(projectChatMergeImpact(CHAT, 'owned')).rejects.toThrow('no branch of its own');
  expect(mockInvoke).not.toHaveBeenCalled();
});
