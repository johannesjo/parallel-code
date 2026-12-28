// Automatic child updates end to end: the real composer, store listeners and
// main-process notification queue. Only the terminal and the IPC wire are replaced.
import { reconcile } from 'solid-js/store';
import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import { CoordinatorNotifications } from '../../electron/mcp/coordinator/notifications';
import type { CoordinatedTask, CoordinatorState } from '../../electron/mcp/types';
import { setStore, store } from '../store/core';
import { clearNotification } from '../store/notification';
import { clearAgentActivity, markAgentOutput } from '../store/taskStatus';
import { initMCPListeners } from '../store/tasks';
import { PromptInput } from './PromptInput';

const taskId = 'parent';
const agentId = 'agent';
/** Past the delay before an update is sent, but short of the five-minute re-stage. */
const UNTIL_SENT_MS = 40_000;

const listeners = new Map<string, (data: unknown) => void>();
const invoke = vi.fn<(channel: string, args?: Record<string, unknown>) => Promise<unknown>>();
let onWrite: (data: string) => void | Promise<void>;
let beforeAck: () => void;
let coordinator: CoordinatorState;
let children: Map<string, CoordinatedTask>;
let notifications: CoordinatorNotifications;
let disposers: (() => void)[];

/** The child updates that reached the agent's prompt, one entry per message. */
const received = () =>
  invoke.mock.calls
    .filter(([channel]) => channel === IPC.WriteToAgent)
    .map(([, args]) => String(args?.data))
    .filter((data) => data.includes('update'))
    .map((data) => data.split('\n').filter((line) => line.startsWith('- ')));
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

beforeEach(() => {
  vi.useFakeTimers();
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
    if (channel === IPC.WriteToAgent) await onWrite(String(args?.data));
    if (channel === IPC.MCP_CoordinatorNotificationAck) {
      beforeAck();
      notifications.ackNotification(taskId, String(args?.batchId));
    }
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
  expect(document.querySelector('textarea')?.value).toBe('');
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
  const input = document.querySelector('textarea');
  if (!input) throw new Error('Prompt composer did not render');
  input.value = store.tasks[taskId].stagedNotification?.text ?? '';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

  await vi.advanceTimersByTimeAsync(2 * UNTIL_SENT_MS);

  expect(received()).toEqual([[ready('a')], [ready('b')]]);
  expectNothingLeft();
});
