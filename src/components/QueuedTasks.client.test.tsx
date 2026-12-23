import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { reconcile } from 'solid-js/store';
import { render } from 'solid-js/web';
import { IPC } from '../../electron/ipc/channels';
import type { TaskSuggestion } from '../../electron/shared/task-suggestion';
import { setStore, store } from '../store/core';
import { showNotification } from '../store/notification';
import { resetProjectChatSendState } from '../store/project-chat-send';
import {
  clearQueueFailures,
  queuedTasks,
  queueFailure,
  setQueueFailure,
} from '../store/task-queue';
import type { Task } from '../store/types';
import { ProjectChatTray } from './ProjectChatTray';

const mocks = vi.hoisted(() => ({ createTask: vi.fn() }));
vi.mock('../store/tasks', async (original) => ({
  ...(await original<typeof import('../store/tasks')>()),
  createTask: mocks.createTask,
}));
vi.mock('../store/task-git-defaults', () => ({ newTaskGitDefaults: vi.fn(async () => ({})) }));
vi.mock('../store/notification', async (original) => ({
  ...(await original<typeof import('../store/notification')>()),
  showNotification: vi.fn(),
}));
vi.mock('../lib/ipc', () => ({
  // Only the project memory is read, which holds nothing yet.
  invoke: vi.fn(async (channel: string) =>
    channel === IPC.MemoryRead ? { entries: [], staleness: {} } : undefined,
  ),
  fireAndForget: vi.fn(),
}));

const CHAT = 'kanban-agent-p1';
let host: HTMLDivElement;
let dispose: (() => void) | undefined;

const queued = (title: string, queuedAt: number, fields: Partial<TaskSuggestion> = {}) => ({
  id: `suggestion_${title.padEnd(8, '0')}`,
  title,
  tldr: `What ${title} is about.`,
  prompt: `Do ${title}.`,
  createdAt: queuedAt,
  status: 'pending' as const,
  requestId: `r-${title}`,
  queuedAt,
  ...fields,
});

/** Project chat with these tasks waiting. */
function waiting(...taskSuggestions: TaskSuggestion[]): void {
  setStore('tasks', CHAT, {
    id: CHAT,
    name: 'Project chat',
    projectId: 'p1',
    agentIds: ['agent-chat'],
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
    taskSuggestions,
  } as unknown as Task);
}

const show = () => {
  dispose = render(() => <ProjectChatTray projectId="p1" />, host);
};
const line = () => host.querySelector<HTMLDetailsElement>('[aria-label="Tasks in line"]');
const summary = () => line()?.querySelector('summary')?.textContent;
const rows = () => [...(line()?.querySelectorAll<HTMLElement>('.finished-task') ?? [])];
const names = () => rows().map((row) => row.querySelector('.finished-task-name')?.textContent);
const notes = () => rows().map((row) => row.querySelector('.finished-task-standing')?.textContent);
const settled = () => new Promise((resolve) => setTimeout(resolve));

function button(name: string): HTMLButtonElement {
  const found = [...host.querySelectorAll('button')].find(
    (b) => b.getAttribute('aria-label') === name || b.textContent?.trim() === name,
  );
  if (!found) throw new Error(`No button ${name}`);
  return found;
}

beforeEach(() => {
  setStore('maxIndependentTasksPerCreator', 12);
  setStore('projects', [
    { id: 'p1', name: 'Acme', path: '/repo', color: 'red' },
    { id: 'p2', name: 'Other', path: '/other', color: 'red' },
  ]);
  setStore('agents', 'agent-chat', {
    def: { id: 'claude', name: 'Claude Code', command: 'claude', args: [] },
  } as never);
  setStore('showSettingsDialog', false);
  mocks.createTask.mockImplementation(async ({ onAdded }) => {
    onAdded?.('t2');
    return 't2';
  });
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  host.remove();
  vi.clearAllMocks();
  resetProjectChatSendState();
  clearQueueFailures(['a', 'b'].map((title) => queued(title, 0).id));
  setStore('tasks', reconcile({}));
  setStore('agents', reconcile({}));
  setStore('projects', []);
});

it('lists the tasks in line, the next one first, closed and with the reason they wait', () => {
  show();
  expect(host.textContent).toBe('');
  waiting(queued('b', 2, { projectId: 'p2' }), queued('a', 1), {
    ...queued('card', 3),
    queuedAt: undefined,
  });
  expect(summary()).toBe('Tasks in line (2), started as open ones close');
  expect(line()?.open).toBe(false);
  expect(names()).toEqual(['a', 'b']);
  expect(notes()).toEqual(['', 'In project “Other”']);
  expect(line()?.textContent).toContain('What a is about.');
  expect(line()?.textContent).toContain('Project chat keeps at most 12 tasks open.');
  setStore('maxIndependentTasksPerCreator', 1);
  expect(line()?.textContent).toContain('Project chat keeps at most 1 task open.');
  // A proposal has its card; only it waits for the user.
  expect(host.textContent).toContain('Proposed by Project chat');

  button('Change limit').click();
  expect(store).toMatchObject({ showSettingsDialog: true, settingsTabRequest: 'orchestration' });
});

it('says why it stands still while Project chat may start nothing', () => {
  waiting(queued('a', 1));
  show();
  setStore('mcpOrchestrationEnabled', false);
  expect(summary()).toBe('Tasks in line (1), on hold while agents may not orchestrate tasks');
  setStore('mcpOrchestrationEnabled', true);
  setStore('tasks', CHAT, 'delegationPaused', true);
  expect(summary()).toBe('Tasks in line (1), on hold while Project chat is paused');
  setStore('tasks', CHAT, 'delegationPaused', undefined);
  expect(summary()).toBe('Tasks in line (1), started as open ones close');
});

it('starts one on a click, and takes one out of the line', async () => {
  waiting(queued('a', 1), queued('b', 2));
  show();
  button('Start now: b').click();
  expect(button('Start now: b').textContent).toBe('Starting…');
  expect(button('Start now: b').disabled).toBe(true);
  expect(button('Dismiss: b').disabled).toBe(true);
  await settled();
  expect(mocks.createTask).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ name: 'b', initialPrompt: 'Do b.', createdByTaskId: CHAT }),
  );
  expect(showNotification).toHaveBeenCalledWith('Started “b”', expect.anything());
  expect(names()).toEqual(['a']);
  button('Dismiss: a').click();
  expect(line()).toBeNull();
});

it('keeps the rows still under the pointer while the line moves on', async () => {
  waiting(queued('a', 1), queued('b', 2));
  show();
  const list = line()?.querySelector('ul');
  list?.dispatchEvent(new Event('pointermove', { bubbles: true }));
  button('Start now: a').click();
  await settled();
  expect(summary()).toContain('Tasks in line (1)');
  expect(names()).toEqual(['a', 'b']);
  expect(notes()).toEqual(['Started', '']);
  expect(button('Start now: a').disabled).toBe(true);
  // What the user takes out goes at once, and with it what was only kept in place.
  button('Dismiss: b').click();
  expect(line()).toBeNull();
});

it('says which one could not start and why, and puts it back in line', () => {
  waiting(queued('a', 1), queued('b', 2));
  show();
  setQueueFailure(queued('a', 1).id, 'no space left on device');
  // Said in the summary; the list does not open under the user.
  expect(summary()).toBe('Tasks in line (2), 1 could not start');
  expect(line()?.open).toBe(false);
  expect(notes()).toEqual(['Could not start: no space left on device', '']);
  dispose?.();
  show();
  expect(line()?.open).toBe(true);
  button('Try again').click();
  expect(queueFailure(queued('a', 1).id)).toBeUndefined();
  expect(summary()).toBe('Tasks in line (2), started as open ones close');
  expect(line()?.open).toBe(true);
  expect(queuedTasks(CHAT).map((task) => task.title)).toEqual(['a', 'b']);
});
