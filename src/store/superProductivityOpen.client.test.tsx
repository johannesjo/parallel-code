// The "Start in Parallel Code" flow: a link parked in the main process opens a
// pre-filled New task form, and the task created from it is linked back.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { produce } from 'solid-js/store';
import { IPC } from '../../electron/ipc/channels';
import { store, setStore } from './core';
import type { Task } from './types';
import type { SpTaskDetail } from '../../electron/shared/super-productivity';
import { linkNewTaskToSp, startSpOpenListener } from './superProductivityOpen';
import { dismissSpBanner, refreshSpConnection, spBanner } from './superProductivity';

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock('../lib/ipc', () => ({ invoke: mockInvoke, Channel: vi.fn() }));

const SP_TASK = {
  id: 'sp-1',
  title: 'Fix login',
  notes: 'Steps to reproduce',
  isDone: false,
  projectId: 'sp-proj',
  parentId: null,
  issueUrl: 'https://github.com/o/r/issues/7',
};
/** Replaces SP_TASK's fields for one test. */
let spTaskExtra: Partial<SpTaskDetail> = {};

describe('open a Super Productivity task in Parallel Code', () => {
  let pending: string | null;
  let stop: (() => void) | undefined;
  const listeners = new Map<string, () => void>();

  beforeEach(() => {
    pending = 'sp-1';
    spTaskExtra = {};
    setStore('superProductivityGrouping', 'off');
    listeners.clear();
    mockInvoke.mockReset();
    mockInvoke.mockImplementation(async (channel: string, args?: Record<string, unknown>) => {
      if (channel === IPC.SuperProductivityConsumePendingOpen) {
        const id = pending;
        pending = null;
        return id;
      }
      if (channel === IPC.SuperProductivityGetTask) {
        return args?.taskId === 'sp-1'
          ? { ok: true, value: { ...SP_TASK, ...spTaskExtra } }
          : { ok: false, reason: 'not_found' };
      }
      if (channel === IPC.SuperProductivityRenameTask) return { ok: true, value: null };
      if (channel === IPC.SuperProductivityGetTracking) {
        return { ok: true, value: { current: null, isBreak: false, otherDevice: null } };
      }
      if (channel === IPC.SuperProductivityStartTracking) return { ok: true, value: null };
      if (channel === IPC.SuperProductivityGetState) return 'connected';
      throw new Error(`unexpected channel ${channel}`);
    });
    window.electron = {
      ipcRenderer: {
        invoke: vi.fn(),
        on: (channel: string, listener: () => void) => {
          listeners.set(channel, listener);
          return () => listeners.delete(channel);
        },
        removeAllListeners: vi.fn(),
      },
      setZoomFactor: vi.fn(),
      getPathForFile: () => '',
    };
    setStore(
      produce((s) => {
        s.tasks = {};
      }),
    );
    setStore('showNewTaskPanel', false);
    setStore('newTaskPrefillPrompt', null);
    setStore('projects', [
      {
        id: 'proj',
        name: 'Proj',
        path: '/repo',
        color: 'red',
        superProductivityProjectId: 'sp-proj',
      },
      { id: 'other', name: 'Other', path: '/other', color: 'blue' },
    ]);
  });

  afterEach(() => {
    stop?.();
    dismissSpBanner();
  });

  it('opens an empty form with the block chosen for a block', async () => {
    setStore('superProductivityGrouping', 'block');
    spTaskExtra = { hasSubTasks: true };
    stop = startSpOpenListener();
    await vi.waitFor(() => expect(store.showNewTaskPanel).toBe(true));
    // No link to the block itself: merging the work must not finish the block.
    expect(store.newTaskPrefillPrompt).toEqual({
      prompt: '',
      projectId: 'proj',
      superProductivityBlock: 'sp-1',
    });
  });

  it('still opens an imported issue as the task itself while grouping by block', async () => {
    setStore('superProductivityGrouping', 'block');
    spTaskExtra = { hasSubTasks: true, hasIssue: true };
    stop = startSpOpenListener();
    await vi.waitFor(() => expect(store.showNewTaskPanel).toBe(true));
    expect(store.newTaskPrefillPrompt?.superProductivity?.taskId).toBe('sp-1');
  });

  it('pre-fills the New task form with title, notes, issue link and matched project', async () => {
    stop = startSpOpenListener();
    await vi.waitFor(() => expect(store.showNewTaskPanel).toBe(true));
    expect(store.newTaskPrefillPrompt).toEqual({
      prompt: 'Fix login\n\nSteps to reproduce\n\nhttps://github.com/o/r/issues/7',
      name: 'Fix login',
      projectId: 'proj',
      superProductivity: { taskId: 'sp-1', title: 'Fix login', projectId: 'sp-proj' },
    });
    expect(mockInvoke).toHaveBeenCalledWith(IPC.SuperProductivityGetTask, {
      taskId: 'sp-1',
      includeIssueUrl: true,
    });
  });

  it('opens a link that arrives while running', async () => {
    pending = null;
    stop = startSpOpenListener();
    await vi.waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith(IPC.SuperProductivityConsumePendingOpen),
    );
    expect(store.showNewTaskPanel).toBe(false);
    pending = 'sp-1';
    listeners.get(IPC.SuperProductivityOpenTaskRequested)?.();
    await vi.waitFor(() => expect(store.showNewTaskPanel).toBe(true));
  });

  it('goes to the existing task instead of creating a second one', async () => {
    setStore('tasks', 'a', {
      id: 'a',
      name: 'Fix login',
      agentIds: [],
      superProductivity: { taskId: 'sp-1', syncedTitle: 'Fix login' },
    } as unknown as Task);
    setStore('taskOrder', ['a']);
    stop = startSpOpenListener();
    await vi.waitFor(() => expect(store.activeTaskId).toBe('a'));
    expect(store.showNewTaskPanel).toBe(false);
  });

  it('does not expand a collapsed task (that would restart its agents)', async () => {
    setStore('tasks', 'a', {
      id: 'a',
      name: 'Fix login',
      agentIds: [],
      collapsed: true,
      superProductivity: { taskId: 'sp-1', syncedTitle: 'Fix login' },
    } as unknown as Task);
    stop = startSpOpenListener();
    await vi.waitFor(() =>
      expect(store.notification).toBe('“Fix login” is collapsed in Parallel Code'),
    );
    expect(store.tasks.a.collapsed).toBe(true);
    expect(store.showNewTaskPanel).toBe(false);
  });

  it('links the created task, learns the project pairing and tracks it', async () => {
    setStore('tasks', 'b', { id: 'b', name: 'Fix login' } as Task);
    linkNewTaskToSp('b', { taskId: 'sp-9', title: 'Fix login', projectId: 'sp-other' }, 'other');
    expect(store.tasks.b.superProductivity).toEqual({ taskId: 'sp-9', syncedTitle: 'Fix login' });
    expect(store.projects.find((p) => p.id === 'other')?.superProductivityProjectId).toBe(
      'sp-other',
    );
    await vi.waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith(IPC.SuperProductivityStartTracking, {
        taskId: 'sp-9',
      }),
    );
  });

  it('asks instead of taking over tracking that runs on another device', async () => {
    const base = mockInvoke.getMockImplementation();
    mockInvoke.mockImplementation(async (channel: string, args?: Record<string, unknown>) =>
      channel === IPC.SuperProductivityGetTracking
        ? { ok: true, value: { current: null, isBreak: false, otherDevice: 'Android' } }
        : base?.(channel, args),
    );
    setStore('tasks', 'b', { id: 'b', name: 'Fix login' } as Task);
    linkNewTaskToSp('b', { taskId: 'sp-9', title: 'Fix login', projectId: 'sp-other' }, 'other');
    await vi.waitFor(() =>
      expect(spBanner()).toEqual({ taskId: 'b', reason: 'other_device', trackingTitle: 'Android' }),
    );
    expect(mockInvoke).not.toHaveBeenCalledWith(IPC.SuperProductivityStartTracking, {
      taskId: 'sp-9',
    });
  });

  it("keeps the focused task's banner when a task in the background meets another device", async () => {
    const base = mockInvoke.getMockImplementation();
    mockInvoke.mockImplementation(async (channel: string, args?: Record<string, unknown>) =>
      channel === IPC.SuperProductivityGetTracking
        ? { ok: true, value: { current: null, isBreak: false, otherDevice: 'Android' } }
        : base?.(channel, args),
    );
    setStore('tasks', 'a', { id: 'a', name: 'Focused' } as Task);
    setStore('activeTaskId', 'a');
    setStore('tasks', 'b', { id: 'b', name: 'Fix login' } as Task);
    linkNewTaskToSp('a', { taskId: 'sp-8', title: 'Focused', projectId: 'sp-other' }, 'other');
    await vi.waitFor(() => expect(spBanner()?.taskId).toBe('a'));
    linkNewTaskToSp('b', { taskId: 'sp-9', title: 'Fix login', projectId: 'sp-other' }, 'other');
    await vi.waitFor(() =>
      expect(
        mockInvoke.mock.calls.filter(([c]) => c === IPC.SuperProductivityGetTracking),
      ).toHaveLength(2),
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(spBanner()?.taskId).toBe('a');
    expect(mockInvoke).not.toHaveBeenCalledWith(
      IPC.SuperProductivityStartTracking,
      expect.anything(),
    );
  });

  it('opens nothing without a project, so no pre-fill is left behind', async () => {
    setStore('projects', []);
    stop = startSpOpenListener();
    await vi.waitFor(() => expect(store.notification).toBe('Add a project to Parallel Code first'));
    expect(store.newTaskPrefillPrompt).toBeNull();
    expect(mockInvoke).not.toHaveBeenCalledWith(IPC.SuperProductivityGetTask, expect.anything());
  });

  it('goes to an already-linked task without asking Super Productivity', async () => {
    setStore('tasks', 'a', {
      id: 'a',
      name: 'Fix login',
      agentIds: [],
      closingStatus: 'error',
      superProductivity: { taskId: 'sp-1', syncedTitle: 'Fix login' },
    } as unknown as Task);
    setStore('taskOrder', ['a']);
    stop = startSpOpenListener();
    await vi.waitFor(() => expect(store.activeTaskId).toBe('a'));
    expect(mockInvoke).not.toHaveBeenCalledWith(IPC.SuperProductivityGetTask, expect.anything());
  });

  it('sends a name typed in the form as a rename', async () => {
    await refreshSpConnection();
    setStore('tasks', 'b', { id: 'b', name: 'Fix the login bug' } as Task);
    linkNewTaskToSp('b', { taskId: 'sp-9', title: 'Fix login', projectId: 'sp-proj' }, 'proj');
    await vi.waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith(IPC.SuperProductivityRenameTask, {
        taskId: 'sp-9',
        title: 'Fix the login bug',
      }),
    );
  });

  it('never sends a made-up name; the task takes the title from Super Productivity', async () => {
    await refreshSpConnection();
    setStore('tasks', 'b', { id: 'b', name: 'Task 3', nameIsAutoGenerated: true } as Task);
    linkNewTaskToSp('b', { taskId: 'sp-9', title: 'Fix login', projectId: 'sp-proj' }, 'proj');
    await Promise.resolve();
    expect(mockInvoke).not.toHaveBeenCalledWith(IPC.SuperProductivityRenameTask, expect.anything());
    // Base = the made-up name, so the next sync pulls "Fix login" here.
    expect(store.tasks.b.superProductivity).toEqual({ taskId: 'sp-9', syncedTitle: 'Task 3' });
  });

  it('does not learn a pairing with the Inbox', () => {
    setStore('tasks', 'b', { id: 'b', name: 'Fix login' } as Task);
    linkNewTaskToSp(
      'b',
      { taskId: 'sp-9', title: 'Fix login', projectId: 'INBOX_PROJECT' },
      'other',
    );
    expect(
      store.projects.find((p) => p.id === 'other')?.superProductivityProjectId,
    ).toBeUndefined();
  });

  it('does not overwrite an existing project pairing', () => {
    setStore('tasks', 'b', { id: 'b', name: 'Fix login' } as Task);
    linkNewTaskToSp('b', { taskId: 'sp-9', title: 'Fix login', projectId: 'sp-else' }, 'proj');
    expect(store.projects.find((p) => p.id === 'proj')?.superProductivityProjectId).toBe('sp-proj');
  });
});
