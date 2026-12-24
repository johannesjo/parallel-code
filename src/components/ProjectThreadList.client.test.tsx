import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { produce, reconcile } from 'solid-js/store';
import { render } from 'solid-js/web';
import { IPC } from '../../electron/ipc/channels';
import type { TaskSuggestion } from '../../electron/shared/task-suggestion';
import { invoke } from '../lib/ipc';
import { setStore, store } from '../store/core';
import { setDelegationStates } from '../store/delegation';
import { flagProjectChatDecision, resetProjectChatDecisions } from '../store/project-chat-decision';
import { closeThreadSheet, threadSheetOpen } from '../store/thread-sheet';
import type { Agent, Task } from '../store/types';
import type { ProjectMemory } from './MemoryPanel';
import { ProjectThreadList } from './ProjectThreadList';
import { ThreadCount } from './ThreadCount';
import { ThreadSheet } from './ThreadSheet';

vi.mock('../lib/ipc', () => ({
  invoke: vi.fn(async () => undefined),
  Channel: vi.fn(),
  fireAndForget: vi.fn(),
}));

const CHAT = 'kanban-agent-web';
const memory = {
  current: () => null,
  view: { error: undefined },
  refetch: () => undefined,
} as unknown as ProjectMemory;

const task = (id: string, extra: Partial<Task> = {}): Task =>
  ({
    id,
    name: id,
    projectId: 'web',
    branchName: id,
    baseBranch: 'main',
    worktreePath: `/repo/${id}`,
    agentIds: [`${id}-agent`],
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
    gitIsolation: 'worktree',
    createdByTaskId: CHAT,
    mainAgentView: 'chat',
    ...extra,
  }) as Task;

const agent = (taskId: string, chat: Partial<NonNullable<Agent['chatState']>> = {}): Agent =>
  ({
    id: `${taskId}-agent`,
    taskId,
    status: 'running',
    exitCode: null,
    signal: null,
    def: { id: 'codex', name: 'Codex', command: 'codex', args: [] },
    chatState: { status: 'ready', items: [], requests: [], ...chat },
  }) as unknown as Agent;

const proposal = (n: number, title: string, extra: Partial<TaskSuggestion> = {}) => ({
  id: `suggestion_${String(n).repeat(8)}`,
  title,
  tldr: `${title}, in short.`,
  prompt: `Do ${title}.`,
  createdAt: n,
  status: 'pending' as const,
  requestId: `request-${n}`,
  ...extra,
});

const asks = (taskId: string) =>
  setStore('agents', `${taskId}-agent`, 'chatState', 'requests', [
    { kind: 'approval', id: `ask-${taskId}`, since: 1, text: `Run ${taskId}?` },
  ]);

let host: HTMLDivElement;
let dispose: () => void;

const headings = () => [...host.querySelectorAll('.threads-group h3')].map((h) => h.textContent);
const group = (name: string) => host.querySelector<HTMLElement>(`[aria-label="${name}"]`);
const names = (name: string) =>
  [...(group(name)?.querySelectorAll('.thread-name') ?? [])].map((n) => n.textContent);
const row = (name: string) =>
  [...host.querySelectorAll<HTMLElement>('.thread-item')].find(
    (li) => li.querySelector('.thread-name')?.textContent === name,
  );
const head = (name: string) => row(name)?.querySelector<HTMLButtonElement>('.thread-row');
const line = (name: string) => row(name)?.querySelector('.thread-line')?.textContent;

function show(ui = () => <ProjectThreadList projectId="web" memory={memory} watching />): void {
  dispose = render(ui, host);
}

beforeEach(() => {
  setStore(
    produce((s) => {
      s.projects = [
        { id: 'web', name: 'Website', path: '/repo', color: '' },
        { id: 'api', name: 'API', path: '/api', color: '' },
      ];
      s.tasks = {
        [CHAT]: task(CHAT, { name: 'Website', createdByTaskId: undefined }),
        A: task('A'),
        B: task('B'),
        C: task('C'),
      };
      s.agents = Object.fromEntries([CHAT, 'A', 'B', 'C'].map((id) => [`${id}-agent`, agent(id)]));
      s.taskOrder = ['A', 'B', 'C'];
      s.collapsedTaskOrder = [];
    }),
  );
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  dispose();
  host.remove();
  closeThreadSheet();
  resetProjectChatDecisions();
  setDelegationStates(reconcile({}));
  setStore('kanbanProjectId', null);
  setStore('libraryProjectId', null);
  setStore('boardView', false);
  vi.mocked(invoke).mockClear();
});

it('keeps its groups in one order, and shows none without anything in it', () => {
  setStore('agents', 'C-agent', 'chatState', 'status', 'working');
  setStore('tasks', 'B', 'needsReview', true);
  show();
  expect(headings()).toEqual(['Ready for review · 1', 'Working · 1', 'Idle · 1']);
  setStore('tasks', CHAT, 'taskSuggestions', [
    proposal(1, 'Docs'),
    proposal(2, 'Lint', { queuedAt: 2 }),
  ]);
  asks('A');
  expect(headings()).toEqual([
    'Needs you · 1',
    'Ready for review · 1',
    'Proposed · 1',
    'Working · 1',
    'Up next · 1',
  ]);
});

it('lists every open task of the project, also without Project chat', () => {
  setStore(
    produce((s) => {
      s.tasks = { A: s.tasks.A, C: s.tasks.C };
      s.tasks.A.createdByTaskId = undefined;
      s.tasks.B = task('B', { projectId: 'api', createdByTaskId: undefined });
    }),
  );
  show();
  expect(names('Idle')).toEqual(['A', 'C']);
  expect(head('A')?.title).toBe('Open A beside Project chat');
  setStore('libraryProjectId', 'web');
  expect(head('A')?.title).toBe('Open A');
});

it('shows the first request in full, and the next one only on a click', () => {
  asks('A');
  asks('B');
  show();
  const shown = (name: string) => !!row(name)?.querySelector('.thread-answer');
  expect([shown('A'), shown('B')]).toEqual([true, false]);
  expect(line('B')).toContain('Run B?');
  // Folded, a row shows its request; in full, it opens the task.
  head('B')?.click();
  expect([shown('A'), shown('B')]).toEqual([true, true]);
  expect(store.projects[0]?.projectChatThreadTaskId).toBeUndefined();
  row('B')?.querySelector<HTMLButtonElement>('.thread-toggle')?.click();
  expect(shown('B')).toBe(false);
  // Answered: the next one stays folded, as it would open under the pointer.
  setStore('agents', 'A-agent', 'chatState', 'requests', []);
  expect(names('Needs you')).toEqual(['B']);
  expect(shown('B')).toBe(false);
});

it('puts a failed step of a task under Needs you, with why', () => {
  setStore('tasks', 'B', { landingState: 'landing_failed', landingReason: 'Conflict in a.ts' });
  setStore('tasks', 'C', 'closeSuggestion', { reason: 'Merged by hand' } as never);
  show();
  expect(names('Needs you')).toEqual(['B']);
  expect(line('B')).toContain('Conflict in a.ts');
  expect(line('C')).toBe('Close suggested · Merged by hand');
  expect(names('Idle')).toEqual(['A', 'C']);
});

it('lists tasks Project chat could not create, until the user has read why', () => {
  setDelegationStates(CHAT, {
    attempts: [
      { requestId: 'r1', parentTaskId: CHAT, name: 'Docs', status: 'failed', error: 'no space' },
      { requestId: 'r2', parentTaskId: CHAT, name: 'Lint', status: 'failed', error: 'busy' },
      { requestId: 'r3', parentTaskId: CHAT, name: 'Lint', status: 'created', taskId: 'A' },
    ],
  } as never);
  show();
  expect(headings()[0]).toBe('Needs you · 1');
  expect(group('Needs you')?.textContent).toContain('could not create this task: no space');
  group('Needs you')?.querySelector<HTMLButtonElement>('.task-suggestion-actions button')?.click();
  expect(group('Needs you')).toBeNull();
});

it('offers Start all for this project’s tasks alone', () => {
  setStore('tasks', CHAT, 'taskSuggestions', [
    proposal(1, 'Docs'),
    proposal(2, 'Client', { projectId: 'api' }),
  ]);
  show();
  expect(group('Proposed')?.textContent).toContain('API');
  expect(host.textContent).not.toContain('Start all');
  setStore('tasks', CHAT, 'taskSuggestions', (list) => [...(list ?? []), proposal(3, 'Lint')]);
  expect(host.textContent).toContain('2 proposed tasks');
  expect(headings()[0]).toBe('Proposed · 3');
});

it('stops a task from its row', () => {
  setStore('agents', 'A-agent', 'chatState', 'status', 'working');
  show();
  row('A')?.querySelector<HTMLButtonElement>('.thread-stop')?.click();
  expect(invoke).toHaveBeenCalledWith(IPC.KillAgent, { agentId: 'A-agent' });
  setStore('agents', 'A-agent', 'status', 'exited');
  expect(row('A')?.querySelector('.thread-stop')).toBeNull();
});

it('keeps the rows in place while the pointer moves over them', () => {
  show();
  const list = host.querySelector('.threads-list');
  list?.dispatchEvent(new Event('pointermove'));
  setStore('tasks', 'C', 'needsReview', true);
  expect(names('Idle')).toEqual(['A', 'B', 'C']);
  list?.dispatchEvent(new Event('pointerleave'));
  expect(names('Ready for review')).toEqual(['C']);
  expect(names('Idle')).toEqual(['A', 'B']);
});

const Header = () => (
  <div class="github-agent">
    <ThreadCount projectId="web" memory={memory} />
    <ThreadSheet projectId="web" memory={memory} />
  </div>
);
const count = () => host.querySelector<HTMLButtonElement>('.thread-count');

it('counts what waits in the chat’s header, and unfolds the list from there on Plan', () => {
  setStore({ kanbanProjectId: 'web', boardView: true });
  show(() => <Header />);
  expect(count()?.textContent).toBe('Nothing needs you');
  setStore('agents', 'C-agent', 'chatState', 'status', 'working');
  expect(count()?.textContent).toBe('1 working · Nothing needs you');
  setStore('tasks', 'B', 'needsReview', true);
  asks('A');
  flagProjectChatDecision(CHAT, { question: 'Ship today?' });
  setStore('tasks', CHAT, 'taskSuggestions', [proposal(1, 'Docs')]);
  expect(count()?.textContent).toBe('2 need you · 1 to review · 1 proposed · 1 working');
  expect(host.querySelector('[role="status"]')?.textContent).toBe('Project chat: 2 need you');

  expect(count()?.getAttribute('aria-expanded')).toBe('false');
  count()?.click();
  expect(count()?.getAttribute('aria-expanded')).toBe('true');
  expect(host.querySelector('.thread-sheet')?.textContent).toContain('Ship today?');
  // Its question is answered at the prompt box, so the list makes way.
  host.querySelector<HTMLButtonElement>('.thread-sheet .thread-row')?.click();
  expect(threadSheetOpen('web')).toBe(false);
});

it('folds the list with Escape inside it, and keeps the key from the page around it', () => {
  setStore({ kanbanProjectId: 'web', boardView: true });
  show(() => <Header />);
  count()?.click();
  const outside = vi.fn();
  document.addEventListener('keydown', outside);
  const key = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  head('A')?.dispatchEvent(key);
  document.removeEventListener('keydown', outside);
  expect(outside).not.toHaveBeenCalled();
  expect(host.querySelector('.thread-sheet')).toBeNull();
  expect(document.activeElement).toBe(count());
});
