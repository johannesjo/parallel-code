import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { reconcile } from 'solid-js/store';
import { setStore, store } from '../store/core';
import type { Agent, Project, Task } from '../store/types';
import { ProjectChatMenu } from './ProjectChatMenu';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(async () => undefined) }));

const CHAT = 'kanban-agent-p1';
const LABEL = 'Let Codex work unattended';
let host: HTMLDivElement;
let dispose: (() => void) | undefined;

function runsOn(command: string): void {
  setStore(
    'agents',
    reconcile({ a1: { id: 'a1', taskId: CHAT, def: { command, args: [] } } as unknown as Agent }),
  );
}

function openMenu(): HTMLElement[] {
  host.querySelector<HTMLElement>('[aria-label="Project chat menu"]')?.click();
  return [...document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')];
}

const choice = (items: HTMLElement[]) => items.find((item) => item.textContent?.includes(LABEL));

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  setStore('projects', [{ id: 'p1', name: 'Acme', path: '/repo' } as Project]);
  setStore('tasks', reconcile({ [CHAT]: { id: CHAT, projectId: 'p1', agentIds: ['a1'] } as Task }));
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.textContent = '';
});

it('offers to let Codex work unattended, off until ticked', async () => {
  runsOn('codex');
  dispose = render(() => <ProjectChatMenu project={store.projects[0]} />, host);
  const offer = choice(openMenu());
  expect(offer?.getAttribute('aria-checked')).toBe('false');
  offer?.click();
  await vi.waitFor(() => expect(store.projects[0].projectChat).toEqual({ codexAutoReview: true }));
  expect(choice(openMenu())?.getAttribute('aria-checked')).toBe('true');
});

it('leaves it out while Project chat and its tasks run on another agent', () => {
  runsOn('claude');
  dispose = render(() => <ProjectChatMenu project={store.projects[0]} />, host);
  const items = openMenu();
  expect(items.length).toBeGreaterThan(0);
  expect(choice(items)).toBeUndefined();
});

// It still covers a task that is changed to Codex before it starts.
it('keeps a ticked choice in reach on another agent, until it is unticked', async () => {
  setStore('projects', 0, 'projectChat', { codexAutoReview: true });
  runsOn('claude');
  dispose = render(() => <ProjectChatMenu project={store.projects[0]} />, host);
  const offer = choice(openMenu());
  expect(offer?.getAttribute('aria-checked')).toBe('true');
  offer?.click();
  await vi.waitFor(() => expect(store.projects[0].projectChat).toBeUndefined());
  expect(choice(openMenu())).toBeUndefined();
});
