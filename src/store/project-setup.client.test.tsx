import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setStore, store } from './core';
import { projectSetupWaits, setUpProject } from './project-setup';
import { PROJECT_CHAT_OUTBOX_FULL, resetProjectChatSendState } from './project-chat-send';
import { PROJECT_CHAT_OUTBOX_LIMITS } from '../lib/project-chat-outbox';

const mocks = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock('../lib/ipc', () => ({ invoke: vi.fn(), Channel: vi.fn() }));
vi.mock('./tasks', () => ({
  sendPrompt: vi.fn(),
  AgentInputBusyError: class extends Error {},
}));
vi.mock('./notification', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./notification')>()),
  showNotification: mocks.notify,
}));

const kinds = () => (store.projects[0]?.projectChatOutbox ?? []).map((item) => item.kind);

beforeEach(() => {
  mocks.notify.mockClear();
  setStore('projects', [{ id: 'proj', name: 'Acme', path: '/repo', color: '#fff' }]);
});
afterEach(() => {
  resetProjectChatSendState();
  setStore('projects', []);
});

describe('setUpProject', () => {
  it('waits for Project chat, once however often the user asks', () => {
    expect(projectSetupWaits('proj')).toBe(false);
    setUpProject('proj');
    expect(projectSetupWaits('proj')).toBe(true);
    setUpProject('proj');
    expect(kinds()).toEqual(['setup']);
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it('says so when too many messages already wait', () => {
    setStore(
      'projects',
      0,
      'projectChatOutbox',
      Array.from({ length: PROJECT_CHAT_OUTBOX_LIMITS.items }, (_, i) => ({
        id: `s${i}`,
        kind: 'schedule' as const,
        scheduleId: 'sched_00000001',
        name: 'Triage',
        text: 'Triage.',
        createdAt: '2026-12-08T10:00:00.000Z',
      })),
    );
    setUpProject('proj');
    expect(projectSetupWaits('proj')).toBe(false);
    expect(mocks.notify).toHaveBeenCalledWith(PROJECT_CHAT_OUTBOX_FULL, expect.anything());
  });
});
