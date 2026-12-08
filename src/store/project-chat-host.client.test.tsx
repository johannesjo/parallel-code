import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSignal } from 'solid-js';
import { produce } from 'solid-js/store';
import type { AgentDef } from '../ipc/types';
import { setStore, store } from './core';
import {
  hostedProjectChatIds,
  offerProjectChatSlot,
  projectChatSlot,
  resetProjectChatHostState,
  startProjectChatKeeper,
} from './project-chat-host';
import type { Agent, Project, Task } from './types';

const [availability, setAvailability] = createSignal<'loading' | 'ready'>('loading');
const mocks = vi.hoisted(() => ({ ensure: vi.fn(), restart: vi.fn() }));
vi.mock('../lib/ipc', () => ({ invoke: vi.fn(), Channel: vi.fn() }));
vi.mock('./github-agent', () => ({
  githubAgentAvailability: () => availability(),
  ensureProjectAgentTask: mocks.ensure,
}));
vi.mock('./agents', () => ({ restartAgent: mocks.restart }));
vi.mock('./projects', async () => {
  const { store } = await import('./core');
  return { isPlannableProject: (id: string) => store.projects.some((p) => p.id === id) };
});
vi.mock('./project-chat', async () => {
  const { store } = await import('./core');
  return {
    projectChatSettings: (id: string) => store.projects.find((p) => p.id === id)?.projectChat ?? {},
  };
});

const CHAT = 'kanban-agent-proj';
const claude = { id: 'claude', name: 'Claude', command: 'claude', args: [] } as unknown as AgentDef;

const project = (id: string, keepRunning = true): Project => ({
  id,
  name: id,
  path: `/${id}`,
  color: '#fff',
  ...(keepRunning && { projectChat: { keepRunning: true } }),
});

function addChat(taskId = CHAT, projectId = 'proj') {
  setStore(
    produce((s) => {
      s.tasks[taskId] = {
        id: taskId,
        name: projectId,
        projectId,
        gitIsolation: 'none',
        branchName: '',
        worktreePath: `/${projectId}`,
        agentIds: [taskId],
        shellAgentIds: [],
        notes: '',
        lastPrompt: '',
      } as Task;
      s.agents[taskId] = {
        id: taskId,
        taskId,
        def: claude,
        resumed: false,
        status: 'running',
        exitCode: null,
        signal: null,
        lastOutput: [],
        generation: 0,
      } as Agent;
    }),
  );
}

const exit = (signal: string | null = null) =>
  setStore('agents', CHAT, { status: 'exited', signal });
const agent = () => store.agents[CHAT];
let stop: (() => void) | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  mocks.ensure.mockReset().mockImplementation((taskId: string, p: Project) => {
    addChat(taskId, p.id);
    return store.tasks[taskId];
  });
  mocks.restart.mockReset().mockImplementation((agentId: string, resume: boolean) =>
    setStore('agents', agentId, (a) => ({
      status: 'running' as const,
      signal: null,
      resumed: resume,
      generation: a.generation + 1,
    })),
  );
  setAvailability('ready');
  setStore(
    produce((s) => {
      s.projects = [project('proj')];
      s.tasks = {};
      s.agents = {};
    }),
  );
});

afterEach(() => {
  stop?.();
  stop = undefined;
  resetProjectChatHostState();
  vi.useRealTimers();
});

describe('the Project chat host', () => {
  it('hosts the projects Plan shows and those kept running', () => {
    setStore('projects', [project('proj'), project('shown', false), project('neither', false)]);
    const slot = document.createElement('div');
    const take = offerProjectChatSlot('shown', slot);
    expect(projectChatSlot('shown')).toBe(slot);
    expect(hostedProjectChatIds()).toEqual(['proj', 'shown']);
    take();
    expect(hostedProjectChatIds()).toEqual(['proj']);
  });

  it('keeps a newer pane’s slot when an older one is taken back', () => {
    const older = document.createElement('div');
    const newer = document.createElement('div');
    const takeOlder = offerProjectChatSlot('proj', older);
    offerProjectChatSlot('proj', newer);
    takeOlder();
    expect(projectChatSlot('proj')).toBe(newer);
  });
});

describe('the Project chat keeper', () => {
  it('starts Project chat once the agent list has loaded, only where it is kept running', () => {
    setAvailability('loading');
    setStore('projects', [project('proj'), project('other', false)]);
    stop = startProjectChatKeeper();
    expect(mocks.ensure).not.toHaveBeenCalled();
    setAvailability('ready');
    expect(mocks.ensure).toHaveBeenCalledTimes(1);
    expect(mocks.ensure).toHaveBeenCalledWith(CHAT, expect.objectContaining({ id: 'proj' }));
    // Its task exists now; a later change starts nothing more.
    setStore('projects', 0, 'name', 'Renamed');
    expect(mocks.ensure).toHaveBeenCalledTimes(1);
  });

  it('restarts an exited session after a backoff, resuming its conversation', () => {
    addChat();
    stop = startProjectChatKeeper();
    vi.advanceTimersByTime(60_000);
    exit();
    vi.advanceTimersByTime(4_999);
    expect(mocks.restart).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(mocks.restart).toHaveBeenCalledWith(CHAT, true);
  });

  it('waits longer after each quick exit and starts fresh when a resume exits at once', () => {
    addChat();
    stop = startProjectChatKeeper();
    exit();
    vi.advanceTimersByTime(5_000);
    expect(mocks.restart).toHaveBeenLastCalledWith(CHAT, true);
    // The resumed session exits again within seconds.
    vi.advanceTimersByTime(2_000);
    exit();
    vi.advanceTimersByTime(29_999);
    expect(mocks.restart).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(mocks.restart).toHaveBeenLastCalledWith(CHAT, false);
    // A fresh start that exits quickly still resumes, after two minutes.
    exit();
    vi.advanceTimersByTime(120_000);
    expect(mocks.restart).toHaveBeenLastCalledWith(CHAT, true);
    expect(mocks.restart).toHaveBeenCalledTimes(3);
  });

  it('starts the backoff over after a long run', () => {
    addChat();
    stop = startProjectChatKeeper();
    exit();
    vi.advanceTimersByTime(5_000);
    exit();
    vi.advanceTimersByTime(30_000);
    expect(mocks.restart).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(10 * 60_000);
    exit();
    vi.advanceTimersByTime(5_000);
    expect(mocks.restart).toHaveBeenCalledTimes(3);
  });

  it('leaves a session the user restarted meanwhile to them', () => {
    addChat();
    stop = startProjectChatKeeper();
    exit();
    setStore('agents', CHAT, (a) => ({ status: 'running' as const, generation: a.generation + 1 }));
    vi.advanceTimersByTime(600_000);
    expect(mocks.restart).not.toHaveBeenCalled();
    expect(agent()?.generation).toBe(1);
  });

  it('restarts a session the user restarted that exits before the planned restart', () => {
    addChat();
    stop = startProjectChatKeeper();
    exit();
    setStore('agents', CHAT, (a) => ({ status: 'running' as const, generation: a.generation + 1 }));
    exit();
    vi.advanceTimersByTime(600_000);
    expect(mocks.restart).toHaveBeenCalledTimes(1);
    expect(agent()).toMatchObject({ status: 'running', generation: 2 });
  });

  it('plans again when a newer session exits before it was seen running', () => {
    addChat();
    stop = startProjectChatKeeper();
    exit();
    setStore('agents', CHAT, (a) => ({ generation: a.generation + 1 }));
    vi.advanceTimersByTime(600_000);
    expect(mocks.restart).toHaveBeenCalledTimes(1);
    expect(agent()).toMatchObject({ status: 'running', generation: 2 });
  });

  it('stops restarting once the setting is off, leaving the session alone', () => {
    addChat();
    stop = startProjectChatKeeper();
    exit();
    setStore('projects', 0, { projectChat: undefined });
    vi.advanceTimersByTime(600_000);
    expect(mocks.restart).not.toHaveBeenCalled();
    expect(agent()?.status).toBe('exited');
  });

  it('does not restart a suspended session, which waits for Resume', () => {
    addChat();
    stop = startProjectChatKeeper();
    exit('suspended');
    vi.advanceTimersByTime(600_000);
    expect(mocks.restart).not.toHaveBeenCalled();
  });

  it('clears what it planned when stopped', () => {
    addChat();
    stop = startProjectChatKeeper();
    exit();
    stop();
    stop = undefined;
    vi.advanceTimersByTime(600_000);
    expect(mocks.restart).not.toHaveBeenCalled();
  });
});
