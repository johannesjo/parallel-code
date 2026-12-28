import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  borrowTaskTerminal,
  registerTaskTerminal,
  releaseTaskTerminal,
} from '../lib/task-terminal-host';
import { bringTaskToFront, sendTaskToBack } from '../store/background-tasks';
import { setStore } from '../store/core';
import type { Task } from '../store/types';
import { isTaskChatOnScreen } from './task-chat-on-screen';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock('../store/persistence', () => ({ saveState: vi.fn() }));

const PROJECT_CHAT = 'kanban-agent-p1';

beforeEach(() => {
  releaseTaskTerminal();
  setStore({
    projects: [{ id: 'p1', name: 'p1', path: '/repo', color: 'red' }],
    tasks: Object.fromEntries(
      ['a', 'b', PROJECT_CHAT].map((id) => [
        id,
        { id, name: id, projectId: 'p1', agentIds: [], shellAgentIds: [] } as unknown as Task,
      ]),
    ),
    taskOrder: ['a', 'b'],
    activeTaskId: 'a',
    boardView: false,
    boardPeek: false,
    focusMode: false,
    showNewTaskPanel: false,
    showVisualizations: false,
    vizSidePanel: false,
    kanbanProjectId: null,
    libraryProjectId: null,
    githubIssuesProjectId: null,
    taskProjectFilter: null,
    taskViewportVisibility: {},
  });
});

describe('isTaskChatOnScreen', () => {
  it('counts every tile that is not scrolled out of view', () => {
    setStore('taskViewportVisibility', { a: 'visible', b: 'offscreen-right' });
    expect(isTaskChatOnScreen('a', true)).toBe(true);
    expect(isTaskChatOnScreen('b', true)).toBe(false);
  });

  it('counts a tile that has yet to be measured', () => {
    expect(isTaskChatOnScreen('b', true)).toBe(true);
  });

  it('leaves out a chat behind another agent’s tab', () => {
    expect(isTaskChatOnScreen('a', false)).toBe(false);
    expect(isTaskChatOnScreen(PROJECT_CHAT, false)).toBe(false);
  });

  it('leaves out a task the project filter hides', () => {
    setStore('projects', 1, { id: 'p2', name: 'p2', path: '/other', color: 'blue' });
    setStore('taskProjectFilter', 'p2');
    expect(isTaskChatOnScreen('a', true)).toBe(false);
    setStore('taskProjectFilter', 'p1');
    expect(isTaskChatOnScreen('a', true)).toBe(true);
  });

  it('leaves out a snoozed task until it wakes', () => {
    sendTaskToBack('b');
    onTestFinished(() => bringTaskToFront('b'));
    expect(isTaskChatOnScreen('b', true)).toBe(false);
    bringTaskToFront('b');
    expect(isTaskChatOnScreen('b', true)).toBe(true);
  });

  it('counts only the active task in focus mode', () => {
    setStore('focusMode', true);
    expect(isTaskChatOnScreen('a', true)).toBe(true);
    expect(isTaskChatOnScreen('b', true)).toBe(false);
  });

  it('counts no task under the board, and only the active one beside it', () => {
    setStore('boardView', true);
    expect(isTaskChatOnScreen('a', true)).toBe(false);
    setStore('boardPeek', true);
    expect(isTaskChatOnScreen('a', true)).toBe(true);
    expect(isTaskChatOnScreen('b', true)).toBe(false);
  });

  it('counts no task under Visualizations, and only the active one beside it', () => {
    setStore('showVisualizations', true);
    expect(isTaskChatOnScreen('a', true)).toBe(false);
    setStore('vizSidePanel', true);
    expect(isTaskChatOnScreen('a', true)).toBe(true);
    expect(isTaskChatOnScreen('b', true)).toBe(false);
  });

  it('counts Project chat, but no task, on the project page', () => {
    setStore('libraryProjectId', 'p1');
    expect(isTaskChatOnScreen('a', true)).toBe(false);
    expect(isTaskChatOnScreen(PROJECT_CHAT, true)).toBe(true);
  });

  it('counts a chat lent to the document workspace, whatever the tiles do', () => {
    setStore('taskViewportVisibility', { b: 'offscreen-left' });
    const element = () => document.createElement('div');
    onTestFinished(registerTaskTerminal('b', element(), element()));
    borrowTaskTerminal('b', element(), 'notes.md');
    expect(isTaskChatOnScreen('b', true)).toBe(true);
  });
});
