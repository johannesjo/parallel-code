import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { produce } from 'solid-js/store';
import { setStore, store } from '../store/core';
import { projectChatRendered, resetProjectChatSendState } from '../store/project-chat-send';
import type { Task } from '../store/types';
import { ProjectChatTray } from './ProjectChatTray';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(), Channel: vi.fn() }));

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

beforeEach(() => {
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
  dispose?.();
  dispose = undefined;
  host.remove();
  resetProjectChatSendState();
  setStore(
    produce((s) => {
      s.projects = [];
    }),
  );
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
  expect(host.textContent).toContain('Task reports (2), not sent yet');
  expect(host.textContent).toContain('“Fix login” is waiting for an answer');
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
