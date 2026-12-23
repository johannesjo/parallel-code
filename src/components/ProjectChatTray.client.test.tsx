import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { produce } from 'solid-js/store';
import { setStore, store } from '../store/core';
import { setProjectChatOpenOnPage } from '../store/project-chat';
import {
  projectChatRendered,
  projectChatBlocker,
  resetProjectChatSendState,
  sendToProjectChat,
  sendToProjectChatFromPhone,
  startProjectChatOutbox,
} from '../store/project-chat-send';
import { IPC } from '../../electron/ipc/channels';
import { shouldShowDesktopNotificationForTask } from '../store/desktopNotifications';
import { switchMainAgentView } from '../store/agent-view';
import { invoke } from '../lib/ipc';
import { SUSPENDED_SIGNAL } from '../store/agent-suspend';
import { holdTaskSuggestion } from '../store/task-suggestions';
import { clearAgentActivity, markAgentOutput } from '../store/taskStatus';
import type { ProjectChatOutboxItem } from '../lib/project-chat-outbox';
import type { Agent, Task } from '../store/types';
import { ProjectChatTray } from './ProjectChatTray';
import { AgentChatView } from './AgentChatView';
import { composerMemoryFor } from './chat/composer-memory';
import { flagProjectChatDecision, resetProjectChatDecisions } from '../store/project-chat-decision';

vi.mock('../lib/ipc', () => ({
  invoke: vi.fn(),
  Channel: class {
    dispose = vi.fn();
  },
}));

const AT = '2026-12-08T10:00:00.000Z';
let host: HTMLDivElement;
let dispose: (() => void) | undefined;

function button(name: string): HTMLButtonElement {
  const found = [...host.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === name || b.getAttribute('aria-label') === name,
  );
  if (!found) throw new Error(`No button ${name}`);
  return found;
}

/** The main process, asked only for the project memory, which holds nothing yet. */
const emptyMemory = async (channel: string) =>
  channel === IPC.MemoryRead ? { entries: [], staleness: {} } : undefined;

beforeEach(() => {
  vi.mocked(invoke).mockImplementation(emptyMemory);
  host = document.createElement('div');
  document.body.appendChild(host);
  setStore(
    produce((s) => {
      s.projects = [
        {
          id: 'proj',
          name: 'Acme',
          path: '/repo',
          color: '#fff',
          projectChatReports: {
            createdAt: AT,
            reports: [
              { key: 'task:a', name: 'Fix login', event: 'waiting', at: AT },
              { key: 'task:b', name: 'Docs', event: 'turn-done', at: AT },
            ],
          },
          projectChatOutbox: [
            {
              id: 's1',
              kind: 'schedule',
              scheduleId: 'sched_00000001',
              name: 'Triage',
              text: 'Triage.',
              createdAt: AT,
            },
          ],
        },
      ];
    }),
  );
});

afterEach(() => {
  resetProjectChatDecisions();
  clearAgentActivity('agent-chat');
  vi.useRealTimers();
  vi.clearAllMocks();
  dispose?.();
  dispose = undefined;
  host.remove();
  resetProjectChatSendState();
  setStore(
    produce((s) => {
      s.projects = [];
      s.tasks = {};
      s.agents = {};
      s.taskOrder = [];
      s.libraryProjectId = null;
      s.activeTaskId = null;
    }),
  );
});

function hasButton(name: string): boolean {
  return [...host.querySelectorAll('button')].some(
    (b) => b.textContent?.trim() === name || b.getAttribute('aria-label') === name,
  );
}

it('offers to send task reports automatically, which sends this batch too', () => {
  // On by default, so the offer shows only where it was turned off.
  setStore('projects', 0, {
    projectChatOutbox: undefined,
    projectChat: { autoSendReports: false },
  });
  dispose = render(() => <ProjectChatTray projectId="proj" />, host);
  button('Always send automatically').click();
  // On is the default, so nothing is stored.
  expect(store.projects[0]?.projectChat).toBeUndefined();
  expect(store.projects[0]?.projectChatReports).toBeUndefined();
  expect(store.projects[0]?.projectChatOutbox?.map((item) => item.kind)).toEqual(['reports']);
});

it('hides the automatic-sending offer for the project once dismissed, or once it is on', () => {
  setStore('projects', 0, {
    projectChatOutbox: undefined,
    projectChat: { autoSendReports: false },
  });
  dispose = render(() => <ProjectChatTray projectId="proj" />, host);
  button('Hide “Always send automatically” for this project').click();
  expect(store.projects[0]?.projectChat).toEqual({
    autoSendReports: false,
    autoSendHintHidden: true,
  });
  expect(hasButton('Always send automatically')).toBe(false);
  // Still staged: hiding the offer leaves the batch alone.
  expect(store.projects[0]?.projectChatReports?.reports).toHaveLength(2);

  setStore('projects', 0, 'projectChat', 'autoSendReports', undefined);
  expect(hasButton('Always send automatically')).toBe(false);
});

function chatAgent(status: 'running' | 'exited'): void {
  setStore('tasks', 'kanban-agent-proj', {
    id: 'kanban-agent-proj',
    projectId: 'proj',
    agentIds: ['agent-chat'],
  } as unknown as Task);
  setStore('agents', 'agent-chat', { id: 'agent-chat', status } as unknown as Agent);
}

function nativeChat(id: string) {
  vi.useFakeTimers();
  const taskId = 'kanban-agent-proj';
  chatAgent('running');
  setStore('tasks', taskId, { mainAgentView: 'chat' });
  setStore('agents', 'agent-chat', {
    taskId,
    def: {
      id,
      name: id,
      description: '',
      command: id === 'codex' ? id : 'claude',
      args: [],
      resume_args: ['--resume'],
      skip_permissions_args: [],
    },
    resumed: true,
    chatState: { status: 'ready', items: [], requests: [] },
  });
  return store.tasks[taskId];
}

it('waits for attachments in the native composer', async () => {
  const task = nativeChat('codex');
  dispose = render(
    () => (
      <>
        <AgentChatView task={task} agentId="agent-chat" active />
        <ProjectChatTray projectId="proj" />
      </>
    ),
    host,
  );
  await vi.advanceTimersByTimeAsync(0);
  flagProjectChatDecision(task.id, { question: 'Which first?', answers: ['Docs'] });
  const composer = composerMemoryFor(task, 'Codex', '');
  expect(projectChatBlocker('proj')).toBeNull();
  composer.setFiles(['README.md']);
  expect(button('Docs').disabled).toBe(true);
  expect(projectChatBlocker('proj')).toMatch(/draft/);
  button('Edit').click();
  expect(task.promptDraft).toContain('Fix login');
  setStore('tasks', task.id, 'promptDraft', undefined);
  await vi.advanceTimersByTimeAsync(6000);
  expect(button('Docs').disabled).toBe(true);
  expect(projectChatBlocker('proj')).toMatch(/draft/);
  composer.setFiles([]);
  await vi.advanceTimersByTimeAsync(6000);
  expect(projectChatBlocker('proj')).toBeNull();
});

it('rechecks the draft after fetching memory for the first automatic prompt', async () => {
  const task = nativeChat('claude-code');
  dispose = render(() => <ProjectChatTray projectId="proj" />, host);
  let release = () => {};
  vi.mocked(invoke).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = () => resolve([]);
      }),
  );
  sendToProjectChat('proj', { kind: 'setup' });
  expect(invoke).toHaveBeenCalledWith(IPC.MemoryServed, expect.anything());
  setStore('tasks', task.id, 'promptDraft', 'Still typing');
  release();
  await vi.advanceTimersByTimeAsync(0);
  expect(invoke).not.toHaveBeenCalledWith(IPC.AgentChat, expect.anything());
  expect(store.projects[0]?.projectChatOutbox).toHaveLength(2);
});

it.each(['claude-code', 'codex'])(
  'delivers queued messages to a ready %s chat without a terminal',
  async (id) => {
    const taskId = nativeChat(id).id;
    startedByChat();
    setStore('projects', 0, 'memoryInPrompts', false);
    setStore('tasks', taskId, 'promptDraft', 'draft');
    dispose = render(() => <ProjectChatTray projectId="proj" />, host);
    const stop = startProjectChatOutbox();
    const state = (patch: Partial<NonNullable<Agent['chatState']>>) =>
      setStore('agents', 'agent-chat', 'chatState', patch);
    const sent = () =>
      vi
        .mocked(invoke)
        .mock.calls.filter(([channel]) => channel === IPC.AgentChat)
        .map(([, args]) => args);
    try {
      button('Send').click();
      // The user's own message goes first, past the draft and what waits.
      expect(sendToProjectChatFromPhone('proj', 'Next?').status).toBe('sending');
      await vi.advanceTimersByTimeAsync(0);
      expect(sent()).toEqual([expect.objectContaining({ action: 'send', text: 'Next?' })]);
      state({
        status: 'working',
        startedAt: 1,
        items: [{ id: 'u1', kind: 'user', text: 'Next?' }],
      });
      state({ status: 'ready' });
      await vi.advanceTimersByTimeAsync(1000);
      setStore('tasks', taskId, 'promptDraft', undefined);
      state({ status: 'starting' });
      await vi.advanceTimersByTimeAsync(1000);
      state({
        status: 'ready',
        requests: [{ id: '1', kind: 'approval', text: 'Allow?', since: 1 }],
      });
      await vi.advanceTimersByTimeAsync(1000);
      state({ requests: [], backgroundTasks: 1 });
      await vi.advanceTimersByTimeAsync(1000);
      state({ backgroundTasks: undefined, error: 'API limit' });
      await vi.advanceTimersByTimeAsync(1000);
      expect(sent()).toHaveLength(1);
      state({ error: undefined });
      await vi.advanceTimersByTimeAsync(1000);
      expect(sent()[1]).toMatchObject({ action: 'send', text: expect.stringContaining('Triage') });
      state({ status: 'working', startedAt: 2 });
      await vi.advanceTimersByTimeAsync(2000);
      expect(sent()).toHaveLength(2);
      state({ status: 'ready' });
      await vi.advanceTimersByTimeAsync(2000);
      expect(sent()[2]).toMatchObject({ text: expect.stringContaining('Fix login') });
      expect(store.projects[0]?.projectChatOutbox).toBeUndefined();
      state({ status: 'closed' });
      expect(
        shouldShowDesktopNotificationForTask('error', 'task-1', store.tasks, store.agents),
      ).toBe(true);
    } finally {
      stop();
    }
  },
);

const own = (text: string, held?: true): ProjectChatOutboxItem => ({
  id: text,
  kind: 'typed',
  text,
  ...(held && { held }),
  createdAt: AT,
});
const rows = () =>
  Array.from(host.querySelectorAll('.project-chat-tray-item > span'), (row) =>
    row.textContent?.trim(),
  );

it('keeps what the user types while Project chat works, listed at its message box alone', async () => {
  const task = nativeChat('claude-code');
  const working = (status: 'working' | 'ready') =>
    setStore('agents', 'agent-chat', 'chatState', { status, startedAt: 1 });
  setStore('projects', 0, { projectChatReports: undefined, memoryInPrompts: false });
  setStore('tasks', task.id, 'promptDraft', 'Dark mode');
  working('working');
  dispose = render(
    () => (
      <>
        <AgentChatView task={store.tasks[task.id]} agentId="agent-chat" active />
        <ProjectChatTray projectId="proj" />
      </>
    ),
    host,
  );
  const stop = startProjectChatOutbox();
  await vi.advanceTimersByTimeAsync(0);
  button('Queue message').click();
  expect(store.tasks[task.id].promptDraft).toBeFalsy();
  expect(store.projects[0]?.projectChatOutbox?.map((item) => item.kind)).toEqual([
    'schedule',
    'typed',
  ]);
  expect(host.querySelector('.chat-queue')?.textContent).toContain('Dark mode');
  expect(rows()).toEqual(['Scheduled: Triage']);

  // Nothing shows a suspended chat's message box.
  setStore('agents', 'agent-chat', { status: 'exited', signal: SUSPENDED_SIGNAL });
  const typed = store.projects[0]?.projectChatOutbox ?? [];
  setStore('projects', 0, 'projectChatOutbox', [...typed, own('!npm test', true)]);
  expect(rows()).toEqual(['Scheduled: Triage', 'Dark mode', '!npm test']);
  expect(hasButton('Send !npm test')).toBe(false);
  setStore('projects', 0, 'projectChatOutbox', typed);
  setStore('agents', 'agent-chat', { status: 'running', signal: null });

  working('ready');
  await vi.advanceTimersByTimeAsync(0);
  expect(invoke).toHaveBeenCalledWith(
    IPC.AgentChat,
    expect.objectContaining({ action: 'send', text: 'Dark mode' }),
  );
  expect(host.querySelector('.chat-queue')).toBeNull();
  stop();
});

it('keeps messages paused after an error in the chat when the user moves to the terminal', async () => {
  const task = nativeChat('claude-code');
  setStore('agents', 'agent-chat', 'chatState', { error: 'You’ve hit your usage limit' });
  setStore('projects', 0, {
    projectChatReports: undefined,
    projectChatOutbox: [own('Dark mode'), own('!npm test')],
  });
  dispose = render(() => <ProjectChatTray projectId="proj" />, host);
  await switchMainAgentView(task.id, 'agent-chat', 'terminal');
  expect(store.tasks[task.id].mainAgentView).toBe('terminal');
  expect(rows()).toEqual(['Dark mode', '!npm test (needs the Chat view)']);
  expect(hasButton('Send Dark mode')).toBe(true);
});

it('says why a message did not get through to a terminal, which has no message box to say so', async () => {
  const task = nativeChat('claude-code');
  setStore('tasks', task.id, 'mainAgentView', undefined);
  setStore('agents', 'agent-chat', 'resumed', false);
  setStore('projects', 0, { projectChatReports: undefined, projectChatOutbox: undefined });
  dispose = render(() => <ProjectChatTray projectId="proj" />, host);
  markAgentOutput('agent-chat', new TextEncoder().encode('Welcome\r\n❯ '));
  await vi.advanceTimersByTimeAsync(10_000);
  vi.mocked(invoke).mockRejectedValue(new Error('The terminal is gone'));
  expect(projectChatBlocker('proj')).toBeNull();
  sendToProjectChatFromPhone('proj', 'Dark mode');
  await vi.advanceTimersByTimeAsync(5_000);
  expect(rows()).toEqual(['From your phone: Dark mode']);
  expect(host.querySelector('.project-chat-tray-head > span')?.textContent).toBe(
    'Not sent, trying again: The terminal is gone',
  );
});

it('lists the user’s messages above a terminal, to send on or discard once they stopped it', () => {
  chatAgent('running');
  setStore('projects', 0, {
    projectChatReports: undefined,
    projectChatOutbox: [own('First', true), own('Second', true), own('!npm test', true)],
  });
  sendToProjectChatFromPhone('proj', 'Third');
  dispose = render(() => <ProjectChatTray projectId="proj" />, host);
  const heading = () => host.querySelector('.project-chat-tray-head > span')?.textContent;
  expect(heading()).toBe('Waiting until you send or remove your paused messages');
  expect(rows()).toEqual([
    'First',
    'Second',
    '!npm test (needs the Chat view)',
    'From your phone: Third',
  ]);
  expect(hasButton('Send !npm test')).toBe(false);
  expect(hasButton('Send From your phone: Third')).toBe(false);
  button('Send First').click();
  expect(hasButton('Send First')).toBe(false);
  expect(heading()).toBe('Waiting until you send or remove your paused messages');
  button('Discard Second').click();
  // What a terminal cannot take holds up nothing there.
  expect(heading()).toBe('Waiting until Project chat is idle and its prompt box is empty');
  expect(store.projects[0]?.projectChatOutbox).toMatchObject([
    { id: 'First', held: undefined },
    { id: '!npm test', held: true },
    { kind: 'phone' },
  ]);
});

it('inserts a suggested answer as a draft without sending or replacing other input', () => {
  chatAgent('running');
  const id = 'kanban-agent-proj';
  setStore('projects', 0, { projectChatOutbox: undefined, projectChatReports: undefined });
  dispose = render(() => <ProjectChatTray projectId="proj" />, host);
  flagProjectChatDecision(id, { question: 'Which first?', answers: ['Docs', 'API'] });
  expect(host.textContent).toContain('Which first?');
  setStore('tasks', id, 'promptDraft', 'My answer');
  expect(button('API').disabled).toBe(true);
  setStore('tasks', id, 'promptDraft', undefined);
  button('API').click();
  expect(store.tasks[id].prefillPrompt).toBe('API');
  expect(button('Docs').disabled).toBe(true);
  // The tray reads the project memory when it opens; nothing else goes out.
  expect(vi.mocked(invoke).mock.calls.map(([channel]) => channel)).toEqual([IPC.MemoryRead]);
});

it('offers to keep Project chat running while the outbox waits for it to start', () => {
  setStore('projects', 0, { projectChatReports: undefined, projectChat: { keepRunning: false } });
  chatAgent('running');
  dispose = render(() => <ProjectChatTray projectId="proj" />, host);
  expect(hasButton('Keep Project chat running')).toBe(false);
  expect(host.textContent).toContain('Waiting until Project chat is idle');

  setStore('agents', 'agent-chat', 'status', 'exited');
  expect(host.textContent).toContain('Waiting until Project chat runs again');
  button('Keep Project chat running').click();
  expect(store.projects[0]?.projectChat).toBeUndefined();
  expect(hasButton('Keep Project chat running')).toBe(false);
});

it('says the outbox waits for the user’s answer while only reports wait on a decision', () => {
  setStore('projects', 0, {
    projectChatReports: undefined,
    projectChatOutbox: [
      {
        id: 'r1',
        kind: 'reports',
        createdAt: AT,
        reports: [{ key: 'task:a', name: 'Fix login', event: 'waiting', at: AT }],
      },
    ],
  });
  chatAgent('running');
  dispose = render(() => <ProjectChatTray projectId="proj" />, host);
  expect(host.textContent).toContain('Waiting until Project chat is idle');
  flagProjectChatDecision('kanban-agent-proj', { question: 'API first?' });
  expect(host.textContent).toContain('Waiting until you answer Project chat');
  resetProjectChatDecisions();
});

it('hides the keep-running offer for the project once dismissed', () => {
  setStore('projects', 0, { projectChatReports: undefined, projectChat: { keepRunning: false } });
  chatAgent('exited');
  dispose = render(() => <ProjectChatTray projectId="proj" />, host);
  button('Hide “Keep Project chat running” for this project').click();
  expect(store.projects[0]?.projectChat).toEqual({
    keepRunning: false,
    keepRunningHintHidden: true,
  });
  expect(hasButton('Keep Project chat running')).toBe(false);
});

function startedByChat(): void {
  setStore('tasks', 'task-1', {
    id: 'task-1',
    name: 'Fix login',
    projectId: 'proj',
    agentIds: [],
    shellAgentIds: [],
    createdByTaskId: 'kanban-agent-proj',
  } as unknown as Task);
}

it('does not offer approving first while confirming is on, as it is by default', () => {
  setStore('projects', 0, { projectChatOutbox: undefined, projectChatReports: undefined });
  dispose = render(() => <ProjectChatTray projectId="proj" />, host);
  startedByChat();
  expect(host.querySelector('section')).toBeNull();
});

it('offers to approve tasks first after Project chat started one on its own', async () => {
  setStore('projects', 0, {
    projectChatOutbox: undefined,
    projectChatReports: undefined,
    projectChat: { confirmTasks: false },
  });
  dispose = render(() => <ProjectChatTray projectId="proj" />, host);
  expect(host.querySelector('section')).toBeNull();

  startedByChat();
  expect(host.textContent).toContain('Project chat started “Fix login” on its own.');
  vi.mocked(invoke).mockResolvedValueOnce(undefined);
  button('Approve tasks you didn’t ask for?').click();
  // The main process applies the policy before the setting shows.
  expect(vi.mocked(invoke)).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ policy: expect.objectContaining({ confirmTasks: true }) }),
  );
  // On is the default, so nothing is stored for it.
  await vi.waitFor(() => expect(store.projects[0]?.projectChat).toBeUndefined());
  expect(host.querySelector('section')).toBeNull();
});

it('hides the approve-first offer for the project once dismissed', () => {
  setStore('projects', 0, {
    projectChatOutbox: undefined,
    projectChatReports: undefined,
    projectChat: { confirmTasks: false },
  });
  dispose = render(() => <ProjectChatTray projectId="proj" />, host);
  startedByChat();
  button('Hide “Approve tasks you didn’t ask for?” for this project').click();
  expect(store.projects[0]?.projectChat).toEqual({
    confirmTasks: false,
    confirmTasksHintHidden: true,
  });
  expect(host.querySelector('section')).toBeNull();
});

it('does not offer approving first for a task open before the tray, or started while confirming', () => {
  setStore('projects', 0, {
    projectChatOutbox: undefined,
    projectChatReports: undefined,
    projectChat: { confirmTasks: false },
  });
  startedByChat();
  dispose = render(() => <ProjectChatTray projectId="proj" />, host);
  expect(host.querySelector('section')).toBeNull();

  // Approved from a card while confirming was on, then confirming turned off.
  setStore('projects', 0, { projectChat: undefined });
  setStore('tasks', 'task-2', {
    id: 'task-2',
    name: 'Approved',
    projectId: 'proj',
    agentIds: [],
    createdByTaskId: 'kanban-agent-proj',
  } as unknown as Task);
  setStore('projects', 0, { projectChat: { confirmTasks: false } });
  expect(host.querySelector('section')).toBeNull();
});

it('does not offer approving first for a task the user’s own message asked for', () => {
  setStore('projects', 0, {
    projectChatOutbox: undefined,
    projectChatReports: undefined,
    projectChat: { confirmTasks: false },
  });
  setStore('tasks', 'kanban-agent-proj', {
    id: 'kanban-agent-proj',
    projectId: 'proj',
    agentIds: [],
    lastPrompt: 'Fix the login',
  } as unknown as Task);
  dispose = render(() => <ProjectChatTray projectId="proj" />, host);
  startedByChat();
  expect(host.querySelector('section')).toBeNull();
});

it('does not offer approving first for a task the user started from a leftover card', () => {
  setStore('projects', 0, {
    projectChatOutbox: undefined,
    projectChatReports: undefined,
    projectChat: { confirmTasks: false },
  });
  setStore('tasks', 'kanban-agent-proj', {
    id: 'kanban-agent-proj',
    projectId: 'proj',
    agentIds: [],
    taskSuggestions: [
      {
        id: 'suggestion_aaaaaaaa',
        title: 'Fix login',
        tldr: '',
        prompt: '',
        createdAt: 1,
        status: 'started',
        startedTaskId: 'task-1',
        requestId: 'request-a',
      },
    ],
  } as unknown as Task);
  dispose = render(() => <ProjectChatTray projectId="proj" />, host);
  startedByChat();
  expect(host.querySelector('section')).toBeNull();
});

it.each([
  ['the user starts a card', undefined],
  ['one in line has its turn', 2],
])('does not offer approving first for a task appearing while %s', (_case, queuedAt) => {
  setStore('projects', 0, {
    projectChatOutbox: undefined,
    projectChatReports: undefined,
    projectChat: { confirmTasks: false },
  });
  setStore('tasks', 'kanban-agent-proj', {
    id: 'kanban-agent-proj',
    projectId: 'proj',
    agentIds: [],
    taskSuggestions: [
      {
        id: 'suggestion_bbbbbbbb',
        title: 'Fix login',
        tldr: '',
        prompt: '',
        createdAt: 1,
        status: 'pending',
        requestId: 'request-b',
        queuedAt,
      },
    ],
  } as unknown as Task);
  dispose = render(() => <ProjectChatTray projectId="proj" />, host);
  // The task exists before its card is marked started.
  const release = holdTaskSuggestion('suggestion_bbbbbbbb');
  startedByChat();
  release();
  expect(host.textContent).not.toContain('on its own');
});

it('does not offer keeping a suspended Project chat running', () => {
  setStore('projects', 0, { projectChatReports: undefined });
  chatAgent('exited');
  setStore('agents', 'agent-chat', 'signal', SUSPENDED_SIGNAL);
  dispose = render(() => <ProjectChatTray projectId="proj" />, host);
  expect(hasButton('Keep Project chat running')).toBe(false);
});

it('opens a followed task from staged and queued reports without sending or discarding them', () => {
  startedByChat();
  setStore('taskOrder', ['task-1']);
  setStore('libraryProjectId', 'proj');
  setProjectChatOpenOnPage('proj', true);
  setStore('projects', 0, 'projectChatReports', 'reports', 0, 'taskId', 'task-1');
  dispose = render(() => <ProjectChatTray projectId="proj" />, host);
  const label = '“Fix login” is waiting for an answer';
  button(label).click();
  expect(store.projects[0]?.projectChatThreadTaskId).toBe('task-1');
  expect(store.projects[0]?.projectChatReports?.reports).toHaveLength(2);
  expect(hasButton('“Docs” finished a turn')).toBe(false);

  setStore('projects', 0, 'projectChatThreadTaskId', undefined);
  button('Send').click();
  const summary = host.querySelector<HTMLElement>('.project-chat-tray-item summary');
  expect(summary?.textContent).toBe('Task reports (2)');
  summary?.click();
  button(label).click();
  expect(store.projects[0]?.projectChatThreadTaskId).toBe('task-1');
  expect(store.projects[0]?.projectChatOutbox).toHaveLength(2);

  setStore('tasks', 'task-1', 'collapsed', true);
  expect(hasButton(label)).toBe(false);
  setStore('tasks', 'task-1', { collapsed: false, createdByTaskId: undefined });
  expect(hasButton(label)).toBe(false);
  expect(host.textContent).toContain(label);
  button('Discard Task reports (2)').click();
  expect(store.projects[0]?.projectChatOutbox?.map((item) => item.kind)).toEqual(['schedule']);
});

const quiet = () => host.querySelector<HTMLDetailsElement>('.project-chat-quiet');
const card = (label: string) => host.querySelector(`.task-suggestion[aria-label="${label}"]`);

it('keeps what goes to Project chat by itself on one quiet line, with the actions behind View', () => {
  setStore('projects', 0, 'projectChatReports', 'reports', (reports) => reports.slice(1));
  dispose = render(() => <ProjectChatTray projectId="proj" />, host);
  // A routine report, and a scheduled prompt that waits for the turn to end.
  expect(quiet()?.querySelector('summary')?.textContent).toBe(
    '2 updates go to Project chat by themselvesView',
  );
  expect(quiet()?.open).toBe(false);
  expect(card('Task reports')).toBeNull();
  expect(card('Waiting for Project chat')).toBeNull();
  button('Discard Scheduled: Triage').click();
  expect(quiet()?.querySelector('summary')?.textContent).toBe(
    '1 task update goes to Project chat by itselfView',
  );
  button('Send').click();
  expect(store.projects[0]?.projectChatReports).toBeUndefined();
  expect(store.projects[0]?.projectChatOutbox?.map((item) => item.kind)).toEqual(['reports']);
});

it('opens the full box once task reports wait for the user', () => {
  setStore('projects', 0, 'projectChatReports', 'reports', (reports) => reports.slice(1));
  setStore('projects', 0, 'projectChat', { autoSendReports: false });
  dispose = render(() => <ProjectChatTray projectId="proj" />, host);
  expect((card('Task reports') as HTMLDetailsElement | null)?.open).toBe(true);
  expect(card('Task reports')?.textContent).toContain('Task reports (1), not sent yet');
});

it('lists finished tasks only where no Threads list beside the chat does', () => {
  startedByChat();
  setStore('taskOrder', ['task-1']);
  setStore('tasks', 'task-1', 'finishedTurn', { at: 1, result: 'Done.' });
  dispose = render(() => <ProjectChatTray projectId="proj" />, host);
  expect(host.querySelector('.finished-tasks')).not.toBeNull();
  dispose();
  dispose = render(() => <ProjectChatTray projectId="proj" besideThreads />, host);
  expect(host.querySelector('.finished-tasks')).toBeNull();
});

it('says staged reports are not sent without Send task reports automatically', () => {
  setStore('projects', 0, 'projectChat', { autoSendReports: false });
  dispose = render(() => <ProjectChatTray projectId="proj" />, host);
  expect(host.textContent).toContain('Task reports (2), not sent yet');
});

it('says the terminal is mounted for as long as it is', () => {
  dispose = render(() => <ProjectChatTray projectId="proj" />, host);
  expect(projectChatRendered('proj')).toBe(true);
  dispose();
  dispose = undefined;
  expect(projectChatRendered('proj')).toBe(false);
});

it('shows staged reports for the user to send, and what waits for Project chat', () => {
  dispose = render(() => <ProjectChatTray projectId="proj" />, host);
  // Held by automatic sending, which is on by default.
  expect(host.textContent).toContain(
    'Task reports (2), sent within 10 minutes, or sooner with a report that needs a decision',
  );
  expect(host.textContent).toContain('“Fix login” is waiting for an answer');
  expect((card('Task reports') as HTMLDetailsElement | null)?.open).toBe(true);
  expect(host.textContent).toContain('Scheduled: Triage');
  button('Send').click();
  // Into the outbox, behind the scheduled prompt that waited first.
  expect(store.projects[0]?.projectChatReports).toBeUndefined();
  expect(store.projects[0]?.projectChatOutbox?.map((item) => item.kind)).toEqual([
    'schedule',
    'reports',
  ]);
  button('Discard Scheduled: Triage').click();
  expect(store.projects[0]?.projectChatOutbox?.map((item) => item.kind)).toEqual(['reports']);
});

it('dismisses a staged batch and shows nothing once nothing waits', () => {
  setStore('projects', 0, { projectChatOutbox: undefined });
  dispose = render(() => <ProjectChatTray projectId="proj" />, host);
  button('Dismiss').click();
  expect(store.projects[0]?.projectChatReports).toBeUndefined();
  expect(host.querySelector('section')).toBeNull();
});

it('shows Project chat’s proposals as cards, with Start all once there are several', () => {
  setStore('projects', 0, { projectChatOutbox: undefined, projectChatReports: undefined });
  const proposal = (id: string, title: string) => ({
    id,
    title,
    tldr: `${title}, in short.`,
    prompt: `Do ${title}.`,
    createdAt: 1,
    status: 'pending' as const,
    requestId: `request-${id}`,
  });
  setStore('tasks', 'kanban-agent-proj', {
    id: 'kanban-agent-proj',
    projectId: 'proj',
    agentIds: [],
    taskSuggestions: [proposal('suggestion_aaaaaaaa', 'Fix auth')],
  } as unknown as Task);
  dispose = render(() => <ProjectChatTray projectId="proj" />, host);
  expect(host.querySelector('[aria-label="Proposed by Project chat: Fix auth"]')).not.toBeNull();
  expect(host.textContent).toContain('Fix auth, in short.');
  expect(host.textContent).not.toContain('Start all');

  setStore('tasks', 'kanban-agent-proj', 'taskSuggestions', (list) => [
    ...(list ?? []),
    { ...proposal('suggestion_bbbbbbbb', 'Docs'), card: 'Write the guide' },
  ]);
  expect(host.textContent).toContain('2 proposed tasks');
  // A task from a plan card names the card.
  expect(
    host.querySelector(
      '[aria-label="Proposed by Project chat for the card “Write the guide”: Docs"]',
    ),
  ).not.toBeNull();
  expect(button('Start all').disabled).toBe(false);

  // Dismissed: answered, so its card goes.
  const dismiss = [...host.querySelectorAll('button')].filter(
    (b) => b.textContent?.trim() === 'Dismiss',
  )[0];
  dismiss?.click();
  expect(store.tasks['kanban-agent-proj']?.taskSuggestions?.[0]?.status).toBe('dismissed');
  expect(host.textContent).not.toContain('Start all');
  setStore('tasks', 'kanban-agent-proj', undefined as unknown as Task);
});
