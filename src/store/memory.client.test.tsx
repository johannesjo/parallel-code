import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { produce } from 'solid-js/store';
import { IPC } from '../../electron/ipc/channels';
import { setStore } from './core';
import {
  acceptProposals,
  memoryForFirstPrompt,
  setMemoryInPrompts,
  taskMemoryContext,
} from './memory';
import type { Task } from './types';

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock('../lib/ipc', () => ({ invoke: mockInvoke, Channel: vi.fn() }));

const served = [{ kind: 'decision', text: 'Use the v2 API.' }];

beforeEach(() => {
  mockInvoke.mockReset();
  mockInvoke.mockImplementation((channel: string) =>
    Promise.resolve(channel === IPC.MemoryServed ? served : undefined),
  );
  setStore(
    produce((s) => {
      s.projects = [
        { id: 'proj', name: 'Acme', path: '/repo', color: '#fff' },
        { id: 'docs', name: 'Docs', path: '/docs', color: '#fff', kind: 'document' },
      ];
      s.tasks = {
        'task-1': { id: 'task-1', name: 'Fix auth', projectId: 'proj', baseBranch: 'dev' } as Task,
        'task-2': { id: 'task-2', name: 'Write', projectId: 'docs' } as Task,
        'kanban-agent-proj': { id: 'kanban-agent-proj', name: 'Plan', projectId: 'proj' } as Task,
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

it('gives the main process the task’s project, never one an agent names', () => {
  expect(taskMemoryContext('task-1')).toEqual({
    projectId: 'proj',
    projectPath: '/repo',
    taskName: 'Fix auth',
    baseBranch: 'dev',
  });
  expect(() => taskMemoryContext('task-2')).toThrow('no project memory');
  expect(() => taskMemoryContext('gone')).toThrow('not open');
});

it('builds the first-prompt block from the served entries, against the task’s base', async () => {
  const block = await memoryForFirstPrompt('task-1');
  expect(block).toContain('- (decision) Use the v2 API.');
  expect(mockInvoke).toHaveBeenCalledWith(IPC.MemoryServed, {
    projectId: 'proj',
    projectPath: '/repo',
    baseBranch: 'dev',
  });
});

it('adds nothing when the project turned it off, for hidden agents, or when reading fails', async () => {
  expect(await memoryForFirstPrompt('kanban-agent-proj')).toBe('');
  setMemoryInPrompts('proj', false);
  expect(await memoryForFirstPrompt('task-1')).toBe('');
  // Sub-tasks start in the main process, which needs the setting too.
  expect(mockInvoke).toHaveBeenCalledWith(
    IPC.SetProjectWorktreeSettings,
    expect.objectContaining({ projectId: 'proj', memoryInPrompts: false }),
  );
  setMemoryInPrompts('proj', true);
  expect(mockInvoke).toHaveBeenLastCalledWith(
    IPC.SetProjectWorktreeSettings,
    expect.not.objectContaining({ memoryInPrompts: false }),
  );
  mockInvoke.mockRejectedValueOnce(new Error('disk gone'));
  expect(await memoryForFirstPrompt('task-1')).toBe('');
  expect(mockInvoke.mock.calls.filter(([channel]) => channel === IPC.MemoryServed)).toHaveLength(1);
});

it('sends the first prompt without memory when the read does not answer in time', async () => {
  mockInvoke.mockImplementation(() => new Promise(() => {}));
  expect(await memoryForFirstPrompt('task-1', 20)).toBe('');
});

it('skips ticked proposals the user already decided on elsewhere, instead of failing after the merge', async () => {
  const entry = (id: string, status: string) => ({
    id,
    status,
    text: id,
    summary: id,
    kind: 'fact',
    source: { kind: 'user' },
    createdAt: '2026-12-07T00:00:00.000Z',
  });
  mockInvoke.mockImplementation((channel: string) =>
    Promise.resolve(
      channel === IPC.MemoryRead
        ? // mem_b was dismissed on the Memory page, mem_c accepted there.
          { entries: [entry('mem_a', 'proposed'), entry('mem_c', 'active')], staleness: {} }
        : null,
    ),
  );
  await expect(acceptProposals('proj', ['mem_a', 'mem_b', 'mem_c'])).resolves.toBeUndefined();
  const accepted = mockInvoke.mock.calls
    .filter(([channel]) => channel === IPC.MemoryChange)
    .map(([, args]) => (args as { change: { id: string } }).change.id);
  expect(accepted).toEqual(['mem_a']);
});
