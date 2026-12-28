import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { produce } from 'solid-js/store';
import type { AgentDef } from '../ipc/types';
import { ProjectChatHandoverStatus } from '../components/ProjectChatMenu';
import { applyAgentHookEvent, clearAgentHookStatus } from './agentHookStatus';
import { setStore, store } from './core';
import {
  HANDOVER_TIMEOUT_MS,
  skipHandover,
  startFreshProjectChatWithHandover,
  writingHandover,
} from './project-chat-fresh-handover';
import { markProjectChatEnding } from './project-chat-host';
import {
  markProjectChatRendered,
  projectChatBlocker,
  resetProjectChatSendState,
} from './project-chat-send';
import type { Agent, Task } from './types';

const mocks = vi.hoisted(() => ({
  restart: vi.fn(),
  send: vi.fn(async () => {}),
  idle: vi.fn(() => true),
}));
vi.mock('../lib/ipc', () => ({ invoke: vi.fn(), Channel: vi.fn() }));
vi.mock('./agents', () => ({ restartAgent: mocks.restart }));
vi.mock('./persistence', () => ({ saveState: vi.fn(async () => {}) }));
vi.mock('./tasks', () => ({ sendPrompt: mocks.send, setPrefillPrompt: vi.fn() }));
vi.mock('./created-tasks', () => ({ createdTaskDetails: () => [] }));
vi.mock('./taskStatus', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./taskStatus')>()),
  getAgentOutputTail: () => '> ',
  isAgentIdle: mocks.idle,
  isAgentSettled: () => true,
}));

const CHAT = 'kanban-agent-proj';
const claude = { id: 'claude', name: 'Claude', command: 'claude', args: [] } as unknown as AgentDef;

function hook(event: 'Stop' | 'StopFailure', lastAssistantMessage?: string): void {
  applyAgentHookEvent({
    agentId: CHAT,
    taskId: CHAT,
    state: 'done',
    event,
    at: Date.now(),
    ...(lastAssistantMessage !== undefined && { lastAssistantMessage }),
  });
}

function setup(chat: Partial<Task> = {}): void {
  setStore(
    produce((s) => {
      s.projects = [{ id: 'proj', name: 'Acme', path: '/repo', color: '#fff' }];
      s.tasks = {
        [CHAT]: {
          id: CHAT,
          name: 'Project chat',
          projectId: 'proj',
          gitIsolation: 'none',
          agentIds: [CHAT],
          shellAgentIds: [],
          promptedAgentIds: [CHAT],
          notes: '',
          lastPrompt: '',
          ...chat,
        } as Task,
      };
      s.agents = {
        [CHAT]: {
          id: CHAT,
          taskId: CHAT,
          def: claude,
          resumed: false,
          status: 'running',
          exitCode: null,
          signal: null,
          lastOutput: [],
          generation: 0,
        } as Agent,
      };
    }),
  );
}

const brief = () => store.tasks[CHAT]?.initialPrompt ?? '';

let unrender: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  mocks.restart.mockReset();
  mocks.send.mockReset().mockResolvedValue(undefined);
  mocks.idle.mockReset().mockReturnValue(true);
  setup();
  unrender = markProjectChatRendered('proj');
  // The earlier turn's end: a session that reports through hooks.
  hook('Stop', 'Earlier reply');
  vi.advanceTimersByTime(1);
});

afterEach(() => {
  unrender();
  resetProjectChatSendState();
  clearAgentHookStatus(CHAT);
  vi.useRealTimers();
});

describe('startFreshProjectChatWithHandover', () => {
  it('asks the idle session for a note and carries its reply into the brief', async () => {
    const outcome = startFreshProjectChatWithHandover('proj');
    expect(mocks.send).toHaveBeenCalledWith(CHAT, CHAT, expect.stringMatching(/handover note/), {
      appPrompt: true,
    });
    expect(writingHandover('proj')).toBe(true);
    // Nothing automatic goes in between the prompt and the reply.
    expect(projectChatBlocker('proj')).toBe('Project chat is writing a handover note');
    expect(mocks.restart).not.toHaveBeenCalled();
    vi.advanceTimersByTime(5_000);
    hook('Stop', '- Do not start billing work until the login fix lands.');
    expect(await outcome).toEqual({ refused: null });
    expect(mocks.restart).toHaveBeenCalledWith(CHAT, false);
    expect(brief()).toContain('> - Do not start billing work until the login fix lands.');
    expect(brief()).not.toContain('Earlier reply');
    expect(writingHandover('proj')).toBe(false);
    expect(projectChatBlocker('proj')).not.toBe('Project chat is writing a handover note');
  });

  it('starts nothing, and says nothing, when the chat is unlinked meanwhile', async () => {
    const outcome = startFreshProjectChatWithHandover('proj');
    const ended = markProjectChatEnding('proj');
    setStore('agents', CHAT, 'status', 'exited');
    expect(await outcome).toEqual({ refused: null });
    ended();

    setup();
    hook('Stop', 'Earlier reply');
    vi.advanceTimersByTime(1);
    const second = startFreshProjectChatWithHandover('proj');
    setStore('tasks', CHAT, undefined as never);
    setStore('agents', CHAT, undefined as never);
    expect(await second).toEqual({ refused: null });
    expect(mocks.restart).not.toHaveBeenCalled();
  });

  it('starts at once without a note when the user skips', async () => {
    // Attached: Solid hands clicks on from the document.
    const view = document.body.appendChild(document.createElement('div'));
    const dispose = render(() => <ProjectChatHandoverStatus projectId="proj" />, view);
    const outcome = startFreshProjectChatWithHandover('proj');
    view.querySelector('button')?.click();
    expect(await outcome).toEqual({ refused: null });
    expect(mocks.restart).toHaveBeenCalledOnce();
    expect(brief()).not.toContain('handover note');
    // A late reply changes nothing.
    hook('Stop', 'Too late');
    expect(mocks.restart).toHaveBeenCalledOnce();
    dispose();
    view.remove();
  });

  it('starts without a note when the reply takes too long, and says so', async () => {
    const outcome = startFreshProjectChatWithHandover('proj');
    vi.advanceTimersByTime(HANDOVER_TIMEOUT_MS - 1);
    expect(mocks.restart).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(await outcome).toEqual({
      refused: null,
      withoutNote: 'Project chat took too long to write a handover note',
    });
    expect(mocks.restart).toHaveBeenCalledOnce();
    expect(brief()).not.toContain('handover note');
  });

  it('falls back when the turn fails or the prompt cannot be sent', async () => {
    const failing = startFreshProjectChatWithHandover('proj');
    vi.advanceTimersByTime(1);
    hook('StopFailure');
    expect((await failing).withoutNote).toBe('Project chat’s turn failed');

    // The first start left its brief waiting to go out, which refuses another.
    setup();

    mocks.send.mockRejectedValueOnce(new Error('closed'));
    expect((await startFreshProjectChatWithHandover('proj')).withoutNote).toMatch(
      /could not be asked/,
    );
    expect(mocks.restart).toHaveBeenCalledTimes(2);
  });

  it('waits for the prompt to finish typing before a skip restarts the session', async () => {
    let typed = (): void => {};
    mocks.send.mockReturnValueOnce(new Promise<void>((done) => (typed = done)));
    const outcome = startFreshProjectChatWithHandover('proj');
    skipHandover('proj');
    await Promise.resolve();
    expect(mocks.restart).not.toHaveBeenCalled();
    typed();
    expect(await outcome).toEqual({ refused: null });
    expect(mocks.restart).toHaveBeenCalledOnce();
  });

  it('ignores a sub-agent’s turn end and refuses a second start meanwhile', async () => {
    const outcome = startFreshProjectChatWithHandover('proj');
    expect((await startFreshProjectChatWithHandover('proj')).refused).toMatch(/being written/);
    vi.advanceTimersByTime(1);
    applyAgentHookEvent({
      agentId: CHAT,
      taskId: CHAT,
      state: 'done',
      event: 'Stop',
      subagentId: 'helper',
      at: Date.now(),
      lastAssistantMessage: 'Sub-agent result',
    });
    expect(writingHandover('proj')).toBe(true);
    hook('Stop', '- Real note');
    await outcome;
    expect(brief()).toContain('> - Real note');
    expect(brief()).not.toContain('Sub-agent result');
  });

  it('starts without a note when the reply is empty or the session restarts', async () => {
    const empty = startFreshProjectChatWithHandover('proj');
    vi.advanceTimersByTime(1);
    hook('Stop', '  ');
    expect((await empty).withoutNote).toBe('Project chat’s reply could not be read');

    setup();
    const restarted = startFreshProjectChatWithHandover('proj');
    setStore('agents', CHAT, 'generation', 1);
    expect((await restarted).withoutNote).toBe('Project chat stopped');
  });

  it('does not ask a busy session, and starts fresh as before', async () => {
    mocks.idle.mockReturnValue(false);
    expect(await startFreshProjectChatWithHandover('proj')).toEqual({
      refused: null,
      withoutNote: 'Project chat is working',
    });
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.restart).toHaveBeenCalledOnce();
  });

  it('does not ask a session that reports no hooks', async () => {
    clearAgentHookStatus(CHAT);
    expect((await startFreshProjectChatWithHandover('proj')).withoutNote).toBe(
      'Project chat cannot report its reply',
    );
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('keeps refusing over a draft, asking nothing', async () => {
    setup({ promptDraft: 'half a thought' });
    expect((await startFreshProjectChatWithHandover('proj')).refused).toMatch(
      /text in the prompt box/,
    );
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.restart).not.toHaveBeenCalled();
  });

  it('refuses after the note when the user typed a draft meanwhile', async () => {
    const outcome = startFreshProjectChatWithHandover('proj');
    setStore('tasks', CHAT, 'promptDraft', 'wait');
    vi.advanceTimersByTime(1);
    hook('Stop', '- Note');
    expect((await outcome).refused).toMatch(/text in the prompt box/);
    expect(mocks.restart).not.toHaveBeenCalled();
  });
});
