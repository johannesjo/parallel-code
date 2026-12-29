import { beforeEach, describe, expect, it, vi } from 'vitest';
import { expectDefined, type MockStoreHarness } from './test-helpers';

const { mockMarkAgentSpawned, mockRefreshUsage } = vi.hoisted(() => ({
  mockMarkAgentSpawned: vi.fn(),
  mockRefreshUsage: vi.fn(),
}));
const core = vi.hoisted(() => ({
  harness: undefined as
    | MockStoreHarness<{ agents: Record<string, AgentLike>; tasks: Record<string, TaskLike> }>
    | undefined,
}));

let mockAgents: Record<string, AgentLike> = {};
let mockTasks: Record<string, TaskLike> = {};

interface TaskLike {
  id: string;
  agentIds: string[];
  lastPrompt?: string;
  promptHistory?: Array<{ text: string; agentId?: string }>;
  mainAgentView?: 'terminal' | 'chat';
  claudeChatSessionId?: string;
  selectedAgentId?: string;
  worktreePath?: string;
  agentSessionIds?: Record<string, string>;
}

interface AgentLike {
  id: string;
  taskId: string;
  def: AgentDefLike;
  resumed: boolean;
  status: 'running' | 'exited';
  exitCode: number | null;
  signal: string | null;
  lastOutput: string[];
  generation: number;
  spawnDelayMs?: number;
  attachExisting?: boolean;
}

interface AgentDefLike {
  id: string;
  name: string;
  command: string;
  args: string[];
  resume_args: string[];
  skip_permissions_args: string[];
  description: string;
  extra_args?: string[];
}

vi.mock('./core', async () => {
  const { createMockStoreHarness } = await import('./test-helpers');
  core.harness = createMockStoreHarness({
    get agents() {
      return mockAgents;
    },
    set agents(next) {
      mockAgents = next;
    },
    get tasks() {
      return mockTasks;
    },
    set tasks(next) {
      mockTasks = next;
    },
  });
  return core.harness.moduleMock();
});

vi.mock('./taskStatus', () => ({
  markAgentSpawned: mockMarkAgentSpawned,
  refreshTaskStatus: vi.fn(),
  clearAgentActivity: vi.fn(),
}));

vi.mock('./persistence', () => ({ saveState: vi.fn() }));
vi.mock('./task-column', () => ({ widenTaskColumnForAgentPanes: vi.fn() }));
vi.mock('../lib/ipc', () => ({ invoke: vi.fn(() => Promise.resolve()) }));
vi.mock('./usage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./usage')>()),
  refreshUsage: mockRefreshUsage,
}));

import { invoke } from '../lib/ipc';
import {
  addAgentToTask,
  closeAgentInTask,
  markAgentExited,
  restartAgent,
  resumeAgentWithFlags,
  switchAgent,
  updateCustomAgent,
} from './agents';
import { store } from './core';
import { agentPromptedAt, applyAgentHookEvent } from './agentHookStatus';
import { isAgentSuspended } from './agent-suspend';

const codexDef: AgentDefLike = {
  id: 'codex',
  name: 'Codex',
  command: 'codex',
  args: [],
  resume_args: ['resume', '--last'],
  skip_permissions_args: [],
  description: '',
};

function exitedAgent(overrides: Partial<AgentLike> = {}): AgentLike {
  return {
    id: 'agent-1',
    taskId: 'task-1',
    def: codexDef,
    resumed: false,
    status: 'exited',
    exitCode: 1,
    signal: '1',
    lastOutput: ['interrupted'],
    generation: 2,
    spawnDelayMs: 500,
    attachExisting: true,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  const harness = expectDefined(core.harness, 'mock store harness');
  harness.reset(harness.state());
  mockAgents = { 'agent-1': exitedAgent() };
  mockTasks = {};
});

describe('closeAgentInTask', () => {
  beforeEach(() => {
    mockAgents = {
      'agent-1': exitedAgent({ id: 'agent-1' }),
      'agent-2': exitedAgent({ id: 'agent-2' }),
    };
    mockTasks = { 'task-1': { id: 'task-1', agentIds: ['agent-1', 'agent-2'] } };
  });

  it('keeps the last prompt on exit but forgets it when the pane is removed', async () => {
    applyAgentHookEvent({
      agentId: 'agent-1',
      taskId: 'task-1',
      event: 'UserPromptSubmit',
      state: 'working',
      at: 123,
    });
    markAgentExited('agent-1', { exit_code: 0, signal: null, last_output: [] });
    expect(agentPromptedAt('agent-1')).toBe(123);
    await closeAgentInTask('task-1', 'agent-1');
    expect(agentPromptedAt('agent-1')).toBe(0);
  });

  it('drops chat view when the chat agent is closed, so the promoted terminal stays visible', async () => {
    mockTasks['task-1'].mainAgentView = 'chat';
    mockTasks['task-1'].claudeChatSessionId = 'session-1';
    await closeAgentInTask('task-1', 'agent-1');
    expect(mockTasks['task-1'].agentIds).toEqual(['agent-2']);
    // agent-2 is now agentIds[0]; leaving 'chat' set would hide its running terminal,
    // and a carried-over session id would resume agent-1's conversation against it.
    expect(mockTasks['task-1'].mainAgentView).toBeUndefined();
    expect(mockTasks['task-1'].claudeChatSessionId).toBeUndefined();
  });

  it('leaves the view alone when a later agent is closed', async () => {
    mockTasks['task-1'].mainAgentView = 'chat';
    await closeAgentInTask('task-1', 'agent-2');
    expect(mockTasks['task-1'].agentIds).toEqual(['agent-1']);
    expect(mockTasks['task-1'].mainAgentView).toBe('chat');
  });
});

describe('restartAgent', () => {
  it('marks the next terminal mount as an explicit process replacement', () => {
    restartAgent('agent-1', true);

    expect(mockAgents['agent-1']).toMatchObject({
      status: 'running',
      exitCode: null,
      signal: null,
      lastOutput: [],
      resumed: true,
      generation: 3,
      attachExisting: false,
    });
    expect(mockAgents['agent-1'].spawnDelayMs).toBeUndefined();
    expect(mockMarkAgentSpawned).toHaveBeenCalledWith('agent-1');
  });
});

describe('a suspended agent', () => {
  // The state loadState gives an agent it restores without starting.
  const suspended = () =>
    exitedAgent({ exitCode: null, signal: 'suspended', lastOutput: [], generation: 0 });

  it('is told apart from one that exited or failed to start', () => {
    expect(isAgentSuspended(suspended())).toBe(true);
    expect(isAgentSuspended(exitedAgent())).toBe(false);
    expect(isAgentSuspended(exitedAgent({ signal: 'spawn_failed' }))).toBe(false);
    expect(isAgentSuspended({ ...suspended(), status: 'running', signal: null })).toBe(false);
    expect(isAgentSuspended(undefined)).toBe(false);
  });

  it('continues its conversation on Resume', () => {
    mockAgents = { 'agent-1': suspended() };
    restartAgent('agent-1', true);
    expect(isAgentSuspended(mockAgents['agent-1'])).toBe(false);
    expect(mockAgents['agent-1']).toMatchObject({ status: 'running', signal: null, resumed: true });
    expect(mockMarkAgentSpawned).toHaveBeenCalledWith('agent-1');
  });

  it('starts over on Restart', () => {
    mockAgents = { 'agent-1': suspended() };
    restartAgent('agent-1', false);
    expect(isAgentSuspended(mockAgents['agent-1'])).toBe(false);
    expect(mockAgents['agent-1']).toMatchObject({
      status: 'running',
      signal: null,
      resumed: false,
    });
  });

  it('starts when switched to another agent', () => {
    mockAgents = { 'agent-1': suspended() };
    switchAgent('agent-1', { ...codexDef, id: 'claude', command: 'claude' });
    expect(isAgentSuspended(mockAgents['agent-1'])).toBe(false);
    expect(mockAgents['agent-1']).toMatchObject({ status: 'running', signal: null });
  });
});

describe('resumeAgentWithFlags', () => {
  it('resumes the pane with the flags on its own def copy', () => {
    resumeAgentWithFlags('agent-1', ['--chrome']);

    expect(mockAgents['agent-1']).toMatchObject({
      def: { ...codexDef, extra_args: ['--chrome'] },
      status: 'running',
      resumed: true,
      generation: 3,
    });
    expect(codexDef.extra_args).toBeUndefined();
    expect(mockMarkAgentSpawned).toHaveBeenCalledWith('agent-1');
  });

  it('removes the flags when given none', () => {
    resumeAgentWithFlags('agent-1', ['--chrome']);
    resumeAgentWithFlags('agent-1', []);

    expect(mockAgents['agent-1'].def).not.toHaveProperty('extra_args');
    expect(mockAgents['agent-1'].resumed).toBe(true);
  });
});

describe('switchAgent', () => {
  it('marks the next terminal mount as an explicit process replacement', () => {
    const claudeDef: AgentDefLike = {
      ...codexDef,
      id: 'claude',
      name: 'Claude',
      command: 'claude',
    };

    switchAgent('agent-1', claudeDef);

    expect(mockAgents['agent-1']).toMatchObject({
      def: claudeDef,
      status: 'running',
      exitCode: null,
      signal: null,
      lastOutput: [],
      resumed: false,
      generation: 3,
      attachExisting: false,
    });
    expect(mockAgents['agent-1'].spawnDelayMs).toBeUndefined();
    expect(mockMarkAgentSpawned).toHaveBeenCalledWith('agent-1');
  });
});

describe('prompt history on a new conversation', () => {
  beforeEach(() => {
    mockAgents = {
      'agent-1': exitedAgent({ id: 'agent-1' }),
      'agent-2': exitedAgent({ id: 'agent-2' }),
    };
    mockTasks = {
      'task-1': {
        id: 'task-1',
        agentIds: ['agent-1', 'agent-2'],
        lastPrompt: 'second pane',
        promptHistory: [
          { text: 'legacy' },
          { text: 'first pane', agentId: 'agent-1' },
          { text: 'second pane', agentId: 'agent-2' },
        ],
      },
    };
  });

  it.each([
    ['switching CLI', () => switchAgent('agent-1', { ...codexDef, id: 'claude' })],
    ['a fresh restart', () => restartAgent('agent-1', false)],
    ['closing the pane', () => closeAgentInTask('task-1', 'agent-1')],
  ])('drops only that agent’s prompts after %s', async (_, act) => {
    await act();
    // Untagged entries predate tagging and belong to the main agent.
    expect(mockTasks['task-1'].promptHistory).toEqual([
      { text: 'second pane', agentId: 'agent-2' },
    ]);
    expect(mockTasks['task-1'].lastPrompt).toBe('second pane');
  });

  it('keeps prompts when resuming the same conversation', () => {
    restartAgent('agent-1', true);
    expect(mockTasks['task-1'].promptHistory).toHaveLength(3);
  });

  it('empties the history when the last agent with prompts starts over', () => {
    restartAgent('agent-2', false);
    restartAgent('agent-1', false);
    expect(mockTasks['task-1'].promptHistory).toBeUndefined();
    expect(mockTasks['task-1'].lastPrompt).toBe('');
  });
});

describe('addAgentToTask', () => {
  const claudeDef: AgentDefLike = { ...codexDef, id: 'claude', command: 'claude', resume_args: [] };

  it('pins an id-less first pane to its session before a second pane can take over', async () => {
    mockAgents = { 'agent-1': exitedAgent({ def: claudeDef }) };
    mockTasks = { 'task-1': { id: 'task-1', agentIds: ['agent-1'], worktreePath: '/wt' } };
    vi.mocked(invoke).mockResolvedValueOnce([
      { id: 'codex-thread', agent: 'codex', cwd: '/wt', updatedAt: 3 },
      { id: 'teleported', agent: 'claude', cwd: '/wt', updatedAt: 2 },
    ]);
    const added = await addAgentToTask('task-1', claudeDef);
    expect(mockTasks['task-1'].agentSessionIds?.['agent-1']).toBe('teleported');
    // The new pane gets a fresh id of its own, not the pinned one.
    const addedId = expectDefined(added, 'added agent id');
    expect(mockTasks['task-1'].agentSessionIds?.[addedId]).not.toBe('teleported');
  });

  it('leaves a first pane that already has its id alone', async () => {
    mockAgents = { 'agent-1': exitedAgent({ def: claudeDef }) };
    mockTasks = {
      'task-1': {
        id: 'task-1',
        agentIds: ['agent-1'],
        worktreePath: '/wt',
        agentSessionIds: { 'agent-1': 'own' },
      },
    };
    await addAgentToTask('task-1', claudeDef);
    expect(invoke).not.toHaveBeenCalled();
    expect(mockTasks['task-1'].agentSessionIds?.['agent-1']).toBe('own');
  });
});

describe('markAgentExited', () => {
  const exitInfo = { exit_code: 0, signal: null, last_output: ['bye'] };

  it('records the exit and refreshes Claude usage for a Claude Code agent', () => {
    mockAgents = {
      'agent-1': exitedAgent({ status: 'running', def: { ...codexDef, id: 'claude-code' } }),
    };

    markAgentExited('agent-1', exitInfo);

    expect(mockAgents['agent-1']).toMatchObject({
      status: 'exited',
      exitCode: 0,
      lastOutput: ['bye'],
    });
    expect(mockRefreshUsage).toHaveBeenCalledTimes(1);
    expect(mockRefreshUsage).toHaveBeenCalledWith('claude');
  });

  it('refreshes Codex usage for a Codex agent', () => {
    mockAgents = { 'agent-1': exitedAgent({ status: 'running' }) };

    markAgentExited('agent-1', exitInfo);

    expect(mockRefreshUsage).toHaveBeenCalledWith('codex');
  });

  it('leaves usage alone when an agent without a tracked meter exits', () => {
    mockAgents = {
      'agent-1': exitedAgent({ status: 'running', def: { ...codexDef, id: 'gemini' } }),
    };

    markAgentExited('agent-1', exitInfo);

    expect(mockAgents['agent-1'].status).toBe('exited');
    expect(mockRefreshUsage).not.toHaveBeenCalled();
  });
});

describe('updateCustomAgent', () => {
  const kimi: AgentDefLike = {
    id: 'custom-kimi',
    name: 'Kimi',
    command: 'kimi',
    args: [],
    resume_args: [],
    skip_permissions_args: [],
    description: 'Custom agent: Kimi',
  };
  const edited = {
    name: 'Kimi K2',
    command: '/opt/bin/kimi',
    args: ['--model', 'k2'],
    resume_args: ['--continue'],
    skip_permissions_args: ['--yolo'],
  };

  beforeEach(() => {
    vi.mocked(invoke).mockResolvedValue([]);
    Object.assign(store, { customAgents: [kimi], availableAgents: [] });
  });

  it('keeps the id and updates the saved custom agent', () => {
    updateCustomAgent('custom-kimi', edited);
    expect(store.customAgents).toEqual([
      { ...edited, id: 'custom-kimi', description: 'Custom agent: Kimi K2' },
    ]);
  });

  it("updates every pane's copy but keeps the flags a pane added itself", () => {
    mockAgents = {
      'agent-1': exitedAgent({ def: { ...kimi, extra_args: ['--verbose'] } }),
      'agent-2': exitedAgent({ id: 'agent-2' }),
    };
    updateCustomAgent('custom-kimi', edited);
    expect(mockAgents['agent-1'].def).toMatchObject({ ...edited, extra_args: ['--verbose'] });
    expect(mockAgents['agent-2'].def).toBe(codexDef);
  });

  it('updates the copies collapsed tasks saved', () => {
    mockTasks = {
      'task-1': {
        id: 'task-1',
        agentIds: [],
        savedAgentDef: kimi,
        savedAgentDefs: [kimi, codexDef],
      } as TaskLike,
    };
    updateCustomAgent('custom-kimi', edited);
    const task = mockTasks['task-1'] as TaskLike & {
      savedAgentDef: AgentDefLike;
      savedAgentDefs: AgentDefLike[];
    };
    expect(task.savedAgentDef).toMatchObject(edited);
    expect(task.savedAgentDefs[0]).toMatchObject(edited);
    expect(task.savedAgentDefs[1]).toBe(codexDef);
  });

  it('ignores an id that is not a custom agent', () => {
    updateCustomAgent('codex', edited);
    expect(store.customAgents).toEqual([kimi]);
    expect(mockAgents['agent-1'].def).toBe(codexDef);
  });
});
