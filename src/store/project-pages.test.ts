import { beforeEach, describe, expect, it } from 'vitest';
import { documentAgentTaskId } from '../documents/task-id';
import { setStore } from './core';
import { documentFocused, shownView, sidebarShown } from './project-pages';

describe('documentFocused', () => {
  const docTask = documentAgentTaskId('docs');

  beforeEach(() => {
    setStore({
      focusMode: true,
      activeDocumentProjectId: 'docs',
      activeTaskId: docTask,
      showNewTaskPanel: false,
      boardView: false,
      githubIssuesProjectId: null,
      libraryProjectId: null,
      showVisualizations: false,
    });
  });

  it('is on while focus mode shows the document', () => {
    expect(documentFocused()).toBe(true);
  });

  it('is off in tiles', () => {
    setStore('focusMode', false);
    expect(documentFocused()).toBe(false);
  });

  it('is off when focus mode shows a coding task', () => {
    setStore('activeTaskId', 'task-1');
    expect(documentFocused()).toBe(false);
  });

  it('is off while a new-task draft covers the document', () => {
    setStore('showNewTaskPanel', true);
    expect(documentFocused()).toBe(false);
  });

  it('is off beside the board', () => {
    setStore('boardView', true);
    expect(documentFocused()).toBe(false);
  });
});

describe('shownView', () => {
  beforeEach(() => {
    setStore({
      activeTaskId: 'task-1',
      focusMode: false,
      boardView: false,
      kanbanProjectId: null,
      showNewTaskPanel: false,
      githubIssuesProjectId: null,
      libraryProjectId: null,
      showVisualizations: false,
      sidebarVisible: true,
    });
  });

  it('changes with every move from the title bar', () => {
    const seen = [shownView()];
    const go = (move: () => void) => {
      move();
      seen.push(shownView());
    };
    go(() => setStore('activeTaskId', 'task-2'));
    go(() => setStore('focusMode', true));
    go(() => setStore('boardView', true));
    go(() => setStore('showNewTaskPanel', true));
    go(() => setStore('kanbanProjectId', 'project-1'));
    go(() => setStore('showVisualizations', true));
    go(() => setStore('githubIssuesProjectId', 'project-1'));
    go(() => setStore('libraryProjectId', 'project-1'));
    expect(new Set(seen).size).toBe(seen.length);
  });

  it('stays the same when only the sidebar comes or goes', () => {
    const before = shownView();
    setStore('sidebarVisible', false);
    expect(shownView()).toBe(before);
  });
});

describe('sidebarShown', () => {
  it('hides the sidebar while a document is focused, keeping the setting', () => {
    setStore({
      sidebarVisible: true,
      focusMode: true,
      activeDocumentProjectId: 'docs',
      activeTaskId: documentAgentTaskId('docs'),
      showNewTaskPanel: false,
      boardView: false,
      githubIssuesProjectId: null,
      libraryProjectId: null,
      showVisualizations: false,
    });
    expect(sidebarShown()).toBe(false);
    setStore('focusMode', false);
    expect(sidebarShown()).toBe(true);
  });
});
