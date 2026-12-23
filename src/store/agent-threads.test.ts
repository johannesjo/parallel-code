import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isThreadOf, openThread } from './agent-threads';
import { boardChatShows, closeBoardChat, openBoardChat } from './board-chat';
import { setStore, store } from './core';
import type { Task } from './types';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock('./persistence', () => ({ saveState: vi.fn() }));

const CHAT = 'kanban-agent-p1';

it('counts a subtask as its coordinator’s thread', () => {
  expect(isThreadOf('task-a', { coordinatedBy: 'task-a' })).toBe(true);
});

it('counts tasks Project chat created or was handed as its threads', () => {
  expect(isThreadOf(CHAT, { createdByTaskId: CHAT })).toBe(true);
  expect(isThreadOf(CHAT, { handedToTaskId: CHAT })).toBe(true);
});

it('leaves an ordinary task’s independent tasks out, as its Subtasks list always has', () => {
  expect(isThreadOf('task-a', { createdByTaskId: 'task-a' })).toBe(false);
});

describe('a thread link on the all-tasks Board', () => {
  beforeEach(() => {
    setStore({
      projects: [{ id: 'p1', name: 'p1', path: '/repo/p1', color: 'red' }],
      tasks: {
        a: { id: 'a', projectId: 'p1', agentIds: [], shellAgentIds: [] } as unknown as Task,
      },
      taskOrder: ['a'],
      activeTaskId: null,
      boardView: true,
      boardPeek: false,
      kanbanProjectId: null,
      libraryProjectId: null,
      showNewTaskPanel: false,
      taskProjectFilter: null,
    });
  });

  it('opens the task in the Board’s side panel', () => {
    openThread('a');
    expect(store.boardView).toBe(true);
    expect(store.boardPeek).toBe(true);
    expect(store.activeTaskId).toBe('a');
  });

  it('widens a filtered Board to show a task of another project', () => {
    setStore({
      projects: ['p1', 'p2'].map((id) => ({ id, name: id, path: `/repo/${id}`, color: 'red' })),
      taskProjectFilter: 'p2',
    });
    openThread('a');
    expect(store.boardView).toBe(true);
    expect(store.boardPeek).toBe(true);
    expect(store.activeTaskId).toBe('a');
    expect(store.taskProjectFilter).toBeNull();
  });

  it('keeps showing the same chat when the link widens the Board', () => {
    setStore({
      projects: ['p1', 'p2'].map((id) => ({ id, name: id, path: `/repo/${id}`, color: 'red' })),
    });
    openBoardChat('p1');
    setStore('taskProjectFilter', 'p2');
    expect(boardChatShows('p2')).toBe(true);
    openThread('a');
    expect(boardChatShows('p2')).toBe(true);
    closeBoardChat();
  });

  it('opens a subtask in the side panel, and the parent back', () => {
    setStore('tasks', 'sub', { ...store.tasks.a, id: 'sub', coordinatedBy: 'a' });
    setStore('taskOrder', ['a', 'sub']);
    for (const id of ['a', 'sub', 'a']) {
      openThread(id);
      expect(store.boardView).toBe(true);
      expect(store.boardPeek).toBe(true);
      expect(store.activeTaskId).toBe(id);
    }
  });

  it('takes the side panel from an open draft, as a card does', () => {
    setStore({ showNewTaskPanel: true });
    openThread('a');
    expect(store.showNewTaskPanel).toBe(false);
    expect(store.boardPeek).toBe(true);
  });

  it('opens it in the tiled view when no page or Board shows', () => {
    setStore({ boardView: false });
    openThread('a');
    expect(store.boardPeek).toBe(false);
    expect(store.activeTaskId).toBe('a');
  });
});
