import { beforeEach, describe, expect, it } from 'vitest';
import { setStore, store } from './core';
import {
  addTaskIdea,
  boardIdeas,
  defaultIdeaProject,
  ideasLaneShown,
  removeTaskIdea,
  setIdeasLaneShown,
  startTaskIdea,
} from './ideas';

beforeEach(() => {
  setStore({
    taskIdeas: [],
    projects: [
      { id: 'p1', name: 'One', path: '/one', color: '#000' },
      { id: 'p2', name: 'Two', path: '/two', color: '#fff' },
    ],
    tasks: {},
    activeTaskId: null,
    boardView: false,
    githubIssuesProjectId: null,
    taskProjectFilter: null,
    showNewTaskPanel: false,
    newTaskPrefillPrompt: null,
  });
});

describe('task ideas', () => {
  it('adds trimmed ideas newest first and ignores blank ones', () => {
    addTaskIdea('  Dark mode  ', null);
    addTaskIdea('Offline sync', 'p1');
    addTaskIdea('   ', null);
    expect(store.taskIdeas.map((idea) => [idea.text, idea.projectId])).toEqual([
      ['Offline sync', 'p1'],
      ['Dark mode', null],
    ]);
  });

  it('shows the lane for the first idea in view only', () => {
    setIdeasLaneShown(false);
    addTaskIdea('Faster search', 'p2');
    expect(ideasLaneShown()).toBe(true);
    setIdeasLaneShown(false);
    addTaskIdea('Dark mode', null);
    expect(ideasLaneShown()).toBe(false);
    // Filtered to a project with nothing in view, the next idea is a first again.
    setStore('taskIdeas', (ideas) => ideas.filter((idea) => idea.projectId === 'p2'));
    setStore('taskProjectFilter', 'p1');
    addTaskIdea('Offline sync', 'p1');
    expect(ideasLaneShown()).toBe(true);
  });

  it('narrows by the board query and project filter, keeping ideas without a project', () => {
    addTaskIdea('Dark mode', null);
    addTaskIdea('Offline sync', 'p1');
    addTaskIdea('Faster search', 'p2');
    setStore('taskProjectFilter', 'p1');
    expect(boardIdeas('').map((idea) => idea.text)).toEqual(['Offline sync', 'Dark mode']);
    expect(boardIdeas(' SYNC ').map((idea) => idea.text)).toEqual(['Offline sync']);
  });

  it('goes to the project on screen, else to the one the last idea went to', () => {
    setStore({
      projects: ['p1', 'p2', 'p3', 'p4'].map((id) => ({ id, name: id, path: id, color: '#000' })),
      tasks: { t1: { id: 't1', projectId: 'p1' } } as never,
      activeTaskId: 't1',
      lastIdeaProjectId: 'p2',
    });
    expect(defaultIdeaProject()).toBe('p1');
    // The board covers the active task.
    setStore('boardView', true);
    expect(defaultIdeaProject()).toBe('p2');
    setStore('taskProjectFilter', 'p3');
    expect(defaultIdeaProject()).toBe('p3');
    setStore('githubIssuesProjectId', 'p4');
    expect(defaultIdeaProject()).toBe('p4');
    setStore({ githubIssuesProjectId: null, taskProjectFilter: null, lastIdeaProjectId: 'gone' });
    expect(defaultIdeaProject()).toBeNull();
    // With one project there is nothing to pick between.
    setStore('projects', (projects) => projects.slice(0, 1));
    expect(defaultIdeaProject()).toBe('p1');
  });

  it('starts a task from an idea without replacing an open draft', () => {
    addTaskIdea('Offline sync', 'p1');
    const id = store.taskIdeas[0].id;
    setStore('showNewTaskPanel', true);
    expect(startTaskIdea(id)).toBe(false);
    setStore('showNewTaskPanel', false);
    expect(startTaskIdea(id)).toBe(true);
    expect(store.newTaskPrefillPrompt).toMatchObject({
      prompt: 'Offline sync',
      projectId: 'p1',
      ideaId: id,
    });
    expect(store.showNewTaskPanel).toBe(true);
    // The idea stays until the task is actually created.
    expect(store.taskIdeas).toHaveLength(1);
    removeTaskIdea(id);
    expect(store.taskIdeas).toEqual([]);
  });
});
