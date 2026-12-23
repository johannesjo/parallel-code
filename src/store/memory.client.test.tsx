import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { produce } from 'solid-js/store';
import { IPC } from '../../electron/ipc/channels';
import { setStore, store } from './core';
import {
  acceptProposals,
  memoryForFirstPrompt,
  rememberFromPrompt,
  setMemoryInPrompts,
  taskMemoryContext,
} from './memory';
import { clearNotification, notificationAction } from './notification';
import type { Task } from './types';

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock('../lib/ipc', () => ({ invoke: mockInvoke, Channel: vi.fn() }));

const served = [
  {
    id: 'mem_0000000000000001',
    kind: 'decision',
    text: 'Use the v2 API.',
    summary: 'Use the v2 API.',
    createdAt: '2026-12-07T00:00:00.000Z',
  },
];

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
        'gh-agent-proj': { id: 'gh-agent-proj', name: 'GitHub', projectId: 'proj' } as Task,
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
  const block = await memoryForFirstPrompt('task-1', { tools: false });
  expect(block).toContain('- (decision) Use the v2 API.');
  expect(mockInvoke).toHaveBeenCalledWith(IPC.MemoryServed, {
    projectId: 'proj',
    projectPath: '/repo',
    baseBranch: 'dev',
  });
});

it('gives Project chat the memory too, a fresh session’s brief included', async () => {
  expect(await memoryForFirstPrompt('kanban-agent-proj', { tools: false })).toContain(
    '- (decision) Use the v2 API.',
  );
});

it('adds nothing when the project turned it off, for page agents, or when reading fails', async () => {
  expect(await memoryForFirstPrompt('gh-agent-proj', { tools: true })).toBe('');
  setMemoryInPrompts('proj', false);
  expect(await memoryForFirstPrompt('task-1', { tools: true })).toBe('');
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
  expect(await memoryForFirstPrompt('task-1', { tools: true })).toBe('');
  expect(mockInvoke.mock.calls.filter(([channel]) => channel === IPC.MemoryServed)).toHaveLength(1);
});

it('sends the first prompt without memory when the read does not answer in time', async () => {
  mockInvoke.mockImplementation(() => new Promise(() => {}));
  expect(await memoryForFirstPrompt('task-1', { tools: true, timeoutMs: 20 })).toBe('');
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
  await expect(acceptProposals('proj', ['mem_a', 'mem_b', 'mem_c'])).resolves.toEqual(['mem_a']);
  const accepted = mockInvoke.mock.calls
    .filter(([channel]) => channel === IPC.MemoryChange)
    .map(([, args]) => (args as { change: { id: string } }).change.id);
  expect(accepted).toEqual(['mem_a']);
});

describe('remember that…', () => {
  const changes = () =>
    mockInvoke.mock.calls
      .filter(([channel]) => channel === IPC.MemoryChange)
      .map(([, args]) => (args as { change: unknown }).change);

  afterEach(() => clearNotification());

  it('saves the note to the task’s project and offers Undo', async () => {
    mockInvoke.mockImplementation((channel: string, args: { change?: { action: string } }) =>
      Promise.resolve(
        channel === IPC.MemoryChange && args.change?.action === 'add'
          ? { id: 'mem_00000000000000aa', summary: 'Never log tokens.' }
          : null,
      ),
    );
    await rememberFromPrompt('task-1', 'remember that never log tokens.\nAnd fix the bug');
    expect(changes()).toEqual([
      { action: 'add', entry: { text: 'never log tokens.', kind: 'constraint' }, ifNew: true },
    ]);
    expect(store.notification).toBe('Remembered as a constraint: Never log tokens.');
    const undo = notificationAction();
    expect(undo?.label).toBe('Undo');
    undo?.run();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(changes()[1]).toEqual({ action: 'remove', id: 'mem_00000000000000aa' });
    expect(store.notification).toBe('Removed from project memory');
    // The list of recent messages must not offer it a second time.
    expect(undo?.available?.()).toBe(false);
  });

  it('keeps offering Undo when removing the note failed', async () => {
    mockInvoke.mockImplementation((channel: string, args: { change?: { action: string } }) => {
      if (channel !== IPC.MemoryChange) return Promise.resolve(null);
      return args.change?.action === 'add'
        ? Promise.resolve({ id: 'mem_00000000000000aa', summary: 'Never log tokens.' })
        : Promise.reject(new Error('The memory file is locked.'));
    });
    await rememberFromPrompt('task-1', 'remember that never log tokens.');
    const undo = notificationAction();
    undo?.run();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(store.notification).toBe('Could not undo: The memory file is locked.');
    expect(undo?.available?.()).toBe(true);
  });

  it('says so when the note is already in memory, and reports a refused one', async () => {
    mockInvoke.mockResolvedValue(null);
    await rememberFromPrompt('task-1', 'Remember: we deploy on Fridays');
    expect(store.notification).toBe('Already in project memory');
    mockInvoke.mockRejectedValue(new Error('Active memory would exceed 64 KB.'));
    await rememberFromPrompt('kanban-agent-proj', 'Remember: we deploy on Fridays');
    expect(store.notification).toBe('Not remembered: Active memory would exceed 64 KB.');
  });

  it('ignores other messages and projects without memory', async () => {
    await rememberFromPrompt('task-1', 'Remember to run the tests');
    await rememberFromPrompt('task-2', 'Remember that the intro is short');
    await rememberFromPrompt('gone', 'Remember that x');
    expect(changes()).toEqual([]);
  });
});
