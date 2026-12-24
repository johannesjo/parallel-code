import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reconcile } from 'solid-js/store';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { setStore, store } from './core';
import { triggerFocus } from './focused-panel';
import { showNotification } from './notification';
import { boardChatOpen, boardChatProjectId, resetBoardChatState } from './board-chat';
import {
  openProjectChat,
  openProjectChatAction,
  openWaitingProjectChat,
  projectChatOnScreen,
  projectChatOpenOnPlan,
  setProjectChatAutoReview,
  setProjectChatClosed,
  setProjectChatOpenOnPage,
  setProjectChatSetting,
  toggleProjectChat,
} from './project-chat';
import { hasProjectChat, projectChatOpenOnPage, resetProjectPageChat } from './project-page-chat';
import type { Task } from './types';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock('./core', async () => {
  const { createStore } = await import('solid-js/store');
  const [store, setStore] = createStore({
    tasks: {} as Record<string, Task>,
    projects: [] as unknown[],
    showNewTaskPanel: false,
    githubIssuesProjectId: null as string | null,
    libraryProjectId: null as string | null,
    kanbanProjectId: null as string | null,
    boardView: false,
    boardPeek: false,
    taskProjectFilter: null as string | null,
    activeTaskId: null as string | null,
    showVisualizations: false,
  });
  return { store, setStore };
});
vi.mock('./navigation', async () => {
  const { setStore } = await import('./core');
  return { setTaskProjectFilter: (id: string | null) => setStore('taskProjectFilter', id) };
});
vi.mock('./projects', async () => {
  const { store } = await import('./core');
  const codeProjects = () =>
    (store.projects as { id: string; documents?: boolean }[]).filter((p) => !p.documents);
  return {
    codeProjects,
    isPlannableProject: (id: string | null) => codeProjects().some((p) => p.id === id),
    onlyPlannableProjectId: () => (codeProjects().length === 1 ? codeProjects()[0].id : null),
  };
});
vi.mock('./notification', () => ({ showNotification: vi.fn() }));
vi.mock('./focused-panel', () => ({ triggerFocus: vi.fn() }));

const project = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: id,
  path: `/${id}`,
  color: '#888',
  ...extra,
});

const flush = () => Promise.resolve();

beforeEach(() => {
  setStore(
    reconcile({
      tasks: {},
      projects: [project('p1'), project('p2'), project('docs', { documents: true })],
      showNewTaskPanel: false,
      githubIssuesProjectId: null,
      libraryProjectId: null,
      kanbanProjectId: null,
      boardView: false,
      boardPeek: false,
      taskProjectFilter: null,
      activeTaskId: null,
    } as never),
  );
});

afterEach(() => {
  resetBoardChatState();
  resetProjectPageChat();
  vi.clearAllMocks();
});

describe('Project chat settings', () => {
  it('stores only the choices that differ from their default, and nothing at the defaults', () => {
    setProjectChatSetting('p1', 'keepRunning', false);
    setProjectChatClosed('p1', true);
    expect(store.projects[0]).toMatchObject({ projectChat: { keepRunning: false, closed: true } });
    setProjectChatSetting('p1', 'keepRunning', true);
    setProjectChatClosed('p1', false);
    expect((store.projects[0] as { projectChat?: unknown }).projectChat).toBeUndefined();
  });

  it('tells its own conversation whether Codex’s automatic review answers for the user', async () => {
    const id = 'kanban-agent-p1';
    setStore('tasks', id, { id, projectId: 'p1', agentIds: ['a1'] } as Task);
    await setProjectChatAutoReview('p1', true);
    expect(invoke).toHaveBeenLastCalledWith(IPC.AgentChat, {
      action: 'setAutoReview',
      agentId: 'a1',
      autoReview: true,
    });
    expect(store.projects[0]).toMatchObject({ projectChat: { codexAutoReview: true } });
    expect(store.tasks[id].codexAutoReview).toBe(true);
    await setProjectChatAutoReview('p1', false);
    expect((store.projects[0] as { projectChat?: unknown }).projectChat).toBeUndefined();
    // Not back to undefined: a resumed conversation keeps the review it had until told.
    expect(store.tasks[id].codexAutoReview).toBe(false);
    // As when the organization's policy forbids it: nothing is ticked.
    vi.mocked(invoke).mockRejectedValueOnce(new Error('Not allowed'));
    await expect(setProjectChatAutoReview('p1', true)).rejects.toThrow('Not allowed');
    expect(store.tasks[id].codexAutoReview).toBe(false);
    expect((store.projects[0] as { projectChat?: unknown }).projectChat).toBeUndefined();
  });

  it('yields Plan to a task or draft beside the board without recording a close', () => {
    expect(projectChatOpenOnPlan('p1')).toBe(true);
    setStore({ boardView: true, boardPeek: true } as never);
    expect(projectChatOpenOnPlan('p1')).toBe(false);
    setStore({ boardPeek: false } as never);
    expect(projectChatOpenOnPlan('p1')).toBe(true);
    setProjectChatClosed('p1', true);
    expect(projectChatOpenOnPlan('p1')).toBe(false);
    // Per project: closing one project's chat leaves the other's open.
    expect(projectChatOpenOnPlan('p2')).toBe(true);
  });
});

describe('openProjectChat', () => {
  it("opens the project's Plan with the chat, closing a task beside the board", async () => {
    setProjectChatClosed('p1', true);
    // Another project's Plan, not the running-tasks Board, which has its own panel.
    setStore({ kanbanProjectId: 'p2', boardView: true, boardPeek: true } as never);
    expect(openProjectChat('p1')).toBe(true);
    expect(store.kanbanProjectId).toBe('p1');
    expect(store.boardPeek).toBe(false);
    expect(projectChatOnScreen('p1')).toBe(true);
    await flush();
    expect(triggerFocus).toHaveBeenCalledWith('kanban-agent-p1:prompt');
  });

  it('opens the chat in the panel on the running-tasks Board, staying there', async () => {
    setStore({ boardView: true, boardPeek: true } as never);
    expect(projectChatOnScreen('p2')).toBe(false);
    expect(openProjectChat('p2')).toBe(true);
    expect(store.kanbanProjectId).toBeNull();
    expect(store.boardPeek).toBe(true);
    expect(boardChatProjectId()).toBe('p2');
    expect(projectChatOnScreen('p2')).toBe(true);
    expect(projectChatOnScreen('p1')).toBe(false);
    await flush();
    expect(triggerFocus).toHaveBeenCalledWith('kanban-agent-p2:prompt');
  });

  it('keeps an open new-task draft, which the chat waits behind', async () => {
    setStore({ showNewTaskPanel: true } as never);
    expect(openProjectChat('p1')).toBe(true);
    expect(store.showNewTaskPanel).toBe(true);
    expect(store.kanbanProjectId).toBe('p1');
    expect(projectChatOnScreen('p1')).toBe(false);
    expect(showNotification).toHaveBeenCalledWith(expect.stringContaining('new task'));
    await flush();
    expect(triggerFocus).not.toHaveBeenCalled();
  });

  it('opens the chat beside the project page, staying there', async () => {
    // The plan stays set under the project page.
    setStore({ libraryProjectId: 'p1', kanbanProjectId: 'p2', boardView: true } as never);
    // Opening the page alone starts no chat.
    expect(projectChatOnScreen('p1')).toBe(false);
    expect(openProjectChat('p1')).toBe(true);
    expect(projectChatOnScreen('p1')).toBe(true);
    expect(store.libraryProjectId).toBe('p1');
    expect(store.kanbanProjectId).toBe('p2');
    await flush();
    expect(triggerFocus).toHaveBeenCalledWith('kanban-agent-p1:prompt');
  });

  it('refuses a project without a plan', () => {
    expect(openProjectChat('docs')).toBe(false);
    expect(store.kanbanProjectId).toBeNull();
  });

  it('opens from a notice in place of the Visualizations view', () => {
    setStore({ showVisualizations: true });
    openProjectChatAction('p1').run();
    expect(projectChatOnScreen('p1')).toBe(true);
    expect(store.showVisualizations).toBe(false);
  });

  it('is offered by a notice for as long as the project has a chat', () => {
    const action = openProjectChatAction('p1');
    expect(action.available?.()).toBe(true);
    setStore({ projects: [] });
    expect(action.available?.()).toBe(false);
  });
});

describe('the chat on the project page', () => {
  it('is there for a project that already uses its chat, until the user closes it', () => {
    expect(projectChatOpenOnPage('p1')).toBe(false);
    setStore('tasks', 'kanban-agent-p1', { id: 'kanban-agent-p1', projectId: 'p1' } as Task);
    expect(projectChatOpenOnPage('p1')).toBe(true);
    setProjectChatOpenOnPage('p1', false);
    expect(projectChatOpenOnPage('p1')).toBe(false);
    expect(hasProjectChat('p1')).toBe(true);
  });

  it('opens from Needs you with the page, or where the Board already has it', () => {
    openWaitingProjectChat('p1');
    expect(store.libraryProjectId).toBe('p1');
    expect(projectChatOnScreen('p1')).toBe(true);

    setStore({ libraryProjectId: null, boardView: true, kanbanProjectId: null } as never);
    openWaitingProjectChat('p2');
    expect(store.libraryProjectId).toBeNull();
    expect(boardChatProjectId()).toBe('p2');
  });
});

describe('toggleProjectChat', () => {
  it('closes the chat while Plan shows it, and opens it again', () => {
    openProjectChat('p1');
    toggleProjectChat();
    expect(projectChatOnScreen('p1')).toBe(false);
    expect(store.projects[0]).toMatchObject({ projectChat: { closed: true } });
    toggleProjectChat();
    expect(projectChatOnScreen('p1')).toBe(true);
  });

  it("opens the active task's project when no project is selected", () => {
    setStore({ activeTaskId: 't1', tasks: { t1: { id: 't1', projectId: 'p2' } } } as never);
    toggleProjectChat();
    expect(store.kanbanProjectId).toBe('p2');
    expect(projectChatOnScreen('p2')).toBe(true);
  });

  it('prefers the selected project over the active task', () => {
    setStore({
      taskProjectFilter: 'p1',
      activeTaskId: 't1',
      tasks: { t1: { id: 't1', projectId: 'p2' } },
    } as never);
    toggleProjectChat();
    expect(store.kanbanProjectId).toBe('p1');
  });

  it("opens and closes the project page's chat, over the plan below", async () => {
    setStore({ libraryProjectId: 'p1', kanbanProjectId: 'p2', boardView: true } as never);
    toggleProjectChat();
    expect(projectChatOpenOnPage('p1')).toBe(true);
    await flush();
    expect(triggerFocus).toHaveBeenCalledWith('kanban-agent-p1:prompt');

    toggleProjectChat();
    expect(projectChatOpenOnPage('p1')).toBe(false);
    // On the page alone: Plan keeps its own choice.
    expect(store.projects[0]).toMatchObject({ projectChat: { closedOnPage: true } });
    expect(store.libraryProjectId).toBe('p1');
    expect(store.kanbanProjectId).toBe('p2');
  });

  it('opens the project whose GitHub issues are on screen, over the plan below', () => {
    setStore({ githubIssuesProjectId: 'p1', kanbanProjectId: 'p2', boardView: true } as never);
    toggleProjectChat();
    expect(store.kanbanProjectId).toBe('p1');
    expect(projectChatOnScreen('p1')).toBe(true);
  });

  it("opens and closes the running-tasks Board's panel, for the filtered project", () => {
    setStore({ boardView: true, taskProjectFilter: 'p2' } as never);
    toggleProjectChat();
    expect(boardChatOpen()).toBe(true);
    expect(projectChatOnScreen('p2')).toBe(true);
    expect(store.kanbanProjectId).toBeNull();
    toggleProjectChat();
    expect(boardChatOpen()).toBe(false);
    expect(store.projects.some((p) => 'projectChat' in (p as object))).toBe(false);
  });

  it('says what to select when nothing gives a project', () => {
    toggleProjectChat();
    expect(store.kanbanProjectId).toBeNull();
    expect(showNotification).toHaveBeenCalledWith(expect.stringContaining('Select a project'));
  });

  it('opens the only project without asking for one', () => {
    setStore('projects', [project('docs', { documents: true }), project('p2')] as never);
    toggleProjectChat();
    expect(store.kanbanProjectId).toBe('p2');
    expect(showNotification).not.toHaveBeenCalled();
  });
});
