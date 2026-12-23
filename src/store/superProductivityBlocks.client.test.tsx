// Grouping by block, over the real store and the real REST client: only Super
// Productivity itself (an in-memory REST API) and the model are replaced.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSignal } from 'solid-js';
import { produce } from 'solid-js/store';
import { IPC } from '../../electron/ipc/channels';
import { createSpClient } from '../../electron/super-productivity/client';
import { SP_BLOCK_WAIT_MS } from '../../electron/shared/super-productivity-blocks';
import { store, setStore } from './core';
import type { Task } from './types';
import {
  armSpCompletion,
  fireSpCompletion,
  placeNewTaskInSp,
  refreshSpConnection,
  spBanner,
  startSuperProductivitySync,
} from './superProductivity';
import { linkNewTaskToSp } from './superProductivityOpen';

const { mockInvoke, mockStartRequest } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
  mockStartRequest: vi.fn(),
}));
vi.mock('../lib/ipc', () => ({ invoke: mockInvoke, Channel: vi.fn() }));
vi.mock('../lib/model-request', () => ({ startModelRequest: mockStartRequest }));
vi.mock('./notification', () => ({ showNotification: vi.fn() }));

const TODAY = '2026-11-11';
const NOW = new Date(2026, 10, 11, 12);
const SETTLE_MS = 1_500;

interface RestTask {
  id: string;
  title: string;
  isDone: boolean;
  projectId: string | null;
  parentId: string | null;
  tagIds: string[];
  subTaskIds: string[];
  dueDay: string | null;
  doneOn: number | null;
  issueId?: string;
}

const tasks = new Map<string, RestTask>();
let current: string | null = null;
let nextId = 1;

function spTask(id: string, extra: Partial<RestTask> = {}): RestTask {
  const task: RestTask = {
    id,
    title: id,
    isDone: false,
    projectId: 'sp-proj',
    parentId: null,
    tagIds: [],
    subTaskIds: [],
    dueDay: null,
    doneOn: null,
    ...extra,
  };
  tasks.set(id, task);
  if (task.parentId) tasks.get(task.parentId)?.subTaskIds.push(id);
  return task;
}

/** The parts of Super Productivity's REST API used here, with its rules. */
async function rest(input: string, init: RequestInit): Promise<Response> {
  const url = new URL(input);
  const method = init.method ?? 'GET';
  const body = (init.body ? JSON.parse(init.body as string) : {}) as Partial<RestTask>;
  const reply = (status: number, json: unknown) => new Response(JSON.stringify(json), { status });
  const ok = (data: unknown) => reply(200, { ok: true, data });
  const fail = (status: number, code: string) =>
    reply(status, { ok: false, error: { code, message: code } });
  const [, root, id] = url.pathname.split('/');
  if (root === 'status') return ok({ todayStr: TODAY });
  if (root === 'focus') return ok({});
  if (root === 'projects') return ok([{ id: 'sp-proj', title: 'Proj' }]);
  if (root === 'task-control') {
    if (method === 'GET') return ok(current ? tasks.get(current) : null);
    const taskId = (body as { taskId: string }).taskId;
    if (!tasks.has(taskId)) return fail(404, 'TASK_NOT_FOUND');
    current = taskId;
    return ok(null);
  }
  if (root !== 'tasks') return fail(404, 'NOT_FOUND');
  if (!id && method === 'GET') {
    const { projectId, tagId, includeDone } = Object.fromEntries(url.searchParams);
    return ok(
      [...tasks.values()].filter(
        (t) =>
          (!projectId || t.projectId === projectId) &&
          (!tagId || (tagId === 'TODAY' ? t.dueDay === TODAY : t.tagIds.includes(tagId))) &&
          (includeDone === 'true' || !t.isDone),
      ),
    );
  }
  if (!id) {
    const parent = body.parentId ? tasks.get(body.parentId) : undefined;
    if (body.parentId && !parent) return fail(404, 'PARENT_NOT_FOUND');
    if (parent && body.tagIds) return fail(400, 'UNSUPPORTED_FIELD');
    if (parent?.parentId) return fail(400, 'INVALID_PARENT');
    return ok(
      spTask(`new-${nextId++}`, {
        title: body.title,
        tagIds: body.tagIds ?? [],
        parentId: body.parentId ?? null,
        projectId: parent?.projectId ?? body.projectId ?? null,
      }),
    );
  }
  const task = tasks.get(id);
  if (!task) return fail(404, 'TASK_NOT_FOUND');
  if (method === 'PATCH') {
    Object.assign(task, body);
    if (body.isDone !== undefined) task.doneOn = body.isDone ? Date.now() : null;
    // Finishing the tracked task stops tracking.
    if (body.isDone && current === id) current = null;
  }
  return ok(task);
}

const client = createSpClient({
  getToken: () => 'tok',
  fetchImpl: rest,
  now: () => NOW,
});

type Args = Record<string, string>;
const handlers: Record<string, (args: Args) => unknown> = {
  [IPC.SuperProductivityGetState]: () => client.getConnectionState(),
  [IPC.SuperProductivityListProjects]: () => client.listProjects(),
  [IPC.SuperProductivityGetTracking]: () => client.getTracking(),
  [IPC.SuperProductivityGetTask]: (a) => client.getTask(a.taskId),
  [IPC.SuperProductivityGetTasks]: (a) => client.getTasks(a.taskIds as unknown as string[]),
  [IPC.SuperProductivityCreateTask]: (a) =>
    client.createTask({ title: a.title, projectId: a.projectId, parentId: a.parentId }),
  [IPC.SuperProductivityStartTracking]: (a) => client.startTracking(a.taskId),
  [IPC.SuperProductivityRenameTask]: (a) => client.renameTask(a.taskId, a.title),
  [IPC.SuperProductivityCompleteTask]: (a) => client.completeTask(a.taskId, a.note),
  [IPC.SuperProductivityPlanForToday]: (a) => client.planForToday(a.taskId, a),
  [IPC.SuperProductivityRemoveFromToday]: (a) => client.removeFromToday(a.taskId),
  [IPC.SuperProductivityListToday]: (a) => client.listToday(a.projectId),
  [IPC.SuperProductivityOpenUnplanned]: (a) =>
    client.openUnplanned(a as unknown as Parameters<typeof client.openUnplanned>[0]),
  [IPC.SuperProductivityFinishIfEmpty]: (a) => client.finishIfEmpty(a.taskId),
  [IPC.SuperProductivityAddTag]: (a) => client.addTag(a.taskId, a.tagId),
};

function answer(reply: { title?: string; block?: number; category?: number }) {
  mockStartRequest.mockReturnValue({
    result: Promise.resolve(JSON.stringify({ title: '', block: 0, category: 0, ...reply })),
    cancel: vi.fn(),
  });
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
    savedInitialPrompt: `Prompt ${id}`,
    gitIsolation: 'worktree',
    ...extra,
  } as Task);
}

const linkOf = (id: string) => store.tasks[id]?.superProductivity;
const parentOf = (id: string) => tasks.get(linkOf(id)?.taskId ?? '')?.parentId;
const unplanned = () => [...tasks.values()].filter((t) => t.title === 'Unplanned: Proj');

const [windowFocused] = createSignal(true);
let stop: () => void;

async function settle(ms = 0): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 30; i++) await vi.advanceTimersByTimeAsync(0);
}

async function focus(id: string | null): Promise<void> {
  setStore('activeTaskId', id);
  await settle(SETTLE_MS);
}

async function finish(id: string): Promise<void> {
  armSpCompletion(id, { kind: 'closed' });
  setStore('tasks', id, undefined as unknown as Task);
  fireSpCompletion(id);
  await settle();
}

// eslint-disable-next-line solid/reactivity -- hands the accessor to the watcher, which tracks it
beforeEach(async () => {
  vi.useFakeTimers({ now: NOW });
  tasks.clear();
  current = null;
  nextId = 1;
  mockStartRequest.mockReset();
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(async (channel: string, args: Args = {}) => {
    const handler = handlers[channel];
    if (!handler) throw new Error(`unexpected channel ${channel}`);
    return handler(args);
  });
  for (const id of Object.keys(store.tasks)) fireSpCompletion(id);
  setStore(
    produce((s) => {
      s.tasks = {};
    }),
  );
  setStore('activeTaskId', null);
  setStore('projects', [
    { id: 'proj', name: 'Proj', path: '/r', color: 'red', superProductivityProjectId: 'sp-proj' },
  ]);
  setStore('superProductivityGrouping', 'block');
  setStore('superProductivityPickBlock', false);
  setStore('superProductivityUnplannedTag', undefined);
  setStore('superProductivityCategoryTags', []);
  setStore('superProductivityMinFocusMs', SETTLE_MS);
  await refreshSpConnection();
  stop = startSuperProductivitySync(windowFocused);
});

afterEach(() => {
  stop();
  vi.useRealTimers();
});

describe('without any setup', () => {
  it('puts a task in the one Unplanned task of its project', async () => {
    addTask('a');
    await focus('a');
    addTask('b');
    await focus('b');
    expect(unplanned()).toHaveLength(1);
    expect(parentOf('a')).toBe(unplanned()[0].id);
    expect(parentOf('b')).toBe(unplanned()[0].id);
    expect(unplanned()[0].dueDay).toBe(TODAY);
    expect(current).toBe(linkOf('b')?.taskId);
    expect(mockStartRequest).not.toHaveBeenCalled();
  });

  it('puts a task in the block chosen in the form', async () => {
    spTask('block', { dueDay: TODAY });
    addTask('a');
    placeNewTaskInSp('a', 'block');
    await focus('a');
    expect(parentOf('a')).toBe('block');
    expect(linkOf('a')).toMatchObject({ groupTaskId: 'block', isPlannedBlock: true });
    expect(unplanned()).toHaveLength(0);
  });

  it('goes to Unplanned when the chosen block was finished or moved meanwhile', async () => {
    spTask('done', { dueDay: TODAY, isDone: true });
    spTask('later', { dueDay: '2026-11-12' });
    for (const [id, block] of [
      ['a', 'done'],
      ['b', 'later'],
    ]) {
      addTask(id);
      placeNewTaskInSp(id, block);
      await focus(id);
      expect(parentOf(id)).toBe(unplanned()[0].id);
    }
    expect(tasks.get('later')?.dueDay).toBe('2026-11-12');
  });
});

describe('with tags and a model', () => {
  beforeEach(() => {
    setStore('superProductivityPickBlock', true);
    setStore('superProductivityUnplannedTag', { id: 'tag-u', title: 'Unplanned' });
    setStore('superProductivityCategoryTags', [
      { id: 'tag-bug', title: 'Bugfix' },
      { id: 'tag-feat', title: 'Feature' },
    ]);
  });

  it('files a task in the block the model picks, without a category of its own', async () => {
    spTask('sync', { title: 'Sync is stable', dueDay: TODAY, tagIds: ['tag-bug'] });
    answer({ block: 1, category: 1 });
    addTask('a');
    await focus('a');
    expect(parentOf('a')).toBe('sync');
    // The block has the tag; on both, the time would count twice.
    expect(tasks.get(linkOf('a')?.taskId ?? '')?.tagIds).toEqual([]);
    const request = mockStartRequest.mock.calls[0][0];
    expect(request).toMatchObject({ purpose: 'task-block', projectId: 'proj' });
    expect(request.prompt).toContain('Prompt a');
    expect(request.prompt).toContain('1. Sync is stable');
  });

  it('tags unplanned work with its category and the Unplanned task with its tag', async () => {
    answer({ category: 2 });
    addTask('a');
    await focus('a');
    expect(unplanned()[0].tagIds).toEqual(['tag-u']);
    expect(parentOf('a')).toBe(unplanned()[0].id);
    expect(tasks.get(linkOf('a')?.taskId ?? '')?.tagIds).toEqual(['tag-feat']);
  });

  it('never shows the model blocks of another project', async () => {
    spTask('other', { title: 'Secret', projectId: 'sp-other', dueDay: TODAY, tagIds: ['tag-bug'] });
    answer({});
    addTask('a');
    await focus('a');
    expect(mockStartRequest.mock.calls[0][0].prompt).not.toContain('Secret');
  });

  it('asks nothing for a project that opted out', async () => {
    setStore('projects', 0, 'superProductivityPickBlock', false);
    addTask('a');
    await focus('a');
    expect(mockStartRequest).not.toHaveBeenCalled();
    expect(parentOf('a')).toBe(unplanned()[0].id);
  });

  it('stops waiting for a slow model; its late answer adds only the category', async () => {
    spTask('sync', { dueDay: TODAY, tagIds: ['tag-bug'] });
    let reply: (text: string) => void = () => undefined;
    mockStartRequest.mockReturnValue({
      result: new Promise<string>((resolve) => (reply = resolve)),
      cancel: vi.fn(),
    });
    addTask('a');
    await focus('a');
    expect(linkOf('a')).toBeUndefined();
    await settle(SP_BLOCK_WAIT_MS);
    expect(parentOf('a')).toBe(unplanned()[0].id);

    reply('{"title":"x","block":1,"category":1}');
    await settle();
    expect(parentOf('a')).toBe(unplanned()[0].id);
    expect(tasks.get(linkOf('a')?.taskId ?? '')?.tagIds).toEqual(['tag-bug']);
  });

  it('falls back to Unplanned when the model fails, and asks once', async () => {
    mockStartRequest.mockImplementation(() => ({
      result: Promise.reject(new Error('no claude')),
      cancel: vi.fn(),
    }));
    addTask('a');
    placeNewTaskInSp('a', 'auto');
    await focus('a');
    expect(parentOf('a')).toBe(unplanned()[0].id);
    expect(mockStartRequest).toHaveBeenCalledTimes(1);
  });

  it('keeps the choice of the user and asks only for the category', async () => {
    spTask('sync', { title: 'Sync is stable', dueDay: TODAY, tagIds: ['tag-bug'] });
    answer({ block: 1, category: 2 });
    addTask('a');
    placeNewTaskInSp('a', 'unplanned');
    await focus('a');
    expect(mockStartRequest.mock.calls[0][0].prompt).not.toContain('Sync is stable');
    expect(parentOf('a')).toBe(unplanned()[0].id);
    expect(tasks.get(linkOf('a')?.taskId ?? '')?.tagIds).toEqual(['tag-feat']);
  });

  it('gives an agent-spawned subtask the block of its coordinator', async () => {
    spTask('sync', { dueDay: TODAY, tagIds: ['tag-bug'] });
    addTask('a');
    placeNewTaskInSp('a', 'sync');
    addTask('child', { coordinatedBy: 'a' });
    await focus('child');
    expect(parentOf('child')).toBe('sync');
    expect(mockStartRequest).not.toHaveBeenCalled();
  });

  it('shares the tagged Unplanned task another computer made', async () => {
    spTask('theirs', { tagIds: ['tag-u'] });
    answer({});
    addTask('a');
    await focus('a');
    expect(parentOf('a')).toBe('theirs');
    expect(unplanned()).toHaveLength(0);
  });
});

describe('when Super Productivity already tracks something', () => {
  it('moves on from the block itself to a task started in it', async () => {
    spTask('block', { dueDay: TODAY });
    current = 'block';
    addTask('a');
    placeNewTaskInSp('a', 'block');
    await focus('a');
    expect(spBanner()).toBeNull();
    expect(current).toBe(linkOf('a')?.taskId);
  });

  it("moves on from a block's own subtask, which starting the block starts", async () => {
    spTask('block', { dueDay: TODAY });
    spTask('by-hand', { parentId: 'block' });
    current = 'by-hand';
    addTask('a');
    await focus('a');
    expect(spBanner()).toBeNull();
    expect(current).toBe(linkOf('a')?.taskId);
  });

  it('still asks before leaving a task outside the plan', async () => {
    spTask('call', { projectId: 'sp-other', dueDay: TODAY });
    current = 'call';
    addTask('a');
    await focus('a');
    expect(spBanner()).toMatchObject({ taskId: 'a', reason: 'other_task' });
    expect(current).toBe('call');
  });
});

describe('lifetime', () => {
  it('finishes Unplanned once nothing in it is open and reopens it the same day', async () => {
    addTask('a');
    await focus('a');
    addTask('b');
    await focus('b');
    const [group] = unplanned();
    await finish('a');
    expect(group.isDone).toBe(false);
    await finish('b');
    expect(group.isDone).toBe(true);

    addTask('c');
    await focus('c');
    expect(group.isDone).toBe(false);
    expect(parentOf('c')).toBe(group.id);
  });

  describe('after switching from grouping by project', () => {
    const projectTitle = () => store.projects[0].name;

    it("renames the project's group once it takes unplanned work", async () => {
      const group = spTask('group', { title: projectTitle() });
      setStore('projects', 0, 'superProductivityGroupTaskId', 'group');
      addTask('a');
      await focus('a');
      expect(parentOf('a')).toBe('group');
      expect(group.title).toBe(`Unplanned: ${projectTitle()}`);
    });

    it('keeps a name the user gave the group', async () => {
      const group = spTask('group', { title: 'My own name' });
      setStore('projects', 0, 'superProductivityGroupTaskId', 'group');
      addTask('a');
      await focus('a');
      expect(parentOf('a')).toBe('group');
      expect(group.title).toBe('My own name');
    });
  });

  it('starts a new Unplanned task when the last one was finished on an earlier day', async () => {
    spTask('old', { isDone: true, doneOn: NOW.getTime() - 86_400_000 });
    setStore('projects', 0, 'superProductivityGroupTaskId', 'old');
    addTask('a');
    await focus('a');
    expect(parentOf('a')).toBe(unplanned()[0].id);
    expect(tasks.get('old')?.isDone).toBe(true);
  });

  it('never finishes a planned block or takes it off Today', async () => {
    const block = spTask('block', { dueDay: TODAY });
    addTask('a');
    placeNewTaskInSp('a', 'block');
    await focus('a');
    setStore('tasks', 'a', 'collapsed', true);
    await settle();
    expect(block.dueDay).toBe(TODAY);
    setStore('tasks', 'a', 'collapsed', false);
    await finish('a');
    expect(block).toMatchObject({ isDone: false, dueDay: TODAY });
  });

  it('leaves a block on the later day the user moved it to', async () => {
    const block = spTask('block', { dueDay: TODAY });
    addTask('a');
    placeNewTaskInSp('a', 'block');
    await focus('a');
    await focus(null);
    block.dueDay = '2026-11-12';
    current = null;
    await focus('a');
    expect(current).toBe(linkOf('a')?.taskId);
    expect(block.dueDay).toBe('2026-11-12');
  });

  it('follows a subtask the user moved to another block', async () => {
    spTask('block', { dueDay: TODAY });
    addTask('a');
    await focus('a');
    await focus(null);
    const moved = tasks.get(linkOf('a')?.taskId ?? '');
    if (moved) moved.parentId = 'block';
    await focus('a');
    expect(linkOf('a')).toMatchObject({ groupTaskId: 'block', isPlannedBlock: true });
  });

  it('goes on in a block of today when a finished block was archived with an open task', async () => {
    spTask('block', { dueDay: TODAY });
    addTask('a');
    placeNewTaskInSp('a', 'block');
    await focus('a');
    await focus(null);
    const old = linkOf('a')?.taskId ?? '';
    tasks.delete('block');
    tasks.delete(old);
    current = null;
    await focus('a');
    expect(spBanner()).toBeNull();
    expect(linkOf('a')?.taskId).not.toBe(old);
    expect(parentOf('a')).toBe(unplanned()[0].id);
    expect(current).toBe(linkOf('a')?.taskId);
  });

  it('still asks when only the task itself is gone', async () => {
    spTask('block', { dueDay: TODAY });
    addTask('a');
    placeNewTaskInSp('a', 'block');
    await focus('a');
    await focus(null);
    tasks.delete(linkOf('a')?.taskId ?? '');
    current = null;
    await focus('a');
    expect(spBanner()).toMatchObject({ taskId: 'a', reason: 'missing' });
  });

  it('makes one Unplanned task for tasks started together', async () => {
    addTask('a');
    addTask('b');
    setStore('activeTaskId', 'a');
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    setStore('activeTaskId', 'b');
    await settle(SETTLE_MS);
    expect(unplanned()).toHaveLength(1);
  });
});

describe('started from Super Productivity', () => {
  it('keeps a subtask in its block and plans the block for today', async () => {
    const block = spTask('block', { dueDay: '2026-11-10' });
    spTask('sub', { title: 'Task a', parentId: 'block' });
    addTask('a');
    linkNewTaskToSp(
      'a',
      { taskId: 'sub', title: 'Task a', projectId: 'sp-proj', parentId: 'block' },
      'proj',
    );
    await settle();
    expect(linkOf('a')).toMatchObject({ groupTaskId: 'block', isPlannedBlock: true });
    expect(block.dueDay).toBe(TODAY);
    expect(current).toBe('sub');
  });
});
