import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEffect, createRoot } from 'solid-js';
import { produce } from 'solid-js/store';
import type { AgentChatState } from '../../electron/shared/agent-chat-types';
import type { AgentDef } from '../ipc/types';
import { setStore, store } from './core';
import {
  discardFromOutbox,
  markProjectChatRendered,
  projectChatBlocker,
  projectChatWaitForPhones,
  projectChatWaitingCount,
  PROJECT_CHAT_RETRY_MS,
  resetProjectChatSendState,
  sendToProjectChat,
  sendToProjectChatFromPhone,
  startProjectChatOutbox,
} from './project-chat-send';
import type { Agent, Task } from './types';
import { PROJECT_CHAT_OUTBOX_LIMITS } from '../lib/project-chat-outbox';
import {
  flagProjectChatDecision,
  projectChatDecision,
  resetProjectChatDecisions,
} from './project-chat-decision';

const mocks = vi.hoisted(() => ({
  sendPrompt: vi.fn(),
  idle: vi.fn(() => true),
  settled: vi.fn(() => true),
  tail: vi.fn(() => '> '),
}));
vi.mock('../lib/ipc', () => ({ invoke: vi.fn(), Channel: vi.fn() }));
vi.mock('./tasks', () => ({
  sendPrompt: mocks.sendPrompt,
  AgentInputBusyError: class extends Error {},
}));
vi.mock('./taskStatus', () => ({
  isAgentIdle: mocks.idle,
  isAgentSettled: mocks.settled,
  getAgentOutputTail: mocks.tail,
}));

const CHAT = 'kanban-agent-proj';
const claude = {
  id: 'claude',
  name: 'Claude',
  command: 'claude',
  args: [],
  resume_args: ['--continue'],
  skip_permissions_args: [],
  description: '',
} as AgentDef;

function setup(agent: Partial<Agent> = {}, task: Partial<Task> = {}) {
  setStore(
    produce((s) => {
      s.projects = [{ id: 'proj', name: 'Acme', path: '/repo', color: '#fff' }];
      s.tasks = {
        [CHAT]: {
          id: CHAT,
          name: 'Acme',
          projectId: 'proj',
          gitIsolation: 'none',
          branchName: '',
          worktreePath: '/repo',
          agentIds: [CHAT],
          shellAgentIds: [],
          notes: '',
          lastPrompt: '',
          ...task,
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
          ...agent,
        } as Agent,
      };
    }),
  );
}

const outbox = () => store.projects[0]?.projectChatOutbox ?? [];
const schedule = (name: string) =>
  ({ kind: 'schedule', scheduleId: 'sched_00000001', name, text: `Run ${name}.` }) as const;
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.sendPrompt.mockResolvedValue(undefined);
  mocks.idle.mockReturnValue(true);
  mocks.settled.mockReturnValue(true);
  mocks.tail.mockReturnValue('> ');
  resetProjectChatSendState();
  resetProjectChatDecisions();
});

afterEach(() => {
  vi.useRealTimers();
  resetProjectChatSendState();
  setStore(
    produce((s) => {
      s.projects = [];
      s.tasks = {};
      s.agents = {};
    }),
  );
});

describe('projectChatBlocker', () => {
  it('needs the terminal mounted: a session nothing renders cannot be read', () => {
    setup();
    expect(projectChatBlocker('proj')).toBe('Project chat is not open');
    const release = markProjectChatRendered('proj');
    expect(projectChatBlocker('proj')).toBeNull();
    release();
    release();
    expect(projectChatBlocker('proj')).toBe('Project chat is not open');
  });

  it('holds while the agent starts, works, asks or shows a session picker', () => {
    setup();
    markProjectChatRendered('proj');
    mocks.tail.mockReturnValueOnce('');
    expect(projectChatBlocker('proj')).toBe('Project chat is starting');
    mocks.idle.mockReturnValueOnce(false);
    expect(projectChatBlocker('proj')).toBe('Project chat is working');
    mocks.settled.mockReturnValueOnce(false);
    expect(projectChatBlocker('proj')).toBe('Project chat is waiting for an answer');
    setup({ resumed: true, def: { ...claude, resume_args: ['--resume'] } });
    expect(projectChatBlocker('proj')).toBe('Project chat shows a session picker');
    setup({ status: 'exited' });
    expect(projectChatBlocker('proj')).toBe('Project chat is not running');
  });

  it('never writes over the user: a draft, a prefill or a waiting instruction holds it', () => {
    markProjectChatRendered('proj');
    setup({}, { promptDraft: 'half a thought' });
    expect(projectChatBlocker('proj')).toBe('Your draft in the task prompt is unsent');
    setup({}, { prefillPrompt: 'Plan a goal' });
    expect(projectChatBlocker('proj')).toBe('A prefilled prompt is unsent');
    setup({}, { initialPrompt: 'Queued' });
    expect(projectChatBlocker('proj')).toBe('Waiting for the task prompt to send first');
  });
});

describe('a decision Project chat flagged', () => {
  const reports = () => ({
    kind: 'reports' as const,
    reports: [
      { key: 'task:a', name: 'A', event: 'turn-done' as const, at: new Date().toISOString() },
    ],
  });

  it('holds the app’s reports, which would start a turn before the user answered', () => {
    setup();
    markProjectChatRendered('proj');
    flagProjectChatDecision(CHAT, { question: 'API first?' });
    expect(projectChatBlocker('proj')).toBeNull();
    expect(sendToProjectChat('proj', reports())).toBe('waiting');
    expect(mocks.sendPrompt).not.toHaveBeenCalled();
    expect(projectChatDecision(CHAT)?.question).toBe('API first?');
  });

  it('holds a project setup too: the click asks for work and answers nothing', () => {
    setup();
    markProjectChatRendered('proj');
    flagProjectChatDecision(CHAT, { question: 'API first?' });
    expect(sendToProjectChat('proj', { kind: 'setup' })).toBe('waiting');
    expect(mocks.sendPrompt).not.toHaveBeenCalled();
    expect(projectChatDecision(CHAT)?.question).toBe('API first?');
  });

  it('lets the user’s own message through, with the reports queued ahead of it', () => {
    setup();
    markProjectChatRendered('proj');
    flagProjectChatDecision(CHAT, { question: 'API first?' });
    sendToProjectChat('proj', reports());
    expect(sendToProjectChatFromPhone('proj', 'API first')).toEqual({
      status: 'waiting',
      reason: 'Older messages go to Project chat first.',
    });
    expect(mocks.sendPrompt).toHaveBeenCalledTimes(1);
    expect(mocks.sendPrompt.mock.calls[0][2]).toContain('Task reports from the app');
  });

  it('sends a phone message at once when nothing else waits', () => {
    setup();
    markProjectChatRendered('proj');
    flagProjectChatDecision(CHAT, { question: 'API first?' });
    expect(sendToProjectChatFromPhone('proj', 'API first')).toEqual({ status: 'sending' });
    expect(mocks.sendPrompt.mock.calls[0][2]).toBe('API first');
  });
});

describe('sendToProjectChat', () => {
  it('sends at once when Project chat can take it, then empties the outbox', async () => {
    setup();
    markProjectChatRendered('proj');
    expect(sendToProjectChat('proj', schedule('Triage'))).toBe('sending');
    expect(mocks.sendPrompt).toHaveBeenCalledWith(
      CHAT,
      CHAT,
      expect.stringContaining('Scheduled prompt “Triage”'),
      { appPrompt: false, canSend: expect.any(Function) },
    );
    await flush();
    expect(outbox()).toEqual([]);
    expect(store.projects[0]?.projectChatOutbox).toBeUndefined();
  });

  it('words task reports by the project’s setting for answering routine questions', () => {
    setup();
    setStore('projects', 0, 'projectChat', { answerTaskQuestions: true });
    markProjectChatRendered('proj');
    const report = {
      key: 'task:a',
      taskId: 'a',
      name: 'Fix login',
      event: 'turn-done',
      at: '2026-12-08T10:00:00.000Z',
      question: 'Should I also update the docs?',
    } as const;
    sendToProjectChat('proj', { kind: 'reports', reports: [report] });
    expect(mocks.sendPrompt).toHaveBeenCalledWith(
      CHAT,
      CHAT,
      expect.stringContaining('Answer it yourself only if'),
      { appPrompt: true, canSend: expect.any(Function) },
    );
  });

  it('words a project setup when it is sent, with the schedules of that moment', async () => {
    vi.useFakeTimers();
    setup();
    expect(sendToProjectChat('proj', { kind: 'setup' })).toBe('waiting');
    setStore('projects', 0, 'schedules', [
      {
        id: 'sched_00000001',
        name: 'Triage',
        preset: { kind: 'daily', time: '09:00' },
        prompt: 'Look at new issues.',
        agentId: 'claude',
        skipPermissions: false,
        closeIfUnchanged: false,
        enabled: true,
        activeSince: '2026-12-08T10:00:00.000Z',
      },
    ]);
    const stop = startProjectChatOutbox();
    markProjectChatRendered('proj');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(mocks.sendPrompt).toHaveBeenCalledExactlyOnceWith(
      CHAT,
      CHAT,
      expect.stringMatching(/^Set up this project: [^]*already has “Triage”/),
      { appPrompt: true, canSend: expect.any(Function) },
    );
    expect(outbox()).toEqual([]);
    stop();
  });

  it('waits in the outbox until Project chat can take one, then sends one per turn', async () => {
    vi.useFakeTimers();
    setup();
    expect(sendToProjectChat('proj', schedule('First'))).toBe('waiting');
    expect(
      sendToProjectChat('proj', {
        kind: 'reports',
        reports: [{ key: 'task:a', name: 'A', event: 'turn-done', at: new Date().toISOString() }],
      }),
    ).toBe('waiting');
    expect(projectChatWaitingCount('proj')).toBe(2);
    const stop = startProjectChatOutbox();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(mocks.sendPrompt).not.toHaveBeenCalled();

    markProjectChatRendered('proj');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(mocks.sendPrompt).toHaveBeenCalledOnce();
    expect(mocks.sendPrompt.mock.calls[0][2]).toContain('“First”');
    // Sending marked the agent busy; the reports wait for the turn to end.
    mocks.idle.mockReturnValue(false);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(mocks.sendPrompt).toHaveBeenCalledOnce();
    mocks.idle.mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(mocks.sendPrompt).toHaveBeenCalledTimes(2);
    expect(mocks.sendPrompt.mock.calls[1][2]).toContain('Task reports from the app');
    expect(mocks.sendPrompt.mock.calls[1][3]).toMatchObject({ appPrompt: true });
    expect(outbox()).toEqual([]);
    stop();
  });

  it('keeps an item that failed to send and tries again after a pause', async () => {
    vi.useFakeTimers();
    setup();
    markProjectChatRendered('proj');
    mocks.sendPrompt.mockRejectedValueOnce(new Error('pty gone'));
    const stop = startProjectChatOutbox();
    expect(sendToProjectChat('proj', schedule('Triage'))).toBe('sending');
    await vi.advanceTimersByTimeAsync(PROJECT_CHAT_RETRY_MS - 1_000);
    expect(mocks.sendPrompt).toHaveBeenCalledOnce();
    expect(outbox()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(mocks.sendPrompt).toHaveBeenCalledTimes(2);
    expect(outbox()).toEqual([]);
    stop();
  });

  it('lets the user discard what waits', () => {
    setup();
    sendToProjectChat('proj', schedule('Triage'));
    const [item] = outbox();
    discardFromOutbox('proj', item.id);
    expect(outbox()).toEqual([]);
    expect(sendToProjectChat('gone', schedule('Triage'))).toBeNull();
  });
});

describe('sendToProjectChatFromPhone', () => {
  it('sends the user’s phone message as typed when Project chat can take it', () => {
    setup();
    markProjectChatRendered('proj');
    expect(sendToProjectChatFromPhone('proj', 'How far is it?\nAnd the docs?')).toEqual({
      status: 'sending',
    });
    // The user's own words: not the app's, so not marked as an app prompt.
    expect(mocks.sendPrompt).toHaveBeenCalledWith(CHAT, CHAT, 'How far is it?\nAnd the docs?', {
      appPrompt: false,
      canSend: expect.any(Function),
    });
  });

  it('says why it waits, in words for someone away from the computer', async () => {
    setup();
    expect(sendToProjectChatFromPhone('proj', 'First')).toEqual({
      status: 'waiting',
      reason: expect.stringContaining('Keep Project chat running'),
    });
    markProjectChatRendered('proj');
    mocks.idle.mockReturnValue(false);
    expect(sendToProjectChatFromPhone('proj', 'Second').reason).toBe('Project chat is working.');
    mocks.idle.mockReturnValue(true);
    setStore('tasks', CHAT, 'promptDraft', 'half a thought');
    expect(sendToProjectChatFromPhone('proj', 'Third').reason).toBe(
      'A draft waits unsent in Project chat’s prompt box on your computer.',
    );
    expect(outbox().map((item) => item.kind)).toEqual(['phone', 'phone', 'phone']);
    expect(mocks.sendPrompt).not.toHaveBeenCalled();
    expect(() => sendToProjectChatFromPhone('gone', 'Hi')).toThrow('Project not found');
  });

  it('puts a message behind what already waits', () => {
    setup();
    sendToProjectChat('proj', schedule('Triage'));
    markProjectChatRendered('proj');
    // The schedule goes now; the phone message waits its turn behind it.
    expect(sendToProjectChatFromPhone('proj', 'Hi')).toEqual({
      status: 'waiting',
      reason: 'Older messages go to Project chat first.',
    });
  });

  it('refuses a message once the outbox is full, never dropping one that waits', () => {
    setup();
    for (let i = 0; i < PROJECT_CHAT_OUTBOX_LIMITS.items; i++)
      sendToProjectChatFromPhone('proj', `Message ${i}`);
    expect(sendToProjectChat('proj', schedule('Triage'))).toBe('full');
    expect(() => sendToProjectChatFromPhone('proj', 'One more')).toThrow(
      `${PROJECT_CHAT_OUTBOX_LIMITS.items} messages already wait for Project chat on your computer.`,
    );
    expect(outbox()).toHaveLength(PROJECT_CHAT_OUTBOX_LIMITS.items);
    expect(outbox()[0]).toMatchObject({ kind: 'phone', text: 'Message 0' });
  });

  it('refuses what would have to wait, for a phone that cannot show it waiting', async () => {
    setup();
    markProjectChatRendered('proj');
    const now = (text: string) => sendToProjectChatFromPhone('proj', text, { onlyNow: true });
    mocks.idle.mockReturnValue(false);
    expect(() => now('Hi')).toThrow('Not sent. Project chat is working.');
    expect(outbox()).toEqual([]);

    // Something older waits: it goes first, so this one would have to wait too.
    sendToProjectChat('proj', schedule('Triage'));
    mocks.idle.mockReturnValue(true);
    expect(() => now('Hi')).toThrow('Not sent. Older messages go to Project chat first.');
    expect(outbox()).toHaveLength(1);
    expect(mocks.sendPrompt).not.toHaveBeenCalled();

    discardFromOutbox('proj', outbox()[0].id);
    expect(now('Hi')).toEqual({ status: 'sending' });
    await flush();
    expect(mocks.sendPrompt).toHaveBeenCalledExactlyOnceWith(CHAT, CHAT, 'Hi', expect.anything());
  });
});

describe('a native chat that stopped on an error', () => {
  const chat = (state: Partial<AgentChatState> = {}): Partial<Agent> => ({
    def: { ...claude, id: 'claude-code' },
    chatState: { status: 'ready', items: [], requests: [], startedAt: 1, ...state },
  });
  const failed = (startedAt: number) =>
    setStore('agents', CHAT, 'chatState', {
      status: 'ready',
      items: [],
      requests: [],
      startedAt,
      error: 'You’ve hit your usage limit',
    });

  it('holds what the app sends on its own until the user writes, from the phone too', async () => {
    vi.useFakeTimers();
    setup(chat(), { mainAgentView: 'chat' });
    markProjectChatRendered('proj');
    failed(1);
    const stop = startProjectChatOutbox();
    expect(sendToProjectChat('proj', schedule('Triage'))).toBe('waiting');
    await vi.advanceTimersByTimeAsync(3_000);
    expect(mocks.sendPrompt).not.toHaveBeenCalled();
    expect(projectChatWaitForPhones('proj')).toEqual({
      waiting: 1,
      waitReason: 'Project chat stopped on an error. Send it a message to go on.',
    });

    // The user goes on from the phone: what waited goes first, then their message.
    expect(sendToProjectChatFromPhone('proj', 'Try again')).toEqual({
      status: 'waiting',
      reason: 'Older messages go to Project chat first.',
    });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(mocks.sendPrompt.mock.calls.map((call) => call[2])).toEqual([
      expect.stringContaining('“Triage”'),
      'Try again',
    ]);
    stop();
  });

  it('lets what waits go when the phone cannot queue behind it, then takes the message', async () => {
    vi.useFakeTimers();
    setup(chat(), { mainAgentView: 'chat' });
    markProjectChatRendered('proj');
    failed(1);
    const stop = startProjectChatOutbox();
    sendToProjectChat('proj', schedule('Triage'));
    const now = () => sendToProjectChatFromPhone('proj', 'Try again', { onlyNow: true });
    expect(now).toThrow('Not sent. Older messages go to Project chat first.');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(outbox()).toEqual([]);
    expect(now()).toEqual({ status: 'sending' });
    stop();
  });

  it('holds again when a later turn fails with the same error', () => {
    setup(chat(), { mainAgentView: 'chat' });
    markProjectChatRendered('proj');
    failed(1);
    expect(sendToProjectChatFromPhone('proj', 'Try again')).toEqual({ status: 'sending' });
    failed(2);
    expect(projectChatBlocker('proj')).toBe('Project chat needs attention after an error');
  });

  it('still waits for a draft on the computer, and says so instead of naming the error', () => {
    setup(chat(), { mainAgentView: 'chat', promptDraft: 'half a thought' });
    markProjectChatRendered('proj');
    failed(1);
    expect(sendToProjectChatFromPhone('proj', 'Try again')).toEqual({
      status: 'waiting',
      reason: 'A draft waits unsent in Project chat’s prompt box on your computer.',
    });
  });
});

describe('projectChatWaitForPhones', () => {
  it('leaves out a message that goes straight out, unless that send fails', async () => {
    setup();
    markProjectChatRendered('proj');
    const seen: unknown[] = [];
    const stop = createRoot((dispose) => {
      createEffect(() => seen.push(projectChatWaitForPhones('proj')));
      return dispose;
    });
    let fail: (err: Error) => void = () => {};
    mocks.sendPrompt.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
    expect(sendToProjectChatFromPhone('proj', 'Hi')).toEqual({ status: 'sending' });
    // Nothing ever saw it waiting, not even for a moment.
    expect(seen).toEqual([{}, {}]);

    fail(new Error('gone'));
    await flush();
    expect(projectChatWaitForPhones('proj')).toEqual({ waiting: 1 });
    stop();
  });

  it('counts a message that waited until Project chat has it', async () => {
    vi.useFakeTimers();
    setup();
    markProjectChatRendered('proj');
    mocks.idle.mockReturnValue(false);
    sendToProjectChatFromPhone('proj', 'Hi');
    expect(projectChatWaitForPhones('proj')).toEqual({
      waiting: 1,
      waitReason: 'Project chat is working.',
    });
    let accept: () => void = () => {};
    mocks.sendPrompt.mockReturnValueOnce(new Promise<void>((resolve) => (accept = resolve)));
    mocks.idle.mockReturnValue(true);
    const stop = startProjectChatOutbox();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(mocks.sendPrompt).toHaveBeenCalledOnce();
    expect(projectChatWaitForPhones('proj').waiting).toBe(1);
    accept();
    await vi.advanceTimersByTimeAsync(0);
    expect(projectChatWaitForPhones('proj')).toEqual({});
    stop();
  });

  it('says that the app’s reports wait for the user’s answer to a flagged decision', () => {
    setup();
    markProjectChatRendered('proj');
    flagProjectChatDecision(CHAT, { question: 'API first?' });
    sendToProjectChat('proj', { kind: 'setup' });
    expect(projectChatWaitForPhones('proj')).toEqual({
      waiting: 1,
      waitReason: 'Project chat is waiting for an answer.',
    });
  });
});
