import { reconcile } from 'solid-js/store';
import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import type { ConsultView } from '../../electron/shared/consult';
import { invoke } from '../lib/ipc';
import { ConsultStrip } from '../components/ConsultStrip';
import { setStore } from './core';
import { consultContext, startConsults } from './consults';
import type { AgentDef } from '../ipc/types';
import type { Agent, Project, Task } from './types';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn() }));
vi.mock('../lib/log', () => ({ warn: vi.fn(), errMessage: String }));

const task = {
  id: 'task-1',
  name: 'Task',
  projectId: 'project',
  branchName: 'task/one',
  worktreePath: '/repo/task-1',
  agentIds: ['agent-1'],
  shellAgentIds: [],
  notes: '',
  lastPrompt: '',
  gitIsolation: 'worktree',
} as Task;

const listeners = new Map<string, (data: unknown) => void>();

function consult(overrides: Partial<ConsultView> = {}): ConsultView {
  return {
    id: 'c1',
    taskId: task.id,
    callerAgentId: 'agent-1',
    agent: 'codex',
    question: 'Is the plan sound?\nMore context',
    state: 'answered',
    startedAt: 1,
    endedAt: 2,
    answer: 'Mostly.',
    notice: 'pending',
    ...overrides,
  };
}

let cleanup: (() => void) | undefined;
beforeEach(() => {
  vi.useFakeTimers();
  listeners.clear();
  vi.stubGlobal('electron', {
    ipcRenderer: {
      on: vi.fn((channel: string, listener: (data: unknown) => void) => {
        listeners.set(channel, listener);
        return () => listeners.delete(channel);
      }),
    },
  });
  vi.mocked(invoke).mockResolvedValue(undefined);
  setStore('tasks', reconcile({ [task.id]: { ...task } }));
  setStore('agents', reconcile({ 'agent-1': { id: 'agent-1', taskId: task.id } as Agent }));
  setStore('consultEnabled', true);
  cleanup = startConsults();
});
afterEach(() => {
  listeners.get(IPC.ConsultChanged)?.({ taskId: task.id, consults: [] });
  cleanup?.();
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

const deliverCalls = () =>
  vi
    .mocked(invoke)
    .mock.calls.filter(([, args]) => (args as { action?: string }).action === 'deliver');

describe('consultContext', () => {
  it("runs in the task's worktree", () => {
    expect(consultContext(task.id, 'codex')).toMatchObject({
      cwd: '/repo/task-1',
      projectId: 'project',
    });
  });

  it('refuses when the setting is off, the task is missing or runs in Docker', () => {
    setStore('consultEnabled', false);
    expect(() => consultContext(task.id, 'codex')).toThrow('turned off');
    setStore('consultEnabled', true);
    expect(() => consultContext('missing', 'codex')).toThrow('cannot run consults');
    setStore('tasks', task.id, 'closingStatus', 'closing');
    expect(() => consultContext(task.id, 'codex')).toThrow('cannot run consults');
    setStore('tasks', task.id, 'closingStatus', undefined);
    setStore('tasks', task.id, 'dockerMode', true);
    expect(() => consultContext(task.id, 'codex')).toThrow('Docker');
  });

  it('lets Project chat consult its strategist even with the setting off', () => {
    setStore('consultEnabled', false);
    setStore('projects', [{ id: 'project', name: 'P', path: '/repo' } as Project]);
    setStore('agentEnvFiles', {});
    const def = { id: 'claude', command: 'claude', args: [] } as unknown as AgentDef;
    setStore('tasks', 'kanban-agent-project', {
      ...task,
      id: 'kanban-agent-project',
      worktreePath: '/repo',
      agentIds: ['chat-agent'],
    });
    setStore('agents', 'chat-agent', { id: 'chat-agent', def } as Agent);
    expect(consultContext('kanban-agent-project', 'codex')).toEqual({
      cwd: '/repo',
      projectId: 'project',
      envFile: undefined,
      provider: 'claude',
      model: 'opus',
      effort: 'high',
    });
  });

  it('refuses for the sub-task of a Docker coordinator', () => {
    setStore('tasks', 'coordinator', { ...task, id: 'coordinator', dockerMode: true });
    setStore('tasks', task.id, 'coordinatedBy', 'coordinator');
    expect(() => consultContext(task.id, 'codex')).toThrow('Docker');
  });
});

describe('consult notices', () => {
  it('asks main to deliver a pending notice', () => {
    listeners.get(IPC.ConsultChanged)?.({ taskId: task.id, consults: [consult()] });
    vi.advanceTimersByTime(500);
    expect(deliverCalls()).toEqual([[IPC.ConsultRequest, { action: 'deliver', consultId: 'c1' }]]);
  });

  it('keeps the notice of a close until the task stays open and its agent runs again', () => {
    setStore('tasks', task.id, 'closingStatus', 'closing');
    setStore('agents', 'agent-1', 'status', 'running');
    const cancelled = consult({ state: 'cancelled', cancelledBy: 'close' });
    listeners.get(IPC.ConsultChanged)?.({ taskId: task.id, consults: [cancelled] });
    vi.advanceTimersByTime(1_000);
    expect(deliverCalls()).toEqual([]);

    // The removal failed; the close had stopped the agent.
    setStore('tasks', task.id, 'closingStatus', 'error');
    setStore('agents', 'agent-1', 'status', 'exited');
    vi.advanceTimersByTime(1_000);
    expect(deliverCalls()).toEqual([]);

    setStore('agents', 'agent-1', 'status', 'running');
    vi.advanceTimersByTime(500);
    expect(deliverCalls()).toHaveLength(1);
  });

  it('tells a chat of a cancel by a close, though its session is no agent here', () => {
    setStore('tasks', task.id, 'closingStatus', 'closing');
    const cancelled = consult({
      state: 'cancelled',
      cancelledBy: 'close',
      callerAgentId: 'chat-session',
    });
    listeners.get(IPC.ConsultChanged)?.({ taskId: task.id, consults: [cancelled] });
    vi.advanceTimersByTime(1_000);
    expect(deliverCalls()).toEqual([]);

    setStore('tasks', task.id, 'closingStatus', 'error');
    vi.advanceTimersByTime(500);
    expect(deliverCalls()).toHaveLength(1);
  });

  it('waits while the user has an unsent draft in the task prompt', () => {
    setStore('tasks', task.id, 'promptDraft', 'half-typed');
    listeners.get(IPC.ConsultChanged)?.({ taskId: task.id, consults: [consult()] });
    vi.advanceTimersByTime(1_500);
    expect(deliverCalls()).toEqual([]);
  });
});

let dispose: (() => void) | undefined;
function mount(): HTMLElement {
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <ConsultStrip taskId={task.id} />, host);
  return host;
}

describe('ConsultStrip', () => {
  afterEach(() => {
    dispose?.();
    document.body.innerHTML = '';
  });

  it('lists consults and offers Cancel only while one runs', () => {
    listeners.get(IPC.ConsultChanged)?.({
      taskId: task.id,
      consults: [consult(), consult({ id: 'c2', state: 'running', answer: undefined })],
    });
    const host = mount();
    expect(host.querySelector('summary')?.textContent).toBe('Consults: 1 running, 1 finished');
    expect(host.textContent?.split('Is the plan sound?')).toHaveLength(3);
    const buttons = [...host.querySelectorAll('button')];
    expect(buttons.map((b) => b.textContent)).toEqual(['Cancel']);
    buttons[0]?.click();
    expect(invoke).toHaveBeenCalledWith(IPC.ConsultRequest, {
      action: 'cancel',
      taskId: task.id,
      consultId: 'c2',
    });
  });

  it('shows nothing when the task has no consults', () => {
    expect(mount().textContent).toBe('');
  });
});
