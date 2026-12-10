import { beforeEach, describe, expect, it } from 'vitest';
import { documentAgentTaskId } from '../documents/task-id';
import { setStore } from './core';
import { documentFocused, sidebarShown } from './project-pages';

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
