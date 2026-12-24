import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { produce } from 'solid-js/store';
import { setStore, store } from '../store/core';
import { libraryView, openLibrary } from '../store/library-page';
import { proposeSchedule } from '../store/schedule-proposals';
import { projectSchedules } from '../store/schedules';
import type { Project, Task } from '../store/types';
import { createProjectMemory } from './MemoryPanel';
import { ProjectThreadList } from './ProjectThreadList';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn().mockResolvedValue(undefined), Channel: vi.fn() }));

const CHAT = 'kanban-agent-proj';
let host: HTMLDivElement;
let dispose: () => void;

const card = () => host.querySelector('[aria-label="Proposed schedule: Morning check"]');
const dialog = () => document.querySelector('[role="dialog"]');
function click(within: Element | null, label: string): void {
  const found = [...(within?.querySelectorAll('button') ?? [])].find(
    (b) => b.textContent?.trim() === label,
  );
  if (!found) throw new Error(`No button ${label}`);
  found.click();
}

beforeEach(() => {
  setStore(
    produce((s) => {
      s.projects = [
        { id: 'proj', name: 'Acme', path: '/repo', color: '', isGitRepo: true } as Project,
      ];
      s.tasks = {
        [CHAT]: {
          id: CHAT,
          name: 'Acme',
          projectId: 'proj',
          agentIds: ['chat-agent'],
          shellAgentIds: [],
        },
      } as unknown as Record<string, Task>;
      s.agents = { 'chat-agent': { id: 'chat-agent', def: { id: 'claude-code' } } } as never;
      s.availableAgents = [{ id: 'claude-code', name: 'Claude Code' }] as never;
    }),
  );
  proposeSchedule(CHAT, {
    name: 'Morning check',
    when: { kind: 'weekdays', time: '08:30' },
    prompt: 'Look at new issues.',
  });
  host = document.createElement('div');
  document.body.appendChild(host);
  dispose = render(() => {
    const memory = createProjectMemory(() => store.projects[0]);
    return <ProjectThreadList projectId="proj" memory={memory} watching />;
  }, host);
});

afterEach(() => {
  dispose();
  host.remove();
  openLibrary(null);
  setStore('projects', []);
});

it('shows what each run does before the user turns a proposed schedule on', () => {
  expect(card()?.textContent).toContain('Weekdays at 08:30 · Starts a task');
  click(card(), 'Turn on…');
  const text = dialog()?.textContent ?? '';
  expect(text).toContain('starts a Claude Code task in a new worktree');
  expect(text).toContain('Each run starts a paid agent session.');
  expect(text).toContain('stops at its first permission prompt');
  expect(text).toContain('Look at new issues.');
  expect(projectSchedules('proj')[0].enabled).toBe(false);

  click(dialog(), 'Turn on');
  expect(projectSchedules('proj')).toMatchObject([
    { enabled: true, confirmed: expect.any(String) },
  ]);
  expect(card()).toBeNull();
  expect(dialog()).toBeNull();
});

it('leaves the proposal waiting when the user cancels', () => {
  click(card(), 'Turn on…');
  click(dialog(), 'Cancel');
  expect(projectSchedules('proj')).toMatchObject([{ enabled: false, proposed: true }]);
  expect(card()).not.toBeNull();
});

it('deletes a dismissed proposal, and opens the Schedules tab to change one', () => {
  click(card(), 'Edit');
  expect(store.libraryProjectId).toBe('proj');
  expect(libraryView()).toBe('schedules');
  click(card(), 'Dismiss');
  expect(projectSchedules('proj')).toEqual([]);
  expect(card()).toBeNull();
});
