// Automatic child updates end to end: the real composer, store listeners and
// main-process notification queue. Only the terminal and the IPC wire are replaced.
import type { Terminal } from '@xterm/xterm';
import { reconcile } from 'solid-js/store';
import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import { CoordinatorNotifications } from '../../electron/mcp/coordinator/notifications';
import type { CoordinatedTask, CoordinatorState } from '../../electron/mcp/types';
import { applyAgentActivityObservation } from '../store/agentHookStatus';
import { setStore, store } from '../store/core';
import { clearNotification } from '../store/notification';
import { clearAgentActivity, markAgentBusy, markAgentOutput } from '../store/taskStatus';
import { holdInterruptedPromptPaste, initMCPListeners, sendPrompt } from '../store/tasks';
import { performVizAction } from '../viz/actions';
import { PromptInput } from './PromptInput';
import { TerminalView } from './TerminalView';

const { terminals } = vi.hoisted(() => ({ terminals: [] as Terminal[] }));

// happy-dom has no WebGL.
vi.mock('@xterm/addon-webgl', () => ({
  WebglAddon: class {
    activate(): void {}
    dispose(): void {}
    onContextLoss() {
      return { dispose() {} };
    }
  },
}));
vi.mock('../lib/terminalFitManager', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/terminalFitManager')>();
  return {
    ...actual,
    registerTerminal: (...args: Parameters<typeof actual.registerTerminal>) => {
      terminals.push(args[3]);
      actual.registerTerminal(...args);
    },
  };
});

const taskId = 'parent';
const agentId = 'agent';
/** Past the delay before an update is sent, but short of the five-minute re-stage. */
const UNTIL_SENT_MS = 40_000;

const listeners = new Map<string, (data: unknown) => void>();
const invoke = vi.fn<(channel: string, args?: Record<string, unknown>) => Promise<unknown>>();
let onWrite: (data: string) => void | Promise<void>;
/** What sits unsent in the agent's prompt, and the messages it was sent. */
let prompt: string;
let submitted: string[];
/** What was typed while a dialog covered the prompt. */
let dialog: { open: boolean; answers: string };
/** Whether the agent's hooks report the text of each prompt that it was sent. */
let reportsPrompts: boolean;
let beforeAck: () => void;
let coordinator: CoordinatorState;
let children: Map<string, CoordinatedTask>;
let notifications: CoordinatorNotifications;
let disposers: (() => void)[];
let sequence = 0;

const updateLines = (messages: string[]) =>
  messages
    .filter((message) => message.includes('update'))
    .map((message) => message.split('\n').filter((line) => line.startsWith('- ')));
/** The child updates that reached the agent's prompt, one entry per message. */
const received = () =>
  updateLines(
    invoke.mock.calls
      .filter(([channel]) => channel === IPC.WriteToAgent)
      .map(([, args]) => String(args?.data)),
  );
/** The child updates that the agent was sent, one entry per message. */
const told = () => updateLines(submitted);
const ready = (name: string) => `- "${name}" ready for review — branch: task/${name}`;

function finishChild(name: string, state: 'idle' | 'exited' = 'idle'): void {
  const child =
    children.get(name) ??
    ({
      id: name,
      name,
      branchName: `task/${name}`,
      coordinatorTaskId: taskId,
      assignedPromptDelivered: true,
    } as CoordinatedTask);
  children.set(name, child);
  notifications.maybeQueueReviewNotification(child, state, state === 'exited' ? 0 : null);
}

/** Runs `action` once, while the first message containing `marker` is being typed. */
function whileTyping(marker: string, action: () => void): void {
  let done = false;
  onWrite = (data) => {
    if (done || !data.includes(marker)) return;
    done = true;
    action();
  };
}

/** How long a hook takes to report the prompt that an Enter submitted. */
const REPORT_MS = 50;
function submitPrompt(): void {
  const text = prompt;
  submitted.push(text);
  prompt = '';
  if (reportsPrompts)
    setTimeout(() => notifications.reportPrompt(taskId, agentId, text), REPORT_MS);
}

/** Keys that leave the text in the agent's prompt alone: Esc, Up and Tab. */
const TEXT_KEPT = new Set(['\x1b', '\x1b[A', '\t']);

/** The agent's side of its prompt: Ctrl+C clears it, Ctrl+U one line of it; "\" and Enter add a line. */
function receiveInput(data: string): void {
  if (dialog.open) {
    dialog.answers += data;
    return;
  }
  if (TEXT_KEPT.has(data)) return;
  for (const char of data) {
    if (char === '\r' && prompt.endsWith('\\')) {
      prompt = `${prompt.slice(0, -1)}\n`;
      continue;
    }
    if (char === '\r') submitPrompt();
    else if (char === '\x03') prompt = '';
    else if (char === '\x7f') prompt = prompt.slice(0, -1);
    else if (char === '\x15') prompt = prompt.replace(/\n?[^\n]*$/, '');
    else prompt += char;
  }
}

/** The agent's hooks report that a dialog opened over its prompt, or that it closed. */
function setDialogOpen(open: boolean): void {
  dialog.open = open;
  const at = Date.now();
  applyAgentActivityObservation({
    taskId,
    agentId,
    launchId: 'launch',
    kind: 'hook',
    sequence: ++sequence,
    state: open ? 'waiting' : 'working',
    event: open ? 'PreToolUse' : 'PostToolUse',
    prompt: open ? 'question' : undefined,
    toolName: 'AskUserQuestion',
    since: at,
    at,
    reportsPrompts,
  });
}

/** The agent starts, with or without hooks that report its prompts. */
function launchAgent(withReports: boolean): void {
  reportsPrompts = withReports;
  applyAgentActivityObservation({
    taskId,
    agentId,
    launchId: 'launch',
    kind: 'launch',
    sequence: ++sequence,
    at: Date.now(),
    reportsPrompts,
  });
}

/** Finishes `a`; its update is typed into the terminal, but the agent refuses the Enter. */
async function leaveUpdateUnsent(whilePasting: () => void = () => {}): Promise<void> {
  let refused = false;
  onWrite = (data) => {
    if (refused) return;
    if (data.includes('"a"')) whilePasting();
    if (data !== '\r') return;
    refused = true;
    throw new Error(
      'The agent needs your input. Check its terminal before sending another prompt.',
    );
  };
  finishChild('a');
  await vi.advanceTimersByTimeAsync(UNTIL_SENT_MS);
  expect(prompt).toContain(ready('a'));
  expect(told()).toEqual([]);
}

/** Mounts the agent's real terminal pane; returns a function that presses keys in it. */
function openTerminal(): (...keys: string[]) => Promise<void> {
  const host = document.createElement('div');
  document.body.append(host);
  disposers.push(
    render(
      () => (
        <TerminalView taskId={taskId} agentId={agentId} command="codex" args={[]} cwd="/scratch" />
      ),
      host,
    ),
  );
  const terminal = terminals.at(-1);
  if (!terminal) throw new Error('TerminalView did not register a terminal');
  return async (...keys) => {
    for (const key of keys) terminal.input(key);
    await vi.advanceTimersByTimeAsync(100);
  };
}

/** Presses a key on a paired phone: it reaches the agent without passing the terminal pane. */
async function pressOnPhone(data: string): Promise<void> {
  receiveInput(data);
  listeners.get(IPC.Remote_TerminalInput)?.({ agentId, data });
  await vi.advanceTimersByTimeAsync(100);
}

function composer(): HTMLTextAreaElement {
  const input = document.querySelector<HTMLTextAreaElement>('.prompt-input-panel textarea');
  if (!input) throw new Error('Prompt composer did not render');
  return input;
}

function draftInComposer(text: string): void {
  composer().value = text;
  composer().dispatchEvent(new Event('input', { bubbles: true }));
}

function sendFromComposer(): void {
  composer().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
}

beforeEach(() => {
  vi.useFakeTimers();
  // xterm's DOM renderer only measures glyph widths; happy-dom has no canvas.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    font: '',
    fillRect: vi.fn(),
    clearRect: vi.fn(),
    measureText: () => ({ width: 8 }),
  } as unknown as CanvasRenderingContext2D);
  vi.stubGlobal('OffscreenCanvas', undefined);
  prompt = '';
  submitted = [];
  dialog = { open: false, answers: '' };
  launchAgent(false);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  onWrite = () => {};
  beforeAck = () => {};
  children = new Map();
  coordinator = {
    taskId,
    automaticNotifications: true,
    pendingNotifications: [],
    stagedBatches: new Map(),
    ackedBatchIds: [],
    restageTimer: null,
  } as unknown as CoordinatorState;
  notifications = new CoordinatorNotifications({
    coordinators: new Map([[taskId, coordinator]]),
    tasks: children,
    activeSignalWaitCount: () => 0,
    suppressPromptEchoIdleIfNeeded: () => false,
    notifyRenderer: (channel, data) => listeners.get(channel)?.(structuredClone(data)),
  });
  invoke.mockReset().mockImplementation(async (channel, args) => {
    if (channel === IPC.SpawnAgent) return { canvasTools: false };
    if (channel === IPC.WriteToAgent) {
      const data = String(args?.data);
      await onWrite(data);
      if (args?.agentId === agentId) receiveInput(data);
    }
    if (channel === IPC.MCP_CoordinatorNotificationAck) {
      beforeAck();
      notifications.ackNotification(taskId, String(args?.batchId));
    }
    if (channel === IPC.MCP_CoordinatorRestageAfterUserSend)
      notifications.rescheduleRestageTimer(taskId);
  });
  vi.stubGlobal('electron', {
    ipcRenderer: {
      invoke,
      on: (channel: string, listener: (data: unknown) => void) => {
        listeners.set(channel, listener);
        return () => listeners.delete(channel);
      },
    },
  });
  setStore('mcpOrchestrationEnabled', true);
  setStore('tasks', taskId, {
    id: taskId,
    name: 'Parent',
    projectId: 'project',
    branchName: 'task/parent',
    baseBranch: 'main',
    worktreePath: '/scratch',
    gitIsolation: 'worktree',
    agentIds: [agentId],
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
    promptedAgentIds: [agentId],
  });
  setStore('agents', agentId, {
    id: agentId,
    taskId,
    def: {
      id: 'codex',
      name: 'Codex',
      command: 'codex',
      args: [],
      resume_args: [],
      skip_permissions_args: [],
      description: '',
    },
    status: 'running',
    resumed: false,
    exitCode: null,
    signal: null,
    lastOutput: [],
    generation: 0,
  });
  markAgentOutput(agentId, new TextEncoder().encode('Codex\n❯ '), taskId);
  const host = document.createElement('div');
  document.body.append(host);
  disposers = [
    initMCPListeners(),
    render(
      () => (
        <PromptInput
          taskId={taskId}
          taskName="Parent"
          agentId={agentId}
          autoSendChildUpdates
          stagedNotification={store.tasks[taskId]?.stagedNotification}
        />
      ),
      host,
    ),
  ];
});

afterEach(() => {
  for (const dispose of disposers) dispose();
  if (coordinator.restageTimer) clearTimeout(coordinator.restageTimer);
  document.body.replaceChildren();
  terminals.length = 0;
  listeners.clear();
  clearAgentActivity(agentId);
  clearNotification();
  setStore('agents', reconcile({}));
  setStore('tasks', reconcile({}));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function expectNothingLeft(): void {
  expect(store.tasks[taskId].stagedNotification).toBeUndefined();
  expect(coordinator.pendingNotifications).toEqual([]);
}

it('delivers both updates exactly once when a second child finishes mid-send', async () => {
  whileTyping('"a"', () => finishChild('b'));
  finishChild('a');

  await vi.advanceTimersByTimeAsync(2 * UNTIL_SENT_MS);

  expect(received()).toEqual([[ready('a')], [ready('b')]]);
  expectNothingLeft();
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(received()).toHaveLength(2);
});

it('reports an exit that happens while "ready for review" is being sent', async () => {
  whileTyping('"a"', () => finishChild('a', 'exited'));
  finishChild('a');

  await vi.advanceTimersByTimeAsync(2 * UNTIL_SENT_MS);

  expect(received()).toEqual([[ready('a')], ['- "a" terminated (exit 0) — branch: task/a']]);
  expectNothingLeft();
});

it('does not repeat an update that was staged again while it was being sent', async () => {
  whileTyping('"a"', () => notifications.stageBatch(coordinator));
  finishChild('a');

  await vi.advanceTimersByTimeAsync(2 * UNTIL_SENT_MS);

  expect(received()).toEqual([[ready('a')]]);
  expectNothingLeft();
});

it('lets a slow send finish before it sends the next update', async () => {
  const enter = Promise.withResolvers<undefined>();
  let typed = false;
  onWrite = (data) => {
    if (data.includes('"a"') && !typed) {
      typed = true;
      finishChild('b');
    }
    if (data === '\r') return enter.promise;
  };
  finishChild('a');

  await vi.advanceTimersByTimeAsync(3 * UNTIL_SENT_MS);
  expect(received()).toEqual([[ready('a')]]);
  enter.resolve(undefined);
  await vi.advanceTimersByTimeAsync(UNTIL_SENT_MS);

  expect(received()).toEqual([[ready('a')], [ready('b')]]);
  expectNothingLeft();
});

it('sends the newer update when the agent refuses the first one before it is typed', async () => {
  let refused = false;
  onWrite = () => {
    if (refused) return;
    refused = true;
    finishChild('b');
    throw new Error(
      'The agent needs your input. Check its terminal before sending another prompt.',
    );
  };
  finishChild('a');

  await vi.advanceTimersByTimeAsync(2 * UNTIL_SENT_MS);

  expect(received()).toEqual([[ready('a'), ready('b')]]);
  expectNothingLeft();
});

it('holds a newer update that repeats a paste left unsent in the terminal', async () => {
  onWrite = (data) => {
    if (data.includes('"a"')) finishChild('b');
    if (data === '\r')
      throw new Error(
        'The agent needs your input. Check its terminal before sending another prompt.',
      );
  };
  finishChild('a');

  await vi.advanceTimersByTimeAsync(2 * UNTIL_SENT_MS);

  expect(received()).toEqual([[ready('a')]]);
  // The composer keeps what the terminal holds; the other child shows as one more.
  expect(store.tasks[taskId].promptDraft).toContain(ready('a'));
  expect(store.tasks[taskId].promptDraft).not.toContain('"b"');
  expect(store.tasks[taskId].stagedNotification).toMatchObject({
    userEdited: true,
    hiddenCompletionCount: 1,
  });
  expect(document.body.textContent).toContain('+ 1 more task(s) completed');
  expect(coordinator.pendingNotifications.map((n) => n.taskId)).toEqual(['a', 'b']);
});

it.each(['while the first is pasted', 'before Enter', 'after Enter'])(
  'tells each update once when a held paste is submitted in the terminal and another child finishes %s',
  async (when) => {
    const press = openTerminal();
    await leaveUpdateUnsent(() => {
      if (when === 'while the first is pasted') finishChild('b');
    });
    if (when === 'before Enter') finishChild('b');

    await press('\r');

    expect(told()).toEqual([[ready('a')]]);
    expect(composer().value).toBe('');
    expect(store.tasks[taskId].promptDraft).toBeUndefined();
    if (when === 'after Enter') finishChild('b');
    await vi.advanceTimersByTimeAsync(2 * UNTIL_SENT_MS);
    expect(told()).toEqual([[ready('a')], [ready('b')]]);
    expectNothingLeft();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(told()).toHaveLength(2);
  },
);

it('tells each update once when a paste held overnight is submitted in the terminal', async () => {
  const press = openTerminal();
  await leaveUpdateUnsent();
  await vi.advanceTimersByTimeAsync(12 * 60 * 60_000);

  await press('\r');
  finishChild('b');
  await vi.advanceTimersByTimeAsync(2 * UNTIL_SENT_MS);

  expect(told()).toEqual([[ready('a')], [ready('b')]]);
  expectNothingLeft();
});

it('settles a held paste that the user added to before pressing Enter', async () => {
  const press = openTerminal();
  await leaveUpdateUnsent(() => finishChild('b'));

  await press('\x1b[D', '\x1b[F', ' Look at this first.', '\r');

  expect(submitted.at(-1)).toContain('Look at this first.');
  expect(composer().value).toBe('');
  await vi.advanceTimersByTimeAsync(2 * UNTIL_SENT_MS);
  expect(told()).toEqual([[ready('a')], [ready('b')]]);
  expectNothingLeft();
});

it('settles a held paste that another prompt from the app submitted with it', async () => {
  await leaveUpdateUnsent(() => finishChild('b'));

  await Promise.all([
    sendPrompt(taskId, agentId, 'Address the review comments'),
    vi.advanceTimersByTimeAsync(1_000),
  ]);

  expect(submitted.at(-1)).toContain('Address the review comments');
  expect(composer().value).toBe('');
  await vi.advanceTimersByTimeAsync(2 * UNTIL_SENT_MS);
  expect(told()).toEqual([[ready('a')], [ready('b')]]);
  expectNothingLeft();
});

it('keeps a draft the user changed when the held paste is submitted in the terminal', async () => {
  const press = openTerminal();
  await leaveUpdateUnsent();
  draftInComposer('My next message');

  await press('\r');
  await vi.advanceTimersByTimeAsync(10 * 60_000);

  expect(told()).toEqual([[ready('a')]]);
  expect(composer().value).toBe('My next message');
  expectNothingLeft();
});

it('tells each update once when a cleared paste is sent unchanged from the composer', async () => {
  const press = openTerminal();
  await leaveUpdateUnsent(() => finishChild('b'));

  await press('\x03');
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(told()).toEqual([]);
  expect(composer().value).toContain(ready('a'));
  expect(coordinator.pendingNotifications.map((n) => n.taskId)).toEqual(['a', 'b']);

  sendFromComposer();
  await vi.advanceTimersByTimeAsync(2 * UNTIL_SENT_MS);
  expect(told()).toEqual([[ready('a')], [ready('b')]]);
  expect(composer().value).toBe('');
  expectNothingLeft();
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(told()).toHaveLength(2);
});

it('loses no update when the user empties the paste line by line and sends something else', async () => {
  const press = openTerminal();
  await leaveUpdateUnsent(() => finishChild('b'));

  await press(...Array.from({ length: 10 }, () => '\x15'), 'Wait', '\r');

  expect(submitted).toEqual(['Wait']);
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(composer().value).toContain(ready('a'));
  expect(coordinator.pendingNotifications.map((n) => n.taskId)).toEqual(['a', 'b']);

  sendFromComposer();
  await vi.advanceTimersByTimeAsync(2 * UNTIL_SENT_MS);
  expect(told()).toEqual([[ready('a')], [ready('b')]]);
  expectNothingLeft();
});

it('keeps the updates until the next message when the user removes both copies', async () => {
  const press = openTerminal();
  await leaveUpdateUnsent(() => finishChild('b'));

  await press('\x03');
  draftInComposer('');
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(submitted).toEqual([]);
  expect(coordinator.pendingNotifications.map((n) => n.taskId)).toEqual(['a', 'b']);
  expect(document.body.textContent).toContain('+ 1 more task(s) completed');

  draftInComposer('Go on');
  sendFromComposer();
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(submitted).toHaveLength(2);
  expect(told()).toEqual([[ready('a'), ready('b')]]);
  expectNothingLeft();
});

it('tells each update once when the held paste is submitted on the phone', async () => {
  await leaveUpdateUnsent(() => finishChild('b'));

  await pressOnPhone('\r');

  expect(told()).toEqual([[ready('a')]]);
  expect(composer().value).toBe('');
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(told()).toEqual([[ready('a')], [ready('b')]]);
  expectNothingLeft();
});

it.each<[string, (press: ReturnType<typeof openTerminal>) => Promise<void>]>([
  ['cleared on the phone', () => pressOnPhone('\x03')],
  ['given a new line with Ctrl+J, then cleared', (press) => press('\n', '\x03')],
  ['given a new line with "\\" and Enter, then cleared', (press) => press('\\', '\r', '\x03')],
])('loses no update when the paste is %s and something else is sent', async (_how, clear) => {
  const press = openTerminal();
  await leaveUpdateUnsent(() => finishChild('b'));

  await clear(press);
  await press('Wait', '\r');

  expect(submitted).toEqual(['Wait']);
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(composer().value).toContain(ready('a'));
  expect(coordinator.pendingNotifications.map((n) => n.taskId)).toEqual(['a', 'b']);
});

it.each<[string, string, (press: ReturnType<typeof openTerminal>) => Promise<void>]>([
  ['Enter in the terminal', '\r', (press) => press('\r')],
  [
    'a reply from the app',
    'the second one\r',
    async () => {
      const reply = sendPrompt(taskId, agentId, 'the second one');
      await vi.advanceTimersByTimeAsync(1_000);
      await reply;
    },
  ],
])('keeps the held paste when %s answers a dialog above it', async (_how, answer, reply) => {
  const press = openTerminal();
  await leaveUpdateUnsent(() => finishChild('b'));
  setDialogOpen(true);
  await reply(press);
  setDialogOpen(false);

  expect(dialog.answers).toContain(answer);
  expect(prompt).toContain(ready('a'));
  expect(composer().value).toContain(ready('a'));
  expect(coordinator.pendingNotifications.map((n) => n.taskId)).toEqual(['a', 'b']);

  await press('\r');
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(told()).toEqual([[ready('a')], [ready('b')]]);
  expectNothingLeft();
});

it('settles a held paste after only another agent of the task was stopped', async () => {
  const press = openTerminal();
  await leaveUpdateUnsent(() => finishChild('b'));
  setStore('agents', 'second', { ...store.agents[agentId], id: 'second' });
  setStore('tasks', taskId, 'agentIds', [agentId, 'second']);
  setStore('taskOrder', [taskId]);
  setStore('showVisualizations', true);
  markAgentBusy('second');

  await performVizAction({ action: 'stopAgent', taskId });
  expect(invoke).toHaveBeenLastCalledWith(
    IPC.WriteToAgent,
    expect.objectContaining({ agentId: 'second', data: '\x1b' }),
  );
  await press('\r');

  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(told()).toEqual([[ready('a')], [ready('b')]]);
  expectNothingLeft();
});

it('still settles the composer copy after another paste was left unsent', async () => {
  const press = openTerminal();
  await leaveUpdateUnsent(() => finishChild('b'));
  await press('\x03');
  holdInterruptedPromptPaste(taskId, agentId, 0, {});
  await press('\r');
  expect(coordinator.pendingNotifications.map((n) => n.taskId)).toEqual(['a', 'b']);

  sendFromComposer();
  await vi.advanceTimersByTimeAsync(2 * UNTIL_SENT_MS);

  expect(told()).toEqual([[ready('a')], [ready('b')]]);
  expectNothingLeft();
});

it('settles an update sent by hand whose Enter the agent refused', async () => {
  const press = openTerminal();
  let refused = false;
  onWrite = (data) => {
    if (refused || data !== '\r') return;
    refused = true;
    finishChild('b');
    throw new Error(
      'The agent needs your input. Check its terminal before sending another prompt.',
    );
  };
  finishChild('a');
  draftInComposer(store.tasks[taskId].stagedNotification?.text ?? '');
  sendFromComposer();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(prompt).toContain(ready('a'));

  await press('\r');
  await vi.advanceTimersByTimeAsync(2 * UNTIL_SENT_MS);

  expect(told()).toEqual([[ready('a')], [ready('b')]]);
  expect(composer().value).toBe('');
  expectNothingLeft();
});

it('counts no extra update beside an empty composer when nothing could be typed', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  onWrite = () => {
    finishChild('b');
    throw new Error('The terminal is gone.');
  };
  finishChild('a');

  await vi.advanceTimersByTimeAsync(2 * UNTIL_SENT_MS);

  expect(store.tasks[taskId].stagedNotification).toMatchObject({
    userEdited: true,
    notificationIds: coordinator.pendingNotifications.map((n) => n.id),
  });
  expect(composer().value).toBe('');
  expect(document.body.textContent).not.toContain('more task(s) completed');
});

it('holds a newer update that repeats one canceled while it was typed', async () => {
  whileTyping('"a"', () => {
    finishChild('b');
    setStore('mcpOrchestrationEnabled', false);
  });
  finishChild('a');
  await vi.advanceTimersByTimeAsync(UNTIL_SENT_MS);
  setStore('mcpOrchestrationEnabled', true);

  await vi.advanceTimersByTimeAsync(2 * UNTIL_SENT_MS);

  expect(received()).toEqual([[ready('a')]]);
  expect(store.tasks[taskId].stagedNotification?.userEdited).toBe(true);
  expect(coordinator.pendingNotifications.map((n) => n.taskId)).toEqual(['a', 'b']);
});

it('still sends the newer update when automatic sending stops right after the first', async () => {
  whileTyping('"a"', () => finishChild('b'));
  beforeAck = () => {
    setStore('mcpOrchestrationEnabled', false);
    beforeAck = () => {};
  };
  finishChild('a');
  await vi.advanceTimersByTimeAsync(UNTIL_SENT_MS);
  expect(received()).toEqual([[ready('a')]]);
  setStore('mcpOrchestrationEnabled', true);

  await vi.advanceTimersByTimeAsync(2 * UNTIL_SENT_MS);

  expect(received()).toEqual([[ready('a')], [ready('b')]]);
  expectNothingLeft();
});

it('keeps an update that arrives while the user sends the staged one by hand', async () => {
  whileTyping('"a"', () => finishChild('b'));
  finishChild('a');
  draftInComposer(store.tasks[taskId].stagedNotification?.text ?? '');
  sendFromComposer();

  await vi.advanceTimersByTimeAsync(2 * UNTIL_SENT_MS);

  expect(received()).toEqual([[ready('a')], [ready('b')]]);
  expectNothingLeft();
});

describe('for an agent that reports the prompts it was sent', () => {
  const pendingTasks = () => coordinator.pendingNotifications.map((n) => n.taskId);
  /** Like `told`, without a message whose update the user rewrote. */
  const toldInFull = () => told().filter((lines) => lines.length > 0);

  beforeEach(() => launchAgent(true));

  /** The held paste was not told: both updates are still there, and none is sent by itself. */
  async function expectStillHeld(): Promise<void> {
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(toldInFull()).toEqual([]);
    expect(composer().value).toContain(ready('a'));
    expect(pendingTasks()).toEqual(['a', 'b']);
  }

  /** The held update is told from the composer, and the newer one follows by itself. */
  async function expectBothToldFromComposer(): Promise<void> {
    sendFromComposer();
    await vi.advanceTimersByTimeAsync(2 * UNTIL_SENT_MS);
    expect(toldInFull()).toEqual([[ready('a')], [ready('b')]]);
    expect(composer().value).toBe('');
    expectNothingLeft();
  }

  it.each<[string, string[]]>([
    ['nothing else', []],
    ['Backspace', ['\x7f']],
    ['Esc', ['\x1b']],
    ['Up', ['\x1b[A']],
    ['Tab', ['\t']],
    ['a file mention', ['@src/a.ts ']],
    ['an added line', ['\\', '\r', 'Look at this first.']],
  ])('tells each update once when Enter follows %s', async (_what, keys) => {
    const press = openTerminal();
    await leaveUpdateUnsent(() => finishChild('b'));

    await press(...keys, '\r');

    expect(told()).toEqual([[ready('a')]]);
    expect(composer().value).toBe('');
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(told()).toEqual([[ready('a')], [ready('b')]]);
    expectNothingLeft();
  });

  it.each<[string, () => Promise<void>]>([
    ['Enter on the phone', () => pressOnPhone('\r')],
    [
      'another prompt from the app',
      async () => {
        const sent = sendPrompt(taskId, agentId, 'Address the review comments');
        await vi.advanceTimersByTimeAsync(1_000);
        await sent;
      },
    ],
  ])('tells each update once when %s submits it after Backspace', async (_how, submit) => {
    const press = openTerminal();
    await leaveUpdateUnsent(() => finishChild('b'));
    await press('\x7f');

    await submit();

    expect(told()).toEqual([[ready('a')]]);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(told()).toEqual([[ready('a')], [ready('b')]]);
    expectNothingLeft();
  });

  it('does not count an Enter that a dialog took without being reported', async () => {
    const press = openTerminal();
    await leaveUpdateUnsent();
    dialog.open = true;
    await press('\r');
    dialog.open = false;
    expect(dialog.answers).toBe('\r');

    await press('\x03');
    finishChild('b');

    await expectStillHeld();
    await expectBothToldFromComposer();
  });

  it.each<[string, (press: ReturnType<typeof openTerminal>) => Promise<void>]>([
    ['clears the paste', (press) => press('\x03')],
    ['clears the paste and sends something else', (press) => press('\x03', 'Wait', '\r')],
    [
      'sends an earlier message in its place',
      (press) => {
        prompt = 'An earlier message';
        return press('\r');
      },
    ],
    [
      'changes what the paste says about the subtask',
      (press) => {
        prompt = prompt.replace(ready('a'), 'Is "a" ready?');
        return press('\r');
      },
    ],
  ])('loses no update when the user %s', async (_what, act) => {
    const press = openTerminal();
    await leaveUpdateUnsent(() => finishChild('b'));

    await act(press);

    await expectStillHeld();
    await expectBothToldFromComposer();
  });

  it('keeps the update to send again when no report of the prompt arrives', async () => {
    const press = openTerminal();
    await leaveUpdateUnsent(() => finishChild('b'));
    reportsPrompts = false;

    await press('\r');

    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(told()).toEqual([[ready('a')]]);
    expect(composer().value).toContain(ready('a'));
    expect(pendingTasks()).toEqual(['a', 'b']);
    sendFromComposer();
    await vi.advanceTimersByTimeAsync(2 * UNTIL_SENT_MS);
    expect(told().at(-1)).toEqual([ready('b')]);
    expectNothingLeft();
  });

  it('ignores a report from another agent of the task', async () => {
    await leaveUpdateUnsent(() => finishChild('b'));

    notifications.reportPrompt(taskId, 'second', prompt);

    await expectStillHeld();
  });

  it('does not take a late report of an earlier update for a newer one', async () => {
    const press = openTerminal();
    await leaveUpdateUnsent(() => finishChild('b'));
    const earlier = prompt;
    await press('\x03');
    let refused = false;
    whileTyping('"b"', () => {
      onWrite = (data) => {
        if (refused || data !== '\r') return;
        refused = true;
        throw new Error(
          'The agent needs your input. Check its terminal before sending another prompt.',
        );
      };
    });
    sendFromComposer();
    await vi.advanceTimersByTimeAsync(2 * UNTIL_SENT_MS);
    expect(prompt).toContain(ready('b'));

    notifications.reportPrompt(taskId, agentId, earlier);

    expect(composer().value).toContain(ready('b'));
    expect(pendingTasks()).toEqual(['b']);
    await press('\r');
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(told()).toEqual([[ready('a')], [ready('b')]]);
    expectNothingLeft();
  });

  it('keeps a draft the user changed when the held paste is reported', async () => {
    const press = openTerminal();
    await leaveUpdateUnsent();
    draftInComposer('My next message');

    await press('\x7f', '\r');
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(told()).toEqual([[ready('a')]]);
    expect(composer().value).toBe('My next message');
    expectNothingLeft();
  });

  it('sends updates by itself, each once, when no paste is held', async () => {
    whileTyping('"a"', () => finishChild('b'));
    finishChild('a');

    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(told()).toEqual([[ready('a')], [ready('b')]]);
    expectNothingLeft();
  });
});
