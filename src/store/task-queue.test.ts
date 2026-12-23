import { beforeEach, describe, expect, it } from 'vitest';
import type { TaskSuggestion } from '../../electron/shared/task-suggestion';
import { setStore, store } from './core';
import {
  clearQueueFailures,
  holdPlace,
  holdQueue,
  nextQueuedTask,
  openTaskCount,
  queuedTasks,
  queueMoves,
  setQueueFailure,
  takePlace,
  takeTurn,
  waitingTasks,
} from './task-queue';
import { holdTaskSuggestion } from './task-suggestions';
import type { Project, Task } from './types';

const CHAT = 'kanban-agent-p1';

const suggestion = (title: string, fields: Partial<TaskSuggestion> = {}): TaskSuggestion => ({
  id: `suggestion_${title}`,
  title,
  tldr: title,
  prompt: title,
  createdAt: 1,
  status: 'pending',
  requestId: `r-${title}`,
  ...fields,
});

const titles = (tasks: TaskSuggestion[]) => tasks.map((task) => task.title);

function add(id: string, fields: Partial<Task> = {}): void {
  setStore('tasks', id, { id, projectId: 'p1', agentIds: [], ...fields } as unknown as Task);
}

beforeEach(() => {
  for (const id of Object.keys(store.tasks)) setStore('tasks', id, undefined as unknown as Task);
  setStore('mcpOrchestrationEnabled', true);
  setStore('maxIndependentTasksPerCreator', 2);
  setStore('projects', [{ id: 'p1', path: '/repo' } as Project]);
  add(CHAT);
});

describe('the line', () => {
  it('holds what joined it, in that order, apart from what waits for the user', () => {
    setStore('tasks', CHAT, 'taskSuggestions', [
      suggestion('late', { queuedAt: 30 }),
      suggestion('card'),
      suggestion('early', { queuedAt: 10 }),
      suggestion('gone', { queuedAt: 5, status: 'started' }),
      // An agent's own suggest_task, which no create_task asked for.
      suggestion('own', { requestId: undefined }),
    ]);
    expect(titles(queuedTasks(CHAT))).toEqual(['early', 'late']);
    expect(titles(waitingTasks(CHAT))).toEqual(['late', 'card', 'early']);
    expect(waitingTasks('kanban-agent-gone')).toEqual([]);
    expect(waitingTasks('constructor')).toEqual([]);
  });

  it('ends after its last task, also where that one is from the future', () => {
    const before = Date.now();
    expect(takeTurn(CHAT)).toBeGreaterThanOrEqual(before);
    const ahead = Date.now() + 60_000;
    setStore('tasks', CHAT, 'taskSuggestions', [suggestion('a', { queuedAt: ahead })]);
    expect(takeTurn(CHAT)).toBe(ahead + 1);
  });

  it('gives each task a turn of its own, also while the one before has not joined yet', () => {
    const turns = [takeTurn(CHAT), takeTurn(CHAT), takeTurn(CHAT)];
    expect(new Set(turns).size).toBe(3);
    expect(turns).toEqual([...turns].sort((a, b) => a - b));
  });
});

describe('places', () => {
  it('counts every open task the creator started, until its worktree is gone', () => {
    add('open', { createdByTaskId: CHAT });
    add('collapsed', { createdByTaskId: CHAT, collapsed: true });
    add('closing', { createdByTaskId: CHAT, closingStatus: 'closing' });
    add('failed', { createdByTaskId: CHAT, closingStatus: 'error' });
    add('removing', { createdByTaskId: CHAT, closingStatus: 'removing' });
    // A task's own sub-tasks, someone else's, and what the user handed over.
    add('sub', { createdByTaskId: CHAT, coordinatedBy: 'open' });
    add('other', { createdByTaskId: 'open' });
    add('handed', { handedToTaskId: CHAT });
    expect(openTaskCount(CHAT)).toBe(4);
  });

  it('gives a free one only while nobody able to start is in line', () => {
    const first = takePlace(CHAT);
    const second = takePlace(CHAT);
    expect(first && second).toBeTruthy();
    expect(takePlace(CHAT)).toBeUndefined();
    first?.();
    setStore('tasks', CHAT, 'taskSuggestions', [suggestion('a', { queuedAt: 1 })]);
    expect(takePlace(CHAT)).toBeUndefined();
    setQueueFailure('suggestion_a', 'No space left');
    const third = takePlace(CHAT);
    expect(third).toBeDefined();
    third?.();
    clearQueueFailures(['suggestion_a']);
    second?.();
  });
});

describe('whose turn it is', () => {
  beforeEach(() => {
    setStore('tasks', CHAT, 'taskSuggestions', [
      suggestion('b', { queuedAt: 2 }),
      suggestion('a', { queuedAt: 1 }),
    ]);
  });

  it('is the first in line that is free to start, once a place is', () => {
    const places = [holdPlace(CHAT), holdPlace(CHAT)];
    expect(nextQueuedTask(CHAT)).toBeUndefined();
    places.pop()?.();
    expect(nextQueuedTask(CHAT)?.title).toBe('a');
    const release = holdTaskSuggestion('suggestion_a');
    expect(nextQueuedTask(CHAT)?.title).toBe('b');
    release();
    setQueueFailure('suggestion_a', 'No space left');
    expect(nextQueuedTask(CHAT)?.title).toBe('b');
    clearQueueFailures(['suggestion_a']);
    expect(nextQueuedTask(CHAT)?.title).toBe('a');
    places.pop()?.();
  });

  it('is nobody’s while Project chat may not start tasks', () => {
    setStore('tasks', CHAT, 'delegationPaused', true);
    expect(nextQueuedTask(CHAT)).toBeUndefined();
    setStore('tasks', CHAT, { delegationPaused: undefined, closingStatus: 'closing' });
    expect(nextQueuedTask(CHAT)).toBeUndefined();
    setStore('tasks', CHAT, 'closingStatus', undefined);
    setStore('mcpOrchestrationEnabled', false);
    expect(nextQueuedTask(CHAT)).toBeUndefined();
    setStore('mcpOrchestrationEnabled', true);
    expect(queueMoves(CHAT)).toBe(true);
    expect(nextQueuedTask(CHAT)?.title).toBe('a');
    expect(queueMoves('kanban-agent-gone')).toBe(false);
  });

  it('is nobody’s while its project is being removed, nor once it is gone', () => {
    const release = holdQueue(CHAT);
    expect(nextQueuedTask(CHAT)).toBeUndefined();
    release();
    expect(nextQueuedTask(CHAT)?.title).toBe('a');
    // Project chat goes a moment after its project.
    setStore('projects', []);
    expect(queueMoves(CHAT)).toBe(false);
    expect(nextQueuedTask(CHAT)).toBeUndefined();
  });
});
