import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSignal } from 'solid-js';
import { reconcile } from 'solid-js/store';
import { render } from 'solid-js/web';
import { IPC } from '../../electron/ipc/channels';
import type { ChatRequest } from '../../electron/shared/agent-chat-types';
import { parsePromptMenu } from '../../electron/shared/prompt-menu';
import { openTask } from '../components/board/task-state';
import { _resetForTests, popDialog, pushDialog } from '../lib/dialog-stack';
import { invoke } from '../lib/ipc';
import { setStore, store } from '../store/core';
import type { AttentionEntry } from '../store/sidebar-attention';
import type { Task } from '../store/types';
import { closeVizAnswer, openVizAnswer, vizAnswer } from './answer-state';
import { VizAnswerPanel } from './VizAnswerPanel';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(), fireAndForget: vi.fn() }));
vi.mock('../store/tasks', () => ({ sendPrompt: vi.fn(async () => undefined) }));
vi.mock('../components/board/task-state', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../components/board/task-state')>()),
  openTask: vi.fn(),
}));
// Which tasks wait comes from terminal output and hooks, too far removed to drive here.
const waiting = vi.hoisted(() => ({ taskIds: [] as string[], track: (): unknown => 0 }));
vi.mock('../store/taskStatus', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../store/taskStatus')>()),
  getTaskOpenQuestion: (taskId: string) => {
    waiting.track();
    return waiting.taskIds.includes(taskId) ? { agentId: `${taskId}-agent`, since: 0 } : null;
  },
}));
vi.mock('../store/sidebar-attention', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../store/sidebar-attention')>()),
  computeAttentionEntries: (): AttentionEntry[] =>
    waiting.taskIds.map((taskId) => ({
      key: taskId,
      kind: 'question',
      taskId,
      label: 'Approve request',
      panel: null,
      changes: [],
    })),
}));
const chat = vi.hoisted(() => ({ agentIds: [] as string[] }));
vi.mock('../store/agent-chat', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../store/agent-chat')>()),
  isAgentChat: (_task: unknown, agentId: string) => chat.agentIds.includes(agentId),
}));

// Reactive like the real status, which follows the store.
const [statusVersion, setStatusVersion] = createSignal(0);
waiting.track = statusVersion;
function setWaiting(taskIds: string[]) {
  waiting.taskIds = taskIds;
  setStatusVersion((n) => n + 1);
}

const MENU = parsePromptMenu(
  [
    '─'.repeat(60),
    ' Do you want to proceed?',
    ' ❯ 1. Yes',
    '   2. No, and tell Claude what to do differently',
  ].join('\n'),
);

const REQUEST: ChatRequest = { id: 9, since: 1, kind: 'approval', text: 'Run npm test?' };

function task(id: string): Task {
  return {
    id,
    name: `Task ${id}`,
    projectId: 'p',
    branchName: id,
    worktreePath: `/tmp/${id}`,
    agentIds: [`${id}-agent`],
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
    gitIsolation: 'worktree',
    baseBranch: 'main',
  };
}

let now = 0;
let page: HTMLButtonElement;
let stage: HTMLDivElement;
let dispose: () => void;
const restoreFocus = vi.fn(() => page.focus());

beforeEach(() => {
  now = 10_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  waiting.taskIds = ['a'];
  chat.agentIds = [];
  setStore('tasks', reconcile({ a: task('a'), b: task('b') }));
  setStore('showVisualizations', true);
  setStore('vizSidePanel', false);
  vi.mocked(invoke).mockImplementation(async (channel) => {
    if (channel === IPC.PeekAgentPrompt) return structuredClone({ menu: MENU, tail: [] });
    if (channel === IPC.AnswerAgentPrompt) return true;
    return undefined;
  });
  // Stands in for the page's frame, where the keyboard is while the user browses.
  page = document.createElement('button');
  document.body.append(page);
  page.focus();
  // Stands in for the view's stage, which the panel is laid over.
  const root = (stage = document.createElement('div'));
  document.body.append(root);
  const stop = render(() => <VizAnswerPanel restoreFocus={restoreFocus} />, root);
  dispose = () => {
    stop();
    root.remove();
  };
});

afterEach(() => {
  dispose();
  closeVizAnswer();
  _resetForTests();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const panel = () => document.querySelector<HTMLElement>('.viz-answer');
const choice = (label: string) =>
  [...(panel()?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.includes(label));

/** The page asks, and the user waits past the click hold before acting. */
async function openOn(taskId: string) {
  openVizAnswer(taskId);
  now += 600;
  await vi.waitFor(() => expect(choice('Yes')).toBeDefined());
}

it('shows nothing until a page asks, then the waiting question, leaving the keyboard alone', async () => {
  expect(panel()).toBeNull();
  await openOn('a');
  expect(panel()?.getAttribute('aria-label')).toBe('Question from Task a');
  expect(document.activeElement).toBe(page);
});

it('sends the chosen answer to the agent and closes, with the visualization still open', async () => {
  await openOn('a');
  choice('Yes')?.focus();
  choice('Yes')?.click();
  await vi.waitFor(() => expect(panel()).toBeNull());
  // The keyboard goes back to the page rather than to nowhere.
  expect(document.activeElement).toBe(page);
  expect(vi.mocked(invoke)).toHaveBeenCalledWith(
    IPC.AnswerAgentPrompt,
    expect.objectContaining({ agentId: 'a-agent', n: 1 }),
  );
  expect(vizAnswer()).toBeNull();
  expect(store.showVisualizations).toBe(true);
});

// A page could open the panel under a click the user aimed at the page.
it('ignores clicks and presses for half a second after a page opened it', async () => {
  const press = () => {
    const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    choice('Yes')?.dispatchEvent(event);
    return event;
  };
  openVizAnswer('a');
  await vi.waitFor(() => expect(choice('Yes')).toBeDefined());
  now += 499;
  // A press would focus a choice, and the next key the user typed would answer.
  expect(press().defaultPrevented).toBe(true);
  choice('Yes')?.click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(vi.mocked(invoke)).not.toHaveBeenCalledWith(IPC.AnswerAgentPrompt, expect.anything());
  expect(panel()).not.toBeNull();

  // Asked again for the question on screen: nothing changed under the cursor, so
  // the hold still ends on time, however often a page asks.
  openVizAnswer('a');
  now += 1;
  expect(press().defaultPrevented).toBe(false);
  choice('Yes')?.click();
  await vi.waitFor(() =>
    expect(vi.mocked(invoke)).toHaveBeenCalledWith(IPC.AnswerAgentPrompt, expect.anything()),
  );
});

it('holds clicks again when a page swaps in another task’s question', async () => {
  waiting.taskIds = ['a', 'b'];
  await openOn('a');
  openVizAnswer('b');
  await vi.waitFor(() => expect(panel()?.getAttribute('aria-label')).toBe('Question from Task b'));
  await vi.waitFor(() => expect(choice('Yes')).toBeDefined());
  choice('Yes')?.click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(vi.mocked(invoke)).not.toHaveBeenCalledWith(IPC.AnswerAgentPrompt, expect.anything());
});

it('ignores a request left over from a page that is gone', async () => {
  dispose();
  openVizAnswer('a');
  const root = document.createElement('div');
  document.body.append(root);
  dispose = render(() => <VizAnswerPanel restoreFocus={restoreFocus} />, root);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(panel()).toBeNull();
  expect(vizAnswer()).toBeNull();
});

it('shows the task beside the page when the agent’s screen cannot be read', async () => {
  vi.mocked(invoke).mockImplementation(async () => null);
  openVizAnswer('a');
  await vi.waitFor(() => expect(openTask).toHaveBeenCalledWith(store.tasks.a));
  expect(store.showVisualizations).toBe(true);
  expect(store.vizSidePanel).toBe(true);
  expect(vizAnswer()).toBeNull();
});

function waitInChat(request = REQUEST) {
  chat.agentIds = ['a-agent'];
  setStore('agents', 'a-agent', {
    id: 'a-agent',
    taskId: 'a',
    def: { id: 'claude-code', name: 'Claude Code', command: 'claude' },
    chatState: { status: 'running', items: [], requests: [request] },
  } as never);
}

it('answers a chat agent’s request card as its chat would', async () => {
  waitInChat();
  openVizAnswer('a');
  now += 600;
  await vi.waitFor(() => expect(choice('Allow once')).toBeDefined());
  expect(panel()?.textContent).toContain('Run npm test?');
  choice('Allow once')?.click();
  await vi.waitFor(() =>
    expect(vi.mocked(invoke)).toHaveBeenCalledWith(IPC.AgentChat, {
      action: 'respond',
      agentId: 'a-agent',
      requestId: 9,
      decision: 'accept',
      answers: {},
    }),
  );
});

it('takes text typed on a choice as what to do instead, so its Enter does not approve', async () => {
  waitInChat();
  openVizAnswer('a');
  await vi.waitFor(() => expect(choice('Allow once')).toBeDefined());
  choice('Allow once')?.focus();
  document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', bubbles: true }));
  expect(document.activeElement?.className).toBe('chat-request-instead');
});

it('takes text typed on a choice as the answer to that question, and none on Submit', async () => {
  const ask = (id: string, options: string[]) => ({
    id,
    question: `${id}?`,
    isSecret: false,
    options: options.map((label) => ({ label, description: '' })),
  });
  waitInChat({
    ...REQUEST,
    kind: 'question',
    questions: [ask('Where', ['IndexedDB', 'Memory']), ask('How long', ['One day', 'One week'])],
  });
  openVizAnswer('a');
  now += 600;
  await vi.waitFor(() => expect(choice('One week')).toBeDefined());
  const type = () =>
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'O', bubbles: true }),
    );
  choice('One day')?.focus();
  type();
  expect(document.activeElement?.getAttribute('aria-label')).toBe('How long?');
  // Submit belongs to no question, so text there must not replace an answer.
  choice('IndexedDB')?.click();
  choice('One week')?.click();
  choice('Submit answers')?.focus();
  type();
  expect(document.activeElement).toBe(choice('Submit answers'));
});

it('closes once the question is answered elsewhere, and hands the keyboard back', async () => {
  await openOn('a');
  choice('Yes')?.focus();
  setWaiting([]);
  await vi.waitFor(() => expect(panel()).toBeNull());
  expect(vizAnswer()).toBeNull();
  await vi.waitFor(() => expect(document.activeElement).toBe(page));
});

it('closes with Escape before the view does, unless a dialog above takes it', async () => {
  const view = vi.fn();
  window.addEventListener('keydown', view);
  await openOn('a');

  pushDialog('confirm');
  document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(panel()).not.toBeNull();
  expect(view).toHaveBeenCalledTimes(1);
  popDialog('confirm');

  document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await vi.waitFor(() => expect(panel()).toBeNull());
  expect(view).toHaveBeenCalledTimes(1);
  window.removeEventListener('keydown', view);
});

it('closes from its close button, back on the page', async () => {
  await openOn('a');
  const close = panel()?.querySelector<HTMLButtonElement>('[aria-label="Close"]');
  close?.focus();
  close?.click();
  await vi.waitFor(() => expect(panel()).toBeNull());
  expect(document.activeElement).toBe(page);
});

it('shows the task beside the page with O', async () => {
  await openOn('a');
  choice('Yes')?.focus();
  document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', bubbles: true }));
  await vi.waitFor(() => expect(panel()).toBeNull());
  expect(store.showVisualizations).toBe(true);
  expect(store.vizSidePanel).toBe(true);
  expect(openTask).toHaveBeenCalledWith(store.tasks.a);
});

it('moves to the next waiting question with Tab', async () => {
  waiting.taskIds = ['a', 'b'];
  await openOn('a');
  choice('Yes')?.focus();
  document.activeElement?.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }),
  );
  await vi.waitFor(() => expect(panel()?.getAttribute('aria-label')).toBe('Question from Task b'));
  // The user moved here by keyboard, so the keyboard comes along rather than back to the page.
  await vi.waitFor(() => expect(panel()?.contains(document.activeElement)).toBe(true));
});

it('opens beside the task where the page drew it, and stays there for the next question', async () => {
  waiting.taskIds = ['a', 'b'];
  // happy-dom lays nothing out: the stage needs a size for the panel to fit into.
  Object.defineProperties(stage, {
    clientWidth: { get: () => 1000 },
    clientHeight: { get: () => 600 },
  });
  openVizAnswer('a', { near: { left: 100, top: 50, width: 40, height: 40 } });
  now += 600;
  await vi.waitFor(() => expect(choice('Yes')).toBeDefined());
  // Right of the task, 8px clear of it, level with its top.
  await vi.waitFor(() => expect(panel()?.style.left).toBe('148px'));
  expect(panel()?.style.top).toBe('50px');

  // The page did not say where the next task is: the panel stays where the user looks.
  choice('Yes')?.focus();
  document.activeElement?.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }),
  );
  await vi.waitFor(() => expect(panel()?.getAttribute('aria-label')).toBe('Question from Task b'));
  await vi.waitFor(() => expect(panel()?.style.left).toBe('148px'));
  expect(panel()?.style.top).toBe('50px');
});

it('keeps beside the task when the window narrows', async () => {
  // happy-dom never resizes: what watches the stage is called by hand.
  const watched: { target: Element; resized: () => void }[] = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly resized: () => void) {}
      observe(target: Element) {
        watched.push({ target, resized: this.resized });
      }
      disconnect() {}
    },
  );
  try {
    let width = 1000;
    Object.defineProperties(stage, {
      clientWidth: { get: () => width },
      clientHeight: { get: () => 600 },
    });
    openVizAnswer('a', { near: { left: 500, top: 50, width: 40, height: 40 } });
    now += 600;
    await vi.waitFor(() => expect(panel()?.style.left).toBe('548px'));

    // 548 no longer fits inside 550 − 12, so it goes 8px left of the task.
    width = 550;
    for (const { target, resized } of watched) if (target === stage) resized();
    await vi.waitFor(() => expect(panel()?.style.left).toBe('492px'));
  } finally {
    vi.unstubAllGlobals();
  }
});

it('opens in the corner when the page does not say where the task is', async () => {
  await openOn('a');
  expect(panel()?.style.left).toBe('');
});

it('closes with the page that opened it', async () => {
  await openOn('a');
  dispose();
  expect(vizAnswer()).toBeNull();
  dispose = () => {};
});
