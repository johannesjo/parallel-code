import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { reconcile } from 'solid-js/store';
import { invoke } from '../lib/ipc';
import { setStore, store } from '../store/core';
import { showNotification } from '../store/notification';
import {
  closeProjectChatSettings,
  openProjectChatSettings,
} from '../store/project-chat-settings-dialog';
import type { Agent, Project, Task } from '../store/types';
import { PaletteDialogs } from './palette-entries';

vi.mock('../lib/ipc', () => ({
  invoke: vi.fn(async () => undefined),
  Channel: vi.fn(),
  fireAndForget: vi.fn(),
}));
vi.mock('../store/notification', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../store/notification')>()),
  showNotification: vi.fn(),
}));

const CHAT = 'kanban-agent-p1';
const CODEX = 'Let Codex work unattended';
let dispose: (() => void) | undefined;

function runsOn(command: string): void {
  setStore(
    'agents',
    reconcile({ a1: { id: 'a1', taskId: CHAT, def: { command, args: [] } } as unknown as Agent }),
  );
}

const box = (label: string) =>
  [...document.querySelectorAll('label')]
    .find((el) => el.textContent?.includes(label))
    ?.querySelector<HTMLInputElement>('input');
const settings = () => store.projects[0].projectChat;

beforeEach(() => {
  setStore('projects', [{ id: 'p1', name: 'Acme', path: '/repo', color: '#000' } as Project]);
  setStore('tasks', reconcile({ [CHAT]: { id: CHAT, projectId: 'p1', agentIds: ['a1'] } as Task }));
  runsOn('claude');
  openProjectChatSettings('p1');
  dispose = render(() => <PaletteDialogs />, document.body);
});

afterEach(() => {
  dispose?.();
  closeProjectChatSettings();
  document.body.textContent = '';
  vi.clearAllMocks();
});

it('opens the project’s settings on the Project chat tab', () => {
  expect(document.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe(
    'Project chat',
  );
});

it.each([
  ['Send task reports automatically', { autoSendReports: false }, true],
  ['Keep Project chat running', { keepRunning: false }, true],
  ['Babysit its pull requests', { babysitTasks: false }, true],
  ['Answer routine questions from tasks', { answerTaskQuestions: true }, false],
])('turns “%s” on and off at once', (label, changed, on) => {
  expect(box(label)?.checked).toBe(on);
  box(label)?.click();
  expect(settings()).toEqual(changed);
  expect(box(label)?.checked).toBe(!on);
  box(label)?.click();
  expect(settings()).toBeUndefined();
});

it('lets Project chat start tasks unasked only once the main process does', async () => {
  const start = 'Start tasks you didn’t ask for';
  expect(box(start)?.checked).toBe(false);
  vi.mocked(invoke).mockRejectedValueOnce(new Error('Main process unavailable'));
  box(start)?.click();
  await vi.waitFor(() =>
    expect(showNotification).toHaveBeenCalledWith(
      'Could not change confirming tasks: Main process unavailable',
      { tone: 'error' },
    ),
  );
  expect(settings()).toBeUndefined();
  // A refused change must not look made.
  expect(box(start)?.checked).toBe(false);

  box(start)?.click();
  await vi.waitFor(() => expect(settings()).toEqual({ confirmTasks: false }));
  expect(invoke).toHaveBeenLastCalledWith('delegation_request', {
    action: 'projectPolicy',
    policy: expect.objectContaining({ projectId: 'p1', confirmTasks: false }),
  });
  expect(box(start)?.checked).toBe(true);

  box(start)?.click();
  await vi.waitFor(() => expect(settings()).toBeUndefined());
  expect(invoke).toHaveBeenLastCalledWith('delegation_request', {
    action: 'projectPolicy',
    policy: expect.objectContaining({ confirmTasks: true }),
  });
});

it('offers to let Codex work unattended only while Project chat runs on it', async () => {
  expect(box(CODEX)).toBeUndefined();
  runsOn('codex');
  expect(box(CODEX)?.checked).toBe(false);
  box(CODEX)?.click();
  await vi.waitFor(() => expect(settings()).toEqual({ codexAutoReview: true }));
  // It still covers a task that is changed to Codex before it starts, so it stays in reach.
  runsOn('claude');
  expect(box(CODEX)?.checked).toBe(true);
  box(CODEX)?.click();
  await vi.waitFor(() => expect(settings()).toBeUndefined());
  expect(box(CODEX)).toBeUndefined();
});
