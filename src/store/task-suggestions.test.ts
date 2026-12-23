import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockCreateTask, mockToggleNewTaskPanel } = vi.hoisted(() => ({
  mockCreateTask: vi.fn(),
  mockToggleNewTaskPanel: vi.fn(),
}));
vi.mock('./tasks', () => ({ createTask: mockCreateTask }));
vi.mock('./navigation', () => ({ toggleNewTaskPanel: mockToggleNewTaskPanel }));
vi.mock('./task-git-defaults', () => ({
  newTaskGitDefaults: vi.fn(async () => ({
    gitIsolation: 'worktree',
    baseBranch: 'main',
    symlinkDirs: [],
  })),
}));
vi.mock('./github-issue-link', () => ({ linkTaskToIssueReference: vi.fn() }));

import { store, setStore } from './core';
import type { Agent, Project, Task } from './types';
import {
  changeTaskSuggestions,
  dismissTaskSuggestion,
  editTaskSuggestion,
  holdTaskSuggestion,
  markTaskSuggestionStarted,
  pendingTaskSuggestions,
  pickSuggestionModel,
  setStartWhenDone,
  startTaskSuggestion,
  suggestionsStartingWhenDone,
} from './task-suggestions';
import { TASK_SUGGESTION_LIMITS } from '../../electron/shared/task-suggestion';
import { buildTaskAgentArgs } from '../lib/agent-args';

const input = {
  title: 'Fix stale README badge',
  tldr: 'The badge points at a removed workflow.',
  prompt: 'Update README.md to use the ci.yml badge.',
};

function suggest(extra: Partial<typeof input> = {}): string {
  const result = changeTaskSuggestions('t1', { action: 'suggest', ...input, ...extra });
  if (result.action !== 'suggest') throw new Error('expected a suggest result');
  return result.suggestionId;
}

function task(): Task {
  return store.tasks.t1;
}

beforeEach(() => {
  vi.clearAllMocks();
  // As the real one: it says when the task is added, before it is saved.
  mockCreateTask.mockImplementation(async ({ onAdded }) => {
    onAdded?.('t2');
    return 't2';
  });
  setStore('showNewTaskPanel', false);
  setStore('defaultSkipPermissions', false);
  setStore('newTaskPrefillPrompt', null);
  setStore('projects', [{ id: 'p1', path: '/repo' } as Project]);
  setStore('agents', {
    'agent-1': {
      def: { id: 'claude', name: 'Claude Code', command: 'claude', args: [], resume_args: [] },
    } as unknown as Agent,
  });
  setStore('tasks', {
    t1: {
      id: 't1',
      projectId: 'p1',
      agentIds: ['agent-1'],
      propagateSkipPermissions: true,
      dockerMode: false,
    } as unknown as Task,
  });
});

describe('changeTaskSuggestions', () => {
  it('queues a pending card and returns its id', () => {
    const id = suggest();
    expect(id).toMatch(/^suggestion_[a-z0-9]{8}$/);
    expect(pendingTaskSuggestions(task())).toMatchObject([{ id, ...input, status: 'pending' }]);
  });

  it('returns the card already shown for a repeated suggestion', () => {
    expect(suggest()).toBe(suggest());
    expect(pendingTaskSuggestions(task())).toHaveLength(1);
  });

  it('caps unanswered suggestions per task, but still answers a repeat', () => {
    for (let i = 0; i < TASK_SUGGESTION_LIMITS.pending; i++) suggest({ title: `Task ${i}` });
    expect(() => suggest({ title: 'One more' })).toThrow('has not answered');
    expect(suggest({ title: 'Task 0' })).toBe(pendingTaskSuggestions(task())[0].id);
  });

  it('refuses to suggest again what the user dismissed', () => {
    dismissTaskSuggestion('t1', suggest());
    expect(() => suggest({ prompt: 'Reworded.' })).toThrow('already dismissed');
    // Answered entries keep only what a late withdraw or repeat check needs.
    expect(task().taskSuggestions?.[0]).toMatchObject({
      status: 'dismissed',
      prompt: '',
      tldr: '',
    });
  });

  it('rejects hidden agents that have no task panel', () => {
    setStore('tasks', 'doc-agent-p1', { id: 'doc-agent-p1' } as unknown as Task);
    expect(() => changeTaskSuggestions('doc-agent-p1', { action: 'suggest', ...input })).toThrow(
      'Task not available',
    );
  });

  it('rejects unknown and closing tasks', () => {
    expect(() => changeTaskSuggestions('toString', { action: 'suggest', ...input })).toThrow(
      'Task not available',
    );
    setStore('tasks', 't1', 'closingStatus', 'closing');
    expect(() => suggest()).toThrow('Task not available');
  });

  it('withdraws a pending card, but never overrides the user’s answer', () => {
    const id = suggest();
    expect(changeTaskSuggestions('t1', { action: 'withdraw', suggestionId: id })).toMatchObject({
      withdrawn: true,
      status: 'withdrawn',
    });
    expect(pendingTaskSuggestions(task())).toEqual([]);

    const dismissed = suggest({ title: 'Other' });
    dismissTaskSuggestion('t1', dismissed);
    expect(
      changeTaskSuggestions('t1', { action: 'withdraw', suggestionId: dismissed }),
    ).toMatchObject({
      withdrawn: false,
      status: 'dismissed',
      message: expect.stringContaining('final'),
    });

    const started = suggest({ title: 'Third' });
    markTaskSuggestionStarted('t1', started, 't9');
    expect(
      changeTaskSuggestions('t1', { action: 'withdraw', suggestionId: started }),
    ).toMatchObject({ withdrawn: false, status: 'started' });
    expect(() =>
      changeTaskSuggestions('t1', { action: 'withdraw', suggestionId: 'suggestion_00000000' }),
    ).toThrow('No suggestion');
  });
});

describe('setStartWhenDone', () => {
  it('sets and clears the choice, which the agent cannot take back', () => {
    const id = suggest();
    setStartWhenDone('t1', id, true);
    expect(suggestionsStartingWhenDone(task()).map((s) => s.id)).toEqual([id]);
    expect(changeTaskSuggestions('t1', { action: 'withdraw', suggestionId: id })).toMatchObject({
      withdrawn: false,
      status: 'pending',
      message: expect.stringContaining('once this task is done'),
    });
    setStartWhenDone('t1', id, false);
    expect(suggestionsStartingWhenDone(task())).toEqual([]);
    expect(changeTaskSuggestions('t1', { action: 'withdraw', suggestionId: id })).toMatchObject({
      withdrawn: true,
    });
  });
});

describe('startTaskSuggestion', () => {
  it('creates a background task with the suggesting task’s agent and marks it started', async () => {
    const id = suggest();
    await expect(startTaskSuggestion('t1', id)).resolves.toBe('t2');
    expect(mockCreateTask).toHaveBeenCalledWith(
      expect.objectContaining({
        name: input.title,
        initialPrompt: input.prompt,
        projectId: 'p1',
        agentDef: {
          id: 'claude',
          name: 'Claude Code',
          command: 'claude',
          args: [],
          resume_args: [],
        },
        gitIsolation: 'worktree',
        // The suggesting task propagates bypass, but a user's Start follows their own default.
        skipPermissions: false,
        activate: false,
      }),
    );
    expect(task().taskSuggestions?.[0]).toMatchObject({ status: 'started', startedTaskId: 't2' });
    await expect(startTaskSuggestion('t1', id)).rejects.toThrow('no longer available');
  });

  it('starts with the model and reasoning level picked on the card', async () => {
    setStore('agents', 'agent-1', 'def', {
      command: 'claude',
      args: ['--model', 'sonnet'],
      resume_args: [],
    });
    const id = suggest();
    pickSuggestionModel('t1', id, { model: 'opus', effort: 'high' });
    await startTaskSuggestion('t1', id);
    expect(mockCreateTask.mock.calls[0][0].agentDef.args).toEqual([
      '--model',
      'opus',
      '--effort',
      'high',
    ]);
  });

  it('starts without a pick made for the CLI the task ran before', async () => {
    const id = suggest();
    pickSuggestionModel('t1', id, { model: 'opus', effort: 'high' });
    setStore('agents', 'agent-1', 'def', { name: 'Codex CLI', command: 'codex' });
    await startTaskSuggestion('t1', id);
    expect(mockCreateTask.mock.calls[0][0].agentDef.args).toEqual([]);
  });

  /** The full command line the started task would launch with. */
  function launchArgs(): string[] {
    const { agentDef, skipPermissions } = mockCreateTask.mock.calls[0][0];
    return buildTaskAgentArgs(agentDef, { skipPermissions }, false);
  }

  // Typed into "Resume with flags…" for the suggesting pane alone.
  it.each([
    ['claude', '--dangerously-skip-permissions'],
    ['codex', '--dangerously-bypass-approvals-and-sandbox'],
  ])('starts %s without a bypass flag typed for the pane', async (command, bypass) => {
    setStore('agents', 'agent-1', 'def', {
      command,
      extra_args: ['--chrome', bypass, '--debug'],
    });
    await startTaskSuggestion('t1', suggest());
    expect(launchArgs()).toEqual(['--chrome', '--debug']);
    // The pane itself keeps what the user typed.
    expect(store.agents['agent-1'].def.extra_args).toEqual(['--chrome', bypass, '--debug']);
  });

  it('drops a short bypass flag typed for a pane whose command wraps the agent', async () => {
    setStore('agents', 'agent-1', 'def', {
      command: 'npx',
      args: ['-y', '@google/gemini-cli'],
      extra_args: ['-y', '--debug'],
    });
    await startTaskSuggestion('t1', suggest());
    expect(launchArgs()).toEqual(['-y', '@google/gemini-cli', '--debug']);
  });

  // A custom agent names its own flag; no built-in list knows it.
  it.each([
    { own: ['--yes-always'], typed: ['--yes-always', '--chrome'], left: ['--chrome'] },
    { own: ['--mode', 'auto'], typed: ['--mode', 'auto', '--chrome'], left: ['--chrome'] },
    { own: ['--mode', 'auto'], typed: ['--mode', 'plan'], left: ['--mode', 'plan'] },
  ])(
    'starts a custom agent that skips with $own and has $typed typed for the pane with $left',
    async ({ own, typed, left }) => {
      setStore('agents', 'agent-1', 'def', {
        command: 'aider',
        args: [...own, '--dark-mode'],
        resume_args: ['--restore', ...own],
        skip_permissions_args: own,
        extra_args: typed,
      });
      await startTaskSuggestion('t1', suggest());
      // Only the pane's flags go: the agent's own args apply to every task started with it.
      expect(mockCreateTask.mock.calls[0][0].agentDef).toMatchObject({
        args: [...own, '--dark-mode'],
        resume_args: ['--restore', ...own],
        extra_args: left,
      });
    },
  );

  it('keeps bypass flags the user configured on the agent itself', async () => {
    setStore('agents', 'agent-1', 'def', {
      args: ['--dangerously-skip-permissions'],
      resume_args: ['--continue', '--dangerously-skip-permissions'],
    });
    await startTaskSuggestion('t1', suggest());
    expect(mockCreateTask.mock.calls[0][0].agentDef).toMatchObject({
      args: ['--dangerously-skip-permissions'],
      resume_args: ['--continue', '--dangerously-skip-permissions'],
    });
  });

  it.each([
    ['claude', '--dangerously-skip-permissions'],
    ['codex', '--dangerously-bypass-approvals-and-sandbox'],
  ])('still skips %s’s prompts when the New task default does', async (command, bypass) => {
    setStore('defaultSkipPermissions', true);
    setStore('agents', 'agent-1', 'def', { command, extra_args: [bypass, '--debug'] });
    await startTaskSuggestion('t1', suggest());
    expect(launchArgs()).toEqual(['--debug', bypass]);
  });

  // Those flags come last on the command line: Claude lets the last model win, Codex
  // refuses to start with two.
  describe('from a pane with a model typed into "Resume with flags…"', () => {
    it('starts Claude with only the model and level picked on the card', async () => {
      setStore('agents', 'agent-1', 'def', {
        extra_args: ['--model', 'sonnet', '--effort=max', '--chrome'],
      });
      const id = suggest();
      pickSuggestionModel('t1', id, { model: 'haiku', effort: 'low' });
      await startTaskSuggestion('t1', id);
      expect(launchArgs()).toEqual(['--model', 'haiku', '--effort', 'low', '--chrome']);
    });

    it('starts Codex with only the model picked on the card', async () => {
      setStore('agents', 'agent-1', 'def', { command: 'codex', extra_args: ['-m', 'old'] });
      const id = suggest();
      pickSuggestionModel('t1', id, { model: 'gpt-x', effort: '' });
      await startTaskSuggestion('t1', id);
      expect(launchArgs()).toEqual(['--model', 'gpt-x']);
    });

    it('starts with the agent’s own model when the card is left on "Default model"', async () => {
      setStore('agents', 'agent-1', 'def', {
        args: ['--model', 'opus'],
        extra_args: ['--model', 'sonnet', '--chrome'],
      });
      await startTaskSuggestion('t1', suggest());
      expect(launchArgs()).toEqual(['--model', 'opus', '--chrome']);
    });
  });

  it('keeps the card when creation fails', async () => {
    mockCreateTask.mockRejectedValue(new Error('worktree failed'));
    const id = suggest();
    setStartWhenDone('t1', id, true);
    await expect(startTaskSuggestion('t1', id)).rejects.toThrow('worktree failed');
    expect(pendingTaskSuggestions(task())).toHaveLength(1);
    // The task is not done yet, so what the user set for then still holds.
    expect(suggestionsStartingWhenDone(task())).toHaveLength(1);
  });
});

describe('a suggestion in the user’s hands', () => {
  function deferredCreate() {
    let resolve: (id: string) => void = () => {};
    mockCreateTask.mockImplementation(async ({ onAdded }) => {
      const id = await new Promise<string>((r) => (resolve = r));
      onAdded?.(id);
      return id;
    });
    return (id: string) => resolve(id);
  }

  it('cannot be withdrawn, dismissed or started again while its task is built', async () => {
    const finish = deferredCreate();
    const id = suggest();
    const started = startTaskSuggestion('t1', id);
    expect(changeTaskSuggestions('t1', { action: 'withdraw', suggestionId: id })).toMatchObject({
      withdrawn: false,
      message: expect.stringContaining('starting or editing'),
    });
    dismissTaskSuggestion('t1', id);
    await expect(startTaskSuggestion('t1', id)).rejects.toThrow('already being started');
    finish('t2');
    await started;
    expect(mockCreateTask).toHaveBeenCalledTimes(1);
    expect(task().taskSuggestions?.[0]).toMatchObject({ status: 'started', startedTaskId: 't2' });
  });

  it('is held by an Edit-first form, then by the creation it submits', async () => {
    const id = suggest();
    editTaskSuggestion('t1', id);
    setStore('showNewTaskPanel', true);
    expect(changeTaskSuggestions('t1', { action: 'withdraw', suggestionId: id })).toMatchObject({
      withdrawn: false,
    });
    await expect(startTaskSuggestion('t1', id)).rejects.toThrow('already being started or edited');
    // The form closes on submit; the hold keeps the agent out until the task exists.
    setStore('showNewTaskPanel', false);
    const release = holdTaskSuggestion(id);
    expect(changeTaskSuggestions('t1', { action: 'withdraw', suggestionId: id })).toMatchObject({
      withdrawn: false,
    });
    markTaskSuggestionStarted('t1', id, 't3');
    release();
    expect(task().taskSuggestions?.[0]).toMatchObject({ status: 'started', startedTaskId: 't3' });
  });

  it('refuses to start from a closing task or one without an agent', async () => {
    const id = suggest();
    setStore('tasks', 't1', 'agentIds', []);
    await expect(startTaskSuggestion('t1', id)).rejects.toThrow('no agent');
    setStore('tasks', 't1', 'closingStatus', 'closing');
    await expect(startTaskSuggestion('t1', id)).rejects.toThrow('no longer available');
    expect(mockCreateTask).not.toHaveBeenCalled();
  });
});

describe('editTaskSuggestion', () => {
  it('prefills the New task form, but never over an open one', () => {
    const id = suggest();
    expect(editTaskSuggestion('t1', id)).toBe(true);
    expect(store.newTaskPrefillPrompt).toMatchObject({
      prompt: input.prompt,
      name: input.title,
      projectId: 'p1',
      taskSuggestion: { taskId: 't1', suggestionId: id },
    });
    expect(mockToggleNewTaskPanel).toHaveBeenCalledWith(true);
    // Still pending until the task exists.
    expect(pendingTaskSuggestions(task())).toHaveLength(1);
    setStore('showNewTaskPanel', true);
    expect(editTaskSuggestion('t1', id)).toBe(false);
  });

  it('hands the form the model on the card, for the agent it was picked for', () => {
    const id = suggest();
    editTaskSuggestion('t1', id);
    // Nothing picked: the form decides on its own, as it did before cards had models.
    expect(store.newTaskPrefillPrompt?.taskModel).toBeUndefined();
    pickSuggestionModel('t1', id, { model: 'haiku', effort: 'low' });
    setStore('newTaskPrefillPrompt', null);
    editTaskSuggestion('t1', id);
    expect(store.newTaskPrefillPrompt?.taskModel).toEqual({
      agentId: 'claude',
      model: 'haiku',
      effort: 'low',
    });
  });
});
