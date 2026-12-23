import { createRoot } from 'solid-js';
import { reconcile } from 'solid-js/store';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import { fireAndForget } from '../lib/ipc';
import { setStore, store } from './core';
import { startDesktopNotificationWatcher } from './desktopNotifications';
import { flagProjectChatDecision, resetProjectChatDecisions } from './project-chat-decision';
import type { Task } from './types';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(async () => undefined), fireAndForget: vi.fn() }));
vi.mock('./persistence', () => ({ saveState: vi.fn() }));

const CHAT = 'kanban-agent-p1';
let dispose: (() => void) | undefined;
let click: ((data: unknown) => void) | undefined;

const shown = () =>
  vi
    .mocked(fireAndForget)
    .mock.calls.filter(([channel]) => channel === IPC.ShowNotification)
    .map(([, args]) => args);

const ask = (taskId = CHAT) => flagProjectChatDecision(taskId, { question: 'Per project?' });

function addChat(projectId: string): void {
  const id = `kanban-agent-${projectId}`;
  setStore('tasks', id, {
    id,
    projectId,
    name: 'Project chat',
    agentIds: [`${id}-agent`],
    shellAgentIds: [],
  } as unknown as Task);
  setStore('agents', `${id}-agent`, { id: `${id}-agent`, taskId: id, status: 'running' } as never);
}

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(window, {
    electron: {
      ipcRenderer: {
        on: (channel: string, handler: (data: unknown) => void) => {
          if (channel === IPC.NotificationClicked) click = handler;
          return () => undefined;
        },
      },
    },
  });
  setStore({
    desktopNotificationsEnabled: true,
    projects: ['p1', 'p2'].map((id) => ({ id, name: `App ${id}`, path: `/${id}`, color: 'red' })),
  });
  addChat('p1');
  addChat('p2');
  createRoot((stop) => {
    dispose = stop;
    startDesktopNotificationWatcher(() => false);
  });
});

afterEach(() => {
  dispose?.();
  resetProjectChatDecisions();
  vi.clearAllMocks();
  vi.useRealTimers();
  setStore('tasks', reconcile({}));
  setStore('agents', reconcile({}));
  setStore({ projects: [], libraryProjectId: null, kanbanProjectId: null, activeTaskId: null });
});

it('tells the user when Project chat asks something, and a click opens the chat', () => {
  setStore('libraryProjectId', 'p1');
  ask();
  vi.advanceTimersByTime(3_000);
  expect(shown()).toEqual([
    {
      title: 'Project chat needs input',
      body: 'Project chat in App p1 needs your input',
      taskIds: [CHAT],
    },
  ]);
  setStore('libraryProjectId', null);
  click?.({ taskIds: [CHAT] });
  expect(store.kanbanProjectId).toBe('p1');
  expect(store.activeTaskId).toBeNull();
});

it('counts the Project chats that ask at the same time', () => {
  ask();
  ask('kanban-agent-p2');
  vi.advanceTimersByTime(3_000);
  expect(shown()).toEqual([
    {
      title: 'Project chat needs input',
      body: '2 Project chats need your input',
      taskIds: [CHAT, 'kanban-agent-p2'],
    },
  ]);
});
