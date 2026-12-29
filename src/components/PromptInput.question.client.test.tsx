import { reconcile } from 'solid-js/store';
import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import { applyAgentActivityObservation } from '../store/agentHookStatus';
import { switchMainAgentView } from '../store/agent-view';
import { setStore, store } from '../store/core';
import { clearNotification } from '../store/notification';
import {
  clearAgentActivity,
  getTaskAttentionState,
  isAgentAskingQuestion,
  markAgentOutput,
} from '../store/taskStatus';
import { setTaskPromptDraft, setTaskTerminalInputPending } from '../store/task-input';
import { AgentChatView } from './AgentChatView';
import { PromptInput } from './PromptInput';

const taskId = 'task';
const agentId = 'agent';
const invoke = vi.fn<(channel: string, args?: Record<string, unknown>) => Promise<unknown>>();
const writes = () =>
  invoke.mock.calls.filter(([channel]) => channel === IPC.WriteToAgent).map(([, args]) => args);
const write = (data: string) => ({ agentId, taskId, data, stopOnQuestion: true });

let dispose: (() => void) | undefined;
let sequence = 0;

function report(state: 'waiting' | 'working'): void {
  const at = Date.now();
  applyAgentActivityObservation({
    taskId,
    agentId,
    launchId: 'launch',
    kind: 'hook',
    state,
    event: state === 'waiting' ? 'ProgramStatus' : 'PreToolUse',
    ...(state === 'waiting' ? { prompt: 'permission', toolName: 'Bash' } : {}),
    sequence: ++sequence,
    at,
    since: at,
  });
}

function mount(autoSendChildUpdates = false) {
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(
    () => (
      <PromptInput
        taskId={taskId}
        taskName="Task"
        agentId={agentId}
        initialPrompt={store.tasks[taskId]?.initialPrompt}
        controlledBy={store.tasks[taskId]?.controlledBy}
        autoSendChildUpdates={autoSendChildUpdates}
        stagedNotification={store.tasks[taskId]?.stagedNotification}
      />
    ),
    host,
  );
  const input = host.querySelector('textarea');
  const send = host.querySelector<HTMLButtonElement>('.prompt-send-btn');
  if (!input || !send) throw new Error('Prompt composer did not render');
  return {
    input,
    send,
    draft(text: string) {
      input.value = text;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    },
    enter() {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  setStore('mcpOrchestrationEnabled', true);
  invoke.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal('electron', { ipcRenderer: { invoke } });
  setStore('tasks', taskId, {
    id: taskId,
    name: 'Task',
    projectId: 'project',
    branchName: 'task/prompt',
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
});

afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  clearAgentActivity(agentId);
  clearNotification();
  setStore('agents', reconcile({}));
  setStore('tasks', reconcile({}));
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('holds the composer for a reported approval and allows sending through quoted tool output', async () => {
  const { input, send, draft, enter } = mount();
  report('waiting');
  expect(getTaskAttentionState(taskId)).toBe('needs_input');
  enter();
  draft('follow up');
  expect(input.placeholder).toContain('waiting for input');
  expect(input.disabled).toBe(false);
  expect(send.disabled).toBe(true);
  send.click();
  enter();
  await vi.advanceTimersByTimeAsync(80);
  expect(writes()).toEqual([]);
  expect(input.value).toBe('follow up');

  report('working');
  markAgentOutput(agentId, new TextEncoder().encode('Continue? [Y/n]'), taskId);
  await vi.advanceTimersByTimeAsync(1_500);
  expect(isAgentAskingQuestion(agentId)).toBe(true);
  expect(getTaskAttentionState(taskId)).toBe('active');
  expect(send.disabled).toBe(false);
  send.click();
  await vi.advanceTimersByTimeAsync(80);
  expect(writes()).toEqual(['\x1b[I', 'follow up', '\r'].map(write));
  expect(input.value).toBe('');

  invoke.mockClear();
  enter();
  await vi.advanceTimersByTimeAsync(0);
  expect(writes()).toEqual([write('\r')]);
});

it('keeps the draft when the write guard rejects Enter after the paste', async () => {
  const { input, draft, enter } = mount();
  let waiting = false;
  invoke.mockImplementation(async (channel, args) => {
    if (channel === IPC.WriteToAgent && args?.stopOnQuestion && waiting)
      throw new Error('The agent needs your input.');
  });

  draft('follow up');
  enter();
  await vi.advanceTimersByTimeAsync(0);
  expect(writes()).toEqual(['\x1b[I', 'follow up'].map(write));
  waiting = true;
  await vi.advanceTimersByTimeAsync(80);

  expect(writes()).toEqual(['\x1b[I', 'follow up', '\r'].map(write));
  expect(input.value).toBe('follow up');
  expect(store.tasks[taskId].promptDraft).toBe('follow up');
  expect(store.tasks[taskId].lastPrompt).toBe('');
  expect(store.notification).toContain('The pasted prompt may still be in the terminal, unsent.');
});

it('resumes a staged update when a new permission blocks its first write', async () => {
  setStore('tasks', taskId, 'stagedNotification', {
    batchId: 'batch',
    notificationIds: ['child'],
    text: 'Child finished',
    autoFireAt: 0,
    userEdited: false,
  });
  markAgentOutput(agentId, new TextEncoder().encode('Codex\n❯ '), taskId);
  const received: string[] = [];
  let first = true;
  invoke.mockImplementation(async (channel, args) => {
    if (channel !== IPC.WriteToAgent) return;
    if (first) {
      first = false;
      report('waiting');
      throw new Error(
        'The agent needs your input. Check its terminal before sending another prompt.',
      );
    }
    received.push(String(args?.data));
  });
  mount(true);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(writes()).toHaveLength(1);
  expect(received).toEqual([]);
  expect(store.tasks[taskId].stagedNotification?.userEdited).toBe(false);
  report('working');
  await vi.advanceTimersByTimeAsync(10_000);
  expect(received).toEqual(['\x1b[I', 'Child finished', '\r']);
  expect(
    invoke.mock.calls.filter(([channel]) => channel === IPC.MCP_CoordinatorNotificationAck),
  ).toEqual([
    [IPC.MCP_CoordinatorNotificationAck, { coordinatorTaskId: taskId, batchId: 'batch' }],
  ]);
  expect(store.tasks[taskId].stagedNotification).toBeUndefined();
});

it.each(['permission', 'cancellation', 'user edit'])(
  'preserves a staged paste interrupted by %s',
  async (cause) => {
    setStore('tasks', taskId, 'stagedNotification', {
      batchId: 'batch',
      notificationIds: ['child'],
      text: 'Child finished',
      autoFireAt: 0,
      userEdited: false,
    });
    const { input, draft } = mount(true);
    invoke.mockImplementation(async (channel, args) => {
      if (channel !== IPC.WriteToAgent) return;
      if (cause === 'cancellation' && args?.data === 'Child finished')
        setStore('mcpOrchestrationEnabled', false);
      if (cause === 'user edit' && args?.data === 'Child finished') draft('My edit');
      if (args?.data === '\r') {
        report('waiting');
        throw new Error(
          'The agent needs your input. Check its terminal before sending another prompt.',
        );
      }
    });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(store.tasks[taskId].stagedNotification?.userEdited).toBe(true);
    // Enter in the terminal would send the whole update, whatever the composer now holds.
    expect(store.tasks[taskId]).toMatchObject({
      interruptedPromptPaste: { agentId, generation: 0, sendsChildUpdate: true },
      pastedChildUpdate: { batchId: 'batch', notificationIds: ['child'], text: 'Child finished' },
    });
    expect(input.value).toBe(cause === 'user edit' ? 'My edit' : 'Child finished');
    expect(store.tasks[taskId].promptDraft).toBe(input.value);
    expect(store.tasks[taskId].promptInputRevealed).toBe(true);
    if (cause === 'permission')
      expect(store.notification).toContain('Check the pasted update in the terminal');
    setStore('mcpOrchestrationEnabled', true);
    report('working');
    await vi.advanceTimersByTimeAsync(5_000);
    const expected = ['\x1b[I', 'Child finished'];
    if (cause !== 'cancellation') expected.push('\r');
    expect(writes().map((args) => args?.data)).toEqual(expected);
    expect(
      invoke.mock.calls.some(([channel]) => channel === IPC.MCP_CoordinatorNotificationAck),
    ).toBe(false);
  },
);

it.each([false, true])('handles question handoff with terminal draft %s', (hasDraft) => {
  setStore('tasks', taskId, 'controlledBy', 'coordinator');
  mount();
  markAgentOutput(agentId, new TextEncoder().encode('Codex\n❯ '), taskId);
  if (hasDraft) setTaskTerminalInputPending(taskId, true);

  report('waiting');
  expect(store.tasks[taskId].terminalInputPending).toBe(true);
  expect(store.tasks[taskId].terminalInputPendingFromQuestion).toBe(hasDraft ? undefined : true);

  report('working');
  expect(store.tasks[taskId].terminalInputPending).toBe(hasDraft ? true : undefined);
  expect(store.tasks[taskId].terminalInputPendingFromQuestion).toBeUndefined();
});

it.each(['approval', 'terminal draft'])(
  'resumes an initial prompt after a long hold for %s',
  async (hold) => {
    const hasDraft = hold === 'terminal draft';
    setStore('tasks', taskId, 'initialPrompt', 'run checks');
    setStore('tasks', taskId, 'promptedAgentIds', []);
    const { input } = mount();
    report('waiting');
    const encoder = new TextEncoder();
    markAgentOutput(agentId, encoder.encode('Codex\n› '), taskId);
    invoke.mockImplementation(async (channel, args) => {
      if (channel === IPC.WriteToAgent && args?.data === '\r')
        markAgentOutput(agentId, encoder.encode('run checks'), taskId);
    });

    await vi.advanceTimersByTimeAsync(hasDraft ? 5_000 : 50_000);
    expect(writes()).toEqual([]);
    expect(input.value).toBe('run checks');

    if (hasDraft) {
      setTaskTerminalInputPending(taskId, true);
      markAgentOutput(agentId, encoder.encode('\x1b[2J\x1b[HCodex\n❯ draft'), taskId);
    }
    report('working');

    if (hasDraft) {
      await vi.advanceTimersByTimeAsync(50_000);
      expect(writes()).toEqual([]);
      expect(store.tasks[taskId].initialPrompt).toBe('run checks');
      expect(input.value).toBe('run checks');

      setTaskTerminalInputPending(taskId, false);
      markAgentOutput(agentId, encoder.encode('\x1b[2J\x1b[HCodex\n❯ '), taskId);
    }
    await vi.advanceTimersByTimeAsync(5_000);
    expect(writes()).toEqual(['\x1b[I', 'run checks', '\r'].map(write));
    expect(input.value).toBe('');
  },
);

it('ends automatic attempts after the unattended startup timeout', async () => {
  setStore('tasks', taskId, 'initialPrompt', 'run checks');
  setStore('tasks', taskId, 'promptedAgentIds', []);
  const { input } = mount();
  const encoder = new TextEncoder();
  markAgentOutput(agentId, encoder.encode('Booting MCP servers: parallel-code\n›'), taskId);
  await vi.advanceTimersByTimeAsync(50_000);

  markAgentOutput(agentId, encoder.encode('\x1b[2J\x1b[HCodex\n❯ '), taskId);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(writes()).toEqual([]);
  expect(input.value).toBe('run checks');
});

it.each(['\x1b[I', 'run checks'])(
  'retries the queued instruction after a guard refusal before paste at %j',
  async (refusedWrite) => {
    setStore('tasks', taskId, 'initialPrompt', 'run checks');
    setStore('tasks', taskId, 'promptedAgentIds', []);
    const { input } = mount();
    const encoder = new TextEncoder();
    markAgentOutput(agentId, encoder.encode('Codex\n❯ '), taskId);
    let refused = false;
    invoke.mockImplementation(async (channel, args) => {
      if (channel !== IPC.WriteToAgent) return;
      if (!refused && args?.data === refusedWrite) {
        refused = true;
        setTimeout(() => report('waiting'), 1);
        throw new Error(
          "Error invoking remote method 'write_to_agent': Error: The agent needs your input. Check its terminal before sending another prompt.",
        );
      }
      if (args?.data === '\r') markAgentOutput(agentId, encoder.encode('run checks'), taskId);
    });

    await vi.advanceTimersByTimeAsync(5_000);
    const beforeHold = refusedWrite === '\x1b[I' ? ['\x1b[I'] : ['\x1b[I', 'run checks'];
    expect(writes()).toEqual(beforeHold.map(write));
    expect(store.tasks[taskId].lastPrompt).toBe('');
    expect(input.value).toBe('run checks');

    report('working');
    setTaskTerminalInputPending(taskId, true);
    markAgentOutput(agentId, encoder.encode('\x1b[2J\x1b[HCodex\n❯ human draft'), taskId);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(writes()).toEqual(beforeHold.map(write));

    setTaskTerminalInputPending(taskId, false);
    markAgentOutput(agentId, encoder.encode('\x1b[2J\x1b[HCodex\n❯ '), taskId);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(writes()).toEqual([...beforeHold, '\x1b[I', 'run checks', '\r'].map(write));
    expect(store.tasks[taskId].promptHistory?.map((row) => row.text)).toEqual(['run checks']);
    expect(input.value).toBe('');
  },
);

it.each(['terminal clear', 'new launch'])(
  'hands a possibly pasted initial instruction to the user for recovery after %s',
  async (recovery) => {
    setStore('tasks', taskId, 'initialPrompt', 'run checks');
    setStore('tasks', taskId, 'promptedAgentIds', []);
    mount();
    const encoder = new TextEncoder();
    markAgentOutput(agentId, encoder.encode('Codex\n❯ '), taskId);
    let refused = false;
    invoke.mockImplementation(async (channel, args) => {
      if (channel !== IPC.WriteToAgent || args?.data !== '\r' || refused) return;
      refused = true;
      setTimeout(() => report('waiting'), 1);
      throw new Error(
        'The agent needs your input. Check its terminal before sending another prompt.',
      );
    });

    await vi.advanceTimersByTimeAsync(5_000);
    const attempted = ['\x1b[I', 'run checks', '\r'];
    expect(writes()).toEqual(attempted.map(write));
    expect(store.tasks[taskId].lastPrompt).toBe('');
    expect(store.tasks[taskId].initialPrompt).toBeUndefined();
    expect(store.notification).toContain('Check the text and press Enter there');

    dispose?.();
    const { input, send, draft, enter } = mount();
    report('working');
    markAgentOutput(agentId, encoder.encode('\x1b[2J\x1b[HCodex\n❯ run checks'), taskId);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(writes()).toEqual(attempted.map(write));
    expect(input.value).toBe('run checks');
    expect(send.disabled).toBe(true);
    send.click();
    draft('revised draft');
    enter();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(writes()).toEqual(attempted.map(write));
    expect(input.value).toBe('revised draft');

    if (recovery === 'terminal clear') setTaskTerminalInputPending(taskId, false);
    else setStore('agents', agentId, 'generation', 1);
    markAgentOutput(agentId, encoder.encode('\x1b[2J\x1b[HCodex\n❯ '), taskId);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(writes()).toEqual(attempted.map(write));
    expect(send.disabled).toBe(false);
    draft('run checks');
    send.click();
    await vi.advanceTimersByTimeAsync(80);
    expect(writes()).toEqual([...attempted, ...attempted].map(write));
    expect(store.tasks[taskId].promptHistory?.map((row) => row.text)).toEqual(['run checks']);
    expect(input.value).toBe('');
  },
);

it('keeps an identical instruction queued for a fresh launch when the old Enter is refused', async () => {
  setStore('tasks', taskId, 'initialPrompt', 'run checks');
  setStore('tasks', taskId, 'promptedAgentIds', []);
  const { input } = mount();
  const encoder = new TextEncoder();
  markAgentOutput(agentId, encoder.encode('Codex\n❯ '), taskId);
  const oldEnter = Promise.withResolvers<undefined>();
  let first = true;
  invoke.mockImplementation(async (channel, args) => {
    if (channel !== IPC.WriteToAgent || args?.data !== '\r') return;
    if (first) {
      first = false;
      return oldEnter.promise;
    }
    markAgentOutput(agentId, encoder.encode('run checks'), taskId);
  });
  await vi.advanceTimersByTimeAsync(5_000);
  const delivery = ['\x1b[I', 'run checks', '\r'].map(write);
  expect(writes()).toEqual(delivery);

  setStore('tasks', taskId, 'initialPrompt', undefined);
  clearAgentActivity(agentId);
  setStore('agents', agentId, 'generation', 1);
  setStore('tasks', taskId, 'initialPrompt', 'run checks');
  markAgentOutput(agentId, encoder.encode('Codex\n❯ '), taskId);

  oldEnter.reject(
    new Error('The agent needs your input. Check its terminal before sending another prompt.'),
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(store.tasks[taskId].initialPrompt).toBe('run checks');
  expect(store.tasks[taskId].interruptedPromptPaste).toBeUndefined();
  expect(store.tasks[taskId].terminalInputPending).toBeUndefined();
  expect(store.notification).toBeNull();

  await vi.advanceTimersByTimeAsync(5_000);
  expect(writes()).toEqual([...delivery, ...delivery]);
  expect(store.tasks[taskId].promptHistory?.map((row) => row.text)).toEqual(['run checks']);
  expect(input.value).toBe('');
});

// The hidden box shares its draft with the chat's composer, so filling it again would leave
// the prompt there although the agent has it.
it('leaves the first prompt to the chat, which empties the draft while sending it', () => {
  setStore('tasks', taskId, {
    mainAgentView: 'chat',
    initialPrompt: 'Fix the tests',
    promptDraft: 'Fix the tests',
  });
  mount();
  // As AgentChatView does before it sends, with the prompt still queued until the receipt.
  setTaskPromptDraft(taskId, '');
  expect(store.tasks[taskId]?.promptDraft).toBeUndefined();
});

it('takes over a first prompt the chat could not send once the task is in terminal view', () => {
  setStore('tasks', taskId, { mainAgentView: 'chat', initialPrompt: 'Fix the tests' });
  const { input } = mount();
  expect(input.value).toBe('');
  setStore('tasks', taskId, 'mainAgentView', 'terminal');
  expect(input.value).toBe('Fix the tests');
});

// The chat's own error sends people to the terminal to sign in, often after they edited the
// first prompt that it could not send.
it('keeps an edited first prompt unsent when the task switches from chat to terminal', async () => {
  setStore('tasks', taskId, {
    mainAgentView: 'chat',
    initialPrompt: 'Fix the tests',
    promptedAgentIds: [],
  });
  invoke.mockImplementation(async (channel) =>
    channel === IPC.AgentChat ? { threadId: 'thread' } : undefined,
  );
  const { input, send } = mount();
  setTaskPromptDraft(taskId, 'Fix the tests');
  setTaskPromptDraft(taskId, 'Fix the tests and the docs');
  await switchMainAgentView(taskId, agentId, 'terminal');
  markAgentOutput(agentId, new TextEncoder().encode('Codex\n❯ '), taskId);
  await vi.advanceTimersByTimeAsync(50_000);

  expect(input.value).toBe('Fix the tests and the docs');
  expect(store.tasks[taskId].promptDraft).toBe('Fix the tests and the docs');
  // Still queued, the original could go out after the edit.
  expect(store.tasks[taskId].initialPrompt).toBeUndefined();
  // Nothing sends it by itself, so the box has to show even where Settings hide it.
  expect(store.tasks[taskId].promptInputRevealed).toBe(true);
  expect(writes()).toEqual([]);

  send.click();
  await vi.advanceTimersByTimeAsync(80);
  expect(writes()).toEqual(['\x1b[I', 'Fix the tests and the docs', '\r'].map(write));
});

it('still sends an unedited first prompt when the task switches from chat to terminal', async () => {
  setStore('tasks', taskId, {
    mainAgentView: 'chat',
    initialPrompt: 'Fix the tests',
    promptedAgentIds: [],
  });
  const { input } = mount();
  setTaskPromptDraft(taskId, 'Fix the tests');
  const encoder = new TextEncoder();
  invoke.mockImplementation(async (channel, args) => {
    if (channel === IPC.AgentChat) return { threadId: 'thread' };
    if (channel === IPC.WriteToAgent && args?.data === '\r')
      markAgentOutput(agentId, encoder.encode('Fix the tests'), taskId);
  });
  await switchMainAgentView(taskId, agentId, 'terminal');
  // It goes out by itself, so a box that Settings hide must not flash up.
  expect(store.tasks[taskId].promptInputRevealed).toBeUndefined();
  markAgentOutput(agentId, encoder.encode('Codex\n❯ '), taskId);
  await vi.advanceTimersByTimeAsync(5_000);

  expect(writes()).toEqual(['\x1b[I', 'Fix the tests', '\r'].map(write));
  expect(store.tasks[taskId].initialPrompt).toBeUndefined();
  expect(input.value).toBe('');
});

it('shows a draft from the chat in terminal view when no first prompt waits', async () => {
  setStore('tasks', taskId, { mainAgentView: 'chat', promptDraft: 'Older draft' });
  invoke.mockImplementation(async (channel) =>
    channel === IPC.AgentChat ? { threadId: 'thread' } : undefined,
  );
  const { input } = mount();
  setTaskPromptDraft(taskId, 'Newer draft');
  await switchMainAgentView(taskId, agentId, 'terminal');

  expect(input.value).toBe('Newer draft');
  expect(store.tasks[taskId].promptInputRevealed).toBe(true);
});

// A task panel builds both, and shows only the chat.
it('empties the composer of the chat once the first prompt is sent', async () => {
  vi.stubGlobal('electron', { ipcRenderer: { invoke, on: () => () => undefined } });
  setStore('tasks', taskId, {
    mainAgentView: 'chat',
    initialPrompt: 'Fix the tests',
    promptedAgentIds: undefined,
  });
  setStore('agents', agentId, 'chatState', { status: 'ready', items: [], requests: [] });
  const host = document.createElement('div');
  document.body.append(host);
  const task = store.tasks[taskId];
  dispose = render(
    () => (
      <>
        <PromptInput
          taskId={taskId}
          taskName="Task"
          agentId={agentId}
          initialPrompt={task.initialPrompt}
        />
        <AgentChatView task={task} agentId={agentId} active />
      </>
    ),
    host,
  );
  await vi.advanceTimersByTimeAsync(1_000);
  const sent = invoke.mock.calls
    .filter(([channel, args]) => channel === IPC.AgentChat && args?.action === 'send')
    .map(([, args]) => args?.text);
  expect(sent).toEqual([expect.stringContaining('Fix the tests')]);
  expect(task.initialPrompt).toBeUndefined();
  expect(host.querySelector<HTMLTextAreaElement>('.codex-chat textarea')?.value).toBe('');
});
