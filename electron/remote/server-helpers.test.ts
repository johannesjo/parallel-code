import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import type { IncomingMessage } from 'node:http';
import type { Coordinator } from '../mcp/coordinator.js';
import type { ApiTaskDetail } from '../mcp/types.js';

vi.mock('../ipc/pty.js', () => ({
  writeToAgent: vi.fn(),
  resizeAgent: vi.fn(),
  killAgent: vi.fn(),
  subscribeToAgent: vi.fn(),
  subscribeToAgentRendered: vi.fn(() => null),
  unsubscribeFromAgent: vi.fn(),
  getAgentScrollback: vi.fn(() => null),
  getActiveAgentIds: vi.fn(() => []),
  getAgentMeta: vi.fn(() => null),
  getAgentCols: vi.fn(() => 80),
  getAgentRows: vi.fn(() => 24),
  onPtyEvent: vi.fn(() => vi.fn()),
}));

vi.mock('./protocol.js', () => ({
  parseClientMessage: vi.fn(() => null),
}));

const pty = await import('../ipc/pty.js');
const { requireOwnedTask, readCoordinatorBody } = await import('./coordinator-handlers.js');
const { buildAgentList, withSuspendedTasks, withProjectChats } = await import('./agent-list.js');
const { pickNetworkIps } = await import('./network-address.js');

type FakeRequest = EventEmitter & { destroy: ReturnType<typeof vi.fn> };

function makeFakeRequest(): FakeRequest {
  const req = new EventEmitter() as FakeRequest;
  req.destroy = vi.fn();
  return req;
}

const task: ApiTaskDetail = {
  id: 'task-a',
  name: 'Task A',
  branchName: 'task/a',
  worktreePath: '/tmp/task-a',
  projectId: 'project-1',
  agentId: 'agent-a',
  status: 'idle',
  coordinatorTaskId: 'coordinator-a',
  exitCode: null,
};

function makeCoordinator(detail: ApiTaskDetail | null): Coordinator {
  return {
    getTaskStatus: vi.fn(() => detail),
  } as unknown as Coordinator;
}

describe('requireOwnedTask', () => {
  it('returns a task owned by the caller without replying', () => {
    const replies: Array<{ status: number; body: unknown }> = [];

    expect(
      requireOwnedTask(makeCoordinator(task), task.id, 'coordinator-a', (status, body) => {
        replies.push({ status, body });
      }),
    ).toBe(task);
    expect(replies).toEqual([]);
  });

  it('replies 404 for missing tasks', () => {
    const replies: Array<{ status: number; body: unknown }> = [];

    expect(
      requireOwnedTask(makeCoordinator(null), 'missing', 'coordinator-a', (status, body) => {
        replies.push({ status, body });
      }),
    ).toBeNull();
    expect(replies).toEqual([{ status: 404, body: { error: 'task not found' } }]);
  });

  it('replies 403 when the caller does not own the task', () => {
    const replies: Array<{ status: number; body: unknown }> = [];

    expect(
      requireOwnedTask(makeCoordinator(task), task.id, 'coordinator-b', (status, body) => {
        replies.push({ status, body });
      }),
    ).toBeNull();
    expect(replies).toEqual([{ status: 403, body: { error: 'forbidden' } }]);
  });
});

describe('readCoordinatorBody', () => {
  it('sends the 413 reply before the connection is torn down', async () => {
    const req = makeFakeRequest();
    const replies: Array<{ status: number; body: unknown }> = [];
    const jsonReply = (status: number, body: unknown) => replies.push({ status, body });

    const pending = readCoordinatorBody(req as unknown as IncomingMessage, jsonReply).catch(
      () => undefined,
    );

    req.emit('data', Buffer.alloc(1_000_001, 'a'));
    await pending;

    expect(replies).toEqual([{ status: 413, body: { error: 'Request body too large' } }]);
    expect(req.destroy).not.toHaveBeenCalled();
  });
});

describe('buildAgentList', () => {
  it('includes active agents and incorporates collapsed tasks', () => {
    vi.mocked(pty.getActiveAgentIds).mockReturnValue(['agent-1']);
    vi.mocked(pty.getAgentMeta).mockImplementation((id) =>
      id === 'agent-1'
        ? ({
            agentId: 'agent-1',
            taskId: 'task-1',
            isShell: false,
            command: 'node',
            args: [],
            cols: 80,
            rows: 24,
            createdAt: Date.now(),
          } as ReturnType<typeof pty.getAgentMeta>)
        : null,
    );

    const getTaskName = (id: string) => (id === 'task-1' ? 'Task 1' : 'Task 2');
    const getAgentStatus = () => ({
      status: 'running' as const,
      exitCode: null,
      lastLine: 'Working...',
    });
    const getTaskAttention = () => 'active' as const;
    const getTaskContext = (id: string) =>
      id === 'task-2'
        ? {
            projectName: 'Proj',
            projectColor: '#fff',
            agentName: 'AgentDef',
            lastLine: 'Last known line',
            taskName: 'Task 2 Name',
            collapsed: true,
          }
        : undefined;
    const getCollapsedTaskIds = () => ['task-2'];

    const agents = buildAgentList(
      getTaskName,
      getAgentStatus,
      getTaskAttention,
      getTaskContext,
      getCollapsedTaskIds,
    );

    expect(agents).toHaveLength(2);
    expect(agents[0]).toMatchObject({
      agentId: 'agent-1',
      taskId: 'task-1',
      taskName: 'Task 1',
      status: 'running',
    });
    expect(agents[1]).toMatchObject({
      agentId: 'collapsed:task-2',
      taskId: 'task-2',
      taskName: 'Task 2 Name',
      projectName: 'Proj',
      status: 'exited',
      collapsed: true,
      lastLine: 'Last known line',
    });
  });

  it('marks existing agents as collapsed if present in getCollapsedTaskIds', () => {
    vi.mocked(pty.getActiveAgentIds).mockReturnValue(['agent-1']);
    vi.mocked(pty.getAgentMeta).mockImplementation(
      () =>
        ({
          agentId: 'agent-1',
          taskId: 'task-1',
          isShell: false,
        }) as ReturnType<typeof pty.getAgentMeta>,
    );

    const agents = buildAgentList(
      () => 'Task 1',
      () => ({ status: 'running', exitCode: null, lastLine: '' }),
      () => 'idle',
      undefined,
      () => ['task-1'],
    );

    expect(agents).toHaveLength(1);
    expect(agents[0]).toMatchObject({
      agentId: 'agent-1',
      taskId: 'task-1',
      collapsed: true,
    });
  });
});

describe('withSuspendedTasks', () => {
  const describeTask = (taskId: string) => ({
    taskName: `Name of ${taskId}`,
    lastLine: '',
    attention: 'idle' as const,
    projectName: 'Proj',
  });
  const running = {
    agentId: 'agent-1',
    taskId: 'task-1',
    taskName: 'Task 1',
    status: 'running' as const,
    exitCode: null,
    lastLine: '',
    attention: 'active' as const,
  };

  it('lists a suspended task, which has no process to be listed by', () => {
    const agents = withSuspendedTasks([running], ['task-2'], describeTask);

    expect(agents).toHaveLength(2);
    expect(agents[0]).toBe(running);
    expect(agents[1]).toMatchObject({
      taskId: 'task-2',
      taskName: 'Name of task-2',
      projectName: 'Proj',
      status: 'exited',
      exitCode: null,
      suspended: true,
    });
    // The phone keys its list and its routes on the agent id.
    expect(agents[1].agentId).not.toBe(running.agentId);
  });

  it('keeps the live entry of a task whose suspension is out of date', () => {
    expect(withSuspendedTasks([running], ['task-1'], describeTask)).toEqual([running]);
  });
});

describe('pickNetworkIps', () => {
  const v4 = (address: string) => [
    { family: 'IPv4' as const, address, internal: false, netmask: '', mac: '', cidr: null },
  ];

  it('skips container bridges by name but keeps an office LAN on 172.16/12', () => {
    expect(
      pickNetworkIps({
        docker0: v4('172.17.0.1'),
        'br-0123abcd': v4('172.18.0.1'),
        eth0: v4('172.20.4.7'),
        tailscale0: v4('100.101.102.103'),
      }),
    ).toEqual({ wifi: '172.20.4.7', tailscale: '100.101.102.103', lan: ['172.20.4.7'] });
  });

  it('prefers other addresses to a 172.16/12 one, and keeps public 172 addresses', () => {
    expect(
      pickNetworkIps({
        'vEthernet (WSL)': v4('172.25.96.1'),
        'Wi-Fi': v4('192.168.1.20'),
        eth1: v4('172.5.0.9'),
      }),
    ).toEqual({
      wifi: '192.168.1.20',
      tailscale: null,
      lan: ['192.168.1.20', '172.5.0.9', '172.25.96.1'],
    });
  });
});

describe('withProjectChats', () => {
  const describeTask = (taskId: string) => ({
    taskName: taskId.startsWith('kanban-agent-') ? 'Project chat' : `Name of ${taskId}`,
    lastLine: 'Last words',
    attention: 'idle' as const,
    projectName: 'Proj',
    // What a task's context carries, which Project chat has no use for.
    lane: 'working' as const,
    collapsed: false,
  });
  const entry = (taskId: string, agentId = `agent-${taskId}`) => ({
    agentId,
    taskId,
    taskName: taskId,
    status: 'running' as const,
    exitCode: null,
    lastLine: '',
    attention: 'active' as const,
  });

  it('pins each Project chat above the tasks, with or without a process', () => {
    const task = entry('task-1');
    const agents = withProjectChats(
      [task, entry('kanban-agent-p1', 'pty-chat')],
      ['kanban-agent-p1', 'kanban-agent-p2'],
      describeTask,
    );
    expect(agents.map((agent) => agent.taskId)).toEqual([
      'kanban-agent-p1',
      'kanban-agent-p2',
      'task-1',
    ]);
    expect(agents[0]).toEqual({
      agentId: 'pty-chat',
      taskId: 'kanban-agent-p1',
      taskName: 'Project chat',
      status: 'running',
      exitCode: null,
      lastLine: 'Last words',
      attention: 'idle',
      projectName: 'Proj',
      projectChat: 'p1',
    });
    // Not running: listed all the same, since a message to it waits until it runs.
    expect(agents[1]).toMatchObject({
      agentId: 'project-chat:kanban-agent-p2',
      status: 'exited',
      projectChat: 'p2',
    });
    expect(agents[2]).toBe(task);
  });

  it('marks a Project chat that runs as a native chat, which has no terminal to show', () => {
    const chat = (status: 'running' | 'exited') => ({
      ...entry('kanban-agent-p1', 'chat-1'),
      status,
      kind: 'chat' as const,
    });
    const listed = (agents: Parameters<typeof withProjectChats>[0]) =>
      withProjectChats(agents, ['kanban-agent-p1'], describeTask)[0];
    expect(listed([chat('running')])).toMatchObject({
      agentId: 'chat-1',
      kind: 'chat',
      projectChat: 'p1',
    });
    // Ended on its own: the conversation can still be read.
    expect(listed([chat('exited')])).toMatchObject({ kind: 'chat', status: 'exited' });
    expect(listed([])).not.toHaveProperty('kind');
    expect(listed([entry('kanban-agent-p1')])).not.toHaveProperty('kind');
  });

  it('drops the other page agents, which are not tasks, and ids that are not Project chat', () => {
    const agents = withProjectChats(
      [entry('task-1'), entry('gh-agent-p1'), entry('doc-agent-p3'), entry('kanban-agent-p4')],
      ['task-1', 'kanban-agent-', 'gh-agent-p1'],
      describeTask,
    );
    // A Project chat session the desktop does not describe is not listed either.
    expect(agents.map((agent) => agent.taskId)).toEqual(['task-1']);
    expect(agents[0].projectChat).toBeUndefined();
  });
});
