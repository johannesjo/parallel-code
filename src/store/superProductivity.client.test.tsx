// Behaviour of the Super Productivity sync over the real store and real
// solid-js reactivity (the node config compiles solid for SSR, where effects
// never run). Only the IPC layer is replaced, by a small in-memory fake of
// Super Productivity's REST API.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createSignal } from 'solid-js';
import { produce } from 'solid-js/store';
import { IPC } from '../../electron/ipc/channels';
import { store, setStore } from './core';
import type { Task } from './types';
import {
  appendSpNote,
  SP_MAX_TITLE_LENGTH,
  toSpTitle,
} from '../../electron/shared/super-productivity';
import {
  armSpCompletion,
  disarmSpCompletion,
  fireSpCompletion,
  onTaskRenamed,
  onTaskNotesChanged,
  NOTES_SYNC_DEBOUNCE_MS,
  TITLE_REFRESH_MIN_MS,
  refreshSpConnection,
  spBanner,
  spConnection,
  startSuperProductivitySync,
  trackTaskInSp,
  disconnectSuperProductivity,
} from './superProductivity';
import { linkNewTaskToSp } from './superProductivityOpen';

interface FakeSpTask {
  id: string;
  title: string;
  isDone: boolean;
  projectId: string | null;
  parentId: string | null;
  notes: string;
  dueDay?: string | null;
}

const sp = vi.hoisted(() => ({
  tasks: new Map<string, FakeSpTask>(),
  current: null as string | null,
  isBreak: false,
  otherDevice: null as string | null,
  nextId: 1,
  creates: [] as Record<string, unknown>[],
  projects: [{ id: 'sp-proj', title: 'Proj' }] as { id: string; title: string }[],
}));

const { mockShowNotification } = vi.hoisted(() => ({ mockShowNotification: vi.fn() }));
vi.mock('./notification', () => ({ showNotification: mockShowNotification }));

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock('../lib/ipc', () => ({ invoke: mockInvoke, Channel: vi.fn() }));

const ok = (value: unknown) => ({ ok: true, value });
const TODAY = '2026-11-11';
const missing = { ok: false, reason: 'not_found' };

function fakeSp(channel: string, args: Record<string, unknown> = {}): unknown {
  const id = args.taskId as string;
  switch (channel) {
    case IPC.SuperProductivityGetState:
      return 'connected';
    case IPC.SuperProductivityListProjects:
      return ok(sp.projects);
    case IPC.SuperProductivityGetTracking:
      return ok({
        current: sp.current ? sp.tasks.get(sp.current) : null,
        isBreak: sp.isBreak,
        otherDevice: sp.otherDevice,
      });
    case IPC.SuperProductivityGetTask:
      return sp.tasks.has(id) ? ok(sp.tasks.get(id)) : missing;
    case IPC.SuperProductivityGetTasks:
      return ok((args.taskIds as string[]).flatMap((t) => sp.tasks.get(t) ?? []));
    case IPC.SuperProductivityCreateTask: {
      sp.creates.push(args);
      if (args.parentId && !sp.tasks.has(args.parentId as string)) return missing;
      // Super Productivity nests one level only.
      if (args.parentId && sp.tasks.get(args.parentId as string)?.parentId) {
        return { ok: false, reason: 'invalid_request' };
      }
      const task: FakeSpTask = {
        id: `sp-${sp.nextId++}`,
        title: args.title as string,
        isDone: false,
        projectId: (args.projectId as string | undefined) ?? null,
        parentId: (args.parentId as string | undefined) ?? null,
        notes: (args.notes as string | undefined) ?? '',
      };
      sp.tasks.set(task.id, task);
      return ok(task);
    }
    case IPC.SuperProductivityStartTracking:
      if (!sp.tasks.has(id)) return missing;
      sp.current = id;
      return ok(null);
    case IPC.SuperProductivityRenameTask: {
      const task = sp.tasks.get(id);
      if (!task) return missing;
      task.title = args.title as string;
      return ok(null);
    }
    case IPC.SuperProductivityUpdateTaskNotes: {
      const task = sp.tasks.get(id);
      if (!task) return missing;
      task.notes = args.notes as string;
      return ok(null);
    }
    case IPC.SuperProductivityCompleteTask: {
      const task = sp.tasks.get(id);
      if (!task) return missing;
      task.isDone = true;
      if (args.note !== undefined) task.notes = appendSpNote(task.notes, args.note as string);
      return ok(null);
    }
    case IPC.SuperProductivityPlanForToday: {
      const task = sp.tasks.get(id);
      if (!task) return missing;
      if (task.isDone || task.dueDay === TODAY) return ok(false);
      if (args.onlyIfUnplanned && task.dueDay) return ok(false);
      task.dueDay = TODAY;
      return ok(true);
    }
    case IPC.SuperProductivityRemoveFromToday: {
      const task = sp.tasks.get(id);
      if (!task) return missing;
      if (!task.dueDay || task.dueDay > TODAY) return ok(false);
      task.dueDay = null;
      return ok(true);
    }
    default:
      throw new Error(`unexpected channel ${channel}`);
  }
}

function addTask(id: string, extra: Partial<Task> = {}): void {
  setStore('tasks', id, {
    id,
    name: `Task ${id}`,
    projectId: 'proj',
    branchName: `task/${id}`,
    worktreePath: `/tmp/${id}`,
    agentIds: [],
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
    gitIsolation: 'worktree',
    baseBranch: 'main',
    ...extra,
  } as Task);
}

function spTask(id: string, extra: Partial<FakeSpTask> = {}): FakeSpTask {
  const task: FakeSpTask = {
    id,
    title: `SP ${id}`,
    isDone: false,
    projectId: null,
    parentId: null,
    notes: '',
    ...extra,
  };
  sp.tasks.set(id, task);
  return task;
}

const SETTLE_MS = 1_500;

describe('Super Productivity sync', () => {
  const [windowFocused, setWindowFocused] = createSignal(true);
  let stop: (() => void) | undefined;

  // eslint-disable-next-line solid/reactivity -- hands the accessor to the watcher, which tracks it
  beforeEach(async () => {
    vi.useFakeTimers();
    sp.tasks.clear();
    sp.current = null;
    sp.isBreak = false;
    sp.otherDevice = null;
    sp.nextId = 1;
    sp.creates.length = 0;
    sp.projects = [{ id: 'sp-proj', title: 'Proj' }];
    mockShowNotification.mockReset();
    mockInvoke.mockReset();
    mockInvoke.mockImplementation(async (channel: string, args?: Record<string, unknown>) =>
      fakeSp(channel, args),
    );
    setWindowFocused(true);
    // Replace, not merge: `setStore('tasks', {})` would keep earlier tests' tasks.
    setStore(
      produce((s) => {
        s.tasks = {};
        s.terminals = {};
      }),
    );
    setStore('activeTaskId', null);
    setStore('projects', [
      {
        id: 'proj',
        name: 'Proj',
        path: '/repo',
        color: 'red',
        superProductivityProjectId: 'sp-proj',
      },
    ]);
    setStore('superProductivityGroupTasks', false);
    setStore('superProductivityMinFocusMs', SETTLE_MS);
    await refreshSpConnection();
    stop = startSuperProductivitySync(windowFocused);
  });

  afterEach(() => {
    stop?.();
    vi.useRealTimers();
  });

  /** Let the chain of IPC round trips a focus change starts run to completion. */
  async function settle(ms = 0): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms);
    for (let i = 0; i < 20; i++) await Promise.resolve();
  }

  async function focus(taskId: string | null): Promise<void> {
    setStore('activeTaskId', taskId);
    await settle(SETTLE_MS);
  }

  it('creates the task in the mapped project and tracks it once focus settles', async () => {
    addTask('a');
    setStore('activeTaskId', 'a');
    await vi.advanceTimersByTimeAsync(SETTLE_MS - 1);
    expect(sp.creates).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);

    expect(sp.creates).toEqual([{ title: 'Task a', projectId: 'sp-proj' }]);
    expect(store.tasks.a.superProductivity).toEqual({ taskId: 'sp-1', syncedTitle: 'Task a' });
    expect(sp.current).toBe('sp-1');
  });

  it('only acts on the task focus rests on', async () => {
    addTask('a');
    addTask('b');
    setStore('activeTaskId', 'a');
    await vi.advanceTimersByTimeAsync(500);
    await focus('b');
    expect(sp.creates.map((c) => c.title)).toEqual(['Task b']);
  });

  it('switches between Parallel Code tasks and leaves tracking alone on a plain terminal', async () => {
    addTask('a');
    addTask('b');
    setStore('terminals', 'term', { id: 'term', name: 'Terminal 1', agentId: 'x' });
    await focus('a');
    await focus('b');
    expect(sp.current).toBe(store.tasks.b.superProductivity?.taskId);
    await focus('term');
    expect(sp.current).toBe(store.tasks.b.superProductivity?.taskId);
  });

  it('ignores focus changes while the window is in the background', async () => {
    addTask('a');
    setWindowFocused(false);
    await focus('a');
    expect(sp.creates).toHaveLength(0);
    expect(sp.current).toBeNull();

    // Coming back to the window doesn't make that focus the user's.
    setWindowFocused(true);
    await settle(10_000);
    expect(sp.creates).toHaveLength(0);
  });

  it('counts a click that reaches the renderer before the window focus event', async () => {
    addTask('a');
    setWindowFocused(false);
    setStore('activeTaskId', 'a');
    await vi.advanceTimersByTimeAsync(100);
    setWindowFocused(true);
    await settle(SETTLE_MS);
    expect(sp.current).toBe(store.tasks.a.superProductivity?.taskId);
  });

  describe('with a minimum focus time of 3 minutes', () => {
    const MIN_FOCUS_MS = 180_000;
    beforeEach(() => setStore('superProductivityMinFocusMs', MIN_FOCUS_MS));

    it('adds a task only once it had that much focus', async () => {
      addTask('a');
      setStore('activeTaskId', 'a');
      await settle(MIN_FOCUS_MS - 1);
      expect(sp.creates).toHaveLength(0);
      await settle(1);

      expect(sp.creates.map((c) => c.title)).toEqual(['Task a']);
      expect(sp.current).toBe(store.tasks.a.superProductivity?.taskId);
    });

    it('adds up focus time across visits', async () => {
      addTask('a');
      addTask('b');
      setStore('activeTaskId', 'a');
      await settle(120_000);
      setStore('activeTaskId', 'b');
      await settle(10_000);
      setStore('activeTaskId', 'a');
      await settle(59_999);
      expect(sp.creates).toHaveLength(0);
      await settle(1);

      expect(sp.creates.map((c) => c.title)).toEqual(['Task a']);
    });

    it('counts only time the window has focus', async () => {
      addTask('a');
      setStore('activeTaskId', 'a');
      await settle(60_000);
      setWindowFocused(false);
      await settle(600_000);
      expect(sp.creates).toHaveLength(0);

      setWindowFocused(true);
      await settle(119_999);
      expect(sp.creates).toHaveLength(0);
      await settle(1);
      expect(sp.creates.map((c) => c.title)).toEqual(['Task a']);
    });

    it('leaves a task that got focus in the background alone after you come back', async () => {
      addTask('a');
      setWindowFocused(false);
      setStore('activeTaskId', 'a');
      await settle(60_000);
      setWindowFocused(true);
      await settle(600_000);
      expect(sp.creates).toHaveLength(0);
    });

    it('switches to a task already in Super Productivity as soon as focus settles', async () => {
      spTask('sp-a', { title: 'Task a' });
      addTask('a', { superProductivity: { taskId: 'sp-a', syncedTitle: 'Task a' } });
      addTask('b');
      await focus('a');
      expect(sp.current).toBe('sp-a');

      // A new task leaves the earlier one tracked while it builds up focus.
      await focus('b');
      expect(sp.current).toBe('sp-a');
      expect(sp.creates).toHaveLength(0);
    });

    it('asks about other work tracked there only once the minimum is reached', async () => {
      addTask('a');
      spTask('email', { title: 'Answer email' });
      sp.current = 'email';
      setStore('activeTaskId', 'a');
      await settle(MIN_FOCUS_MS - 1);
      expect(spBanner()).toBeNull();
      await settle(1);

      expect(spBanner()?.reason).toBe('other_task');
      expect(sp.current).toBe('email');
    });
  });

  it('tracks a task focused just before leaving the window once you are back on it', async () => {
    addTask('a');
    setStore('activeTaskId', 'a');
    await settle(1_000);
    setWindowFocused(false);
    await settle(10_000);
    expect(sp.creates).toHaveLength(0);

    setWindowFocused(true);
    await settle(SETTLE_MS);
    expect(sp.current).toBe(store.tasks.a.superProductivity?.taskId);
  });

  it("leaves a document workspace's hidden agent task alone", async () => {
    addTask('doc-agent-proj');
    await focus('doc-agent-proj');
    expect(sp.creates).toHaveLength(0);
  });

  it('drops a mapping to a project that no longer exists there', async () => {
    sp.projects = [];
    addTask('a');
    await focus('a');
    expect(sp.creates).toEqual([{ title: 'Task a' }]);
  });

  it('never takes over a task tracked in Super Productivity that is not Parallel Code work', async () => {
    addTask('a');
    spTask('email', { title: 'Answer email' });
    sp.current = 'email';
    await focus('a');

    expect(sp.current).toBe('email');
    expect(sp.creates).toHaveLength(0);
    expect(spBanner()).toEqual({
      taskId: 'a',
      reason: 'other_task',
      trackingTitle: 'Answer email',
    });

    // The banner's button switches explicitly and clears it.
    expect(await trackTaskInSp('a')).toBe(true);
    expect(sp.current).toBe(store.tasks.a.superProductivity?.taskId);
    expect(spBanner()).toBeNull();
  });

  it('asks instead of starting during a break', async () => {
    addTask('a');
    sp.isBreak = true;
    await focus('a');
    expect(sp.current).toBeNull();
    expect(spBanner()?.reason).toBe('break');
  });

  it('asks instead of taking over tracking on another device', async () => {
    addTask('a');
    sp.otherDevice = 'Android';
    await focus('a');
    expect(sp.current).toBeNull();
    expect(spBanner()).toEqual({ taskId: 'a', reason: 'other_device', trackingTitle: 'Android' });

    // The banner's button takes over on purpose.
    expect(await trackTaskInSp('a')).toBe(true);
    expect(sp.current).toBe(store.tasks.a.superProductivity?.taskId);
  });

  it('asks before replacing a linked task that was archived or deleted there', async () => {
    addTask('a', { superProductivity: { taskId: 'gone', syncedTitle: 'Task a' } });
    await focus('a');
    expect(sp.creates).toHaveLength(0);
    expect(spBanner()).toEqual({ taskId: 'a', reason: 'missing', trackingTitle: undefined });

    expect(await trackTaskInSp('a')).toBe(true);
    expect(store.tasks.a.superProductivity?.taskId).toBe('sp-1');
    expect(sp.current).toBe('sp-1');
  });

  it('asks instead of reopening a linked task completed there', async () => {
    addTask('a', { superProductivity: { taskId: 'sp-a', syncedTitle: 'Task a' } });
    spTask('sp-a', { title: 'Task a', isDone: true });
    await focus('a');
    expect(sp.current).toBeNull();
    expect(spBanner()?.reason).toBe('done');
  });

  it('drops a banner when focus moves to another task', async () => {
    addTask('a');
    addTask('b');
    spTask('email');
    sp.current = 'email';
    await focus('a');
    expect(spBanner()?.taskId).toBe('a');
    setStore('activeTaskId', 'b');
    expect(spBanner()).toBeNull();
  });

  it('tracks the task once the conflict was resolved over there', async () => {
    addTask('a');
    spTask('email');
    sp.current = 'email';
    await focus('a');
    expect(spBanner()?.reason).toBe('other_task');

    setWindowFocused(false);
    await vi.advanceTimersByTimeAsync(0);
    sp.current = null; // the user stopped the other task in Super Productivity
    setWindowFocused(true);
    await settle();
    expect(sp.current).toBe(store.tasks.a.superProductivity?.taskId);
    expect(spBanner()).toBeNull();
  });

  it('creates an agent-spawned subtask under its parent task', async () => {
    addTask('parent', { superProductivity: { taskId: 'sp-parent', syncedTitle: 'Task parent' } });
    spTask('sp-parent', { title: 'Task parent' });
    addTask('child', { coordinatedBy: 'parent' });
    await focus('child');
    expect(sp.creates).toEqual([{ title: 'Task child', parentId: 'sp-parent' }]);
  });

  describe('a task started from Super Productivity', () => {
    const source = { taskId: 'sp-b', title: 'From SP', projectId: 'sp-proj' };

    it('is tracked at once, without waiting for focus to settle on it', async () => {
      addTask('a', { superProductivity: { taskId: 'sp-a', syncedTitle: 'Task a' } });
      spTask('sp-a', { title: 'Task a' });
      spTask('sp-b', { title: 'From SP' });
      await focus('a');
      expect(sp.current).toBe('sp-a');

      // Created too slowly to take focus, and the user went back to Super
      // Productivity meanwhile.
      setWindowFocused(false);
      addTask('b', { name: 'From SP' });
      linkNewTaskToSp('b', source, 'proj');
      await settle();

      expect(sp.current).toBe('sp-b');
      expect(sp.creates).toHaveLength(0);
    });

    it('replaces other work tracked there: starting it was the request', async () => {
      spTask('email', { title: 'Answer email' });
      spTask('sp-b', { title: 'From SP' });
      sp.current = 'email';
      addTask('b', { name: 'From SP' });
      linkNewTaskToSp('b', source, 'proj');
      await settle();
      expect(sp.current).toBe('sp-b');
    });

    it('keeps tracking a subtask of it that was already running', async () => {
      spTask('sp-b', { title: 'From SP' });
      spTask('sp-b1', { title: 'Step 1', parentId: 'sp-b' });
      sp.current = 'sp-b1';
      addTask('b', { name: 'From SP' });
      linkNewTaskToSp('b', source, 'proj');
      await settle();
      expect(sp.current).toBe('sp-b1');
    });

    it('is tracked when the form made its name up', async () => {
      spTask('sp-b', { title: 'From SP' });
      addTask('b', { name: 'Made up', nameIsAutoGenerated: true });
      linkNewTaskToSp('b', source, 'proj');
      await settle();
      expect(sp.current).toBe('sp-b');
    });

    it('creates no stand-in when the task was deleted there meanwhile', async () => {
      addTask('b', { name: 'From SP' });
      linkNewTaskToSp('b', source, 'proj');
      await settle();
      expect(sp.creates).toHaveLength(0);
      expect(sp.current).toBeNull();
      expect(store.tasks.b.superProductivity?.taskId).toBe('sp-b');
    });
  });

  it('pulls a rename made in Super Productivity when the window regains focus', async () => {
    addTask('a', { superProductivity: { taskId: 'sp-a', syncedTitle: 'Task a' } });
    spTask('sp-a', { title: 'Renamed there' });
    setWindowFocused(false);
    await vi.advanceTimersByTimeAsync(0);
    setWindowFocused(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.tasks.a.name).toBe('Renamed there');
    expect(store.tasks.a.superProductivity?.syncedTitle).toBe('Renamed there');
  });

  it('pushes a rename made in Parallel Code', async () => {
    addTask('a', { superProductivity: { taskId: 'sp-a', syncedTitle: 'Task a' } });
    spTask('sp-a', { title: 'Task a' });
    setStore('tasks', 'a', 'name', 'Renamed here');
    onTaskRenamed('a');
    await vi.advanceTimersByTimeAsync(0);
    expect(sp.tasks.get('sp-a')?.title).toBe('Renamed here');
    expect(store.tasks.a.superProductivity?.syncedTitle).toBe('Renamed here');
  });

  it('pushes a rename made while the linked task was still being created', async () => {
    addTask('a');
    let finishCreate: () => void = () => undefined;
    const real = mockInvoke.getMockImplementation();
    mockInvoke.mockImplementation(async (channel: string, args?: Record<string, unknown>) => {
      if (channel === IPC.SuperProductivityCreateTask) {
        await new Promise<void>((resolve) => {
          finishCreate = resolve;
        });
      }
      return real?.(channel, args);
    });
    await focus('a'); // create is in flight, with the old title
    // A rename lands before the link exists, as a model-chosen task name can.
    setStore('tasks', 'a', 'name', 'Renamed here');
    onTaskRenamed('a');
    finishCreate();
    await settle();
    expect(sp.tasks.get('sp-1')?.title).toBe('Task a');
    // The next title refresh sees only Parallel Code's side changed and sends it.
    await vi.advanceTimersByTimeAsync(TITLE_REFRESH_MIN_MS);
    setWindowFocused(false);
    await vi.advanceTimersByTimeAsync(0);
    setWindowFocused(true);
    await settle();
    expect(sp.tasks.get('sp-1')?.title).toBe('Renamed here');
    expect(store.tasks.a.name).toBe('Renamed here');
  });

  it('completes the linked task only when an armed removal fires', async () => {
    addTask('a', {
      superProductivity: { taskId: 'sp-a', syncedTitle: 'Task a' },
      prUrl: 'https://github.com/o/r/pull/9',
    });
    spTask('sp-a');
    armSpCompletion('a', { kind: 'closed' });
    await vi.advanceTimersByTimeAsync(0);
    expect(sp.tasks.get('sp-a')?.isDone).toBe(false);

    fireSpCompletion('a');
    await vi.advanceTimersByTimeAsync(0);
    expect(sp.tasks.get('sp-a')).toMatchObject({
      isDone: true,
      notes: 'PR: https://github.com/o/r/pull/9',
    });
  });

  it('completes a closed task without a PR and leaves its notes alone', async () => {
    addTask('a', { superProductivity: { taskId: 'sp-a', syncedTitle: 'Task a' } });
    spTask('sp-a', { notes: 'Mine' });
    armSpCompletion('a', { kind: 'closed' });
    fireSpCompletion('a');
    await vi.advanceTimersByTimeAsync(0);
    expect(sp.tasks.get('sp-a')).toMatchObject({ isDone: true, notes: 'Mine' });
  });

  it('tells the user when completing fails because the app is unreachable', async () => {
    addTask('a', { superProductivity: { taskId: 'sp-a', syncedTitle: 'Task a' } });
    armSpCompletion('a', { kind: 'merged' });
    mockInvoke.mockImplementationOnce(async () => ({ ok: false, reason: 'unreachable' }));
    fireSpCompletion('a');
    await vi.advanceTimersByTimeAsync(0);
    expect(mockShowNotification).toHaveBeenCalledWith(
      'Could not mark “Task a” done in Super Productivity',
    );
  });

  it('falls back to the mapped project when the parent task is gone there', async () => {
    addTask('parent', { superProductivity: { taskId: 'sp-gone', syncedTitle: 'Task parent' } });
    addTask('child', { coordinatedBy: 'parent' });
    await focus('child');
    expect(sp.creates).toEqual([
      { title: 'Task child', parentId: 'sp-gone' },
      { title: 'Task child', projectId: 'sp-proj' },
    ]);
  });

  it('pulls a title over the cap without pushing it back shortened', async () => {
    const long = `Long ${'y'.repeat(600)}`;
    addTask('a', { superProductivity: { taskId: 'sp-a', syncedTitle: 'Task a' } });
    spTask('sp-a', { title: long });
    setWindowFocused(false);
    await settle();
    setWindowFocused(true);
    await settle();
    // Capped here like every title sent there.
    expect(store.tasks.a.name).toBe(toSpTitle(long));
    expect(store.tasks.a.name).toHaveLength(SP_MAX_TITLE_LENGTH);
    const renames = () =>
      mockInvoke.mock.calls.filter(([channel]) => channel === IPC.SuperProductivityRenameTask);
    expect(renames()).toHaveLength(0);
    // And the next refresh leaves it alone too.
    setWindowFocused(false);
    await settle(TITLE_REFRESH_MIN_MS);
    setWindowFocused(true);
    await settle();
    expect(renames()).toHaveLength(0);
    expect(sp.tasks.get('sp-a')?.title).toBe(long);
  });

  it('shortens a very long name for Super Productivity', async () => {
    addTask('a', { name: 'x'.repeat(600) });
    await focus('a');
    expect((sp.creates[0].title as string).length).toBe(500);
  });

  it('retries a focus that found Super Productivity unreachable when the window comes back', async () => {
    addTask('a');
    const real = mockInvoke.getMockImplementation();
    mockInvoke.mockImplementation(async (channel: string, args?: Record<string, unknown>) =>
      channel === IPC.SuperProductivityGetTracking
        ? { ok: false, reason: 'unreachable' }
        : real?.(channel, args),
    );
    await focus('a');
    expect(sp.current).toBeNull();

    mockInvoke.mockImplementation(real ?? (() => undefined));
    setWindowFocused(false);
    await settle();
    setWindowFocused(true);
    await settle();
    expect(sp.current).toBe(store.tasks.a.superProductivity?.taskId);
  });

  it('retries a focus that lost Super Productivity while reading the linked task', async () => {
    spTask('sp-a', { title: 'Task a' });
    addTask('a', { superProductivity: { taskId: 'sp-a', syncedTitle: 'Task a' } });
    const real = mockInvoke.getMockImplementation();
    mockInvoke.mockImplementation(async (channel: string, args?: Record<string, unknown>) =>
      channel === IPC.SuperProductivityGetTask
        ? { ok: false, reason: 'unreachable' }
        : real?.(channel, args),
    );
    await focus('a');
    expect(sp.current).toBeNull();

    mockInvoke.mockImplementation(real ?? (() => undefined));
    setWindowFocused(false);
    await settle();
    setWindowFocused(true);
    await settle();
    expect(sp.current).toBe('sp-a');
  });

  it('ignores a connection check that was answered for a token removed meanwhile', async () => {
    let answer: (state: string) => void = () => undefined;
    const real = mockInvoke.getMockImplementation();
    mockInvoke.mockImplementation(async (channel: string, args?: Record<string, unknown>) => {
      if (channel === IPC.SuperProductivityGetState) {
        return new Promise((resolve) => {
          answer = resolve;
        });
      }
      if (channel === IPC.SuperProductivityClearToken) return undefined;
      return real?.(channel, args);
    });
    const checking = refreshSpConnection();
    await disconnectSuperProductivity();
    answer('connected');
    await checking;
    expect(spConnection()).toBe('not_configured');
  });

  it('does not bring a banner back after the task was tracked explicitly', async () => {
    addTask('a');
    spTask('email');
    sp.current = 'email';
    await focus('a');
    expect(spBanner()?.reason).toBe('other_task');

    // The window comes back while the user clicks "Track this task".
    let release: () => void = () => undefined;
    const real = mockInvoke.getMockImplementation();
    mockInvoke.mockImplementation(async (channel: string, args?: Record<string, unknown>) => {
      if (channel === IPC.SuperProductivityGetTracking) {
        const snapshot = real?.(channel, args); // reads "email", as SP had it
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return snapshot;
      }
      return real?.(channel, args);
    });
    setWindowFocused(false);
    await settle();
    setWindowFocused(true);
    await settle();
    expect(await trackTaskInSp('a')).toBe(true);
    release();
    await settle();
    expect(spBanner()).toBeNull();
  });

  it('completes the task created for a link still being made when the task is closed', async () => {
    addTask('a');
    let finishCreate: () => void = () => undefined;
    const real = mockInvoke.getMockImplementation();
    mockInvoke.mockImplementation(async (channel: string, args?: Record<string, unknown>) => {
      if (channel === IPC.SuperProductivityCreateTask) {
        await new Promise<void>((resolve) => {
          finishCreate = resolve;
        });
      }
      return real?.(channel, args);
    });
    await focus('a'); // create is now in flight
    armSpCompletion('a', { kind: 'closed' });
    fireSpCompletion('a');
    // Gone before the create answers, as after a coordinator close.
    setStore(
      produce((s) => {
        delete s.tasks.a;
      }),
    );
    finishCreate();
    await settle();
    expect(sp.tasks.get('sp-1')?.isDone).toBe(true);
  });

  it('completes a linked task even before the startup connection check ran', async () => {
    mockInvoke.mockImplementation(async (channel: string, args?: Record<string, unknown>) =>
      channel === IPC.SuperProductivityGetState ? 'not_configured' : fakeSp(channel, args),
    );
    await refreshSpConnection();
    addTask('a', { superProductivity: { taskId: 'sp-a', syncedTitle: 'Task a' } });
    spTask('sp-a');
    armSpCompletion('a', { kind: 'closed' });
    fireSpCompletion('a');
    await settle();
    expect(sp.tasks.get('sp-a')?.isDone).toBe(true);
  });

  it('does not complete a disarmed task when it is removed later', async () => {
    addTask('a', { superProductivity: { taskId: 'sp-a', syncedTitle: 'Task a' } });
    spTask('sp-a');
    armSpCompletion('a', { kind: 'closed' });
    disarmSpCompletion('a');
    fireSpCompletion('a');
    await settle();
    expect(sp.tasks.get('sp-a')?.isDone).toBe(false);
  });

  it('refreshes linked titles at most once per interval and never twice at a time', async () => {
    addTask('a', { superProductivity: { taskId: 'sp-a', syncedTitle: 'Task a' } });
    spTask('sp-a', { title: 'Task a' });
    let release: () => void = () => undefined;
    const real = mockInvoke.getMockImplementation();
    mockInvoke.mockImplementation(async (channel: string, args?: Record<string, unknown>) => {
      if (channel === IPC.SuperProductivityGetTasks) {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      return real?.(channel, args);
    });
    const refreshes = () =>
      mockInvoke.mock.calls.filter(([channel]) => channel === IPC.SuperProductivityGetTasks);
    const refocus = async (ms = 0) => {
      setWindowFocused(false);
      await settle(ms);
      setWindowFocused(true);
      await settle();
    };

    await refocus();
    expect(refreshes()).toHaveLength(1);
    release();
    await settle();
    await refocus(); // too soon after the last one
    expect(refreshes()).toHaveLength(1);
    await refocus(TITLE_REFRESH_MIN_MS);
    expect(refreshes()).toHaveLength(2);
    await refocus(TITLE_REFRESH_MIN_MS); // the last one is still in flight
    expect(refreshes()).toHaveLength(2);
    release();
    await settle();
  });

  it('does not complete anything for a removal nobody armed', async () => {
    addTask('a', { superProductivity: { taskId: 'sp-a', syncedTitle: 'Task a' } });
    spTask('sp-a');
    fireSpCompletion('a');
    await vi.advanceTimersByTimeAsync(0);
    expect(sp.tasks.get('sp-a')?.isDone).toBe(false);
  });

  it('creates the task with notes in Super Productivity when task has notes', async () => {
    addTask('a', { notes: 'Existing notes on task' });
    setStore('activeTaskId', 'a');
    await settle(1_500);

    expect(sp.creates).toEqual([
      { title: 'Task a', notes: 'Existing notes on task', projectId: 'sp-proj' },
    ]);
    expect(store.tasks.a.superProductivity).toEqual({
      taskId: 'sp-1',
      syncedTitle: 'Task a',
      syncedNotes: 'Existing notes on task',
    });
    expect(sp.tasks.get('sp-1')?.notes).toBe('Existing notes on task');
  });

  it('pushes notes changes made in Parallel Code after debounce', async () => {
    addTask('a', {
      notes: 'Initial notes',
      superProductivity: { taskId: 'sp-a', syncedTitle: 'Task a', syncedNotes: 'Initial notes' },
    });
    spTask('sp-a', { notes: 'Initial notes' });

    setStore('tasks', 'a', 'notes', 'Edited in Parallel Code');
    onTaskNotesChanged('a');

    // Before debounce fires
    await vi.advanceTimersByTimeAsync(NOTES_SYNC_DEBOUNCE_MS - 100);
    expect(sp.tasks.get('sp-a')?.notes).toBe('Initial notes');

    // After debounce fires
    await vi.advanceTimersByTimeAsync(150);
    expect(sp.tasks.get('sp-a')?.notes).toBe('Edited in Parallel Code');
    expect(store.tasks.a.superProductivity?.syncedNotes).toBe('Edited in Parallel Code');
  });

  it('flushes pending notes push when completing a task', async () => {
    addTask('a', {
      notes: 'Initial notes',
      superProductivity: { taskId: 'sp-a', syncedTitle: 'Task a', syncedNotes: 'Initial notes' },
    });
    spTask('sp-a', { notes: 'Initial notes' });

    setStore('tasks', 'a', 'notes', 'Final note before close');
    onTaskNotesChanged('a');

    armSpCompletion('a', { kind: 'closed' });
    // Should have flushed immediately without waiting for debounce
    await vi.advanceTimersByTimeAsync(0);
    expect(sp.tasks.get('sp-a')?.notes).toBe('Final note before close');

    fireSpCompletion('a');
    await vi.advanceTimersByTimeAsync(0);
    expect(sp.tasks.get('sp-a')?.isDone).toBe(true);
    expect(sp.tasks.get('sp-a')?.notes).toContain('Final note before close');
  });

  it('pulls notes changed in Super Productivity on focus evaluation', async () => {
    addTask('a', {
      notes: 'Old notes',
      superProductivity: { taskId: 'sp-a', syncedTitle: 'Task a', syncedNotes: 'Old notes' },
    });
    spTask('sp-a', { notes: 'Updated remotely in Super Productivity' });

    setStore('activeTaskId', 'a');
    await settle(1_500);

    expect(store.tasks.a.notes).toBe('Updated remotely in Super Productivity');
    expect(store.tasks.a.superProductivity?.syncedNotes).toBe(
      'Updated remotely in Super Productivity',
    );
  });

  describe('tasks set aside', () => {
    const removals = () =>
      mockInvoke.mock.calls.filter(([channel]) => channel === IPC.SuperProductivityRemoveFromToday);

    it('takes a minimized task off Today and puts it back when restored', async () => {
      spTask('sp-a', { dueDay: '2026-11-11' });
      addTask('a', { superProductivity: { taskId: 'sp-a', syncedTitle: 'Task a' } });
      await settle();
      expect(removals()).toHaveLength(0);

      setStore('tasks', 'a', 'collapsed', true);
      await settle();
      expect(sp.tasks.get('sp-a')?.dueDay).toBeNull();
      // Unrelated changes don't ask again.
      setStore('tasks', 'a', 'name', 'Renamed');
      await settle();
      expect(removals()).toHaveLength(1);

      setStore('tasks', 'a', 'collapsed', false);
      await settle();
      expect(sp.tasks.get('sp-a')?.dueDay).toBe(TODAY);
      expect(store.tasks.a.superProductivity?.offToday).toBeUndefined();
      setStore('tasks', 'a', 'collapsed', true);
      await settle();
      expect(removals()).toHaveLength(2);
      expect(sp.tasks.get('sp-a')?.dueDay).toBeNull();
    });

    it('does not put back a task planned otherwise meanwhile, nor take off one that was not in Today', async () => {
      const remote = spTask('sp-a', { dueDay: TODAY });
      spTask('sp-b', { dueDay: '2026-12-01' });
      addTask('a', { superProductivity: { taskId: 'sp-a', syncedTitle: 'Task a' } });
      addTask('b', { superProductivity: { taskId: 'sp-b', syncedTitle: 'Task b' } });
      setStore('tasks', 'a', 'collapsed', true);
      setStore('tasks', 'b', 'collapsed', true);
      await settle();
      expect(store.tasks.a.superProductivity?.offToday).toBe(true);
      expect(store.tasks.b.superProductivity?.offToday).toBe(false);
      expect(sp.tasks.get('sp-b')?.dueDay).toBe('2026-12-01');

      remote.dueDay = '2026-11-20';
      setStore('tasks', 'a', 'collapsed', false);
      setStore('tasks', 'b', 'collapsed', false);
      await settle();
      expect(sp.tasks.get('sp-a')?.dueDay).toBe('2026-11-20');
      expect(sp.tasks.get('sp-b')?.dueDay).toBe('2026-12-01');
      expect(store.tasks.b.superProductivity?.offToday).toBeUndefined();
    });

    it('leaves a task set aside before a restart alone, even if the user planned it since', async () => {
      spTask('sp-a', { dueDay: TODAY });
      addTask('a', {
        collapsed: true,
        superProductivity: { taskId: 'sp-a', syncedTitle: 'Task a', offToday: true },
      });
      await settle();
      expect(removals()).toHaveLength(0);
      expect(sp.tasks.get('sp-a')?.dueDay).toBe(TODAY);
    });

    it('puts a task back that was restored while it was being taken off', async () => {
      spTask('sp-a', { dueDay: TODAY });
      addTask('a', { superProductivity: { taskId: 'sp-a', syncedTitle: 'Task a' } });
      let release: () => void = () => {};
      mockInvoke.mockImplementation(async (channel: string, args?: Record<string, unknown>) => {
        if (channel === IPC.SuperProductivityRemoveFromToday) {
          await new Promise<void>((resolve) => (release = resolve));
        }
        return fakeSp(channel, args);
      });
      setStore('tasks', 'a', 'collapsed', true);
      await settle();
      setStore('tasks', 'a', 'collapsed', false);
      await settle();
      release();
      await settle();
      expect(sp.tasks.get('sp-a')?.dueDay).toBe(TODAY);
      expect(store.tasks.a.superProductivity?.offToday).toBeUndefined();
    });

    // eslint-disable-next-line solid/reactivity -- hands the accessor to the watcher, which tracks it
    it('uses the given set-aside rule and leaves unlinked and closing tasks alone', async () => {
      stop?.();
      const [snoozed, setSnoozed] = createSignal<string[]>([]);
      // eslint-disable-next-line solid/reactivity -- the watcher calls it inside its effect
      stop = startSuperProductivitySync(windowFocused, (id) => snoozed().includes(id));
      spTask('sp-a', { dueDay: '2026-11-11' });
      spTask('sp-c', { dueDay: '2026-11-11' });
      addTask('a', { superProductivity: { taskId: 'sp-a', syncedTitle: 'Task a' } });
      addTask('b');
      addTask('c', {
        superProductivity: { taskId: 'sp-c', syncedTitle: 'Task c' },
        closingStatus: 'closing',
      });
      setSnoozed(['a', 'b', 'c']);
      await settle();
      expect(removals().map(([, args]) => (args as { taskId: string }).taskId)).toEqual(['sp-a']);
    });

    it('retries once Super Productivity is reachable again', async () => {
      spTask('sp-a', { dueDay: '2026-11-11' });
      addTask('a', { superProductivity: { taskId: 'sp-a', syncedTitle: 'Task a' } });
      mockInvoke.mockImplementation(async (channel: string, args?: Record<string, unknown>) =>
        channel === IPC.SuperProductivityRemoveFromToday
          ? { ok: false, reason: 'unreachable' }
          : fakeSp(channel, args),
      );
      setStore('tasks', 'a', 'collapsed', true);
      await settle();
      expect(sp.tasks.get('sp-a')?.dueDay).toBe('2026-11-11');

      mockInvoke.mockImplementation(async (channel: string, args?: Record<string, unknown>) =>
        fakeSp(channel, args),
      );
      await refreshSpConnection();
      await settle();
      expect(sp.tasks.get('sp-a')?.dueDay).toBeNull();
    });
  });

  describe('grouped by project', () => {
    beforeEach(() => {
      setStore('superProductivityGroupTasks', true);
    });

    it('creates tasks under one group task per project and plans the group for today', async () => {
      addTask('a');
      await focus('a');
      addTask('b');
      await focus('b');

      const groupId = store.projects[0].superProductivityGroupTaskId ?? '';
      const group = sp.tasks.get(groupId);
      expect(group).toMatchObject({ title: 'Proj', projectId: 'sp-proj' });
      expect(group?.dueDay).toBe(TODAY);
      const a = store.tasks.a.superProductivity;
      const b = store.tasks.b.superProductivity;
      expect(a?.groupTaskId).toBe(groupId);
      expect(sp.tasks.get(a?.taskId ?? '')?.parentId).toBe(groupId);
      expect(sp.tasks.get(b?.taskId ?? '')?.parentId).toBe(groupId);
      expect(sp.current).toBe(b?.taskId);
      // One group, two tasks.
      expect(sp.creates).toHaveLength(3);
    });

    it('starts a new group once the old one is finished', async () => {
      spTask('old-group', { isDone: true, projectId: 'sp-proj' });
      setStore('projects', 0, 'superProductivityGroupTaskId', 'old-group');
      addTask('a');
      await focus('a');
      const groupId = store.projects[0].superProductivityGroupTaskId;
      expect(groupId).not.toBe('old-group');
      expect(sp.tasks.get(store.tasks.a.superProductivity?.taskId ?? '')?.parentId).toBe(groupId);
    });

    it('files an agent-spawned subtask beside its parent in the group', async () => {
      addTask('a');
      await focus('a');
      addTask('child', { coordinatedBy: 'a' });
      await focus('child');
      const groupId = store.projects[0].superProductivityGroupTaskId;
      const child = store.tasks.child.superProductivity;
      expect(child?.groupTaskId).toBe(groupId);
      expect(sp.tasks.get(child?.taskId ?? '')?.parentId).toBe(groupId);
    });

    it('takes a group with no tasks left off Today', async () => {
      spTask('group', { dueDay: TODAY, projectId: 'sp-proj' });
      setStore('projects', 0, 'superProductivityGroupTaskId', 'group');
      await settle();
      expect(sp.tasks.get('group')?.dueDay).toBeNull();
    });

    it('counts the group task itself as Parallel Code work', async () => {
      addTask('a');
      await focus('a');
      addTask('b');
      const groupId = store.projects[0].superProductivityGroupTaskId ?? '';
      sp.current = groupId;
      await focus('b');
      expect(spBanner()).toBeNull();
      expect(sp.current).toBe(store.tasks.b.superProductivity?.taskId);
    });

    it('takes the group off Today once all of its tasks are set aside', async () => {
      addTask('a');
      await focus('a');
      addTask('b');
      await focus('b');
      const groupId = store.projects[0].superProductivityGroupTaskId ?? '';

      setStore('tasks', 'a', 'collapsed', true);
      await settle();
      expect(sp.tasks.get(groupId)?.dueDay).toBe(TODAY);

      setStore('tasks', 'b', 'collapsed', true);
      await settle();
      expect(sp.tasks.get(groupId)?.dueDay).toBeNull();

      setStore('tasks', 'b', 'collapsed', false);
      await focus('a');
      await focus('b');
      expect(sp.tasks.get(groupId)?.dueDay).toBe(TODAY);
    });
  });
});
