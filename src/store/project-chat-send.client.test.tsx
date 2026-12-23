import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEffect, createRoot } from 'solid-js';
import { produce } from 'solid-js/store';
import { IPC } from '../../electron/ipc/channels';
import {
  MAX_CHAT_IMAGES_BASE64,
  type AgentChatState,
  type ChatImage,
  type ChatItem,
} from '../../electron/shared/agent-chat-types';
import type { AgentDef } from '../ipc/types';
import { setStore, store } from './core';
import {
  discardFromOutbox,
  markProjectChatRendered,
  projectChatBlocker,
  projectChatQueue,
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
  invoke: vi.fn(async (_channel: unknown, _args?: unknown): Promise<unknown> => undefined),
  saveState: vi.fn(async () => undefined),
  remember: vi.fn(async () => undefined),
}));
vi.mock('../lib/ipc', () => ({ invoke: mocks.invoke, Channel: vi.fn() }));
vi.mock('./persistence', () => ({ saveState: mocks.saveState }));
vi.mock('./memory', () => ({ rememberFromPrompt: mocks.remember }));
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

  it('lets the user’s own message through, ahead of the reports that wait', () => {
    setup();
    markProjectChatRendered('proj');
    flagProjectChatDecision(CHAT, { question: 'API first?' });
    sendToProjectChat('proj', reports());
    expect(sendToProjectChatFromPhone('proj', 'API first')).toEqual({ status: 'sending' });
    expect(mocks.sendPrompt).toHaveBeenCalledTimes(1);
    expect(mocks.sendPrompt.mock.calls[0][2]).toBe('API first');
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

  it('goes ahead of what the app has waiting, but behind what is being written', async () => {
    vi.useFakeTimers();
    setup();
    sendToProjectChat('proj', schedule('First'));
    sendToProjectChat('proj', schedule('Second'));
    const stop = startProjectChatOutbox();
    markProjectChatRendered('proj');
    let accept: () => void = () => {};
    mocks.sendPrompt.mockReturnValueOnce(new Promise<void>((resolve) => (accept = resolve)));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sendToProjectChatFromPhone('proj', 'Hi')).toEqual({
      status: 'waiting',
      reason: 'Older messages go to Project chat first.',
    });
    accept();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(mocks.sendPrompt.mock.calls.map((call) => call[2])).toEqual([
      expect.stringContaining('“First”'),
      'Hi',
      expect.stringContaining('“Second”'),
    ]);
    stop();
  });

  it('refuses a message once too many wait, never dropping one that does', () => {
    setup();
    for (let i = 0; i < PROJECT_CHAT_OUTBOX_LIMITS.messages; i++)
      sendToProjectChatFromPhone('proj', `Message ${i}`);
    expect(() => sendToProjectChatFromPhone('proj', 'One more')).toThrow(
      `${PROJECT_CHAT_OUTBOX_LIMITS.messages} messages already wait for Project chat on your computer.`,
    );
    expect(outbox()).toHaveLength(PROJECT_CHAT_OUTBOX_LIMITS.messages);
    expect(outbox()[0]).toMatchObject({ kind: 'phone', text: 'Message 0' });
    // The app's own items have their own room.
    expect(sendToProjectChat('proj', schedule('Triage'))).toBe('waiting');
  });

  it('refuses what would have to wait, for a phone that cannot show it waiting', async () => {
    setup();
    markProjectChatRendered('proj');
    const now = (text: string) => sendToProjectChatFromPhone('proj', text, { onlyNow: true });
    mocks.idle.mockReturnValue(false);
    expect(() => now('Hi')).toThrow('Not sent. Project chat is working.');
    expect(outbox()).toEqual([]);

    // An older message of theirs waits: it goes first, so this one would have to wait too.
    sendToProjectChatFromPhone('proj', 'Older');
    mocks.idle.mockReturnValue(true);
    expect(() => now('Hi')).toThrow('Not sent. Older messages go to Project chat first.');
    expect(outbox()).toHaveLength(1);
    expect(mocks.sendPrompt).not.toHaveBeenCalled();

    // What the app has waiting goes after it.
    discardFromOutbox('proj', outbox()[0].id);
    mocks.idle.mockReturnValueOnce(false);
    sendToProjectChat('proj', schedule('Triage'));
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

    // The user goes on from the phone: their message goes first, then what waited.
    expect(sendToProjectChatFromPhone('proj', 'Try again')).toEqual({ status: 'sending' });
    await vi.advanceTimersByTimeAsync(0);
    setStore('agents', CHAT, 'chatState', { status: 'ready', startedAt: 2, error: undefined });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(mocks.sendPrompt.mock.calls.map((call) => call[2])).toEqual([
      'Try again',
      expect.stringContaining('“Triage”'),
    ]);
    stop();
  });

  it('takes a message from a phone that cannot show it waiting, past the error', () => {
    setup(chat(), { mainAgentView: 'chat' });
    markProjectChatRendered('proj');
    failed(1);
    sendToProjectChat('proj', schedule('Triage'));
    expect(sendToProjectChatFromPhone('proj', 'Try again', { onlyNow: true })).toEqual({
      status: 'sending',
    });
  });

  it('holds again when a later turn fails with the same error', () => {
    setup(chat(), { mainAgentView: 'chat' });
    markProjectChatRendered('proj');
    failed(1);
    expect(sendToProjectChatFromPhone('proj', 'Try again')).toEqual({ status: 'sending' });
    failed(2);
    expect(projectChatBlocker('proj')).toBe('Project chat needs attention after an error');
  });

  it('passes a draft on the computer by, which the app’s own items wait for', () => {
    setup(chat(), { mainAgentView: 'chat', promptDraft: 'half a thought' });
    markProjectChatRendered('proj');
    expect(sendToProjectChat('proj', schedule('Triage'))).toBe('waiting');
    expect(projectChatWaitForPhones('proj').waitReason).toBe(
      'A draft waits unsent in Project chat’s prompt box on your computer.',
    );
    expect(sendToProjectChatFromPhone('proj', 'Try again')).toEqual({ status: 'sending' });
    expect(store.tasks[CHAT].promptDraft).toBe('half a thought');
  });
});

describe('projectChatQueue', () => {
  const shot: ChatImage = { name: 'shot.png', mediaType: 'image/png', data: 'TUFSSw==' };
  const queue = () => projectChatQueue('proj');
  const state = (patch: Partial<AgentChatState>) => setStore('agents', CHAT, 'chatState', patch);
  const waits = () => queue().messages.map((item) => item.text);
  const sent = () => mocks.sendPrompt.mock.calls.map((call) => call[2]);
  const said = (...texts: string[]): ChatItem[] =>
    texts.map((text, index) => ({ id: `u${index}`, kind: 'user', text }));
  let stop: () => void = () => {};

  beforeEach(() => {
    setup(
      {
        def: { ...claude, id: 'claude-code' },
        chatState: { status: 'ready', items: [], requests: [], startedAt: 1, threadId: 't' },
      },
      { mainAgentView: 'chat' },
    );
    markProjectChatRendered('proj');
    stop = startProjectChatOutbox();
  });
  afterEach(() => stop());

  it('saves what the user types while Project chat works, then sends it all as one turn', async () => {
    state({ status: 'working', startedAt: 2 });
    queue().add('Dark mode', []);
    expect(mocks.saveState).toHaveBeenCalledOnce();
    sendToProjectChat('proj', schedule('Triage'));
    sendToProjectChatFromPhone('proj', 'Fix the login');
    queue().add('Bigger icons', []);
    expect(waits()).toEqual(['Dark mode', 'Fix the login', 'Bigger icons']);
    expect(queue().together).toBe(true);
    expect(outbox().map((item) => item.kind)).toEqual(['typed', 'schedule', 'phone', 'typed']);

    // At once, not on the next tick.
    state({ status: 'ready' });
    expect(sent()).toEqual(['Dark mode\n\nFix the login\n\nBigger icons']);
    expect(waits()).toEqual([]);
    expect(queue().sending).toMatchObject({ text: sent()[0], after: 0 });
    mocks.saveState.mockClear();
    await flush();
    expect(outbox().map((item) => item.kind)).toEqual(['schedule']);
    expect(mocks.saveState).toHaveBeenCalledOnce();
    // Typed by hand here: a "remember that…" among them is noted, each message on its own.
    expect(mocks.remember.mock.calls).toEqual([
      [CHAT, 'Dark mode'],
      [CHAT, 'Bigger icons'],
    ]);
  });

  it('shows a turn on its way until the log has it, and sends no other before', async () => {
    let accept: () => void = () => {};
    mocks.sendPrompt.mockReturnValueOnce(new Promise<void>((resolve) => (accept = resolve)));
    state({ items: said('Earlier') });
    queue().add('First', []);
    expect(waits()).toEqual([]);
    expect(projectChatWaitingCount('proj')).toBe(0);
    queue().add('Second', []);
    expect(waits()).toEqual(['Second']);
    expect(projectChatWaitingCount('proj')).toBe(1);

    // The receipt can arrive before the chat's own news of the turn.
    accept();
    await flush();
    expect(queue().sending).toMatchObject({ text: 'First', after: 1 });
    expect(sent()).toEqual(['First']);
    state({ status: 'working', startedAt: 2 });
    expect(queue().sending?.text).toBe('First');
    state({ items: said('Earlier', 'First') });
    expect(queue().sending).toBeUndefined();
    state({ status: 'ready' });
    expect(sent()).toEqual(['First', 'Second']);
  });

  it('keeps what waits when the user stops the agent, until they send it on', async () => {
    state({ status: 'working', startedAt: 2 });
    queue().add('First', []);
    sendToProjectChatFromPhone('proj', 'Second');
    sendToProjectChat('proj', schedule('Triage'));
    queue().hold();
    expect(outbox()).toMatchObject([{ held: true }, { held: true }, { kind: 'schedule' }]);
    state({ status: 'ready' });
    await flush();
    expect(sent()).toEqual([]);
    expect(projectChatWaitForPhones('proj')).toEqual({
      waiting: 3,
      waitReason: 'Project chat was stopped or restarted on your computer, which paused them.',
    });

    // What they write next goes without them.
    queue().add('Do it differently', []);
    expect(sent()).toEqual(['Do it differently']);
    await flush();
    state({ status: 'working', startedAt: 3, items: said('Do it differently') });
    queue().add('Third', []);
    expect(queue().messages.map((item) => !!item.held)).toEqual([true, true, false]);
    queue().sendOn();
    expect(queue().messages.some((item) => item.held)).toBe(false);
    state({ status: 'ready' });
    expect(sent()[1]).toBe('First\n\nSecond\n\nThird');
  });

  it('pauses only commands when told to, as the chat connects again', () => {
    state({ status: 'working', startedAt: 2 });
    queue().add('First', []);
    sendToProjectChatFromPhone('proj', '!not a command from a phone');
    queue().hold(true);
    expect(outbox().some((item) => 'held' in item)).toBe(false);
    queue().add('!git push', []);
    queue().add('Second', []);
    queue().hold(true);
    state({ status: 'ready' });
    expect(sent()).toEqual(['First\n\n!not a command from a phone\n\nSecond']);
    expect(queue().messages).toMatchObject([{ text: '!git push', held: true }]);
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it('saves at once what the user takes out, so a crash does not bring it back', () => {
    state({ status: 'working', startedAt: 2 });
    queue().add('First', []);
    mocks.saveState.mockClear();
    queue().remove(queue().messages[0].id);
    expect(outbox()).toEqual([]);
    expect(mocks.saveState).toHaveBeenCalledOnce();
  });

  it('goes on after its pane closed before the chat showed the turn', async () => {
    // A process that has run no turn yet; it dies while nothing shows its chat.
    resetProjectChatSendState();
    const release = markProjectChatRendered('proj');
    state({ startedAt: undefined });
    queue().add('First', []);
    await flush();
    expect(outbox()).toEqual([]);
    release();
    markProjectChatRendered('proj');
    state({ status: 'ready', items: said('First') });
    queue().add('Second', []);
    expect(sent()).toEqual(['First', 'Second']);
  });

  it('keeps back a turn the user stops before the agent has it', async () => {
    let fail: (err: Error) => void = () => {};
    mocks.sendPrompt.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
    queue().add('First', []);
    state({ status: 'working', startedAt: 2 });
    queue().hold();
    state({ status: 'closed', error: 'Claude chat stopped.' });
    fail(new Error('Claude chat stopped.'));
    await flush();
    expect(queue()).toMatchObject({ sending: undefined, failure: '', stuck: false });
    expect(queue().messages).toMatchObject([{ text: 'First', held: true }]);
    state({ status: 'ready', error: undefined });
    await flush();
    expect(sent()).toHaveLength(1);
  });

  it('waits for the chat alone: not for a draft, attachments or background tasks', () => {
    setStore('tasks', CHAT, { promptDraft: 'half a thought', promptDraftActive: true });
    state({ backgroundTasks: 1 });
    mocks.idle.mockReturnValue(false);
    queue().add('Go', []);
    expect(sent()).toEqual(['Go']);
  });

  it('waits for an answer and a connection', () => {
    state({ requests: [{ id: '1', kind: 'approval', text: 'Allow?', since: 1 }] });
    queue().add('Go', []);
    expect(waits()).toEqual(['Go']);
    state({ requests: [], status: 'closed' });
    state({ status: 'starting' });
    expect(sent()).toEqual([]);
    state({ status: 'ready' });
    expect(sent()).toEqual(['Go']);
  });

  it('gives a command and a message with images their turn, in order', async () => {
    state({ status: 'working', startedAt: 2 });
    queue().add('Look at this', [shot]);
    queue().add('!npm test', []);
    queue().add('Bigger icons', []);
    expect(queue().together).toBe(false);
    state({ status: 'ready' });
    expect(mocks.sendPrompt).toHaveBeenCalledExactlyOnceWith(CHAT, CHAT, 'Look at this', {
      appPrompt: false,
      images: [shot],
      canSend: expect.any(Function),
    });
    await flush();
    state({ status: 'working', startedAt: 3, items: said('Look at this') });
    state({ status: 'ready' });
    expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith(IPC.AgentChat, {
      action: 'shell',
      agentId: CHAT,
      command: 'npm test',
    });
    // The log shows a command as soon as it runs; nothing stands in for it.
    expect(queue().sending).toBeUndefined();
    await flush();
    expect(waits()).toEqual(['Bigger icons']);
    state({ status: 'working', startedAt: 4 });
    state({ status: 'ready' });
    expect(sent()).toEqual(['Look at this', 'Bigger icons']);
    // Neither a command nor what a phone sent is a note to remember.
    expect(mocks.remember.mock.calls.map((call) => (call as unknown[])[1])).toEqual([
      'Look at this',
    ]);
  });

  it('refuses images past what the state file should hold, and keeps none of the message', () => {
    state({ status: 'working', startedAt: 2 });
    const big = { ...shot, data: 'A'.repeat(MAX_CHAT_IMAGES_BASE64) };
    queue().add('One', [big]);
    queue().add('Two', [big]);
    expect(() => queue().add('Three', [shot])).toThrow('Too many images already wait');
    expect(waits()).toEqual(['One', 'Two']);
    queue().add('Three', []);
    expect(waits()).toEqual(['One', 'Two', 'Three']);
  });

  it('refuses a message that leaves no room for the project memory, which would block the rest', () => {
    const tooLong = 'A'.repeat(PROJECT_CHAT_OUTBOX_LIMITS.typed + 1);
    expect(() => queue().add(tooLong, [])).toThrow('at most 80,000 characters');
    expect(outbox()).toEqual([]);
    queue().add(tooLong.slice(1), []);
    expect(sent()).toHaveLength(1);
  });

  it('tries a failed send again and says why meanwhile; the user can hurry it', async () => {
    mocks.sendPrompt.mockRejectedValueOnce(new Error('Too long'));
    queue().add('First', []);
    await flush();
    expect(queue()).toMatchObject({ failure: 'Too long', sending: undefined });
    expect(waits()).toEqual(['First']);
    expect(sent()).toHaveLength(1);
    queue().add('Second', []);
    expect(sent()[1]).toBe('First\n\nSecond');
    expect(queue().failure).toBe('');
  });

  it('tries again once at a time, a message or a command, with a reason the user can read', async () => {
    vi.useFakeTimers();
    stop();
    stop = startProjectChatOutbox();
    const refused = new Error("Error invoking remote method 'agent_chat': Error: Not now");
    mocks.sendPrompt.mockRejectedValueOnce(refused);
    queue().add('First', []);
    await vi.advanceTimersByTimeAsync(PROJECT_CHAT_RETRY_MS - 1_000);
    expect(queue().failure).toBe('Not now');
    expect(projectChatWaitForPhones('proj').waitReason).toBe('Not sent, trying again: Not now');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sent()).toEqual(['First', 'First']);
    expect(outbox()).toEqual([]);

    state({ status: 'ready', startedAt: 2 });
    mocks.invoke.mockRejectedValueOnce(refused);
    queue().add('!npm test', []);
    await vi.advanceTimersByTimeAsync(PROJECT_CHAT_RETRY_MS + 1_000);
    expect(mocks.invoke).toHaveBeenCalledTimes(2);
    expect(outbox()).toEqual([]);
  });

  it('waits after an error in the chat until the user sends it on', async () => {
    state({ status: 'working', startedAt: 2 });
    queue().add('First', []);
    state({ status: 'ready', error: 'You’ve hit your usage limit' });
    expect(sent()).toEqual([]);
    expect(queue().stuck).toBe(true);
    queue().sendOn();
    expect(sent()).toEqual(['First']);
    await flush();
    // The next turn failed the same way: that is news again.
    state({ startedAt: 3, items: said('First') });
    queue().add('Second', []);
    expect(sent()).toHaveLength(2);
    expect(queue().stuck).toBe(false);
  });

  it('types text into a terminal by its rules, and keeps the rest for the chat view', async () => {
    vi.useFakeTimers();
    stop();
    stop = startProjectChatOutbox();
    state({ status: 'working', startedAt: 2 });
    queue().add('Look at this', [shot]);
    queue().add('!npm test', []);
    queue().add('Bigger icons', []);
    setStore('tasks', CHAT, { mainAgentView: undefined, promptDraft: 'half a thought' });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sent()).toEqual([]);
    setStore('tasks', CHAT, 'promptDraft', undefined);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sent()).toEqual(['Bigger icons']);
    expect(waits()).toEqual(['Look at this', '!npm test']);
    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(projectChatWaitForPhones('proj')).toEqual({
      waiting: 2,
      waitReason: 'Images and commands wait for the chat view on your computer.',
    });
    // They hold up nothing else.
    expect(sendToProjectChat('proj', schedule('Triage'))).toBe('sending');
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
    expect(projectChatWaitForPhones('proj')).toEqual({
      waiting: 1,
      waitReason: 'Not sent, trying again: gone',
    });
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
