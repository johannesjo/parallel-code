import { reconcile } from 'solid-js/store';
import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '../lib/ipc';
import { setStore, store } from '../store/core';
import type { Agent, Project, Task } from '../store/types';
import { ProjectChatModels } from './ProjectChatModels';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn() }));

const CHAT = 'kanban-agent-p1';
let dispose: (() => void) | undefined;

function mount(command: string): HTMLElement {
  setStore('tasks', reconcile({ [CHAT]: { id: CHAT, projectId: 'p1', agentIds: ['a1'] } as Task }));
  setStore(
    'agents',
    reconcile({ a1: { id: 'a1', def: { command, args: [] } } as unknown as Agent }),
  );
  const root = document.createElement('div');
  document.body.append(root);
  dispose = render(() => <ProjectChatModels projectId="p1" />, root);
  return root;
}

const button = (name: string) =>
  [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === name);
const pick = (group: string, label: string) =>
  [...document.querySelectorAll(`[role="group"][aria-label="${group}"] [role="menuitemradio"]`)]
    .find((item) => item.textContent?.trim() === label)
    ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));

beforeEach(() => {
  vi.mocked(invoke).mockResolvedValue([
    { slug: 'gpt-6.2-sol', displayName: 'GPT-6.2 Sol', efforts: ['low', 'medium', 'high'] },
  ]);
  setStore('projects', [{ id: 'p1', name: 'P', path: '/repo' } as Project]);
});
afterEach(() => {
  dispose?.();
  document.body.innerHTML = '';
  vi.resetAllMocks();
});

describe('ProjectChatModels', () => {
  it('names the fast front desk and the strategist Project chat runs by default', () => {
    mount('claude');
    expect(button('Project chat model: Chat: sonnet · Low')).toBeTruthy();
    expect(button('Strategist model: Strategist: opus · High')).toBeTruthy();
  });

  it("stores a changed front desk level for the agent's provider", () => {
    mount('claude');
    button('Project chat model: Chat: sonnet · Low')?.click();
    pick('Reasoning', 'Medium');
    expect(store.projects[0].projectChatModels).toEqual({
      frontDesk: { claude: { model: 'sonnet', effort: 'medium' } },
    });
  });

  it("can hand Claude's consults to Codex, keeping a level Codex takes", async () => {
    mount('claude');
    button('Strategist model: Strategist: opus · High')?.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('GPT-6.2 Sol'));
    pick('Codex', 'GPT-6.2 Sol');
    expect(store.projects[0].projectChatModels).toEqual({
      strategist: { agent: 'codex', model: 'gpt-6.2-sol', effort: 'high' },
    });
  });

  it('offers no front desk choice for an agent without model flags', () => {
    mount('copilot');
    expect(button('Project chat model: Chat: sonnet · Low')).toBeUndefined();
    expect(button('Strategist model: Strategist: opus · High')).toBeTruthy();
  });
});
