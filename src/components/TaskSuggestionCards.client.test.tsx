import { render } from 'solid-js/web';
import { reconcile } from 'solid-js/store';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setStore, store } from '../store/core';
import { popDialog, pushDialog } from '../lib/dialog-stack';
import { openThread } from '../store/agent-threads';
import { noteTaskMerged } from '../store/task-done';
import { showNotification } from '../store/notification';
import { holdTaskSuggestion, startTaskSuggestion } from '../store/task-suggestions';
import type { Agent, Project, Task } from '../store/types';
import { toggleVisualizations } from '../store/visualizations';
import type { TaskSuggestion } from '../../electron/shared/task-suggestion';
import { TaskProposalCards, TaskSuggestionCards } from './TaskSuggestionCards';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(() => Promise.resolve([])), fireAndForget: vi.fn() }));
vi.mock('../store/persistence', () => ({ saveState: vi.fn(() => Promise.resolve()) }));
vi.mock('../store/notification', () => ({ showNotification: vi.fn() }));
vi.mock('../store/navigation', () => ({ toggleNewTaskPanel: vi.fn() }));
vi.mock('../store/agent-threads', () => ({ openThread: vi.fn() }));
vi.mock('../store/task-suggestions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../store/task-suggestions')>()),
  startTaskSuggestion: vi.fn(),
}));

const pending: TaskSuggestion = {
  id: 'suggestion_ab12cd34',
  title: 'Fix stale README badge',
  tldr: 'The badge points at a removed workflow.',
  prompt: 'Update README.md to use the ci.yml badge.',
  createdAt: 1,
  status: 'pending',
};

const task = {
  id: 'task-1',
  name: 'Task',
  projectId: 'project-1',
  agentIds: [],
  shellAgentIds: [],
  notes: '',
  lastPrompt: '',
  gitIsolation: 'worktree',
  taskSuggestions: [pending, { ...pending, id: 'suggestion_dismiss0', status: 'dismissed' }],
} as unknown as Task;

let dispose: (() => void) | undefined;

beforeEach(() => {
  setStore('tasks', reconcile({ 'task-1': structuredClone(task) }));
  setStore('showNewTaskPanel', false);
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <TaskSuggestionCards task={store.tasks['task-1'] as Task} />, host);
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.innerHTML = '';
  setStore('tasks', reconcile({}));
  setStore('agents', reconcile({}));
  vi.clearAllMocks();
});

function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll('button')].find(
    (el) => el.textContent?.trim() === label,
  );
  if (!found) throw new Error(`No button "${label}"`);
  return found;
}

it('previews only pending suggestions, with the prompt behind a disclosure', () => {
  expect(document.querySelectorAll('article')).toHaveLength(1);
  expect(document.body.textContent).toContain('Fix stale README badge');
  expect(document.body.textContent).toContain('The badge points at a removed workflow.');
  expect(document.querySelector('pre')).toBeNull();
  button('Show prompt').click();
  expect(document.querySelector('pre')?.textContent).toBe(pending.prompt);
  expect(button('Hide prompt').getAttribute('aria-expanded')).toBe('true');
});

it('dismisses a suggestion', () => {
  button('Dismiss').click();
  expect(store.tasks['task-1'].taskSuggestions?.[0].status).toBe('dismissed');
  expect(document.querySelector('section')).toBeNull();
});

it('starts a suggestion and offers to open the new task in a notice', async () => {
  vi.mocked(startTaskSuggestion).mockImplementation(async () => {
    setStore('tasks', 'task-2', { id: 'task-2' } as Task);
    setStore('tasks', 'task-1', 'taskSuggestions', 0, 'status', 'started');
    return 'task-2';
  });
  button('Start task').click();
  expect(startTaskSuggestion).toHaveBeenCalledWith('task-1', pending.id);
  await vi.waitFor(() => expect(showNotification).toHaveBeenCalled());
  const [message, opts] = vi.mocked(showNotification).mock.calls[0];
  expect(message).toBe('Started “Fix stale README badge”');
  // The notice lies over a dialog and the Visualizations view, which would cover the task.
  const closeSettings = vi.fn(() => popDialog('settings'));
  pushDialog('settings', undefined, false, () => (closeSettings(), true));
  toggleVisualizations(true);
  opts?.action?.run();
  expect(openThread).toHaveBeenCalledWith('task-2');
  expect(closeSettings).toHaveBeenCalled();
  expect(store.showVisualizations).toBe(false);
  expect(opts?.action?.available?.()).toBe(true);
  setStore('tasks', 'task-2', undefined as unknown as Task);
  expect(opts?.action?.available?.()).toBe(false);
  // The card leaves without a lingering receipt that would later shift the terminal.
  expect(document.querySelector('section')).toBeNull();
});

function pickMenuRow(group: string, label: string): void {
  const trigger = document.querySelector<HTMLButtonElement>('button[aria-label^="Task model"]');
  if (!trigger) throw new Error('Missing task model menu');
  trigger.click();
  const row = [
    ...document.querySelectorAll<HTMLButtonElement>(
      `[role="group"][aria-label="${group}"] [role="menuitemradio"]`,
    ),
  ].find((item) => item.textContent === label);
  if (!row) throw new Error(`Missing ${group} row ${label}`);
  row.click();
}

it('starts a suggestion with the model and reasoning level picked on its card', () => {
  // The picker only offers what the suggesting task's agent can take.
  expect(document.querySelector('button[aria-label^="Task model"]')).toBeNull();
  setStore('agents', 'agent-1', {
    def: { id: 'claude', name: 'Claude Code', command: 'claude', args: [], resume_args: [] },
  } as unknown as Agent);
  setStore('tasks', 'task-1', 'agentIds', ['agent-1']);
  pickMenuRow('Claude Code', 'opus');
  pickMenuRow('Reasoning', 'High');
  expect(document.querySelector('button[aria-label^="Task model"]')?.textContent).toBe(
    'opus · High',
  );
  button('Start task').click();
  expect(startTaskSuggestion).toHaveBeenCalledWith('task-1', pending.id);
  // Kept with the suggestion, where Start and a restart find it.
  expect(store.tasks['task-1'].taskSuggestions?.[0].modelChoice).toEqual({
    provider: 'claude',
    model: 'opus',
    effort: 'high',
  });
});

it('drops a pick when the suggesting task switches to another CLI', () => {
  setStore('agents', 'agent-1', {
    def: { id: 'claude', name: 'Claude Code', command: 'claude', args: [], resume_args: [] },
  } as unknown as Agent);
  setStore('tasks', 'task-1', 'agentIds', ['agent-1']);
  pickMenuRow('Claude Code', 'opus');
  setStore('agents', 'agent-1', 'def', {
    id: 'codex',
    name: 'Codex',
    command: 'codex',
    args: [],
    resume_args: [],
  });
  expect(document.querySelector('button[aria-label^="Task model"]')?.textContent).toBe(
    'Default model',
  );
});

it('locks the card while the user is starting it', () => {
  const release = holdTaskSuggestion(pending.id);
  try {
    expect(button('Starting…').disabled).toBe(true);
    expect(button('Dismiss').disabled).toBe(true);
  } finally {
    release();
  }
  expect(button('Start task').disabled).toBe(false);
});

it('keeps the card and says why when starting fails', async () => {
  vi.mocked(startTaskSuggestion).mockRejectedValue(new Error('worktree failed'));
  button('Start task').click();
  await vi.waitFor(() =>
    expect(showNotification).toHaveBeenCalledWith(
      expect.stringContaining('worktree failed'),
      expect.anything(),
    ),
  );
  expect(button('Start task').disabled).toBe(false);
});

it('opens the New task form to edit first, unless one is already open', () => {
  setStore('showNewTaskPanel', true);
  button('Edit first').click();
  expect(showNotification).toHaveBeenCalledWith(expect.stringContaining('New task form'));
  setStore('showNewTaskPanel', false);
  button('Edit first').click();
  expect(store.newTaskPrefillPrompt).toMatchObject({
    taskSuggestion: { suggestionId: pending.id },
  });
});

it('names the other project a proposal starts in on its card', () => {
  setStore('projects', [{ id: 'p2', name: 'Other App' } as Project]);
  setStore('tasks', 'kanban-agent-project-1', {
    ...structuredClone(task),
    id: 'kanban-agent-project-1',
    taskSuggestions: [
      { ...pending, requestId: 'r1' },
      { ...pending, id: 'suggestion_other001', requestId: 'r2', projectId: 'p2' },
    ],
  });
  const host = document.createElement('div');
  document.body.append(host);
  const disposeCards = render(
    () => <TaskProposalCards creatorTaskId="kanban-agent-project-1" />,
    host,
  );
  const labels = [...host.querySelectorAll('.task-suggestion-label')].map((el) => el.textContent);
  expect(labels).toEqual(['Proposed by Project chat', 'Proposed for project “Other App”']);
  // A project removed while the card waits is still named as another one.
  setStore('projects', []);
  expect(host.querySelectorAll('.task-suggestion-label')[1]?.textContent).toBe(
    'Proposed for project “a removed project”',
  );
  disposeCards();
  setStore('projects', []);
});

it('sets a suggestion to start when its task is done, and back', () => {
  expect(button('Start when done').getAttribute('aria-pressed')).toBe('false');
  button('Start when done').click();
  expect(store.tasks['task-1'].taskSuggestions?.[0].startWhenDone).toBe(true);
  expect(button('Start when done').getAttribute('aria-pressed')).toBe('true');
  expect(document.querySelector('.task-suggestion-label')?.textContent).toBe(
    'Suggested task · starts when this task is merged or closed',
  );
  button('Start when done').click();
  expect(store.tasks['task-1'].taskSuggestions?.[0].startWhenDone).toBeUndefined();
});

it('offers no start when done on a sub-task or for a Project chat proposal', () => {
  setStore('tasks', 'task-1', 'coordinatedBy', 'parent');
  expect(() => button('Start when done')).toThrow();
  dispose?.();
  const host = document.createElement('div');
  document.body.append(host);
  setStore('tasks', 'task-1', 'taskSuggestions', 0, 'requestId', 'r1');
  dispose = render(() => <TaskProposalCards creatorTaskId="task-1" />, host);
  expect(button('Start task')).toBeTruthy();
  expect(() => button('Start when done')).toThrow();
});

it('no longer offers it once the task is merged', () => {
  // An id of its own: a merge is remembered for as long as the app runs.
  setStore('tasks', 'task-1', 'id', 'merged-1');
  expect(button('Start when done').disabled).toBe(false);
  noteTaskMerged('merged-1');
  expect(button('Start when done').disabled).toBe(true);
  expect(button('Start task').disabled).toBe(false);
});
