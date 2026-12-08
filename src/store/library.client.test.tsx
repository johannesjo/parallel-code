import { beforeEach, expect, it, vi } from 'vitest';
import { produce } from 'solid-js/store';
import { IPC } from '../../electron/ipc/channels';
import { setStore } from './core';
import {
  allowLibrarySnapshot,
  armLibraryOutcome,
  buildLibrarySnapshot,
  disarmLibraryOutcome,
  fireLibrarySnapshot,
  suppressLibrarySnapshot,
} from './library';
import type { Task } from './types';

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock('../lib/ipc', () => ({ invoke: mockInvoke, Channel: vi.fn() }));

function task(fields: Partial<Task> = {}): Task {
  return {
    id: 'a',
    name: 'Fix sync',
    projectId: 'proj',
    branchName: 'task/fix-sync',
    worktreePath: '/repo/.worktrees/fix-sync',
    agentIds: [],
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
    gitIsolation: 'worktree',
    ...fields,
  };
}

beforeEach(() => {
  mockInvoke.mockReset();
  mockInvoke.mockResolvedValue(undefined);
  setStore(
    produce((s) => {
      s.projects = [{ id: 'proj', name: 'Proj', path: '/repo', color: '#fff' }];
      s.tasks = {};
    }),
  );
});

function recorded(): Record<string, unknown> | undefined {
  const call = mockInvoke.mock.calls.find(([channel]) => channel === IPC.LibraryRecordSnapshot);
  return call?.[1] as Record<string, unknown> | undefined;
}

it('keeps the prompts, plan, tour, report and loose ends', () => {
  const snapshot = buildLibrarySnapshot(
    task({
      baseBranch: 'main',
      prUrl: 'https://github.com/o/r/pull/7',
      promptHistory: [
        { text: 'Fix the retry loop', sentAt: 100 },
        { text: 'Also add a test', sentAt: 200 },
      ],
      planContent: '# Plan\n- back off',
      planFileName: 'plan.md',
      agentTour: { revision: 1, payload: { subject: 'Retries', gist: {}, cards: [] } },
      completion: {
        id: 'c1',
        completedAt: 'now',
        reviewRevision: 1,
        snapshotState: 'clean',
        result: { summary: 'Retries back off.', unresolvedIssues: ['Flaky on CI'] },
      },
      finishItems: { items: ['Add a metric'], publishedAt: 1 },
    }),
    'merged',
    500,
  );

  expect(snapshot).toEqual({
    taskId: 'a',
    name: 'Fix sync',
    outcome: 'merged',
    closedAt: 500,
    startedAt: 100,
    prompts: ['Fix the retry loop', 'Also add a test'],
    branch: 'task/fix-sync',
    baseBranch: 'main',
    prUrl: 'https://github.com/o/r/pull/7',
    plan: { content: '# Plan\n- back off', fileName: 'plan.md' },
    tour: { subject: 'Retries', gist: {}, cards: [] },
    report: { summary: 'Retries back off.', unresolvedIssues: ['Flaky on CI'] },
    looseEnds: ['Add a metric'],
  });
});

it('records a closed task as closed unless something armed it as merged', () => {
  setStore('tasks', 'a', task({ promptHistory: [{ text: 'Fix it' }] }));
  fireLibrarySnapshot('a');
  expect(recorded()).toMatchObject({
    projectId: 'proj',
    projectPath: '/repo',
    snapshot: expect.objectContaining({ outcome: 'closed' }),
  });

  mockInvoke.mockClear();
  armLibraryOutcome('a', 'merged');
  fireLibrarySnapshot('a');
  expect(recorded()).toMatchObject({ snapshot: expect.objectContaining({ outcome: 'merged' }) });

  // Arming is consumed by the snapshot it applied to.
  mockInvoke.mockClear();
  fireLibrarySnapshot('a');
  expect(recorded()).toMatchObject({ snapshot: expect.objectContaining({ outcome: 'closed' }) });
});

it('reads a task that landed earlier as merged', () => {
  setStore(
    'tasks',
    'a',
    task({ promptHistory: [{ text: 'Fix it' }], landingState: 'landed_cleanup_failed' }),
  );
  fireLibrarySnapshot('a');
  expect(recorded()).toMatchObject({ snapshot: expect.objectContaining({ outcome: 'merged' }) });
});

it('records nothing for a task with no prompt and no artifact', () => {
  setStore('tasks', 'a', task());
  fireLibrarySnapshot('a');
  expect(recorded()).toBeUndefined();
});

it('records nothing for a suppressed task, once', () => {
  setStore('tasks', 'a', task({ promptHistory: [{ text: 'Fix it' }] }));
  suppressLibrarySnapshot('a');
  fireLibrarySnapshot('a');
  expect(recorded()).toBeUndefined();

  fireLibrarySnapshot('a');
  expect(recorded()).toBeDefined();
});

it('records a task once, not again while it animates out', () => {
  setStore('tasks', 'a', task({ promptHistory: [{ text: 'Fix it' }] }));
  fireLibrarySnapshot('a');
  // The coordinator's close event arrives during the removal animation.
  setStore('tasks', 'a', 'closingStatus', 'removing');
  fireLibrarySnapshot('a');
  const calls = mockInvoke.mock.calls.filter(([channel]) => channel === IPC.LibraryRecordSnapshot);
  expect(calls).toHaveLength(1);
});

it('keeps a merge outcome through a project removal that kept the task', () => {
  setStore('tasks', 'a', task({ promptHistory: [{ text: 'Fix it' }] }));
  armLibraryOutcome('a', 'merged');
  suppressLibrarySnapshot('a');
  allowLibrarySnapshot('a');
  fireLibrarySnapshot('a');
  expect(recorded()).toMatchObject({ snapshot: expect.objectContaining({ outcome: 'merged' }) });
});

it('forgets an outcome armed for a close that did not happen', () => {
  setStore('tasks', 'a', task({ promptHistory: [{ text: 'Fix it' }] }));
  armLibraryOutcome('a', 'nothing', { lastOutput: ['nothing new'] });
  disarmLibraryOutcome('a');
  fireLibrarySnapshot('a');
  expect(recorded()).toMatchObject({ snapshot: expect.objectContaining({ outcome: 'closed' }) });
  expect(JSON.stringify(recorded())).not.toContain('nothing new');
});
