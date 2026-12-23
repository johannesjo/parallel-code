import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { setStore, store } from '../store/core';
import type { Project } from '../store/types';
import { boardChatShows, resetBoardChatState } from '../store/board-chat';
import { libraryView } from '../store/library-page';
import { projectMenuItems } from './project-menu';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(), fireAndForget: vi.fn() }));

const code: Project = { id: 'code', name: 'Code', path: '/repo', color: '#888' };
const docs: Project = { ...code, id: 'docs', kind: 'document', documentPath: 'notes.md' };
const dialogs = { editSettings: vi.fn(), remove: vi.fn() };
/** The menu from top to bottom, a divider as "—". */
const labels = (project: Project, missing = false) =>
  projectMenuItems(project, missing, dialogs).flatMap((item) =>
    item.separator ? ['—', item.label] : [item.label],
  );

beforeEach(() => {
  setStore('editorCommand', '');
  setStore('kanbanProjectId', null);
  setStore('githubIssuesProjectId', null);
  setStore('libraryProjectId', null);
  setStore('showNewTaskPanel', false);
  setStore('newTaskPrefillPrompt', null);
});

it('offers the project page, a new task, the project views, its folder, settings and removal for a code project', () => {
  expect(labels(code)).toEqual([
    'Project page',
    'New task',
    'Show only Code',
    '—',
    'Plan',
    'Project chat',
    'GitHub issues',
    'History',
    'Memory',
    'Schedules',
    '—',
    'Show in file manager',
    'Add to favorites',
    'Settings…',
    '—',
    'Remove project…',
  ]);
});

it('opens the folder in the configured editor when there is one', () => {
  setStore('editorCommand', 'code');
  expect(labels(code)).toContain('Open in editor');
});

it('offers a document workspace instead of the code views', () => {
  expect(labels(docs)).toEqual(['Open workspace', 'Settings…', '—', 'Remove project…']);
});

it('keeps only settings and removal when the folder is missing', () => {
  expect(labels(code, true)).toEqual(['Settings…', '—', 'Remove project…']);
});

it('still takes a favorite out when its folder is missing', () => {
  expect(labels({ ...code, favorite: true }, true)).toContain('Remove from favorites');
});

it('opens the chosen view and dialogs', () => {
  const items = projectMenuItems(code, false, dialogs);
  const run = (label: string) => items.find((item) => item.label === label)?.run?.();
  run('GitHub issues');
  expect(store.githubIssuesProjectId).toBe('code');
  run('Plan');
  expect(store.kanbanProjectId).toBe('code');
  run('Project page');
  expect(store.libraryProjectId).toBe('code');
  expect(libraryView()).toBe('threads');
  run('Settings…');
  expect(dialogs.editSettings).toHaveBeenCalledWith(code);
  run('Remove project…');
  expect(dialogs.remove).toHaveBeenCalledWith('code');
});

it('opens Plan with Project chat, even after the user closed it there', () => {
  setStore('projects', [{ ...code, projectChat: { closed: true } }]);
  // Off the running-tasks Board, which opens the chat in its own panel instead.
  setStore('boardView', false);
  projectMenuItems(code, false, dialogs)
    .find((item) => item.label === 'Project chat')
    ?.run?.();
  expect(store.kanbanProjectId).toBe('code');
  expect(store.boardView).toBe(true);
  expect(store.projects[0].projectChat).toBeUndefined();
});

it("opens Project chat in the running-tasks Board's panel, staying on the Board", () => {
  setStore('projects', [code]);
  setStore('boardView', true);
  projectMenuItems(code, false, dialogs)
    .find((item) => item.label === 'Project chat')
    ?.run?.();
  expect(store.kanbanProjectId).toBeNull();
  expect(boardChatShows('code')).toBe(true);
  resetBoardChatState();
});

it('opens a blank new-task form for the project', () => {
  setStore('projects', [code]);
  projectMenuItems(code, false, dialogs)
    .find((item) => item.label === 'New task')
    ?.run?.();
  expect(store.showNewTaskPanel).toBe(true);
  expect(store.newTaskPrefillPrompt).toMatchObject({ projectId: 'code', prompt: '', name: '' });
});

it('keeps an open draft when starting a new task', () => {
  setStore('projects', [code]);
  setStore('showNewTaskPanel', true);
  setStore('newTaskPrefillPrompt', { prompt: 'draft', projectId: 'other' });
  projectMenuItems(code, false, dialogs)
    .find((item) => item.label === 'New task')
    ?.run?.();
  expect(store.newTaskPrefillPrompt?.prompt).toBe('draft');
});

it('opens Plan and Project chat at once, without waiting on a view transition', () => {
  setStore('boardView', false);
  // A transition that never runs its update: a menu item that waits on one leaves the board shut.
  const startViewTransition = vi.fn();
  Object.assign(document, { startViewTransition });
  onTestFinished(() => {
    Reflect.deleteProperty(document, 'startViewTransition');
  });
  const items = projectMenuItems(code, false, dialogs);
  const run = (label: string) => items.find((item) => item.label === label)?.run?.();

  run('Plan');
  expect(store.boardView).toBe(true);
  expect(store.kanbanProjectId).toBe('code');

  setStore('boardView', false);
  setStore('kanbanProjectId', null);
  run('Project chat');
  expect(store.boardView).toBe(true);
  expect(store.kanbanProjectId).toBe('code');
  expect(startViewTransition).not.toHaveBeenCalled();
});

it('adds the project to the favorites and takes it out again', () => {
  setStore('projects', [code]);
  const toggle = (label: string) =>
    projectMenuItems(store.projects[0], false, dialogs)
      .find((item) => item.label === label)
      ?.run?.();
  toggle('Add to favorites');
  expect(store.projects[0].favorite).toBe(true);
  toggle('Remove from favorites');
  expect(store.projects[0].favorite).toBeUndefined();
});
