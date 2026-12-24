import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSignal, Show } from 'solid-js';
import { render } from 'solid-js/web';
import { reconcile } from 'solid-js/store';
import { IPC } from '../../electron/ipc/channels';
import type { ChatItem, ChatRequest } from '../../electron/shared/agent-chat-types';
import { parsePromptMenu } from '../../electron/shared/prompt-menu';
import { invoke } from '../lib/ipc';
import { applyAgentHookEvent, clearAgentHookStatus } from '../store/agentHookStatus';
import { setStore, store } from '../store/core';
import { sendPrompt } from '../store/tasks';
import type { Agent, Project, Task } from '../store/types';
import type { ProjectMemory } from './MemoryPanel';
import { ProjectThreads } from './ProjectThreads';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(), Channel: vi.fn(), fireAndForget: vi.fn() }));
vi.mock('../store/tasks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../store/tasks')>()),
  sendPrompt: vi.fn(async () => undefined),
}));

const PUBLISH = parsePromptMenu(
  [
    '─'.repeat(60),
    ' Bash command',
    '   npm publish --tag next',
    ' Do you want to proceed?',
    ' ❯ 1. Yes',
    '   2. No, and tell Claude what to do differently (esc)',
  ].join('\n'),
);
const APPROVAL: ChatRequest = { id: 9, since: 1, kind: 'approval', text: 'npm run e2e' };

function task(id: string, extra: Partial<Task> = {}): Task {
  return {
    id,
    name: id,
    projectId: 'web',
    branchName: id,
    baseBranch: 'main',
    worktreePath: '/repo/' + id,
    agentIds: [`${id}-agent`],
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
    gitIsolation: 'worktree',
    createdByTaskId: 'kanban-agent-web',
    ...extra,
  };
}

function agent(taskId: string, chat: { items?: ChatItem[]; requests?: ChatRequest[] } = {}): Agent {
  return {
    id: `${taskId}-agent`,
    taskId,
    status: 'running',
    resumed: false,
    exitCode: null,
    signal: null,
    generation: 1,
    lastOutput: [],
    def: {
      id: 'codex',
      name: 'Codex',
      command: 'codex',
      args: [],
      resume_args: [],
      skip_permissions_args: [],
      description: '',
    },
    chatState: { status: 'ready', items: [], requests: [], ...chat },
  };
}

/** The agent's terminal reports that it waits, for a permission or an answer. */
function terminalAsks(taskId: string, prompt: 'permission' | 'question' = 'permission'): void {
  applyAgentHookEvent({
    agentId: `${taskId}-agent`,
    taskId,
    state: 'waiting',
    event: 'PermissionRequest',
    prompt,
    detail: 'Bash: npm publish',
    at: Date.now(),
  });
}

let screens: Record<string, unknown>;
const noMemory = {
  current: () => null,
  view: { error: undefined },
  refetch: () => undefined,
} as unknown as ProjectMemory;

let host: HTMLDivElement;
let dispose: () => void;
const [shown, show] = createSignal(true);

const flush = () => vi.advanceTimersByTimeAsync(0);
/** Past the time clicks are held after the rows moved. */
const settle = () => vi.advanceTimersByTimeAsync(1000);
const row = (name: string) =>
  [...host.querySelectorAll('li')].find(
    (li) => li.querySelector('.thread-name')?.textContent === name,
  );
const button = (name: string, label: string) =>
  [...(row(name)?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.includes(label));
const reply = (name: string) => row(name)?.querySelector('textarea');
/** A click with the pointer; `click()` alone is a key press. */
const press = (el: Element | undefined) =>
  el?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
const type = (el: HTMLTextAreaElement | null | undefined, text: string) => {
  if (!el) throw new Error('no reply field');
  el.value = text;
  el.dispatchEvent(new InputEvent('input', { bubbles: true }));
};
const enter = (el: Element | null | undefined) =>
  el?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
const calls = (channel: string) =>
  vi
    .mocked(invoke)
    .mock.calls.filter(([name]) => name === channel)
    .map(([, args]) => args);

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-23T10:00:00Z'));
  screens = {};
  vi.mocked(sendPrompt).mockClear();
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockImplementation(async (channel, args) => {
    const agentId = (args as { agentId?: string } | undefined)?.agentId ?? '';
    if (channel === IPC.PeekAgentPrompt) return structuredClone(screens[agentId] ?? null);
    if (channel === IPC.AnswerAgentPrompt) return true;
    return undefined;
  });
  setStore('projects', [{ id: 'web', name: 'Website', path: '/repo', color: '#0af' }]);
  setStore('tasks', reconcile({ Release: task('Release'), Docs: task('Docs') }));
  setStore('agents', reconcile({ 'Release-agent': agent('Release'), 'Docs-agent': agent('Docs') }));
  setStore('taskOrder', ['Release', 'Docs']);
  setStore('collapsedTaskOrder', []);
  show(true);
  host = document.createElement('div');
  document.body.append(host);
  dispose = render(
    () => (
      <Show when={shown()}>
        <ProjectThreads project={store.projects[0] as Project} memory={noMemory} />
      </Show>
    ),
    host,
  );
  await settle();
});

afterEach(() => {
  dispose();
  host.remove();
  for (const id of ['Release-agent', 'Docs-agent']) clearAgentHookStatus(id);
  vi.useRealTimers();
});

it('shows the whole command an agent wants to run, and allows it from the row', async () => {
  screens['Release-agent'] = { menu: PUBLISH, tail: [] };
  terminalAsks('Release');
  await settle();
  expect(row('Release')?.querySelector('pre')?.textContent).toContain('npm publish --tag next');
  press(button('Release', 'Yes'));
  await flush();
  expect(calls(IPC.AnswerAgentPrompt)).toEqual([
    expect.objectContaining({ taskId: 'Release', agentId: 'Release-agent', n: 1 }),
  ]);
  // Answered in place: the task did not open.
  expect(store.projects[0]?.projectChatThreadTaskId).toBeUndefined();
});

it('takes no answer when part of the dialog is not shown', async () => {
  // The same dialog on a screen too short for it: its top edge has scrolled off.
  const menu = PUBLISH && { ...PUBLISH, cut: true };
  screens['Release-agent'] = { menu, tail: [] };
  terminalAsks('Release');
  await settle();
  expect(button('Release', 'Yes')).toBeUndefined();
  expect(row('Release')?.textContent).toContain(
    'Part of it is not shown. Open the task to answer.',
  );
  expect(reply('Release')).toBeNull();
});

it('takes no reply to an approval whose choices it cannot read', async () => {
  // Typed there, the text could pick a choice, or Enter accept the one marked.
  screens['Release-agent'] = { menu: null, tail: ['Allow npm publish?', '[Yes] No'] };
  terminalAsks('Release');
  await settle();
  expect(row('Release')?.querySelector('pre')?.textContent).toContain('Allow npm publish?');
  expect(row('Release')?.textContent).toContain('Open the task to answer.');
  expect(reply('Release')).toBeNull();
});

it('leaves the rows of tasks that wait for nothing as they are', () => {
  expect(row('Docs')?.querySelector('.thread-answer, .thread-toggle')).toBeNull();
  expect(reply('Docs')).toBeNull();
});

it('sends a reply to the agent whose turn ended in a question, not to Project chat', async () => {
  setStore('tasks', 'Docs', 'mainAgentView', 'chat');
  setStore('agents', 'Docs-agent', 'chatState', 'items', [
    { id: '1', kind: 'assistant', text: 'The guide is done.\n\nShould I keep the **old** page?' },
  ]);
  await settle();
  expect(row('Docs')?.textContent).toContain('Should I keep the old page?');
  type(reply('Docs'), 'Yes, link to it');
  enter(reply('Docs'));
  await flush();
  expect(sendPrompt).toHaveBeenCalledExactlyOnceWith('Docs', 'Docs-agent', 'Yes, link to it');
  expect(reply('Docs')?.value ?? '').toBe('');
});

it('shows what a question asks about, each option on its own line', async () => {
  setStore('tasks', 'Docs', 'mainAgentView', 'chat');
  setStore('agents', 'Docs-agent', 'chatState', 'items', [
    {
      id: '1',
      kind: 'assistant',
      text: 'The old page has two homes:\n\n1. **Keep** it\n2. Redirect it\n\nWhich one?',
    },
  ]);
  await settle();
  expect(row('Docs')?.querySelector('.thread-line')?.textContent).toBe(
    'The old page has two homes:\n\n1. Keep it\n2. Redirect it\n\nWhich one?',
  );
});

it('takes no reply to a question about code that is too long for the row', async () => {
  const asks = async (lines: number) => {
    const code = Array.from({ length: lines }, (_, i) => `rm "old/page-${i}.html"`).join('\n');
    setStore('tasks', 'Docs', 'mainAgentView', 'chat');
    setStore('agents', 'Docs-agent', 'chatState', 'items', [
      { id: '1', kind: 'assistant', text: `\`\`\`sh\n${code}\n\`\`\`\n\nShall I run it?` },
    ]);
    await settle();
  };
  await asks(100);
  expect(row('Docs')?.querySelector('.thread-line')?.textContent).toBe('…\n\nShall I run it?');
  expect(row('Docs')?.textContent).toContain('Open the task to answer.');
  expect(reply('Docs')).toBeNull();
  await asks(3);
  expect(row('Docs')?.textContent).toContain('rm "old/page-2.html"');
  expect(reply('Docs')).not.toBeNull();
});

it("answers a chat agent's request on its row", async () => {
  setStore('tasks', 'Docs', 'mainAgentView', 'chat');
  setStore('agents', 'Docs-agent', 'chatState', 'requests', [APPROVAL]);
  await settle();
  expect(row('Docs')?.querySelector('.chat-request-text')?.textContent).toBe('npm run e2e');
  press(button('Docs', 'Allow once'));
  await flush();
  expect(calls(IPC.AgentChat)).toEqual([
    expect.objectContaining({
      action: 'respond',
      agentId: 'Docs-agent',
      requestId: 9,
      decision: 'accept',
    }),
  ]);
});

it('keeps a half-typed reply while the list is away', async () => {
  screens['Release-agent'] = { menu: null, tail: ['Which tag should I use?'] };
  terminalAsks('Release', 'question');
  await settle();
  type(reply('Release'), 'the next');
  show(false);
  show(true);
  await settle();
  expect(reply('Release')?.value).toBe('the next');
});

it('keeps what is typed while a reply is on its way, and sends that reply once', async () => {
  screens['Release-agent'] = { menu: null, tail: ['Which tag should I use?'] };
  terminalAsks('Release', 'question');
  await settle();
  let arrive = () => {};
  vi.mocked(sendPrompt).mockReturnValueOnce(new Promise((resolve) => (arrive = resolve)));
  type(reply('Release'), 'next');
  enter(reply('Release'));
  await flush();
  // The list goes and comes back, as it does on a change of tab.
  show(false);
  show(true);
  await settle();
  expect(button('Release', 'Send')?.disabled).toBe(true);
  enter(reply('Release'));
  type(reply('Release'), 'next, not latest');
  arrive();
  await flush();
  expect(sendPrompt).toHaveBeenCalledExactlyOnceWith('Release', 'Release-agent', 'next');
  expect(reply('Release')?.value).toBe('next, not latest');
});

it('still says that a reply failed when the list comes back', async () => {
  screens['Release-agent'] = { menu: null, tail: ['Which tag should I use?'] };
  terminalAsks('Release', 'question');
  await settle();
  vi.mocked(sendPrompt).mockRejectedValueOnce(new Error('The agent is not running'));
  type(reply('Release'), 'next');
  enter(reply('Release'));
  await flush();
  show(false);
  show(true);
  await settle();
  expect(row('Release')?.querySelector('[role="alert"]')?.textContent).toBe(
    'The agent is not running',
  );
  expect(reply('Release')?.value).toBe('next');
  type(reply('Release'), '');
});

it('offers no reply to a question from the shell of a task', async () => {
  setStore('tasks', 'Release', 'shellAgentIds', ['Release-shell']);
  setStore('agents', 'Release-shell', { ...agent('Release'), id: 'Release-shell' });
  screens['Release-shell'] = { menu: null, tail: ['Overwrite? [y/N]'] };
  applyAgentHookEvent({
    agentId: 'Release-shell',
    taskId: 'Release',
    state: 'waiting',
    event: 'PermissionRequest',
    prompt: 'permission',
    detail: 'Overwrite?',
    at: Date.now(),
  });
  await settle();
  expect(row('Release')?.textContent).toContain('Overwrite?');
  expect(reply('Release')).toBeNull();
  clearAgentHookStatus('Release-shell');
});

it('keeps what is typed into a request while the list is away, and only for that request', async () => {
  const note = () => row('Docs')?.querySelector<HTMLInputElement>('.chat-request-instead');
  setStore('tasks', 'Docs', 'mainAgentView', 'chat');
  setStore('agents', 'Docs-agent', 'chatState', 'requests', [APPROVAL]);
  await settle();
  const field = note();
  if (!field) throw new Error('no note field');
  field.value = 'Run the unit tests only';
  field.dispatchEvent(new InputEvent('input', { bubbles: true }));
  show(false);
  show(true);
  await settle();
  expect(note()?.value).toBe('Run the unit tests only');
  // The next request takes nothing over, also when the agent uses the same id again.
  setStore('agents', 'Docs-agent', 'chatState', 'requests', []);
  await settle();
  setStore('agents', 'Docs-agent', 'chatState', 'requests', [APPROVAL]);
  await settle();
  expect(note()?.value).toBe('');
});

it('ignores a click aimed at what was there before the rows moved', async () => {
  screens['Release-agent'] = { menu: PUBLISH, tail: [] };
  terminalAsks('Release');
  await flush();
  press(button('Release', 'Yes'));
  await flush();
  expect(calls(IPC.AnswerAgentPrompt)).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(499);
  press(button('Release', 'Yes'));
  await flush();
  expect(calls(IPC.AnswerAgentPrompt)).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(1);
  press(button('Release', 'Yes'));
  await flush();
  expect(calls(IPC.AnswerAgentPrompt)).toHaveLength(1);
});

it('says so when the question changed before the answer arrived', async () => {
  screens['Release-agent'] = { menu: PUBLISH, tail: [] };
  terminalAsks('Release');
  await settle();
  vi.mocked(invoke).mockImplementation(async (channel) =>
    channel === IPC.AnswerAgentPrompt ? false : { menu: PUBLISH, tail: [] },
  );
  press(button('Release', 'Yes'));
  await flush();
  expect(row('Release')?.querySelector('[role="alert"]')?.textContent).toBe(
    'The question changed. Look again.',
  );
});

it("moves the keyboard to the next waiting task's row, never onto its answer", async () => {
  screens['Release-agent'] = { menu: PUBLISH, tail: [] };
  screens['Docs-agent'] = { menu: PUBLISH, tail: [] };
  terminalAsks('Release');
  terminalAsks('Docs');
  await settle();
  const yes = button('Release', 'Yes');
  yes?.focus();
  yes?.click();
  await flush();
  // Its answer is in, so the agent goes on.
  applyAgentHookEvent({
    agentId: 'Release-agent',
    taskId: 'Release',
    state: 'working',
    event: 'PostToolUse',
    at: Date.now(),
  });
  await settle();
  expect(document.activeElement).toBe(row('Docs')?.querySelector('.thread-row'));
});

it('leads to the task when its question cannot be read here', async () => {
  terminalAsks('Release');
  await settle();
  expect(row('Release')?.textContent).toContain('Bash: npm publish');
  expect(row('Release')?.textContent).toContain('Open the task to answer.');
  expect(reply('Release')).toBeNull();
});
