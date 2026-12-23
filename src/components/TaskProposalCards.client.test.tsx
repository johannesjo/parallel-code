// The cards over the real proposal store: only creating the task is mocked, so these
// check which model a task starts with, not how the card passes it on.
import { render } from 'solid-js/web';
import { reconcile } from 'solid-js/store';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setStore } from '../store/core';
import { createTask } from '../store/tasks';
import type { Agent, Project, Task } from '../store/types';
import type { TaskSuggestion } from '../../electron/shared/task-suggestion';
import { TaskProposalCards } from './TaskSuggestionCards';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(() => Promise.resolve([])), fireAndForget: vi.fn() }));
vi.mock('../store/persistence', () => ({ saveState: vi.fn(() => Promise.resolve()) }));
vi.mock('../store/notification', () => ({ showNotification: vi.fn(), NOTIFICATION_ERROR_MS: 1 }));
vi.mock('../store/task-git-defaults', () => ({
  newTaskGitDefaults: vi.fn(async () => ({
    gitIsolation: 'worktree',
    baseBranch: 'main',
    symlinkDirs: [],
  })),
}));
vi.mock('../store/tasks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../store/tasks')>()),
  createTask: vi.fn(async () => 't2'),
}));

const CHAT = 'kanban-agent-p1';

const proposal = (
  id: string,
  title: string,
  extra: Partial<TaskSuggestion> = {},
): TaskSuggestion => ({
  id,
  title,
  tldr: 'Do it.',
  prompt: 'Do it.',
  createdAt: 1,
  status: 'pending',
  requestId: id,
  ...extra,
});

let dispose: (() => void) | undefined;

beforeEach(() => {
  setStore('projects', [{ id: 'p1', name: 'Project', path: '/repo' } as Project]);
  setStore('agents', {
    chat: {
      def: { id: 'claude', name: 'Claude Code', command: 'claude', args: [], resume_args: [] },
    } as unknown as Agent,
  });
  setStore('tasks', {
    [CHAT]: {
      id: CHAT,
      projectId: 'p1',
      agentIds: ['chat'],
      taskSuggestions: [
        proposal('suggestion_aaaaaaaa', 'First'),
        proposal('suggestion_bbbbbbbb', 'Second'),
      ],
    } as unknown as Task,
  });
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <TaskProposalCards creatorTaskId={CHAT} />, host);
});

afterEach(() => {
  dispose?.();
  document.body.innerHTML = '';
  setStore('tasks', reconcile({}));
  setStore('agents', reconcile({}));
  setStore('projects', []);
  vi.clearAllMocks();
});

/** The model picker of the card titled `title`. */
function picker(title: string): HTMLButtonElement | null | undefined {
  return document
    .querySelector(`article[aria-label$=": ${title}"]`)
    ?.querySelector<HTMLButtonElement>('button[aria-label^="Task model"]');
}

/** Picks a row in the model menu of the card titled `title`. */
function pick(title: string, group: string, label: string): void {
  picker(title)?.click();
  const row = [
    ...document.querySelectorAll<HTMLButtonElement>(
      `[role="group"][aria-label="${group}"] [role="menuitemradio"]`,
    ),
  ].find((item) => item.textContent === label);
  if (!row) throw new Error(`Missing ${group} row ${label}`);
  row.click();
}

function button(label: string): HTMLButtonElement[] {
  return [...document.querySelectorAll('button')].filter((el) => el.textContent?.trim() === label);
}

/** The CLI arguments of every task started so far. */
const startedArgs = () =>
  vi.mocked(createTask).mock.calls.map(([options]) => options.agentDef.args);

it('starts a proposal with the model picked on its own card', async () => {
  pick('Second', 'Claude Code', 'haiku');
  button('Start task')[1].click();
  await vi.waitFor(() => expect(startedArgs()).toEqual([['--model', 'haiku']]));
});

it('starts all proposals, each with the model picked on its card', async () => {
  pick('First', 'Claude Code', 'opus');
  pick('First', 'Reasoning', 'Low');
  button('Start all')[0].click();
  await vi.waitFor(() =>
    expect(startedArgs()).toEqual([['--model', 'opus', '--effort', 'low'], []]),
  );
});

it('opens with the model asked for in chat, and starts what the user changes it to', async () => {
  const modelChoice = { provider: 'claude', model: 'haiku', effort: 'low' } as const;
  setStore('tasks', CHAT, 'taskSuggestions', [
    proposal('suggestion_cccccccc', 'As asked', { modelChoice }),
    proposal('suggestion_dddddddd', 'Changed', { modelChoice }),
  ]);
  expect(picker('As asked')?.textContent).toBe('haiku · Low');
  pick('Changed', 'Claude Code', 'opus');
  expect(picker('Changed')?.textContent).toBe('opus · Low');
  button('Start all')[0].click();
  await vi.waitFor(() =>
    expect(startedArgs()).toEqual([
      ['--model', 'haiku', '--effort', 'low'],
      ['--model', 'opus', '--effort', 'low'],
    ]),
  );
});
