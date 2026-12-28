// The canvas channels need a window with an ipcRenderer, so this runs in the
// client (happy-dom) config over the real store; only IPC and saving are mocked.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { reconcile } from 'solid-js/store';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { setStore, store } from './core';
import { startRemoteTaskHandlers } from './remoteTaskHandler';
import { sendPrompt } from './tasks';
import type { Agent, Task } from './types';
import { finishRequest } from './finish-request-state';
import { dismissFinishRequest } from './finish-requests';
import { visualizationOffer } from './visualization-offers';
import { projectChatDecision, resetProjectChatDecisions } from './project-chat-decision';
import { taskReportsText } from '../lib/project-chat-outbox';
import { projectSetupText } from '../lib/project-setup';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn() }));
vi.mock('./persistence', () => ({ saveState: vi.fn(async () => undefined) }));
vi.mock('./tasks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./tasks')>()),
  sendPrompt: vi.fn(async () => undefined),
}));

const tourCard = { label: 'KEY DECISION', title: 'One idea', body: 'Body text.' };
const tourPayload = { subject: 'the retry bug', gist: tourCard, cards: [tourCard] };

const listeners = new Map<string, (payload: unknown) => void>();
let stop: (() => void) | undefined;
const task: Task = {
  id: 'task',
  name: 'Task',
  projectId: 'project',
  branchName: 'task/test',
  worktreePath: '/tmp/task',
  agentIds: ['agent'],
  shellAgentIds: [],
  notes: '',
  lastPrompt: '',
  gitIsolation: 'worktree',
};

beforeEach(() => {
  Object.assign(window, {
    electron: {
      ipcRenderer: {
        on: (channel: string, cb: (payload: unknown) => void) => {
          listeners.set(channel, cb);
          return () => listeners.delete(channel);
        },
      },
    },
  });
  setStore('tasks', reconcile({ task: { ...task }, closing: { ...task, id: 'closing' } }));
  setStore('tasks', 'closing', 'closingStatus', 'closing');
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockResolvedValue(undefined);
  stop = startRemoteTaskHandlers();
});
afterEach(() => {
  stop?.();
  // Stopping must unsubscribe every channel it registered.
  expect(listeners.size).toBe(0);
});

/** Sends one request and returns the reply the main process would forward. */
async function request(channel: string, payload: Record<string, unknown>) {
  vi.mocked(invoke).mockClear();
  listeners.get(channel)?.({ reqId: 'req', ...payload });
  await Promise.resolve();
  await Promise.resolve();
  const reply = vi.mocked(invoke).mock.calls.find(([c]) => c === IPC.Remote_RendererReply);
  return reply?.[1] as { ok: boolean; data?: unknown; error?: string } | undefined;
}

const canvasChannels = [
  { channel: IPC.MCP_ReadMindMapRequest, payload: {} },
  {
    channel: IPC.MCP_UpdateMindMapRequest,
    payload: { update: { expectedRevision: 0, operations: [] } },
  },
  { channel: IPC.MCP_ReadReasoningRequest, payload: {} },
  {
    channel: IPC.MCP_UpdateReasoningRequest,
    payload: { update: { runId: 'run', expectedRevision: 1, operations: [] } },
  },
  { channel: IPC.MCP_OpenCanvasRequest, payload: { view: 'mindmap' } },
  { channel: IPC.MCP_PublishTourRequest, payload: { payload: tourPayload } },
  {
    channel: IPC.MCP_VisualizationOfferRequest,
    payload: { offer: { name: 'Rain radar', html: '<p>rain</p>' } },
  },
  { channel: IPC.MCP_FinishRequest, payload: { input: {} } },
];

it.each(canvasChannels)(
  'rejects unknown, inherited, and closing task IDs with a plain message: $channel',
  async ({ channel, payload }) => {
    for (const taskId of ['missing', '__proto__', 'constructor', 'closing']) {
      const reply = await request(channel, { taskId, ...payload });
      expect(reply?.ok).toBe(false);
      expect(reply?.error).toBe('Task not available.');
    }
    expect(Object.hasOwn(store.tasks, '__proto__')).toBe(false);
    expect(Object.hasOwn(Object.prototype, 'mindMap')).toBe(false);
    expect(store.tasks.task.mindMap).toBeUndefined();
  },
);

it('reports a stale mind map revision without the Error prefix and keeps the map', async () => {
  const read = await request(IPC.MCP_ReadMindMapRequest, { taskId: 'task' });
  expect(read?.ok).toBe(true);
  const map = read?.data as { revision: number; records: Array<{ id: string }> };
  const parent = map.records[0].id;
  const insert = {
    type: 'insert',
    node: { id: 'child', parent, title: 'Child', detail: '' },
  };
  const stale = await request(IPC.MCP_UpdateMindMapRequest, {
    taskId: 'task',
    update: { expectedRevision: map.revision + 1, operations: [insert] },
  });
  expect(stale?.ok).toBe(false);
  expect(stale?.error).toMatch(/changed\. Read it again/i);
  expect(stale?.error?.startsWith('Error:')).toBe(false);
  expect(store.tasks.task.mindMap?.records.some((record) => record.id === 'child')).toBe(false);
  const fresh = await request(IPC.MCP_UpdateMindMapRequest, {
    taskId: 'task',
    update: { expectedRevision: map.revision, operations: [insert] },
  });
  expect(fresh?.ok).toBe(true);
  expect(store.tasks.task.mindMap?.records.some((record) => record.id === 'child')).toBe(true);
});

it('publishes an agent tour for a known task and bumps its revision', async () => {
  const first = await request(IPC.MCP_PublishTourRequest, {
    taskId: 'task',
    payload: tourPayload,
  });
  expect(first).toEqual({ reqId: 'req', ok: true, data: { ok: true }, error: undefined });
  expect(store.tasks.task.agentTour).toEqual({ revision: 1, payload: tourPayload });
  const second = await request(IPC.MCP_PublishTourRequest, {
    taskId: 'task',
    payload: { ...tourPayload, subject: 'another topic' },
  });
  expect(second?.ok).toBe(true);
  expect(store.tasks.task.agentTour?.revision).toBe(2);
  const invalid = await request(IPC.MCP_PublishTourRequest, {
    taskId: 'task',
    payload: { ...tourPayload, gist: 'text' },
  });
  expect(invalid?.ok).toBe(false);
  expect(invalid?.error).toBe('gist must be an object.');
  expect(store.tasks.task.agentTour?.revision).toBe(2);
});

it('holds an agent’s visualization for the user instead of adding it', async () => {
  const offer = { name: 'Rain radar', html: '<p>rain</p>' };
  const reply = await request(IPC.MCP_VisualizationOfferRequest, { taskId: 'task', offer });
  expect(reply).toMatchObject({ ok: true, data: { status: 'waiting', name: 'Rain radar' } });
  expect(visualizationOffer('task')).toMatchObject(offer);
  expect(store.visualizations.map((page) => page.name)).not.toContain('Rain radar');
});

it('holds an agent’s finish request for the user’s click, or says why it is refused', async () => {
  const scan = { headSha: 'abc1234def', dirty: false, files: [{ path: 'a.ts' }], flags: [] };
  vi.mocked(invoke).mockImplementation(async (channel) =>
    channel === IPC.GetChangeScan
      ? scan
      : channel === IPC.GetWorktreeStatus
        ? { has_uncommitted_changes: scan.dirty, head_sha: scan.headSha }
        : undefined,
  );
  const replyTo = async (taskId: string) => {
    vi.mocked(invoke).mockClear();
    listeners.get(IPC.MCP_FinishRequest)?.({ reqId: 'req', taskId, input: { closes: [12] } });
    await vi.waitFor(() =>
      expect(vi.mocked(invoke).mock.calls.some(([c]) => c === IPC.Remote_RendererReply)).toBe(true),
    );
    return vi.mocked(invoke).mock.calls.find(([c]) => c === IPC.Remote_RendererReply)?.[1];
  };
  expect(await replyTo('task')).toMatchObject({ ok: true, data: { status: 'ready' } });
  expect(finishRequest('task')).toMatchObject({ headSha: 'abc1234def', closes: [12] });
  dismissFinishRequest('task');
  scan.dirty = true;
  expect(await replyTo('task')).toMatchObject({
    ok: false,
    error: expect.stringMatching(/^The worktree has uncommitted or untracked changes/),
  });
  expect(finishRequest('task')).toBeUndefined();
});

it('opens a canvas view for a known task only', async () => {
  const opened = await request(IPC.MCP_OpenCanvasRequest, { taskId: 'task', view: 'reasoning' });
  expect(opened).toEqual({ reqId: 'req', ok: true, data: { ok: true }, error: undefined });
  expect(store.tasks.task.canvasActiveTab).toBe('reasoning');
  const invalid = await request(IPC.MCP_OpenCanvasRequest, { taskId: 'task', view: 'browser' });
  expect(invalid?.ok).toBe(false);
  expect(typeof invalid?.error).toBe('string');
});

it('adds a task created from a phone without taking focus from the active task', async () => {
  const agentDef = {
    id: 'claude',
    name: 'Claude',
    command: 'claude',
    args: [],
    resume_args: [],
    skip_permissions_args: [],
    description: '',
  };
  setStore('projects', [
    {
      id: 'project',
      name: 'Project',
      path: '/tmp/project',
      color: '',
      defaultBaseBranch: 'main',
      extraFolders: ['/tmp/api'],
    },
  ]);
  setStore('availableAgents', [agentDef]);
  setStore('taskOrder', ['task']);
  setStore('activeTaskId', 'task');
  setStore('activeAgentId', 'agent');
  vi.mocked(invoke).mockImplementation(async (channel: string) => {
    if (channel === IPC.GetGitignoredDirs) return [];
    if (channel === IPC.CreateTask)
      return { id: 'phone-task', branch_name: 'task/phone', worktree_path: '/tmp/phone' };
    return undefined;
  });

  listeners.get(IPC.Remote_CreateTaskRequest)?.({
    reqId: 'req',
    projectId: 'project',
    name: 'From phone',
    prompt: 'Do it',
  });
  await vi.waitFor(() =>
    expect(vi.mocked(invoke)).toHaveBeenCalledWith(
      IPC.Remote_RendererReply,
      expect.objectContaining({ ok: true, data: { taskId: 'phone-task' } }),
    ),
  );

  expect(store.taskOrder).toContain('phone-task');
  expect(store.activeTaskId).toBe('task');
  expect(store.activeAgentId).toBe('agent');
  // The phone has no box to untick, so it gets what New task offers ticked.
  expect(store.tasks['phone-task']?.extraFolders).toEqual(['/tmp/api']);
});

it('creates an agent-requested independent task with the creator agent and sandbox', async () => {
  const agentDef = {
    id: 'codex',
    name: 'Codex',
    command: 'codex',
    args: ['--model', 'gpt-5'],
    resume_args: [],
    skip_permissions_args: [],
    description: '',
  };
  setStore('projects', [
    { id: 'project', name: 'Project', path: '/tmp/project', color: '', defaultBaseBranch: 'main' },
  ]);
  setStore('agents', 'agent', {
    id: 'agent',
    taskId: 'task',
    def: agentDef,
    resumed: false,
    status: 'running',
    exitCode: null,
  });
  setStore('tasks', 'task', { dockerMode: true, dockerImage: 'sandbox:1' });
  setStore('taskOrder', ['task']);
  setStore('activeTaskId', 'task');
  vi.mocked(invoke).mockImplementation(async (channel: string) => {
    if (channel === IPC.GetGitignoredDirs) return [];
    if (channel === IPC.CreateTask)
      return { id: 'sibling', branch_name: 'task/sibling', worktree_path: '/tmp/sibling' };
    return undefined;
  });

  const reply = await phoneRequest(IPC.MCP_CreateIndependentTaskRequest, {
    creatorTaskId: 'task',
    // Longer than a proposal card allows; only Project chat's tasks become cards.
    name: `Sibling ${'with a long name '.repeat(6)}`,
    prompt: 'Fix the unrelated bug',
    requestId: 'r1',
    launchId: 'launch-1',
  });

  expect(reply).toMatchObject({ ok: true, data: { taskId: 'sibling' } });
  expect(vi.mocked(invoke)).toHaveBeenCalledWith(IPC.DelegationRequest, {
    action: 'assertIndependentLaunch',
    launchId: 'launch-1',
    taskId: 'sibling',
  });
  const sibling = store.tasks.sibling;
  expect(sibling).toMatchObject({
    projectId: 'project',
    initialPrompt: 'Fix the unrelated bug',
    dockerMode: true,
    dockerImage: 'sandbox:1',
    skipPermissions: false,
  });
  expect(sibling?.coordinatedBy).toBeUndefined();
  // Saved with the task, so the creator's cap and follow-ups survive a restart.
  expect(sibling?.createdByTaskId).toBe('task');
  expect(store.agents[sibling?.agentIds[0] ?? '']?.def).toMatchObject({ id: 'codex' });
  expect(store.activeTaskId).toBe('task');

  vi.mocked(invoke).mockClear();
  const missing = await phoneRequest(IPC.MCP_CreateIndependentTaskRequest, {
    creatorTaskId: '__proto__',
    name: 'Sibling',
    prompt: 'Fix it',
  });
  expect(missing).toMatchObject({ ok: false, error: 'Creating task not found' });
});

it('starts an agent’s task in another project the user allowed', async () => {
  setStore('projects', [
    { id: 'project', name: 'Project', path: '/tmp/project', color: '', defaultBaseBranch: 'main' },
    { id: 'other', name: 'Other', path: '/tmp/other', color: '', defaultBaseBranch: 'main' },
  ]);
  setStore('agents', 'agent', {
    id: 'agent',
    taskId: 'task',
    def: {
      id: 'claude',
      name: 'Claude',
      command: 'claude',
      args: [],
      resume_args: [],
      skip_permissions_args: [],
      description: '',
    },
    resumed: false,
    status: 'running',
    exitCode: null,
  });
  vi.mocked(invoke).mockImplementation(async (channel: string) => {
    if (channel === IPC.GetGitignoredDirs) return [];
    if (channel === IPC.CreateTask)
      return { id: 'elsewhere', branch_name: 'task/fix', worktree_path: '/tmp/fix' };
    return undefined;
  });
  // The user let this agent hand on skipped prompts in its own project only.
  setStore('tasks', 'task', 'propagateSkipPermissions', true);

  const reply = await phoneRequest(IPC.MCP_CreateIndependentTaskRequest, {
    creatorTaskId: 'task',
    name: 'Fix it',
    prompt: 'Fix the bug over there',
    projectId: 'other',
    launchId: 'launch-1',
  });

  expect(reply).toMatchObject({ ok: true, data: { taskId: 'elsewhere' } });
  expect(vi.mocked(invoke)).toHaveBeenCalledWith(
    IPC.CreateTask,
    expect.objectContaining({ projectRoot: '/tmp/other' }),
  );
  expect(store.tasks.elsewhere).toMatchObject({
    projectId: 'other',
    createdByTaskId: 'task',
    skipPermissions: false,
  });

  // A task in the creator's own project still inherits the skipped prompts.
  vi.mocked(invoke).mockClear();
  vi.mocked(invoke).mockImplementation(async (channel: string) => {
    if (channel === IPC.GetGitignoredDirs) return [];
    if (channel === IPC.CreateTask)
      return { id: 'nearby', branch_name: 'task/near', worktree_path: '/tmp/near' };
    return undefined;
  });
  const own = await phoneRequest(IPC.MCP_CreateIndependentTaskRequest, {
    creatorTaskId: 'task',
    name: 'Near',
    prompt: 'Fix the bug here',
    launchId: 'launch-own',
  });
  expect(own).toMatchObject({ ok: true, data: { taskId: 'nearby' } });
  expect(store.tasks.nearby).toMatchObject({ projectId: 'project', skipPermissions: true });

  vi.mocked(invoke).mockClear();
  const gone = await phoneRequest(IPC.MCP_CreateIndependentTaskRequest, {
    creatorTaskId: 'task',
    name: 'Fix it',
    prompt: 'Fix',
    projectId: 'removed',
    launchId: 'launch-2',
  });
  expect(gone).toMatchObject({ ok: false, error: 'Project not found' });

  // Without a worktree the agent would work straight in the other project's folder.
  setStore('projects', 1, 'isGitRepo', false);
  vi.mocked(invoke).mockClear();
  const plain = await phoneRequest(IPC.MCP_CreateIndependentTaskRequest, {
    creatorTaskId: 'task',
    name: 'Fix it',
    prompt: 'Fix',
    projectId: 'other',
    launchId: 'launch-3',
  });
  expect(plain).toMatchObject({ ok: false, error: expect.stringContaining('Git worktree') });
  expect(vi.mocked(invoke)).not.toHaveBeenCalledWith(IPC.CreateTask, expect.anything());
});

it('runs an agent’s task in another project in that project’s own Docker image once built', async () => {
  setStore('projects', [
    { id: 'project', name: 'Project', path: '/tmp/project', color: '', defaultBaseBranch: 'main' },
    { id: 'other', name: 'Other', path: '/tmp/other', color: '', defaultBaseBranch: 'main' },
  ]);
  setStore('agents', 'agent', {
    id: 'agent',
    taskId: 'task',
    def: {
      id: 'claude',
      name: 'Claude',
      command: 'claude',
      args: [],
      resume_args: [],
      skip_permissions_args: [],
      description: '',
    },
    resumed: false,
    status: 'running',
    exitCode: null,
  });
  setStore('tasks', 'task', { dockerMode: true, dockerSource: 'custom', dockerImage: 'sandbox:1' });
  const own = {
    dockerfilePath: '/tmp/other/.parallel-code/Dockerfile',
    imageTag: 'parallel-code-project:lib',
    buildContext: '/tmp/other',
  };
  let built: boolean | Error = true;
  const create = async (id: string, projectId?: string) => {
    vi.mocked(invoke).mockClear();
    vi.mocked(invoke).mockImplementation(async (channel: string, args?: unknown) => {
      if (channel === IPC.GetGitignoredDirs) return [];
      if (channel === IPC.CreateTask)
        return { id, branch_name: `task/${id}`, worktree_path: `/tmp/${id}` };
      if (channel === IPC.ResolveProjectDockerfile)
        return (args as { projectRoot: string }).projectRoot === '/tmp/other' ? own : null;
      if (channel === IPC.CheckDockerImageExists) {
        if (built instanceof Error) throw built;
        return built;
      }
      return undefined;
    });
    const reply = await phoneRequest(IPC.MCP_CreateIndependentTaskRequest, {
      creatorTaskId: 'task',
      name: `Fix ${id}`,
      prompt: 'Fix the bug over there',
      ...(projectId && { projectId }),
      launchId: `launch-${id}`,
    });
    expect(reply).toMatchObject({ ok: true, data: { taskId: id } });
    return store.tasks[id];
  };

  // The check the New task panel runs: the image must match the Dockerfile as it is now.
  expect(await create('built', 'other')).toMatchObject({
    dockerMode: true,
    dockerSource: 'project',
    dockerImage: 'parallel-code-project:lib',
  });
  expect(vi.mocked(invoke)).toHaveBeenCalledWith(IPC.CheckDockerImageExists, {
    image: 'parallel-code-project:lib',
    dockerfilePath: '/tmp/other/.parallel-code/Dockerfile',
  });

  // Only the user builds images, so until then the task keeps the creator's.
  const creators = { dockerMode: true, dockerSource: 'custom', dockerImage: 'sandbox:1' };
  built = false;
  expect(await create('unbuilt', 'other')).toMatchObject(creators);
  built = new Error('docker is not running');
  expect(await create('unknown', 'other')).toMatchObject(creators);

  // Its own project never changes image, and a creator on the host stays on the host.
  built = true;
  expect(await create('nearby')).toMatchObject(creators);
  expect(vi.mocked(invoke)).not.toHaveBeenCalledWith(
    IPC.ResolveProjectDockerfile,
    expect.anything(),
  );
  setStore('tasks', 'task', { dockerMode: false });
  const onHost = await create('host', 'other');
  expect(onHost?.dockerMode).toBeFalsy();
  expect(vi.mocked(invoke)).not.toHaveBeenCalledWith(
    IPC.ResolveProjectDockerfile,
    expect.anything(),
  );
});

it('starts Project chat’s task from a plan card only when the board has the card', async () => {
  setStore('projects', [
    { id: 'project', name: 'Project', path: '/tmp/project', color: '', defaultBaseBranch: 'main' },
  ]);
  setStore('agents', 'agent', {
    id: 'agent',
    taskId: 'task',
    def: {
      id: 'claude',
      name: 'Claude',
      command: 'claude',
      args: [],
      resume_args: [],
      skip_permissions_args: [],
      description: '',
    },
    resumed: false,
    status: 'running',
    exitCode: null,
  });
  const chat = 'kanban-agent-project';
  const lastPrompt = 'Start the login card';
  setStore('tasks', chat, { ...task, id: chat, taskSuggestions: [], lastPrompt });
  let board = '# Kanban\n\n## Backlog\n\n- Login flow\n\n## In progress\n\n## Done\n';
  vi.mocked(invoke).mockImplementation(async (channel: string, args?: unknown) => {
    if (channel === IPC.GetGitignoredDirs) return [];
    if (channel === IPC.ReadKanbanBoard) return board;
    if (channel === IPC.WriteKanbanBoard) board = (args as { content: string }).content;
    if (channel === IPC.CreateTask)
      return { id: 'from-card', branch_name: 'task/login', worktree_path: '/tmp/login' };
    return undefined;
  });

  const missing = await phoneRequest(IPC.MCP_CreateIndependentTaskRequest, {
    creatorTaskId: chat,
    name: 'Signup',
    prompt: 'Build signup',
    card: 'Signup flow',
    requestId: 'r1',
    launchId: 'launch-1',
  });
  expect(missing).toMatchObject({ ok: false, error: expect.stringContaining('No card titled') });
  expect(vi.mocked(invoke)).not.toHaveBeenCalledWith(IPC.CreateTask, expect.anything());

  vi.mocked(invoke).mockClear();
  const reply = await phoneRequest(IPC.MCP_CreateIndependentTaskRequest, {
    creatorTaskId: chat,
    name: 'Login',
    prompt: 'Fix the login flow',
    card: 'Login flow',
    requestId: 'r2',
    launchId: 'launch-2',
  });
  expect(reply).toMatchObject({ ok: true, data: { taskId: 'from-card' } });
  // Linked as starting it from the card would: its branch under the card, now In progress.
  expect(board).toContain('## In progress\n\n- [ ] Login flow\n  branch: `task/login`');
});

it('starts or proposes Project chat’s task with the model asked for, and never with another', async () => {
  setStore('projects', [
    { id: 'project', name: 'Project', path: '/tmp/project', color: '', defaultBaseBranch: 'main' },
  ]);
  setStore('agents', 'agent', {
    id: 'agent',
    taskId: 'task',
    def: {
      id: 'claude',
      name: 'Claude',
      command: 'claude',
      args: [],
      resume_args: [],
      skip_permissions_args: [],
      description: '',
    },
    resumed: false,
    status: 'running',
    exitCode: null,
  });
  const chat = 'kanban-agent-project';
  const lastPrompt = 'Fix the login flow with the small model';
  setStore('tasks', chat, { ...task, id: chat, taskSuggestions: [], lastPrompt });
  vi.mocked(invoke).mockImplementation(async (channel: string) => {
    if (channel === IPC.GetGitignoredDirs) return [];
    if (channel === IPC.CreateTask)
      return { id: 'small', branch_name: 'task/small', worktree_path: '/tmp/small' };
    return undefined;
  });
  const work = { creatorTaskId: chat, name: 'Fix auth', prompt: 'Fix the login flow' };

  const unknown = await phoneRequest(IPC.MCP_CreateIndependentTaskRequest, {
    ...work,
    model: 'gpt-5',
    requestId: 'r1',
    launchId: 'launch-1',
  });
  expect(unknown).toMatchObject({
    ok: false,
    error: 'Claude has no model “gpt-5”. Valid models: fable, opus, sonnet, haiku.',
  });
  expect(vi.mocked(invoke)).not.toHaveBeenCalledWith(IPC.CreateTask, expect.anything());

  vi.mocked(invoke).mockClear();
  const started = await phoneRequest(IPC.MCP_CreateIndependentTaskRequest, {
    ...work,
    model: 'haiku',
    effort: 'low',
    requestId: 'r2',
    launchId: 'launch-2',
  });
  expect(started).toMatchObject({ ok: true, data: { taskId: 'small' } });
  const agentId = store.tasks.small?.agentIds[0] ?? '';
  expect(store.agents[agentId]?.def.args).toEqual(['--model', 'haiku', '--effort', 'low']);

  vi.mocked(invoke).mockClear();
  const proposed = await phoneRequest(IPC.MCP_TaskProposalRequest, {
    ...work,
    action: 'propose',
    model: 'opus',
    effort: 'high',
    requestId: 'r3',
  });
  expect(proposed).toMatchObject({ ok: true, data: { status: 'awaiting_approval' } });
  expect(store.tasks[chat].taskSuggestions).toMatchObject([
    { modelChoice: { provider: 'claude', model: 'opus', effort: 'high' } },
  ]);
});

it('holds back what Project chat adds after a report, until the user tells it to start', async () => {
  setStore('projects', [
    { id: 'project', name: 'Project', path: '/tmp/project', color: '', defaultBaseBranch: 'main' },
  ]);
  setStore('agents', 'agent', {
    id: 'agent',
    taskId: 'task',
    def: { id: 'claude', name: 'Claude', command: 'claude', args: [], resume_args: [] },
    status: 'running',
  } as unknown as Agent);
  const chat = 'kanban-agent-project';
  const report = { key: 'task:a', taskId: 'a', name: 'Docs', event: 'failed', at: '' } as const;
  const lastPrompt = taskReportsText([report]);
  setStore('tasks', chat, { ...task, id: chat, taskSuggestions: [], lastPrompt });
  const created: unknown[] = [];
  vi.mocked(invoke).mockImplementation(async (channel: string, args?: unknown) => {
    if (channel === IPC.GetGitignoredDirs) return [];
    if (channel === IPC.CreateTask) {
      created.push(args);
      return { id: 'fixed', branch_name: 'task/fix', worktree_path: '/tmp/fix' };
    }
    return undefined;
  });
  const create = (requestId: string, work: Record<string, unknown>) => {
    vi.mocked(invoke).mockClear();
    return phoneRequest(IPC.MCP_CreateIndependentTaskRequest, {
      creatorTaskId: chat,
      name: 'Fix the docs build',
      requestId,
      launchId: `launch-${requestId}`,
      ...work,
    });
  };

  expect(await create('r1', { prompt: 'Fix the docs build.' })).toMatchObject({
    ok: true,
    data: { proposal: { status: 'awaiting_approval' } },
  });
  expect(created).toHaveLength(0);

  setStore('tasks', chat, 'lastPrompt', 'ok, start that one');
  expect(await create('r2', {})).toMatchObject({ ok: true, data: { taskId: 'fixed' } });
  expect(created).toHaveLength(1);
  expect(store.tasks.fixed).toMatchObject({
    name: 'Fix the docs build',
    initialPrompt: 'Fix the docs build.',
    createdByTaskId: chat,
  });
  expect(store.tasks[chat]?.taskSuggestions).toMatchObject([
    { status: 'started', startedTaskId: 'fixed' },
  ]);

  // Nothing waits under that name any more, and there is no prompt to start a new task with.
  expect(await create('r3', {})).toMatchObject({
    ok: false,
    error: expect.stringContaining('No single proposal named “Fix the docs build” waits'),
  });
  expect(created).toHaveLength(1);
});

it('changes the model on a waiting card instead of starting its task beside it', async () => {
  setStore('projects', [{ id: 'project', name: 'Project', path: '/tmp/project', color: '' }]);
  setStore('agents', 'agent', {
    id: 'agent',
    taskId: 'task',
    def: { id: 'claude', name: 'Claude', command: 'claude', args: [], resume_args: [] },
  } as unknown as Agent);
  const chat = 'kanban-agent-project';
  setStore('tasks', chat, { ...task, id: chat, taskSuggestions: [] });
  const work = { creatorTaskId: chat, name: 'Fix auth', prompt: 'Fix the login flow' };
  const proposed = await phoneRequest(IPC.MCP_TaskProposalRequest, {
    ...work,
    action: 'propose',
    requestId: 'r1',
  });
  vi.mocked(invoke).mockClear();

  // Also where confirming is off, as the user has yet to answer the card.
  setStore('projects', 0, 'projectChat', { confirmTasks: false });
  const reply = await phoneRequest(IPC.MCP_CreateIndependentTaskRequest, {
    ...work,
    model: 'haiku',
    requestId: 'r2',
    launchId: 'launch-1',
  });
  expect(proposed).toMatchObject({ ok: true, data: { status: 'awaiting_approval' } });
  const { proposalId } = proposed.data as { proposalId: string };
  expect(reply).toMatchObject({
    ok: true,
    data: { proposal: { status: 'awaiting_approval', proposalId, model: 'haiku' } },
  });
  expect(vi.mocked(invoke)).not.toHaveBeenCalledWith(IPC.CreateTask, expect.anything());
  expect(store.tasks[chat].taskSuggestions).toHaveLength(1);
});

it('answers for a request Project chat proposed before a restart instead of starting it', async () => {
  setStore('projects', [{ id: 'project', name: 'Project', path: '/tmp/project', color: '' }]);
  const chat = 'kanban-agent-project';
  setStore('tasks', chat, {
    ...task,
    id: chat,
    taskSuggestions: [
      {
        id: 'suggestion_abcd1234',
        title: 'Fix auth',
        tldr: '',
        prompt: '',
        createdAt: 1,
        status: 'dismissed',
        answeredAt: 2,
        requestId: 'r1',
      },
    ],
  });
  vi.mocked(invoke).mockClear();

  const reply = await phoneRequest(IPC.MCP_CreateIndependentTaskRequest, {
    creatorTaskId: chat,
    name: 'Fix auth',
    prompt: 'Fix the login flow',
    requestId: 'r1',
    launchId: 'launch-1',
  });
  expect(reply).toMatchObject({
    ok: true,
    data: { proposal: { status: 'dismissed', proposalId: 'suggestion_abcd1234' } },
  });
  expect(vi.mocked(invoke)).not.toHaveBeenCalledWith(IPC.CreateTask, expect.anything());
});

it('leaves a card for a task Project chat creates during a setup, until the next message', async () => {
  setStore('projects', [
    { id: 'project', name: 'Project', path: '/tmp/project', color: '', defaultBaseBranch: 'main' },
  ]);
  setStore('agents', 'agent', {
    id: 'agent',
    taskId: 'task',
    def: {
      id: 'codex',
      name: 'Codex',
      command: 'codex',
      args: [],
      resume_args: [],
      skip_permissions_args: [],
      description: '',
    },
    resumed: false,
    status: 'running',
    exitCode: null,
  });
  const chat = 'kanban-agent-project';
  setStore('tasks', chat, {
    ...task,
    id: chat,
    taskSuggestions: [],
    lastPrompt: projectSetupText([]),
  });
  vi.mocked(invoke).mockImplementation(async (channel: string) => {
    if (channel === IPC.GetGitignoredDirs) return [];
    if (channel === IPC.CreateTask)
      return { id: 'started', branch_name: 'task/started', worktree_path: '/tmp/started' };
    return undefined;
  });
  const create = (requestId: string, name: string) =>
    phoneRequest(IPC.MCP_CreateIndependentTaskRequest, {
      creatorTaskId: chat,
      name,
      prompt: `${name}.`,
      requestId,
      launchId: `launch-${requestId}`,
    });

  const waiting = await create('r1', 'Test the parser');
  expect(waiting).toMatchObject({
    ok: true,
    data: { proposal: { status: 'awaiting_approval' } },
  });
  expect(vi.mocked(invoke)).not.toHaveBeenCalledWith(IPC.CreateTask, expect.anything());
  expect(store.tasks[chat]?.taskSuggestions).toMatchObject([
    { title: 'Test the parser', status: 'pending', requestId: 'r1' },
  ]);

  setStore('tasks', chat, 'lastPrompt', 'Update the README too.');
  vi.mocked(invoke).mockClear();
  expect(await create('r2', 'Update the README')).toMatchObject({
    ok: true,
    data: { taskId: 'started' },
  });
});

it('keeps the other project Project chat proposes a task in on its card', async () => {
  setStore('projects', [
    { id: 'project', name: 'Project', path: '/tmp/project', color: '' },
    { id: 'other', name: 'Other', path: '/tmp/other', color: '' },
  ]);
  const chat = 'kanban-agent-project';
  setStore('tasks', chat, { ...task, id: chat, taskSuggestions: [] });

  const reply = await phoneRequest(IPC.MCP_TaskProposalRequest, {
    action: 'propose',
    creatorTaskId: chat,
    requestId: 'r1',
    name: 'Fix auth',
    prompt: 'Fix the login flow',
    projectId: 'other',
  });
  expect(reply).toMatchObject({ ok: true, data: { status: 'awaiting_approval' } });
  expect(store.tasks[chat].taskSuggestions).toMatchObject([
    { title: 'Fix auth', projectId: 'other' },
  ]);
  vi.mocked(invoke).mockClear();
  const bad = await phoneRequest(IPC.MCP_TaskProposalRequest, {
    action: 'propose',
    creatorTaskId: chat,
    requestId: 'r2',
    name: 'Fix auth',
    prompt: 'Fix',
    projectId: 7,
  });
  expect(bad).toMatchObject({ ok: false, error: 'Invalid proposal request' });
});

it('brings an agent-requested worktree back as a background task resuming its session', async () => {
  const claude = {
    id: 'claude-code',
    name: 'Claude',
    command: 'claude',
    args: [],
    resume_args: [],
    skip_permissions_args: [],
    description: '',
  };
  const lost = '/tmp/project/.worktrees/task/lost';
  const sessionId = '240604e8-6d6c-43ce-9178-6d63236f39a9';
  setStore('projects', [{ id: 'project', name: 'Project', path: '/tmp/project', color: '' }]);
  setStore('agents', 'agent', {
    id: 'agent',
    taskId: 'task',
    def: claude,
    resumed: false,
    status: 'running',
    exitCode: null,
  });
  setStore('taskOrder', ['task']);
  setStore('activeTaskId', 'task');
  vi.mocked(invoke).mockImplementation(async (channel: string) => {
    if (channel === IPC.ListImportableWorktrees)
      return [
        {
          path: lost,
          branch_name: 'task/lost',
          has_committed_changes: true,
          has_uncommitted_changes: false,
          app_created: true,
        },
      ];
    if (channel === IPC.ListSessions)
      return [{ id: sessionId, agent: 'claude', cwd: lost, updatedAt: 1 }];
    return undefined;
  });

  const reply = await phoneRequest(IPC.MCP_ImportWorktreeRequest, {
    creatorTaskId: 'task',
    path: lost,
    cleanupOnClose: false,
  });

  expect(reply).toMatchObject({ ok: true, data: { resumedSessionId: sessionId } });
  const taskId = (reply.data as { taskId: string }).taskId;
  const imported = store.tasks[taskId];
  expect(imported).toMatchObject({ worktreePath: lost, externalWorktree: true });
  expect(store.agents[imported?.agentIds[0] ?? '']).toMatchObject({ resumed: true });
  expect(store.activeTaskId).toBe('task');

  vi.mocked(invoke).mockClear();
  const again = await phoneRequest(IPC.MCP_ImportWorktreeRequest, {
    creatorTaskId: 'task',
    path: lost,
    cleanupOnClose: false,
  });
  expect(again).toMatchObject({
    ok: false,
    error: expect.stringContaining('This project has none'),
  });
});

it('removes the new worktree and starts no agent when the launch is refused', async () => {
  const agentDef = {
    id: 'codex',
    name: 'Codex',
    command: 'codex',
    args: [],
    resume_args: [],
    skip_permissions_args: [],
    description: '',
  };
  setStore('projects', [
    { id: 'project', name: 'Project', path: '/tmp/project', color: '', defaultBaseBranch: 'main' },
  ]);
  setStore('agents', 'agent', {
    id: 'agent',
    taskId: 'task',
    def: agentDef,
    resumed: false,
    status: 'running',
    exitCode: null,
  });
  vi.mocked(invoke).mockImplementation(async (channel: string, args?: unknown) => {
    if (channel === IPC.GetGitignoredDirs) return [];
    if (channel === IPC.CreateTask)
      return { id: 'refused', branch_name: 'task/refused', worktree_path: '/tmp/refused' };
    if (
      channel === IPC.DelegationRequest &&
      (args as { action?: string }).action === 'assertIndependentLaunch'
    )
      throw new Error('Task creation is paused. Resume it in Parallel Code.');
    return undefined;
  });

  const reply = await phoneRequest(IPC.MCP_CreateIndependentTaskRequest, {
    creatorTaskId: 'task',
    name: 'Refused',
    prompt: 'Do it',
    launchId: 'launch-2',
  });

  expect(reply).toMatchObject({ ok: false, error: expect.stringContaining('paused') });
  expect(store.tasks.refused).toBeUndefined();
  expect(vi.mocked(invoke)).toHaveBeenCalledWith(
    IPC.DeleteTask,
    expect.objectContaining({
      taskId: 'refused',
      branchName: 'task/refused',
      deleteBranch: true,
      worktreePath: '/tmp/refused',
    }),
  );
  expect(vi.mocked(invoke)).not.toHaveBeenCalledWith(
    IPC.DelegationRequest,
    expect.objectContaining({ action: 'register' }),
  );
});

const phoneAgents = [
  {
    id: 'claude',
    name: 'Claude',
    command: 'claude',
    args: ['--model', 'sonnet'],
    resume_args: ['--continue'],
    skip_permissions_args: [],
    description: '',
  },
  {
    id: 'codex',
    name: 'Codex',
    command: '/usr/bin/codex',
    args: [],
    resume_args: [],
    skip_permissions_args: [],
    description: '',
  },
  {
    id: 'gemini',
    name: 'Gemini',
    command: 'gemini',
    args: [],
    resume_args: [],
    skip_permissions_args: [],
    description: '',
  },
  {
    id: 'missing',
    name: 'Missing',
    command: 'missing',
    args: [],
    resume_args: [],
    skip_permissions_args: [],
    description: '',
    available: false,
  },
];

function mockPhoneTaskIpc() {
  setStore('projects', [
    { id: 'project', name: 'Project', path: '/tmp/project', color: '', defaultBaseBranch: 'main' },
  ]);
  setStore('availableAgents', phoneAgents);
  setStore('lastAgentId', 'codex');
  vi.mocked(invoke).mockImplementation(async (channel: string) => {
    if (channel === IPC.ListCodexModels) return [{ slug: 'gpt-5', displayName: 'GPT-5' }];
    if (channel === IPC.GetGitignoredDirs) return [];
    if (channel === IPC.CreateTask)
      return { id: 'phone-task', branch_name: 'task/phone', worktree_path: '/tmp/phone' };
    return undefined;
  });
}

/** Sends a phone request and waits for the reply the main process would forward. */
async function phoneRequest(channel: string, payload: Record<string, unknown>) {
  listeners.get(channel)?.({ reqId: 'req', ...payload });
  await vi.waitFor(() =>
    expect(vi.mocked(invoke)).toHaveBeenCalledWith(IPC.Remote_RendererReply, expect.anything()),
  );
  const reply = vi.mocked(invoke).mock.calls.find(([c]) => c === IPC.Remote_RendererReply);
  return reply?.[1] as { ok: boolean; data?: unknown; error?: string };
}

it('keeps project env vars, which may be secrets, out of the phone project list', async () => {
  mockPhoneTaskIpc();
  setStore('projects', 0, 'agentEnv', { ANTHROPIC_API_KEY: 'phone-must-not-see' });
  const reply = await phoneRequest(IPC.Remote_GetProjectsRequest, {});
  expect(reply.ok).toBe(true);
  expect(JSON.stringify(reply.data)).not.toContain('phone-must-not-see');
  expect(reply.data).toEqual([expect.not.objectContaining({ agentEnv: expect.anything() })]);
});

it('lists the reasoning levels of the agent a phone task runs with', async () => {
  mockPhoneTaskIpc();
  setStore('lastAgentId', 'claude');
  setStore(
    'availableAgents',
    phoneAgents.map((agent) =>
      agent.id === 'claude' ? { ...agent, args: ['--effort', 'medium'] } : agent,
    ),
  );
  const reply = await phoneRequest(IPC.Remote_GetProjectsRequest, {});
  expect(reply.data).toEqual([
    expect.objectContaining({
      agentName: 'Claude',
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      configuredEffort: 'medium',
    }),
  ]);
});

it('offers no reasoning levels when the cached Codex models name none', async () => {
  mockPhoneTaskIpc();
  const reply = await phoneRequest(IPC.Remote_GetProjectsRequest, {});
  expect(reply.data).toEqual([expect.objectContaining({ agentName: 'Codex', efforts: [] })]);
});

it.each([
  // The configured model stays; only the level is added.
  { agentId: 'claude', args: ['--model', 'sonnet', '--effort', 'high'] },
  { agentId: 'codex', args: ['-c', 'model_reasoning_effort="high"'] },
])('launches a phone task at the chosen reasoning level: $agentId', async ({ agentId, args }) => {
  mockPhoneTaskIpc();
  vi.mocked(invoke).mockImplementation(async (channel: string) => {
    if (channel === IPC.ListCodexModels)
      return [{ slug: 'gpt-5', displayName: 'GPT-5', efforts: ['low', 'high'] }];
    if (channel === IPC.CreateTask)
      return { id: 'phone-task', branch_name: 'task/phone', worktree_path: '/tmp/phone' };
    return channel === IPC.GetGitignoredDirs ? [] : undefined;
  });
  const reply = await phoneRequest(IPC.Remote_CreateTaskRequest, {
    projectId: 'project',
    name: 'From phone',
    prompt: 'Do it',
    agentId,
    effort: 'high',
  });
  expect(reply).toMatchObject({ ok: true });
  const launched = store.tasks['phone-task']?.agentIds[0] ?? '';
  expect(store.agents[launched]?.def.args).toEqual(args);
});

it('lists available agents with the models a phone may pick', async () => {
  mockPhoneTaskIpc();
  const reply = await phoneRequest(IPC.Remote_GetAgentsRequest, {});
  expect(reply.data).toEqual([
    {
      id: 'claude',
      name: 'Claude',
      isDefault: false,
      models: ['fable', 'opus', 'sonnet', 'haiku'].map((id) => ({
        id,
        label: id,
        efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      })),
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      configuredModel: 'sonnet',
      configuredEffort: '',
    },
    {
      id: 'codex',
      name: 'Codex',
      isDefault: true,
      models: [{ id: 'gpt-5', label: 'GPT-5', efforts: [] }],
      efforts: [],
      configuredModel: '',
      configuredEffort: '',
    },
    {
      id: 'gemini',
      name: 'Gemini',
      isDefault: false,
      models: [],
      efforts: [],
      configuredModel: '',
      configuredEffort: '',
    },
  ]);
});

it('lists the reasoning levels each Codex model takes, and the shared ones for the default', async () => {
  mockPhoneTaskIpc();
  vi.mocked(invoke).mockImplementation(async (channel: string) =>
    channel === IPC.ListCodexModels
      ? [
          { slug: 'gpt-5', displayName: 'GPT-5', efforts: ['low', 'high'] },
          { slug: 'gpt-5-mini', displayName: 'GPT-5 mini', efforts: ['low'] },
        ]
      : undefined,
  );
  const reply = await phoneRequest(IPC.Remote_GetAgentsRequest, {});
  expect(reply.data).toContainEqual(
    expect.objectContaining({
      id: 'codex',
      models: [
        { id: 'gpt-5', label: 'GPT-5', efforts: ['low', 'high'] },
        { id: 'gpt-5-mini', label: 'GPT-5 mini', efforts: ['low'] },
      ],
      efforts: ['low'],
    }),
  );
});

it('launches a phone task with the chosen agent and model', async () => {
  mockPhoneTaskIpc();
  const reply = await phoneRequest(IPC.Remote_CreateTaskRequest, {
    projectId: 'project',
    name: 'From phone',
    prompt: 'Do it',
    agentId: 'claude',
    model: 'opus',
  });
  expect(reply).toMatchObject({ ok: true, data: { taskId: 'phone-task' } });
  const agentId = store.tasks['phone-task']?.agentIds[0] ?? '';
  // The chosen model replaces the configured one rather than adding a second flag.
  expect(store.agents[agentId]?.def).toMatchObject({ id: 'claude', args: ['--model', 'opus'] });
});

it.each([
  { agentId: 'missing', error: 'Agent not available' },
  { agentId: 'unknown', error: 'Agent not available' },
  { agentId: 'gemini', model: 'opus', error: 'Model not available for this agent' },
  { agentId: 'claude', model: 'gpt-5', error: 'Model not available for this agent' },
  { agentId: 'gemini', effort: 'high', error: 'Reasoning level not available for this agent' },
  { agentId: 'claude', effort: 'minimal', error: 'Reasoning level not available for this agent' },
  // The cached Codex model names no levels, so none can be checked.
  { agentId: 'codex', effort: 'high', error: 'Reasoning level not available for this agent' },
])('rejects a stale agent, model or reasoning choice: $agentId $model $effort', async (choice) => {
  mockPhoneTaskIpc();
  const reply = await phoneRequest(IPC.Remote_CreateTaskRequest, {
    projectId: 'project',
    name: 'From phone',
    prompt: 'Do it',
    agentId: choice.agentId,
    model: choice.model,
    effort: choice.effort,
  });
  expect(reply).toMatchObject({ ok: false, error: choice.error });
  expect(vi.mocked(invoke)).not.toHaveBeenCalledWith(IPC.CreateTask, expect.anything());
});

/** Replies to the close request once the handler has finished. */
async function closeRequest(force: boolean) {
  listeners.get(IPC.Remote_CloseTaskRequest)?.({ reqId: 'req', taskId: 'task', force });
  await vi.waitFor(() =>
    expect(vi.mocked(invoke)).toHaveBeenCalledWith(IPC.Remote_RendererReply, expect.anything()),
  );
  const reply = vi.mocked(invoke).mock.calls.find(([c]) => c === IPC.Remote_RendererReply);
  return reply?.[1] as { ok: boolean; data?: unknown; error?: string };
}

/** What git says of the task's worktree: `status` over a clean one, and what `lists` names. */
function worktreeAnswers(status: object, lists: Record<string, unknown[]> = {}) {
  const answers: Record<string, unknown> = {
    [IPC.GetWorktreeStatus]: {
      current_branch: store.tasks.task.branchName,
      base_branch: 'main',
      head_sha: 'head',
      has_uncommitted_changes: false,
      has_committed_changes: false,
      has_commits_ahead: false,
      ...status,
    },
    [IPC.GetUncommittedChangedFiles]: [],
    [IPC.GetNestedRepos]: [],
    [IPC.GetNestedWork]: [],
    [IPC.GetBranchCommits]: [],
    ...lists,
  };
  vi.mocked(invoke).mockImplementation(async (channel: string) => answers[channel]);
}

it('refuses to close a task with unsaved work unless forced', async () => {
  worktreeAnswers({ has_uncommitted_changes: true });

  const reply = await closeRequest(false);

  expect(reply).toMatchObject({
    ok: true,
    data: {
      closed: false,
      warnings: ['There are uncommitted changes that will be permanently lost.'],
    },
  });
  expect(vi.mocked(invoke)).not.toHaveBeenCalledWith(IPC.DeleteTask, expect.anything());
  expect(store.tasks.task.closingStatus).toBeUndefined();
});

it('does not take a worktree it could not read for clean', async () => {
  worktreeAnswers({ current_branch: null, base_branch: null, head_sha: null });

  expect(await closeRequest(false)).toMatchObject({
    data: {
      closed: false,
      warnings: ['Could not check the worktree for work that would be lost.'],
    },
  });
  expect(vi.mocked(invoke)).not.toHaveBeenCalledWith(IPC.DeleteTask, expect.anything());
});

it('names what closing would lose, as the desktop dialog does', async () => {
  worktreeAnswers(
    { has_uncommitted_changes: true, has_commits_ahead: true },
    {
      [IPC.GetUncommittedChangedFiles]: [{ path: 'src/a.ts', status: 'M' }],
      [IPC.GetBranchCommits]: [{ hash: 'a1' }, { hash: 'b2' }],
      [IPC.GetNestedWork]: [{ path: 'web', work: { commits: 1, stashes: 0, files: [] } }],
    },
  );

  expect(await closeRequest(false)).toMatchObject({
    data: {
      warnings: [
        '1 uncommitted changed file (src/a.ts) will be permanently lost.',
        'This branch has 2 commits that are not in main.',
        'The repository web in this worktree has 1 commit that is on no remote.',
      ],
    },
  });
});

it('names what closing starts', async () => {
  const card = { id: 's1', title: 'Fix login', tldr: '', prompt: 'Fix it.', createdAt: 1 };
  setStore('tasks', 'task', 'taskSuggestions', [
    { ...card, status: 'pending', startWhenDone: true },
    { ...card, id: 's2', title: 'Other', status: 'pending' },
  ]);
  worktreeAnswers({});

  expect(await closeRequest(false)).toMatchObject({
    data: {
      closed: false,
      warnings: ['Closing it starts “Fix login”, set to start when this task is done.'],
    },
  });
});

it('closes a clean task without forcing', async () => {
  worktreeAnswers({});

  const reply = await closeRequest(false);

  expect(reply).toMatchObject({ ok: true, data: { closed: true } });
  expect(vi.mocked(invoke)).toHaveBeenCalledWith(IPC.DeleteTask, expect.anything());
});

it('checks unmerged commits against the task’s own base branch', async () => {
  setStore('tasks', 'task', 'baseBranch', 'feature/parent');
  // Commits since main, but none beyond the parent branch it started from.
  worktreeAnswers({ has_committed_changes: true, base_branch: 'feature/parent' });

  const reply = await closeRequest(false);

  expect(vi.mocked(invoke)).toHaveBeenCalledWith(IPC.GetWorktreeStatus, {
    worktreePath: '/tmp/task',
    baseBranch: 'feature/parent',
    forTaskClose: true,
    taskBranch: store.tasks.task.branchName,
  });
  expect(reply).toMatchObject({ ok: true, data: { closed: true } });
});

it('checks the task branch the way the desktop Close task dialog does', async () => {
  setStore('tasks', 'task', 'baseBranch', 'develop');
  // Only a merge commit: the diff base sees nothing, the branch history does.
  worktreeAnswers({ has_commits_ahead: true, base_branch: 'develop' });

  const reply = await closeRequest(false);

  expect(vi.mocked(invoke)).toHaveBeenCalledWith(
    IPC.GetWorktreeStatus,
    expect.objectContaining({ baseBranch: 'develop', forTaskClose: true }),
  );
  expect(reply).toMatchObject({
    ok: true,
    data: {
      closed: false,
      warnings: ['This branch has commits outside the history of develop.'],
    },
  });
  expect(vi.mocked(invoke)).not.toHaveBeenCalledWith(IPC.DeleteTask, expect.anything());
});

it('force-closes without checking the worktree', async () => {
  const reply = await closeRequest(true);

  expect(reply).toMatchObject({ ok: true, data: { closed: true } });
  expect(vi.mocked(invoke)).not.toHaveBeenCalledWith(IPC.GetWorktreeStatus, expect.anything());
  expect(vi.mocked(invoke)).toHaveBeenCalledWith(IPC.DeleteTask, expect.anything());
});

it('reports an unknown task instead of closing', async () => {
  listeners.get(IPC.Remote_CloseTaskRequest)?.({ reqId: 'req', taskId: 'missing', force: true });
  await vi.waitFor(() =>
    expect(vi.mocked(invoke)).toHaveBeenCalledWith(
      IPC.Remote_RendererReply,
      expect.objectContaining({ ok: false, error: 'Task not found' }),
    ),
  );
});

it('answers a phone image request with the task folder, or refuses an unknown task', () => {
  listeners.get(IPC.Remote_GetTaskFolderRequest)?.({ reqId: 'a', taskId: 'task' });
  listeners.get(IPC.Remote_GetTaskFolderRequest)?.({ reqId: 'b', taskId: 'missing' });
  expect(vi.mocked(invoke)).toHaveBeenCalledWith(
    IPC.Remote_RendererReply,
    expect.objectContaining({ reqId: 'a', ok: true, data: { folder: '/tmp/task' } }),
  );
  expect(vi.mocked(invoke)).toHaveBeenCalledWith(
    IPC.Remote_RendererReply,
    expect.objectContaining({ reqId: 'b', ok: false, error: 'Task not found' }),
  );
});

it('answers a phone diff request with the task diff against its base', async () => {
  setStore('tasks', 'task', 'baseBranch', 'main');
  vi.mocked(invoke).mockImplementation(async (channel: string) =>
    channel === IPC.GetAllFileDiffs ? 'diff --git a/x b/x' : undefined,
  );

  listeners.get(IPC.Remote_GetDiffRequest)?.({ reqId: 'req', taskId: 'task' });

  await vi.waitFor(() =>
    expect(vi.mocked(invoke)).toHaveBeenCalledWith(
      IPC.Remote_RendererReply,
      expect.objectContaining({
        ok: true,
        data: { diff: 'diff --git a/x b/x', truncated: false },
      }),
    ),
  );
  expect(vi.mocked(invoke)).toHaveBeenCalledWith(IPC.GetAllFileDiffs, {
    worktreePath: '/tmp/task',
    baseBranch: 'main',
  });
});

it.each([
  [undefined, true],
  [false, false],
])(
  'reports merge readiness with a headline and the branch close rule (deleteBranchOnClose=%s)',
  async (deleteBranchOnClose, expected) => {
    setStore('projects', [
      {
        id: 'project',
        name: 'Project',
        path: '/tmp/project',
        color: '',
        ...(deleteBranchOnClose === undefined ? {} : { deleteBranchOnClose }),
      },
    ]);
    vi.mocked(invoke).mockImplementation(async (channel: string) => {
      if (channel === IPC.CheckMergeStatus)
        return { main_ahead_count: 0, conflicting_files: [], base_branch: 'main' };
      if (channel === IPC.GetWorktreeStatus)
        return {
          has_committed_changes: true,
          has_uncommitted_changes: false,
          current_branch: 'task/test',
          base_branch: 'main',
        };
      return undefined;
    });

    listeners.get(IPC.Remote_GetMergeReadinessRequest)?.({ reqId: 'req', taskId: 'task' });
    await vi.waitFor(() =>
      expect(vi.mocked(invoke)).toHaveBeenCalledWith(IPC.Remote_RendererReply, expect.anything()),
    );
    const reply = vi
      .mocked(invoke)
      .mock.calls.find(([c]) => c === IPC.Remote_RendererReply)?.[1] as {
      ok: boolean;
      data: {
        readiness: { overall: string; checks: Array<{ label: string }> };
        canMerge: boolean;
        deleteBranchOnClose: boolean;
      };
    };

    expect(reply.ok).toBe(true);
    expect(['ready', 'attention']).toContain(reply.data.readiness.overall);
    expect(reply.data.canMerge).toBe(true);
    expect(reply.data.readiness.checks.map((c) => c.label)).toContain('Merge safety');
    expect(reply.data.deleteBranchOnClose).toBe(expected);
  },
);

it.each([
  [{ overlap: [] }, 'set-aside', 'warning', true],
  [{ overlap: ['notes.txt'] }, 'blocked', 'blocked', false],
  [{ overlap: [], ignored: ['docs/plan.md'] }, 'blocked', 'blocked', false],
])(
  'tells the phone about files where the merge lands (%j: %s)',
  async (found, targetChanges, status, canMerge) => {
    setStore('projects', [{ id: 'project', name: 'Project', path: '/tmp/project', color: '' }]);
    vi.mocked(invoke).mockImplementation(async (channel: string) => {
      if (channel === IPC.CheckMergeStatus)
        return {
          main_ahead_count: 0,
          conflicting_files: [],
          target_uncommitted: { path: '/tmp/project', files: ['notes.txt'], ...found },
        };
      if (channel === IPC.GetWorktreeStatus)
        return { has_committed_changes: true, current_branch: 'task/test' };
      return undefined;
    });
    listeners.get(IPC.Remote_GetMergeReadinessRequest)?.({ reqId: 'req', taskId: 'task' });
    await vi.waitFor(() =>
      expect(vi.mocked(invoke)).toHaveBeenCalledWith(
        IPC.Remote_RendererReply,
        expect.objectContaining({
          data: expect.objectContaining({
            targetChanges,
            canMerge,
            readiness: expect.objectContaining({
              checks: expect.arrayContaining([
                {
                  label: 'Merge target',
                  status,
                  detail: expect.stringContaining('/tmp/project'),
                },
              ]),
            }),
          }),
        }),
      ),
    );
    expect(vi.mocked(invoke)).toHaveBeenCalledWith(
      IPC.CheckMergeStatus,
      expect.objectContaining({ projectRoot: '/tmp/project' }),
    );
  },
);

it.each([
  [true, true],
  [undefined, false],
])(
  'sets edits aside for a phone merge only when asked (setAside=%s)',
  async (setAside, expected) => {
    setStore('projects', [{ id: 'project', name: 'Project', path: '/tmp/project', color: '' }]);
    listeners.get(IPC.Remote_MergeTaskRequest)?.({ reqId: 'req', taskId: 'task', setAside });
    await vi.waitFor(() =>
      expect(vi.mocked(invoke)).toHaveBeenCalledWith(
        IPC.MergeTask,
        expect.objectContaining({ allowDirtyTarget: expected }),
      ),
    );
  },
);

it.each([
  [{ kept: ['It has late.txt.'] }, ['It has late.txt.']],
  [{}, []],
])('tells the phone what kept a merged task open: %j', async (merge, kept) => {
  setStore('projects', [{ id: 'project', name: 'Project', path: '/tmp/project', color: '' }]);
  vi.mocked(invoke).mockImplementation(async (channel) =>
    channel === IPC.MergeTask ? { main_branch: 'main', merged_head: 'abc', ...merge } : undefined,
  );
  const reply = await settledRequest(IPC.Remote_MergeTaskRequest, {
    taskId: 'task',
    cleanup: true,
  });
  expect(reply).toMatchObject({ ok: true, data: { kept } });
  expect(store.tasks.task.closingStatus).toBe(kept.length ? undefined : 'removing');
});

/** Like `request`, for handlers that await IPC before replying. */
async function settledRequest(channel: string, payload: Record<string, unknown>) {
  vi.mocked(invoke).mockClear();
  listeners.get(channel)?.({ reqId: 'req', ...payload });
  let reply: { ok: boolean; data?: unknown; error?: string } | undefined;
  await vi.waitFor(() => {
    const call = vi.mocked(invoke).mock.calls.find(([c]) => c === IPC.Remote_RendererReply);
    expect(call).toBeDefined();
    reply = call?.[1] as typeof reply;
  });
  return reply;
}

it('builds the Fix CI prompt from the PR failed checks', async () => {
  setStore('tasks', 'task', 'prUrl', 'https://github.com/o/r/pull/7');
  vi.mocked(invoke).mockImplementation(async (channel) =>
    channel === IPC.GetPrFailedChecks ? [{ name: 'lint', url: null, logTail: 'boom' }] : undefined,
  );
  const reply = await settledRequest(IPC.Remote_GetFixCiPromptRequest, { taskId: 'task' });
  expect(invoke).toHaveBeenCalledWith(IPC.GetPrFailedChecks, {
    prUrl: 'https://github.com/o/r/pull/7',
  });
  const prompt = (reply?.data as { prompt: string }).prompt;
  expect(prompt).toContain('CI failed on pull request #7');
  expect(prompt).toContain('### lint');
});

it('answers a null Fix CI prompt without a PR or failed checks', async () => {
  let reply = await settledRequest(IPC.Remote_GetFixCiPromptRequest, { taskId: 'task' });
  expect(reply).toMatchObject({ ok: true, data: { prompt: null } });
  expect(invoke).not.toHaveBeenCalledWith(IPC.GetPrFailedChecks, expect.anything());

  setStore('tasks', 'task', 'prUrl', 'https://github.com/o/r/pull/7');
  vi.mocked(invoke).mockImplementation(async (channel) =>
    channel === IPC.GetPrFailedChecks ? [] : undefined,
  );
  reply = await settledRequest(IPC.Remote_GetFixCiPromptRequest, { taskId: 'task' });
  expect(reply).toMatchObject({ ok: true, data: { prompt: null } });
});

it('sends the phone-reviewed Fix CI prompt to the task agent', async () => {
  const reply = await settledRequest(IPC.Remote_SendFixCiPromptRequest, {
    taskId: 'task',
    prompt: 'Fix lint',
  });
  expect(reply).toMatchObject({ ok: true });
  expect(sendPrompt).toHaveBeenCalledWith('task', 'agent', 'Fix lint');
});

it('rejects Fix CI requests for unknown tasks', async () => {
  vi.mocked(sendPrompt).mockClear();
  for (const channel of [IPC.Remote_GetFixCiPromptRequest, IPC.Remote_SendFixCiPromptRequest]) {
    const reply = await settledRequest(channel, { taskId: 'missing', prompt: 'x' });
    expect(reply).toMatchObject({ ok: false, error: 'Task not found' });
  }
  expect(sendPrompt).not.toHaveBeenCalled();
});

it('hands a paired phone’s message to Project chat, for a code project only', async () => {
  setStore('projects', [
    { id: 'project', name: 'Project', path: '/tmp/project', color: '' },
    { id: 'notes', name: 'Notes', path: '/tmp/notes', color: '', kind: 'document' },
  ]);
  const reply = await phoneRequest(IPC.Remote_SendProjectChatRequest, {
    projectId: 'project',
    text: 'How far is the login fix?',
  });
  // Project chat is not open here, so the message waits in its outbox.
  expect(reply).toMatchObject({
    ok: true,
    data: { status: 'waiting', reason: expect.stringContaining('not open') },
  });
  expect(store.projects[0]?.projectChatOutbox).toMatchObject([
    { kind: 'phone', text: 'How far is the login fix?' },
  ]);
  // A phone that shows nothing of what waits gets the reason as a refusal.
  vi.mocked(invoke).mockClear();
  expect(
    await phoneRequest(IPC.Remote_SendProjectChatRequest, {
      projectId: 'project',
      text: 'And the docs?',
      onlyNow: true,
    }),
  ).toMatchObject({ ok: false, error: expect.stringMatching(/^Not sent\. .*not open/) });

  for (const payload of [
    { projectId: 'notes', text: 'Hi' },
    { projectId: 'gone', text: 'Hi' },
    { projectId: 'project', text: ' ' },
  ]) {
    vi.mocked(invoke).mockClear();
    expect(await phoneRequest(IPC.Remote_SendProjectChatRequest, payload)).toMatchObject({
      ok: false,
    });
  }
  expect(store.projects[0]?.projectChatOutbox).toHaveLength(1);
});

it('saves a schedule Project chat proposes, and answers with a refusal it can act on', async () => {
  const chat = 'kanban-agent-project';
  setStore('tasks', chat, { ...task, id: chat, agentIds: ['chat-agent'] });
  setStore('agents', 'chat-agent', { id: 'chat-agent', def: { id: 'claude' } } as never);
  const input = { name: 'Check', when: { kind: 'daily', time: '09:00' }, prompt: 'Look.' };
  const ok = await request(IPC.MCP_ProposeScheduleRequest, { taskId: chat, input });
  expect(ok).toMatchObject({ ok: true, data: { status: 'awaiting_approval' } });
  expect(store.projects[0]?.schedules).toMatchObject([{ name: 'Check', enabled: false }]);

  const refused = await request(IPC.MCP_ProposeScheduleRequest, {
    taskId: chat,
    input: { ...input, when: { kind: 'monthly' } },
  });
  expect(refused).toMatchObject({ ok: false, error: expect.stringContaining('when is one of') });
});

it('flags a decision for Project chat only, and refuses any other task', async () => {
  const chat = 'kanban-agent-project';
  setStore('tasks', chat, { ...task, id: chat, agentIds: ['chat-agent'] });
  setStore('agents', 'chat-agent', { id: 'chat-agent', status: 'running' } as never);
  const ok = await request(IPC.MCP_FlagDecisionRequest, {
    taskId: chat,
    input: { question: 'API first?' },
  });
  expect(ok?.ok).toBe(true);
  expect(projectChatDecision(chat)?.question).toBe('API first?');

  const refused = await request(IPC.MCP_FlagDecisionRequest, {
    taskId: 'task',
    input: { question: 'Merge?' },
  });
  expect(refused).toMatchObject({ ok: false, error: 'Only Project chat can flag a decision.' });
  resetProjectChatDecisions();
});
