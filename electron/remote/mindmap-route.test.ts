import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { buildSync } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createMindMap, applyMapOperations } from '../shared/mindmap.js';
import type { Coordinator } from '../mcp/coordinator.js';
import { MCPClient } from '../mcp/client.js';
import { ConsultService, type ConsultCaller } from '../mcp/consult.js';
import { getAgentMeta } from '../ipc/pty.js';
import { startRemoteServer } from './server.js';
import type { AgentTourPayload } from '../shared/agent-tour.js';
import type { FinishRequestInput } from '../shared/finish-request.js';
import type { DecisionFlagInput } from '../shared/project-chat-decision.js';
import type { ScheduleProposalInput } from '../shared/schedule-proposal.js';
import { appendReasoningUpdate, readReasoningFeed } from '../ipc/reasoning.js';
import { parseReasoningFeed } from '../shared/reasoning-feed.js';
import type { ReasoningDocument } from '../shared/reasoning.js';
import type { ReasoningUpdate } from '../shared/reasoning-state.js';
import type { CanvasRequest } from '../shared/canvas-view.js';
import type { TaskSuggestionRequest, TaskSuggestionResult } from '../shared/task-suggestion.js';
import type { VisualizationOffer } from '../shared/visualization.js';

vi.mock('../ipc/git-exclude.js', () => ({ appendGitInfoExcludeBlock: () => 'appended' }));

vi.mock('../ipc/pty.js', () => ({
  writeToAgent: vi.fn(),
  resizeAgent: vi.fn(),
  killAgent: vi.fn(),
  subscribeToAgent: vi.fn(),
  subscribeToAgentRendered: vi.fn(() => null),
  unsubscribeFromAgent: vi.fn(),
  getAgentScrollback: vi.fn(() => null),
  getActiveAgentIds: vi.fn(() => []),
  getAgentCols: vi.fn(() => 80),
  onPtyEvent: vi.fn(() => vi.fn()),
  getAgentMeta: vi.fn(),
}));

let server: Awaited<ReturnType<typeof startRemoteServer>>;
let client: MCPClient;
let coordinator: Coordinator | null = null;
let token: string;
let map = createMindMap();
let reportDirectory: string;
const initialReport: ReasoningUpdate = {
  runId: null,
  newRunId: 'run',
  expectedRevision: 0,
  caption: 'Start',
  operations: [
    {
      type: 'insert',
      node: { id: 'goal', kind: 'goal', title: 'Investigate', detail: '', status: 'unresolved' },
    },
  ],
};
const readReasoning = vi.fn(async (taskId: string): Promise<ReasoningDocument> => {
  const read = await readReasoningFeed({ worktreePath: reportDirectory, taskId, agentId: 'agent' });
  const parsed = parseReasoningFeed(read && 'raw' in read ? read.raw : '');
  const report = parsed.history.snapshots[parsed.history.snapshots.length - 1] ?? null;
  return {
    runId: parsed.history.updates[0]?.runId ?? null,
    revision: report?.revision ?? 0,
    workflow: 'investigation',
    graph: report,
  };
});
const updateReasoning = vi.fn(async (taskId: string, update: ReasoningUpdate) => {
  appendReasoningUpdate(reportDirectory, taskId, 'agent', update);
  return readReasoning(taskId);
});
const openCanvas = vi.fn(async (_taskId: string, _request: CanvasRequest) => {});
const publishTour = vi.fn(async (_taskId: string, _payload: AgentTourPayload) => ({ ok: true }));
const publishConfidence = vi.fn(async (_taskId: string, _payload: unknown) => ({ ok: true }));
const listCards = vi.fn(async (_taskId: string) => ({ cards: [{ card: 'confidence' }] }));
const publishCard = vi.fn(async (_taskId: string, _request: unknown) => ({ ok: true }));
const readCardConfig = vi.fn(async (_taskId: string) => ({ cards: [{ id: 'confidence' }] }));
const changeCardConfig = vi.fn(async (_taskId: string, _change: unknown) => ({
  status: 'saved',
}));
const publishPrDraft = vi.fn(async (_taskId: string, _draft: unknown) => ({ ok: true }));
const publishFinishItems = vi.fn(async (_taskId: string, _items: string[]) => ({ ok: true }));
const changeTaskSuggestions = vi.fn(
  async (_taskId: string, _request: TaskSuggestionRequest): Promise<TaskSuggestionResult> => ({
    action: 'suggest',
    suggestionId: 'suggestion_ab12cd34',
    status: 'pending',
  }),
);
const publishGitHubList = vi.fn(async (_taskId: string, _list: unknown) => ({ ok: true }));
const offerVisualization = vi.fn(async (_taskId: string, offer: VisualizationOffer) => ({
  status: 'waiting' as const,
  name: offer.name,
  message: 'Nothing was added yet.',
}));
const consult = vi.fn(
  async (_caller: ConsultCaller, _body: unknown): Promise<unknown> => ({
    consultId: 'c1',
    state: 'running',
  }),
);
const requestFinish = vi.fn(async (_taskId: string, _input: FinishRequestInput) => ({
  status: 'waiting' as const,
  message: 'Nothing is merged yet.',
}));
const flagDecision = vi.fn(async (_taskId: string, _input: DecisionFlagInput) => ({
  ok: true as const,
  message: 'Flagged.',
}));
const proposeSchedule = vi.fn(async (_taskId: string, _input: ScheduleProposalInput) => ({
  scheduleId: 'sched_1',
  status: 'awaiting_approval' as const,
}));
const read = vi.fn(async (_taskId: string) => structuredClone(map));
const update = vi.fn(
  async (
    _taskId: string,
    input: { operations: Parameters<typeof applyMapOperations>[1]; expectedRevision: number },
  ) => {
    map = applyMapOperations(map, input.operations, input.expectedRevision, 'agent');
    return structuredClone(map);
  },
);

beforeEach(async () => {
  map = createMindMap();
  coordinator = null;
  vi.clearAllMocks();
  reportDirectory = mkdtempSync(join(tmpdir(), 'reasoning-route-'));
  vi.mocked(getAgentMeta).mockReturnValue({
    taskId: 'task-1',
    agentId: 'agent-1',
    command: 'claude',
    isShell: false,
  });
  server = await startRemoteServer({
    port: 0,
    host: '127.0.0.1',
    staticDir: '/nonexistent',
    getTaskName: (id) => id,
    getAgentStatus: () => ({ status: 'running', exitCode: null, lastLine: '' }),
    getCoordinator: () => coordinator,
    readMindMap: read,
    updateMindMap: update,
    readReasoning,
    updateReasoning,
    openCanvas,
    publishTour,
    publishConfidence,
    listCards,
    publishCard,
    readCardConfig,
    changeCardConfig,
    publishPrDraft,
    publishFinishItems,
    changeTaskSuggestions,
    publishGitHubList,
    offerVisualization,
    requestFinish,
    flagDecision,
    proposeSchedule,
    consult,
  });
  token = server.registerCanvasAgent('task-1', 'agent-1');
  client = new MCPClient(`http://127.0.0.1:${server.port}`, token);
});
afterEach(async () => {
  await server?.stop();
  rmSync(reportDirectory, { recursive: true, force: true });
});

it('publishes reasoning reports through the scoped MCP client and rejects stale updates', async () => {
  expect((await client.readReasoning('task-1')).revision).toBe(0);
  const result = await client.updateReasoning('task-1', initialReport);
  expect(result.graph?.records[0].title).toBe('Investigate');
  expect(result.revision).toBe(1);
  await expect(client.updateReasoning('task-1', initialReport)).rejects.toThrow(
    'revision or run changed',
  );
  expect(await client.readReasoning('task-1')).toEqual(result);
  await expect(client.readReasoning('task-2')).rejects.toThrow('403');
  await expect(client.updateReasoning('task-2', initialReport)).rejects.toThrow('403');
  vi.mocked(getAgentMeta).mockReturnValue(null);
  await expect(client.readReasoning('task-1')).rejects.toThrow('403');
});

it('reads and updates the authoritative map through the MCP HTTP client', async () => {
  const initial = await client.readMindMap('task-1');
  const result = await client.updateMindMap('task-1', {
    expectedRevision: initial.revision,
    operations: [
      {
        type: 'insert',
        node: {
          id: 'child',
          parent: initial.records[0].id,
          title: 'Agent idea',
          detail: 'Evidence',
        },
      },
    ],
  });
  expect(result.records[1].title).toBe('Agent idea');
  expect(result.revision).toBe(1);
  expect(await client.readMindMap('task-1')).toEqual(result);
  await expect(
    client.updateMindMap('task-1', {
      expectedRevision: 0,
      operations: [{ type: 'remove', id: 'child' }],
    }),
  ).rejects.toThrow('Read it again');
  expect(map.records).toHaveLength(2);
});

it('scopes chat canvas credentials to their live session independently of terminals', async () => {
  let active = true;
  const chatToken = server.registerCanvasAgent('task-1', 'chat-session', () => active);
  const headers = { Authorization: `Bearer ${chatToken}` };
  const request = (task: string) =>
    fetch(`http://127.0.0.1:${server.port}/api/mindmaps/${task}`, { headers });
  vi.mocked(getAgentMeta).mockReturnValue(null);
  expect(server.hasCanvasAgents()).toBe(true);
  expect((await request('task-1')).status).toBe(200);
  expect((await request('task-2')).status).toBe(403);
  active = false;
  expect(server.hasCanvasAgents()).toBe(false);
  expect((await request('task-1')).status).toBe(403);
  server.unregisterCanvasAgent('chat-session');
  expect((await request('task-1')).status).not.toBe(200);
});

it('opens canvas views for the owning task only and validates the view', async () => {
  await expect(client.openCanvas('task-1', { view: 'reasoning' })).resolves.toEqual({
    ok: true,
    view: 'reasoning',
  });
  expect(openCanvas).toHaveBeenCalledWith('task-1', { view: 'reasoning' });
  await expect(client.openCanvas('task-1', { view: 'mindmap', focusId: 'n2' })).resolves.toEqual({
    ok: true,
    view: 'mindmap',
    focusId: 'n2',
  });
  expect(openCanvas).toHaveBeenLastCalledWith('task-1', { view: 'mindmap', focusId: 'n2' });
  await expect(client.openCanvas('task-2', { view: 'mindmap' })).rejects.toThrow('403');
  const endpoint = `http://127.0.0.1:${server.port}/api/canvas/task-1`;
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const unknown = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({ view: 'browser' }),
  });
  expect(unknown.status).toBe(400);
  const longId = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({ view: 'mindmap', focusId: 'x'.repeat(129) }),
  });
  expect(longId.status).toBe(400);
  expect((await fetch(endpoint, { headers })).status).toBe(405);
  expect(openCanvas).toHaveBeenCalledTimes(2);
});

it('publishes a confidence rating for the owning task only and validates it', async () => {
  const rating = { scores: [{ label: 'Confidence', score: 72, why: 'Tests not run.' }] };
  await expect(client.publishConfidence('task-1', { ...rating, findings: [] })).resolves.toEqual({
    ok: true,
    scores: 1,
  });
  expect(publishConfidence).toHaveBeenCalledWith('task-1', { ...rating, findings: [] });
  await expect(client.publishConfidence('task-2', { ...rating, findings: [] })).rejects.toThrow(
    '403',
  );
  const malformed = await fetch(`http://127.0.0.1:${server.port}/api/confidence/task-1`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ scores: [{ label: 'Confidence', score: 140, why: 'x' }] }),
  });
  expect(malformed.status).toBe(400);
  expect(publishConfidence).toHaveBeenCalledTimes(1);
});

it('lists and publishes cards for the owning task only and rejects an oversized payload', async () => {
  await expect(client.listCards('task-1')).resolves.toEqual({ cards: [{ card: 'confidence' }] });
  expect(listCards).toHaveBeenCalledWith('task-1');
  const notes = { card: 'notes', values: { note: 'Ready' } };
  await expect(client.publishCard('task-1', notes)).resolves.toEqual({ ok: true, card: 'notes' });
  expect(publishCard).toHaveBeenCalledWith('task-1', notes);
  await expect(client.publishCard('task-2', notes)).rejects.toThrow('403');
  const oversized = await fetch(`http://127.0.0.1:${server.port}/api/cards/task-1`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ card: 'notes', values: { note: 'x'.repeat(40 * 1024) } }),
  });
  expect(oversized.status).toBe(413);
  expect(publishCard).toHaveBeenCalledTimes(1);
});

it('reads and changes card definitions for the owning task only and validates the change', async () => {
  await expect(client.readCardConfig('task-1')).resolves.toEqual({ cards: [{ id: 'confidence' }] });
  expect(readCardConfig).toHaveBeenCalledWith('task-1');
  const save = { action: 'save' as const, card: { id: 'risks' }, position: 1 };
  await expect(client.changeCardConfig('task-1', save)).resolves.toEqual({ status: 'saved' });
  expect(changeCardConfig).toHaveBeenCalledWith('task-1', save);
  await expect(client.changeCardConfig('task-2', save)).rejects.toThrow('403');
  const post = (body: unknown) =>
    fetch(`http://127.0.0.1:${server.port}/api/card-config/task-1`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  expect((await post({ action: 'rename', card: 'risks' })).status).toBe(400);
  expect(
    (await post({ ...save, card: { id: 'risks', prompt: 'x'.repeat(80 * 1024) } })).status,
  ).toBe(413);
  expect(changeCardConfig).toHaveBeenCalledTimes(1);
});

it('publishes a pull request draft for the owning task only and validates it', async () => {
  const draft = { title: 'fix(git): keep the base', body: '## Why\n\nIt moved.' };
  await expect(client.publishPrDraft('task-1', draft)).resolves.toEqual({
    ok: true,
    title: draft.title,
  });
  expect(publishPrDraft).toHaveBeenCalledWith('task-1', draft);
  await expect(client.publishPrDraft('task-2', draft)).rejects.toThrow('403');
  const untitled = await fetch(`http://127.0.0.1:${server.port}/api/pr-drafts/task-1`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: '  ', body: 'x' }),
  });
  expect(untitled.status).toBe(400);
  expect(publishPrDraft).toHaveBeenCalledTimes(1);
});

it('publishes finish items for the owning task only and validates them', async () => {
  await expect(client.publishFinishItems('task-1', ['Drop the flag'])).resolves.toEqual({
    ok: true,
    items: 1,
  });
  expect(publishFinishItems).toHaveBeenCalledWith('task-1', ['Drop the flag']);
  await expect(client.publishFinishItems('task-2', ['Drop the flag'])).rejects.toThrow('403');
  const tooLong = await fetch(`http://127.0.0.1:${server.port}/api/finish-items/task-1`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ items: ['x'.repeat(201)] }),
  });
  expect(tooLong.status).toBe(400);
  expect(publishFinishItems).toHaveBeenCalledTimes(1);
});

it('queues task suggestions for the owning task only and validates them', async () => {
  const request = {
    action: 'suggest' as const,
    title: 'Fix stale README badge',
    tldr: 'The badge points at a removed workflow.',
    prompt: 'Update README.md to use the ci.yml badge.',
  };
  await expect(client.changeTaskSuggestions('task-1', request)).resolves.toEqual({
    action: 'suggest',
    suggestionId: 'suggestion_ab12cd34',
    status: 'pending',
  });
  expect(changeTaskSuggestions).toHaveBeenCalledWith('task-1', request);
  await expect(client.changeTaskSuggestions('task-2', request)).rejects.toThrow('403');
  const untitled = await fetch(`http://127.0.0.1:${server.port}/api/task-suggestions/task-1`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...request, title: ' ' }),
  });
  expect(untitled.status).toBe(400);
  expect(changeTaskSuggestions).toHaveBeenCalledTimes(1);
});

it('offers a visualization for the owning task only and validates it', async () => {
  const offer = { name: 'Rain radar', html: '<p>rain</p>' };
  await expect(client.offerVisualization('task-1', offer)).resolves.toMatchObject({
    status: 'waiting',
    name: 'Rain radar',
  });
  expect(offerVisualization).toHaveBeenCalledWith('task-1', offer);
  await expect(client.offerVisualization('task-2', offer)).rejects.toThrow('403');
  const empty = await fetch(`http://127.0.0.1:${server.port}/api/visualizations/task-1`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...offer, html: '' }),
  });
  expect(empty.status).toBe(400);
  expect(offerVisualization).toHaveBeenCalledTimes(1);
});

it('requests a finish only for the calling top-level task, without a target', async () => {
  const input = { closes: [12], followUps: [], userApproved: false };
  await expect(client.requestFinish('task-1', input)).resolves.toMatchObject({
    status: 'waiting',
  });
  expect(requestFinish).toHaveBeenCalledWith('task-1', input);
  await expect(client.requestFinish('task-2', input)).rejects.toThrow('403');
  const endpoint = `http://127.0.0.1:${server.port}/api/finish-requests/task-1`;
  const withBranch = await fetch(endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ branch: 'main' }),
  });
  expect(withBranch.status).toBe(400);
  const get = await fetch(endpoint, { headers: { Authorization: `Bearer ${token}` } });
  expect(get.status).toBe(405);
  // A child session reaches its own canvas, but integrates through its parent.
  const childToken = server.registerCanvasAgent('task-1', 'child-agent', undefined, {
    sessionInstanceId: 'child-session',
    capabilities: { profile: 'child-automatic', canCreate: false, peers: false },
  });
  const url = `http://127.0.0.1:${server.port}`;
  await expect(new MCPClient(url, childToken).requestFinish('task-1', input)).rejects.toThrow(
    '403',
  );
  coordinator = {
    isRegisteredCoordinator: (id: string) => id === 'coordinator-1',
    getTaskDoneToken: (id: string) => (id === 'child-1' ? 'child-secret' : undefined),
  } as unknown as Coordinator;
  const parent = new MCPClient(url, server.token, 'coordinator-1');
  await expect(parent.requestFinish('coordinator-1', input)).rejects.toThrow('403');
  const child = new MCPClient(url, server.subtaskToken, undefined, 'child-secret');
  await expect(child.requestFinish('child-1', input)).rejects.toThrow('403');
  expect(requestFinish).toHaveBeenCalledTimes(1);
});

it('flags a decision only for the calling Project chat', async () => {
  const flag = { question: 'Ship the API first?' };
  // An ordinary task's agent has no Project chat flag to raise.
  await expect(client.flagDecision('task-1', flag)).rejects.toThrow('403');
  vi.mocked(getAgentMeta).mockReturnValue({
    taskId: 'kanban-agent-p1',
    agentId: 'chat-agent',
    command: 'claude',
    isShell: false,
  });
  const url = `http://127.0.0.1:${server.port}`;
  const chatToken = server.registerCanvasAgent('kanban-agent-p1', 'chat-agent');
  const chat = new MCPClient(url, chatToken);
  await expect(chat.flagDecision('kanban-agent-p1', flag)).resolves.toMatchObject({ ok: true });
  expect(flagDecision).toHaveBeenCalledWith('kanban-agent-p1', flag);
  await expect(chat.flagDecision('kanban-agent-p2', flag)).rejects.toThrow('403');
  const endpoint = `${url}/api/decision-flags/kanban-agent-p1`;
  const withTask = await fetch(endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${chatToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...flag, taskId: 'task-1' }),
  });
  expect(withTask.status).toBe(400);
  coordinator = {
    isRegisteredCoordinator: (id: string) => id === 'kanban-agent-p1',
  } as unknown as Coordinator;
  const shared = new MCPClient(url, server.token, 'kanban-agent-p1');
  await expect(shared.flagDecision('kanban-agent-p1', flag)).rejects.toThrow('403');
  expect(flagDecision).toHaveBeenCalledTimes(1);
});

it('saves a proposed schedule only for the calling Project chat', async () => {
  const input = {
    name: 'Check',
    when: { kind: 'daily', time: '09:00' },
    prompt: 'Look.',
    target: 'task' as const,
  };
  await expect(client.proposeSchedule('task-1', input)).rejects.toThrow('403');
  vi.mocked(getAgentMeta).mockReturnValue({
    taskId: 'kanban-agent-p1',
    agentId: 'chat-agent',
    command: 'claude',
    isShell: false,
  });
  const url = `http://127.0.0.1:${server.port}`;
  const chat = new MCPClient(url, server.registerCanvasAgent('kanban-agent-p1', 'chat-agent'));
  await expect(chat.proposeSchedule('kanban-agent-p1', input)).resolves.toMatchObject({
    status: 'awaiting_approval',
  });
  expect(proposeSchedule).toHaveBeenCalledWith('kanban-agent-p1', input);
  await expect(chat.proposeSchedule('kanban-agent-p2', input)).rejects.toThrow('403');
  const unsafe = { ...input, skipPermissions: true };
  await expect(chat.proposeSchedule('kanban-agent-p1', unsafe)).rejects.toThrow('400');
  coordinator = {
    isRegisteredCoordinator: (id: string) => id === 'kanban-agent-p1',
  } as unknown as Coordinator;
  const shared = new MCPClient(url, server.token, 'kanban-agent-p1');
  await expect(shared.proposeSchedule('kanban-agent-p1', input)).rejects.toThrow('403');
  expect(proposeSchedule).toHaveBeenCalledTimes(1);
});

it("consults only for the calling agent's own task, and passes on the service's status", async () => {
  const body = { action: 'start', agent: 'codex', question: 'Sound?', requestId: 'r1' };
  await expect(client.consult('task-1', body)).resolves.toEqual({
    consultId: 'c1',
    state: 'running',
  });
  // The caller is the token's own agent, never one named in the request.
  expect(consult).toHaveBeenCalledWith(
    expect.objectContaining({ taskId: 'task-1', agentId: 'agent-1' }),
    body,
  );
  await expect(client.consult('task-2', body)).rejects.toThrow('403');
  const endpoint = `http://127.0.0.1:${server.port}/api/consults/task-1`;
  const get = await fetch(endpoint, { headers: { Authorization: `Bearer ${token}` } });
  expect(get.status).toBe(405);
  // Coordinator and sub-task tokens are shared across tasks: no terminal to notify.
  coordinator = {
    isRegisteredCoordinator: (id: string) => id === 'coordinator-1',
    getTaskDoneToken: (id: string) => (id === 'child-1' ? 'child-secret' : undefined),
  } as unknown as Coordinator;
  const url = `http://127.0.0.1:${server.port}`;
  const parent = new MCPClient(url, server.token, 'coordinator-1');
  await expect(parent.consult('coordinator-1', body)).rejects.toThrow('403');
  const child = new MCPClient(url, server.subtaskToken, undefined, 'child-secret');
  await expect(child.consult('child-1', body)).rejects.toThrow('403');
  expect(consult).toHaveBeenCalledTimes(1);
  consult.mockRejectedValueOnce(
    Object.assign(new Error('This task already has 2 consults running.'), { status: 429 }),
  );
  const busy = await fetch(endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  expect(busy.status).toBe(429);
});

function waitForDisconnect({ signal }: ConsultCaller) {
  return new Promise((resolve) => signal?.addEventListener('abort', () => resolve({})));
}

it('limits only timed consult waits and releases a slot when the client disconnects', async () => {
  const read = { action: 'result', consultId: 'c1' };
  const wait = { ...read, waitMs: 30_000 };
  const controllers = Array.from({ length: 4 }, () => new AbortController());
  const pending = controllers.map(({ signal }) => {
    consult.mockImplementationOnce(waitForDisconnect);
    return client.consult('task-1', wait, signal);
  });
  try {
    await vi.waitFor(() => expect(consult).toHaveBeenCalledTimes(4));
    await expect(client.consult('task-1', wait)).rejects.toThrow('429');
    await client.consult('task-1', read);
    await client.consult('task-1', { action: 'cancel', consultId: 'c1' });
    controllers[0].abort();
    await expect(pending[0]).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() =>
      expect(consult.mock.calls.some(([caller]) => caller.signal?.aborted)).toBe(true),
    );
    await client.consult('task-1', wait);
  } finally {
    for (const controller of controllers) controller.abort();
    await Promise.allSettled(pending);
  }
});

it('does not give a replaced agent session the result or let it clear the notice', async () => {
  let answer = () => {};
  const service = new ConsultService({
    resolve: async () => ({ cwd: reportDirectory }),
    run: (_run, send) => {
      answer = () => {
        send({ type: 'chunk', text: 'Ready.' });
        send({ type: 'done', exitCode: 0 });
      };
    },
    isTaskClosing: () => false,
    changed: () => {},
    cancel: () => {},
  });
  const owner = { taskId: 'task-1', agentId: 'agent-1' };
  const { consultId } = await service.start(owner, {
    agent: 'claude',
    question: 'Review?',
    requestId: 'r1',
  });
  consult.mockImplementationOnce((caller) => service.result(caller, consultId, 30_000));
  const pending = client.consult('task-1', { action: 'result', consultId, waitMs: 30_000 });
  await vi.waitFor(() => expect(consult).toHaveBeenCalledOnce());
  server.unregisterCanvasAgent(owner.agentId);
  server.registerCanvasAgent(owner.taskId, owner.agentId);
  answer();
  await expect(pending).rejects.toThrow('403');
  expect(service.pendingNotice(consultId)?.agentId).toBe(owner.agentId);
});

it('publishes a tour for the owning task only and validates the payload', async () => {
  const card = { label: 'KEY DECISION', title: 'One idea', body: 'Body text.' };
  const tour = { subject: 'the retry bug', gist: card, cards: [card], context: 'The facts.' };
  await expect(client.publishTour('task-1', tour)).resolves.toEqual({
    ok: true,
    subject: 'the retry bug',
  });
  expect(publishTour).toHaveBeenCalledWith('task-1', tour);
  await expect(client.publishTour('task-2', tour)).rejects.toThrow('403');
  const endpoint = `http://127.0.0.1:${server.port}/api/tours/task-1`;
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const malformed = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({ ...tour, cards: [] }),
  });
  expect(malformed.status).toBe(400);
  const huge = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({ ...tour, context: 'x'.repeat(300 * 1024) }),
  });
  expect(huge.status).toBe(413);
  expect((await fetch(endpoint, { headers })).status).toBe(405);
  expect(publishTour).toHaveBeenCalledTimes(1);
});

it('publishes a GitHub list for the owning task only and validates it', async () => {
  const item = { url: 'https://github.com/o/r/issues/2', title: 'Two', reason: 'Data loss' };
  const list = { name: 'This week', groups: [{ name: 'Sync', items: [item] }] };
  await expect(client.publishGitHubList('task-1', list)).resolves.toEqual({
    ok: true,
    name: 'This week',
  });
  expect(publishGitHubList).toHaveBeenCalledWith('task-1', list);
  await expect(client.publishGitHubList('task-2', list)).rejects.toThrow('403');
  const endpoint = `http://127.0.0.1:${server.port}/api/github-lists/task-1`;
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const foreign = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      ...list,
      groups: [{ name: 'Sync', items: [{ ...item, url: 'https://evil.test/o/r/issues/2' }] }],
    }),
  });
  expect(foreign.status).toBe(400);
  expect((await fetch(endpoint, { headers })).status).toBe(405);
  expect(publishGitHubList).toHaveBeenCalledTimes(1);
});

it('rejects access to other tasks, terminals, task control and device pairing', async () => {
  await expect(client.readMindMap('task-2')).rejects.toThrow('403');
  for (const path of [
    '/api/agents',
    '/api/tasks',
    '/api/mobile/notes/task-1',
    '/api/pair/verify',
  ]) {
    const response = await fetch(`http://127.0.0.1:${server.port}${path}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(403);
  }
  expect(read).not.toHaveBeenCalled();
});

it('rejects unscoped existing credentials and inactive canvas agents', async () => {
  for (const credential of [server.mobileToken, server.subtaskToken, server.token])
    await expect(
      new MCPClient(`http://127.0.0.1:${server.port}`, credential).readMindMap('task-1'),
    ).rejects.toThrow('403');
  vi.mocked(getAgentMeta).mockReturnValue(null);
  await expect(client.readMindMap('task-1')).rejects.toThrow('403');
});

it('rejects malformed operations before calling the renderer and disallows browser origins', async () => {
  const endpoint = `http://127.0.0.1:${server.port}/api/mindmaps/task-1`;
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const malformed = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({ expectedRevision: 0, operations: [{ type: 'oops', id: 'root' }] }),
  });
  expect(malformed.status).toBe(400);
  expect(update).not.toHaveBeenCalled();
  const browser = await fetch(endpoint, {
    headers: { ...headers, Origin: 'https://untrusted.example' },
  });
  expect(browser.status).toBe(403);
  const badId = await fetch(`http://127.0.0.1:${server.port}/api/mindmaps/%ZZ`, { headers });
  expect(badId.status).toBe(400);
});

it('keeps canvas credentials valid when remote access changes the listening interface', async () => {
  expect(server.registerCanvasAgent('task-1', 'agent-1')).toBe(token);
  await client.readMindMap('task-1');
  await server.rebind('0.0.0.0');
  expect(server.bindHost).toBe('0.0.0.0');
  expect(await client.readMindMap('task-1')).toEqual(map);
});

function stdioTransport(...extraArgs: string[]) {
  const binary = join(reportDirectory, 'server.cjs');
  buildSync({
    entryPoints: ['electron/mcp/server.ts'],
    outfile: binary,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    logLevel: 'silent',
  });
  return new StdioClientTransport({
    command: process.execPath,
    args: [
      binary,
      '--url',
      `http://127.0.0.1:${server.port}`,
      '--task-id',
      'task-1',
      '--canvas-only',
      ...extraArgs,
    ],
    env: { NODE_ENV: 'production', PARALLEL_CODE_MCP_TOKEN: token },
  });
}

it('stops a consult wait when the client closes MCP stdin', async () => {
  const mcp = new Client({ name: 'consult-smoke', version: '1.0.0' });
  consult.mockImplementationOnce(waitForDisconnect);
  try {
    await mcp.connect(stdioTransport('--consult-tools'));
    expect(mcp.getInstructions()).toContain('use consult and consult_result');
    const pending = mcp
      .callTool({
        name: 'consult_result',
        arguments: { consultId: 'c1', waitMs: 30_000 },
      })
      .catch(() => undefined);
    await vi.waitFor(() => expect(consult).toHaveBeenCalledOnce());
    const closing = mcp.close();
    // EOF must cancel the wait before the SDK resorts to killing the subprocess.
    await vi.waitFor(() => expect(consult.mock.calls[0][0].signal?.aborted).toBe(true));
    await Promise.all([closing, pending]);
  } finally {
    await mcp.close();
  }
});

it('serves discoverable tools over real MCP stdio and reflects subsequent manual edits', async () => {
  const mcp = new Client({ name: 'mindmap-smoke', version: '1.0.0' });
  try {
    await mcp.connect(stdioTransport());
    expect(mcp.getInstructions()).toContain('Reasoning graph');
    expect((await mcp.listTools()).tools.map((tool) => tool.name)).toEqual([
      'mindmap_read',
      'mindmap_update',
      'reasoning_read',
      'reasoning_update',
      'canvas_open',
      'tour_publish',
      'confidence_publish',
      'card_list',
      'card_publish',
      'card_config_read',
      'card_config_save',
      'card_config_remove',
      'pr_draft_publish',
      'finish_items_publish',
      'suggest_task',
      'withdraw_task_suggestion',
      'visualization_save',
      'request_finish',
      'memory_read',
      'memory_propose',
      'library_search',
      'library_read',
    ]);
    const opened = await mcp.callTool({ name: 'canvas_open', arguments: { view: 'mindmap' } });
    expect(opened.isError).not.toBe(true);
    expect(openCanvas).toHaveBeenCalledWith('task-1', { view: 'mindmap' });
    const read = await mcp.callTool({ name: 'mindmap_read', arguments: {} });
    expect(read.isError).not.toBe(true);
    const changed = await mcp.callTool({
      name: 'mindmap_update',
      arguments: {
        expectedRevision: 0,
        operations: [
          {
            type: 'insert',
            node: { id: 'topic', parent: map.records[0].id, title: 'From the agent', detail: '' },
          },
        ],
      },
    });
    expect(changed.isError).not.toBe(true);
    expect(map.records[1].title).toBe('From the agent');
    map = applyMapOperations(map, [
      { type: 'update', id: 'topic', changes: { title: 'Edited on canvas' } },
    ]);
    const latest = await mcp.callTool({ name: 'mindmap_read', arguments: {} });
    expect(JSON.stringify(latest.content)).toContain('Edited on canvas');
    const stale = await mcp.callTool({
      name: 'mindmap_update',
      arguments: { expectedRevision: 1, operations: [{ type: 'remove', id: 'topic' }] },
    });
    expect(stale.isError).toBe(true);
    expect(map.records[1].title).toBe('Edited on canvas');
    const report = await mcp.callTool({ name: 'reasoning_read', arguments: {} });
    expect(report.isError).not.toBe(true);
    const published = await mcp.callTool({
      name: 'reasoning_update',
      arguments: { ...initialReport },
    });
    expect(published.isError).not.toBe(true);
    expect((await client.readReasoning('task-1')).graph?.records[0].title).toBe('Investigate');
    const staleReport = await mcp.callTool({
      name: 'reasoning_update',
      arguments: { ...initialReport },
    });
    expect(staleReport.isError).toBe(true);
  } finally {
    await mcp.close();
  }
});

it('reuses coordinator and sub-task ownership without granting access to other maps', async () => {
  coordinator = {
    isRegisteredCoordinator: (id: string) => id === 'coordinator-1',
    getTaskDoneToken: (id: string) => (id === 'child-1' ? 'child-secret' : undefined),
  } as unknown as Coordinator;
  const url = `http://127.0.0.1:${server.port}`;
  const parent = new MCPClient(url, server.token, 'coordinator-1');
  await expect(parent.readMindMap('coordinator-1')).resolves.toEqual(map);
  await expect(parent.readMindMap('task-1')).rejects.toThrow('403');
  await expect(parent.readReasoning('coordinator-1')).resolves.toMatchObject({ revision: 0 });
  await expect(parent.readReasoning('task-1')).rejects.toThrow('403');
  const child = new MCPClient(url, server.subtaskToken, undefined, 'child-secret');
  await expect(child.readMindMap('child-1')).resolves.toEqual(map);
  await expect(child.readMindMap('task-1')).rejects.toThrow('403');
  await expect(child.readReasoning('child-1')).resolves.toMatchObject({ revision: 0 });
  await expect(child.readReasoning('task-1')).rejects.toThrow('403');
});

it('binds a coordinator agent token to the coordinator it was issued for', async () => {
  coordinator = {
    isRegisteredCoordinator: (id: string) => id === 'coordinator-1' || id === 'coordinator-2',
    getTaskDoneToken: () => undefined,
  } as unknown as Coordinator;
  const url = `http://127.0.0.1:${server.port}`;
  const agentToken = server.coordinatorTokenFor('coordinator-1');
  expect(agentToken).not.toBe(server.token);
  const own = new MCPClient(url, agentToken, 'coordinator-1');
  await expect(own.readReasoning('coordinator-1')).resolves.toMatchObject({ revision: 0 });
  // Another live coordinator's id in the header does not match the token.
  const forged = new MCPClient(url, agentToken, 'coordinator-2');
  await expect(forged.readReasoning('coordinator-2')).rejects.toThrow('401');
  await expect(forged.readMindMap('coordinator-2')).rejects.toThrow('401');
});

it('distinguishes oversized, conflicting and unavailable requests by status and caps concurrency', async () => {
  const endpoint = `http://127.0.0.1:${server.port}/api/mindmaps/task-1`;
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const oversized = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      expectedRevision: 0,
      operations: [{ type: 'remove', id: 'x'.repeat(9 * 1024 * 1024) }],
    }),
  });
  expect(oversized.status).toBe(413);
  const stale = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({ expectedRevision: 5, operations: [{ type: 'remove', id: 'child' }] }),
  });
  expect(stale.status).toBe(409);
  read.mockRejectedValueOnce(new Error('Desktop app did not respond'));
  expect((await fetch(endpoint, { headers })).status).toBe(503);
  let finish!: () => void;
  const blocked = new Promise<void>((resolve) => {
    finish = resolve;
  });
  read.mockImplementation(async () => {
    await blocked;
    return structuredClone(map);
  });
  read.mockClear();
  const inFlight = Array.from({ length: 4 }, () => fetch(endpoint, { headers }));
  try {
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(4));
    expect((await fetch(endpoint, { headers })).status).toBe(429);
  } finally {
    finish();
  }
  expect((await Promise.all(inFlight)).map((response) => response.status)).toEqual([
    200, 200, 200, 200,
  ]);
  // Slots are released after completion.
  expect((await fetch(endpoint, { headers })).status).toBe(200);
});
