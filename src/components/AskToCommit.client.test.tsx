import { render } from 'solid-js/web';
import { reconcile } from 'solid-js/store';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setStore } from '../store/core';
import { showNotification } from '../store/notification';
import { sendPrompt } from '../store/tasks';
import { isAgentIdle } from '../store/taskStatus';
import type { Agent, Task } from '../store/types';
import { AskToCommit, COMMIT_PROMPT } from './AskToCommit';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(), fireAndForget: vi.fn() }));
vi.mock('../store/persistence', () => ({ saveState: vi.fn(() => Promise.resolve()) }));
vi.mock('../store/notification', () => ({ showNotification: vi.fn() }));
vi.mock('../store/tasks', () => ({ sendPrompt: vi.fn(() => Promise.resolve()) }));
vi.mock('../store/taskStatus', () => ({
  isAgentIdle: vi.fn(() => true),
  isAgentSettled: () => true,
}));

const task: Task = {
  id: 'task-1',
  name: 'Task',
  projectId: 'project-1',
  branchName: 'task/task-1',
  worktreePath: '/repo/.worktrees/task-1',
  agentIds: ['agent-1'],
  shellAgentIds: [],
  notes: '',
  lastPrompt: '',
  gitIsolation: 'worktree',
};

let dispose: (() => void) | undefined;

beforeEach(() => {
  setStore('tasks', reconcile({ 'task-1': task }));
  setStore(
    'agents',
    reconcile({
      'agent-1': {
        id: 'agent-1',
        taskId: 'task-1',
        status: 'running',
        def: { name: 'Claude Code' },
      } as Agent,
    }),
  );
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.innerHTML = '';
  setStore('tasks', reconcile({}));
  setStore('agents', reconcile({}));
  vi.clearAllMocks();
  vi.mocked(isAgentIdle).mockReturnValue(true);
});

function mount(overrides: Partial<Task> = {}) {
  const onDone = vi.fn();
  dispose = render(
    () => <AskToCommit task={{ ...task, ...overrides }} onDone={onDone} />,
    document.body,
  );
  return { onDone, button: document.querySelector('button') };
}

it('asks the main agent to commit and closes the dialog', async () => {
  const { onDone, button } = mount();
  expect(button?.textContent).toBe('Ask Claude Code to commit');
  button?.click();
  await Promise.resolve();
  expect(sendPrompt).toHaveBeenCalledExactlyOnceWith('task-1', 'agent-1', COMMIT_PROMPT, {
    appPrompt: true,
    stopOnQuestion: true,
  });
  expect(onDone).toHaveBeenCalledOnce();
});

it('waits and says why while the agent is busy', () => {
  vi.mocked(isAgentIdle).mockReturnValue(false);
  const { button } = mount();
  expect(button?.disabled).toBe(true);
  expect(document.querySelector('[role="status"]')?.textContent).toBe('The agent is busy.');
});

it('reports a prompt that could not be sent', async () => {
  vi.mocked(sendPrompt).mockRejectedValueOnce(new Error('gone'));
  mount().button?.click();
  await vi.waitFor(() =>
    expect(showNotification).toHaveBeenCalledWith('Could not ask Claude Code to commit: gone', {
      tone: 'error',
    }),
  );
});

it('shows nothing for a task without an agent', () => {
  expect(mount({ agentIds: [] }).button).toBeNull();
});
