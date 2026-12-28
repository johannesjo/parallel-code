import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(async (): Promise<unknown> => undefined),
  createTask: vi.fn(async (): Promise<string> => 'new-task'),
  sendPrompt: vi.fn(async (): Promise<void> => undefined),
  noteHeldPasteInput: vi.fn(),
  showTask: vi.fn(),
  canFinish: vi.fn(() => true),
  openTaskReview: vi.fn(),
  isAgentIdle: vi.fn((agentId: string) => agentId === 'idle-agent'),
  getTaskOpenQuestion: vi.fn((): { agentId: string; since: number } | null => null),
  isAgentChat: vi.fn((_task: unknown, agentId: string) => agentId === 'chat-agent'),
  noteAgentTerminalInput: vi.fn(),
}));

vi.mock('../lib/ipc', () => ({ invoke: mocks.invoke }));
vi.mock('../store/tasks', () => ({
  createTask: mocks.createTask,
  noteHeldPasteInput: mocks.noteHeldPasteInput,
  sendPrompt: mocks.sendPrompt,
}));
vi.mock('../components/board/task-state', () => ({ openTask: mocks.showTask }));
vi.mock('../store/task-review', () => ({
  canFinish: mocks.canFinish,
  openTaskReview: mocks.openTaskReview,
}));
vi.mock('../store/taskStatus', () => ({
  isAgentIdle: mocks.isAgentIdle,
  getTaskOpenQuestion: mocks.getTaskOpenQuestion,
}));
vi.mock('../store/agent-chat', () => ({ isAgentChat: mocks.isAgentChat }));
vi.mock('../store/agentHookStatus', () => ({
  noteAgentTerminalInput: mocks.noteAgentTerminalInput,
}));
vi.mock('../store/task-git-defaults', () => ({
  newTaskGitDefaults: async () => ({ gitIsolation: 'worktree', baseBranch: 'main' }),
}));
vi.mock('../store/remoteTaskHandler', () => ({
  defaultAgent: () => ({ id: 'claude', name: 'Claude Code', command: 'claude' }),
  remoteSkipPermissions: (enabled: boolean) => enabled,
}));

import { IPC } from '../../electron/ipc/channels';
import { setStore, store } from '../store/core';
import { performVizAction } from './actions';
import { closeVizAnswer, vizAnswer } from './answer-state';

const agent = (id: string, status: 'running' | 'exited') => ({ id, taskId: 't1', status });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.canFinish.mockReturnValue(true);
  mocks.isAgentIdle.mockImplementation((agentId: string) => agentId === 'idle-agent');
  mocks.getTaskOpenQuestion.mockReturnValue(null);
  closeVizAnswer();
  setStore({
    showVisualizations: true,
    vizSidePanel: false,
    showNewTaskPanel: false,
    newTaskPrefillPrompt: null,
    defaultSkipPermissions: false,
    projects: [{ id: 'p1', name: 'Shop', path: '/shop', color: '#000' }],
    taskOrder: ['t1'],
    tasks: {
      t1: { id: 't1', agentIds: ['term-agent', 'chat-agent', 'idle-agent', 'dead-agent'] },
      folded: { id: 'folded', agentIds: [] },
    },
    agents: {
      'term-agent': agent('term-agent', 'running'),
      'chat-agent': agent('chat-agent', 'running'),
      'idle-agent': agent('idle-agent', 'running'),
      'dead-agent': agent('dead-agent', 'exited'),
    },
  } as never);
});

describe('visualization actions', () => {
  it('shows a task beside the visualization, which stays open', async () => {
    await performVizAction({ action: 'openTask', taskId: 't1' });
    expect(mocks.showTask).toHaveBeenCalledWith(store.tasks.t1);
    expect(store.showVisualizations).toBe(true);
    expect(store.vizSidePanel).toBe(true);
  });

  it('refuses a task the page was never told about', async () => {
    for (const taskId of ['folded', 'missing', 'constructor']) {
      await expect(performVizAction({ action: 'openTask', taskId })).rejects.toThrow(
        'Task not found.',
      );
      await expect(performVizAction({ action: 'sendMessage', taskId, text: 'hi' })).rejects.toThrow(
        'Task not found.',
      );
    }
    expect(mocks.showTask).not.toHaveBeenCalled();
    expect(mocks.sendPrompt).not.toHaveBeenCalled();
    expect(store.showVisualizations).toBe(true);
  });

  it('shows the waiting question over the visualization, which stays open', async () => {
    mocks.getTaskOpenQuestion.mockReturnValue({ agentId: 'term-agent', since: 1 });
    await performVizAction({ action: 'answerTask', taskId: 't1' });
    expect(vizAnswer()?.taskId).toBe('t1');
    expect(store.showVisualizations).toBe(true);
    expect(mocks.showTask).not.toHaveBeenCalled();
    // Only shown: the answer is the user's to give there.
    expect(mocks.sendPrompt).not.toHaveBeenCalled();
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it('shows the question beside the task where the page drew it', async () => {
    mocks.getTaskOpenQuestion.mockReturnValue({ agentId: 'term-agent', since: 1 });
    const near = { left: 100, top: 50, width: 40, height: 40 };
    await performVizAction({ action: 'answerTask', taskId: 't1', near });
    expect(vizAnswer()?.near).toEqual({ left: 100, top: 50, width: 40, height: 40 });
  });

  it('says so when nothing waits for an answer, and shows nothing', async () => {
    await expect(performVizAction({ action: 'answerTask', taskId: 't1' })).rejects.toThrow(
      'Nothing on this task waits for your answer.',
    );
    await expect(performVizAction({ action: 'answerTask', taskId: 'folded' })).rejects.toThrow(
      'Task not found.',
    );
    expect(vizAnswer()).toBeNull();
  });

  it('opens the Finish dialog instead of finishing by itself', async () => {
    await performVizAction({ action: 'finishTask', taskId: 't1' });
    expect(mocks.openTaskReview).toHaveBeenCalledWith('t1');
    expect(store.showVisualizations).toBe(false);
  });

  it('says so when a task cannot be finished, and stays where it is', async () => {
    mocks.canFinish.mockReturnValue(false);
    await expect(performVizAction({ action: 'finishTask', taskId: 't1' })).rejects.toThrow(
      'Finish is not available',
    );
    expect(mocks.openTaskReview).not.toHaveBeenCalled();
    expect(store.showVisualizations).toBe(true);
  });

  it('interrupts the agents that are working, and only those', async () => {
    await performVizAction({ action: 'stopAgent', taskId: 't1' });
    expect(mocks.invoke.mock.calls).toEqual([
      [IPC.WriteToAgent, { agentId: 'term-agent', taskId: 't1', data: '\x1b' }],
      [IPC.AgentChat, { action: 'interrupt', agentId: 'chat-agent' }],
    ]);
    expect(mocks.noteAgentTerminalInput.mock.calls.map(([agentId]) => agentId)).toEqual([
      'term-agent',
    ]);
    expect(mocks.noteHeldPasteInput.mock.calls).toEqual([['term-agent', '\x1b', false]]);
    expect(store.showVisualizations).toBe(true);
  });

  it('says so when no agent is working, instead of reporting a stop', async () => {
    mocks.isAgentIdle.mockReturnValue(true);
    await expect(performVizAction({ action: 'stopAgent', taskId: 't1' })).rejects.toThrow(
      'No agent is working on this task.',
    );
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  // The guard makes the app refuse the message while the agent waits on a
  // question: sent as plain input, it would answer that question for the user.
  it('sends a message to the task’s running agent, guarded against answering its question', async () => {
    await performVizAction({ action: 'sendMessage', taskId: 't1', text: 'Add tests' });
    expect(mocks.sendPrompt).toHaveBeenCalledWith('t1', 'term-agent', 'Add tests', {
      stopOnQuestion: true,
    });
  });

  it('starts a task in the background with the usual defaults', async () => {
    const result = await performVizAction({
      action: 'newTask',
      projectId: 'p1',
      prompt: 'Fix the login page',
    });
    expect(result).toEqual({ taskId: 'new-task' });
    expect(mocks.createTask).toHaveBeenCalledWith({
      name: 'Fix the login page',
      nameIsAutoGenerated: true,
      agentDef: { id: 'claude', name: 'Claude Code', command: 'claude' },
      projectId: 'p1',
      gitIsolation: 'worktree',
      baseBranch: 'main',
      initialPrompt: 'Fix the login page',
      skipPermissions: false,
      activate: false,
    });
    expect(store.showVisualizations).toBe(true);
  });

  it('leaves the visualization for the New task panel, filled in, and starts nothing', async () => {
    await performVizAction({ action: 'openNewTask', projectId: 'p1', prompt: 'Fix the login' });
    expect(store.showVisualizations).toBe(false);
    expect(store.showNewTaskPanel).toBe(true);
    expect(store.newTaskPrefillPrompt).toEqual({
      prompt: 'Fix the login',
      name: '',
      projectId: 'p1',
    });
    expect(mocks.createTask).not.toHaveBeenCalled();
  });

  it('opens the New task panel on its usual project, and refuses an unknown one', async () => {
    await expect(
      performVizAction({ action: 'openNewTask', projectId: 'nope', prompt: '' }),
    ).rejects.toThrow('Project not found.');
    expect(store.showVisualizations).toBe(true);
    expect(store.showNewTaskPanel).toBe(false);

    await performVizAction({ action: 'openNewTask', prompt: '' });
    expect(store.newTaskPrefillPrompt).toEqual({ prompt: '', name: '', projectId: null });
  });

  it('refuses while a task draft is open, so the page keeps what was typed and stays open', async () => {
    setStore({ showNewTaskPanel: true, newTaskPrefillPrompt: null });
    await expect(
      performVizAction({ action: 'openNewTask', projectId: 'p1', prompt: 'Fix the login' }),
    ).rejects.toThrow('Finish or dismiss your open task draft before starting another.');
    expect(store.showVisualizations).toBe(true);
    expect(store.newTaskPrefillPrompt).toBeNull();
  });

  it('refuses with no project to start on, rather than open a folder picker unasked', async () => {
    setStore({ projects: [] });
    await expect(performVizAction({ action: 'openNewTask', prompt: 'x' })).rejects.toThrow(
      'Add a project first.',
    );
    expect(store.showVisualizations).toBe(true);
    expect(store.showNewTaskPanel).toBe(false);
  });

  it('keeps a name the page chose, and refuses an unknown project', async () => {
    await performVizAction({ action: 'newTask', projectId: 'p1', prompt: 'x', name: 'Login' });
    expect(mocks.createTask).toHaveBeenLastCalledWith(
      expect.objectContaining({ name: 'Login', nameIsAutoGenerated: false }),
    );
    await expect(
      performVizAction({ action: 'newTask', projectId: 'nope', prompt: 'x' }),
    ).rejects.toThrow('Project not found.');
    expect(mocks.createTask).toHaveBeenCalledTimes(1);
  });
});
