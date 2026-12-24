import { render } from 'solid-js/web';
import { reconcile } from 'solid-js/store';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { invoke } from '../lib/ipc';
import { store, setStore } from '../store/core';
import { applyAgentHookEvent } from '../store/agentHookStatus';
import { clearAgentActivity } from '../store/taskStatus';
import { clearTaskLandingReview, uncollapseTask } from '../store/tasks';
import { setDelegationStates } from '../store/delegation';
import type { Task } from '../store/types';
import { startTaskVisitTracker } from '../store/task-visits';
import { kanbanAgentTaskId } from '../documents/task-id';
import { projectChatOpenOnPage } from '../store/project-page-chat';
import { AttentionTray } from './AttentionTray';
import { openPromptPeek } from './PromptPeek';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(async () => ({})) }));
vi.mock('./PromptPeek', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./PromptPeek')>()),
  openPromptPeek: vi.fn(),
}));
vi.mock('../store/tasks', () => ({
  uncollapseTask: vi.fn(),
  clearTaskLandingReview: vi.fn(),
}));

const task: Task = {
  id: 'child',
  name: 'Child result',
  projectId: 'project',
  branchName: 'child',
  worktreePath: '/repo/child',
  agentIds: ['one', 'two'],
  shellAgentIds: [],
  notes: '',
  lastPrompt: '',
  gitIsolation: 'worktree',
  coordinatedBy: 'parent',
  integrationPolicy: 'review',
};
let host: HTMLDivElement;
let dispose: () => void;
const rows = () => [...host.querySelectorAll<HTMLButtonElement>('.sidebar-attention-row')];
beforeEach(() => {
  vi.clearAllMocks();
  setStore('tasks', reconcile({ child: { ...task } }));
  setStore('taskGitStatus', reconcile({}));
  setStore('agents', reconcile({}));
  for (const id of task.agentIds) {
    setStore('agents', id, {
      id,
      taskId: 'child',
      def: {
        id,
        name: 'Claude',
        command: 'claude',
        args: [],
        resume_args: [],
        skip_permissions_args: [],
        description: '',
      },
      resumed: false,
      status: 'running',
      exitCode: null,
      signal: null,
      lastOutput: [],
      generation: 0,
    });
  }
  setStore('projects', [
    { id: 'project', name: 'Hidden project', path: '/repo', color: '#fff', tasksCollapsed: true },
  ]);
  setStore('taskOrder', ['child']);
  setStore('collapsedTaskOrder', []);
  setStore('activeTaskId', null);
  setStore('sidebarNeedsInputFirst', true);
  setStore('taskProjectFilter', null);
  setDelegationStates('child', reconcile({ attempts: [], messages: [], paused: false }));
  host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <AttentionTray nowMs={Date.now()} />, host);
});
afterEach(() => {
  dispose();
  for (const id of task.agentIds) clearAgentActivity(id);
  document.body.replaceChildren();
});

it('routes every asker in hidden projects and preserves row focus when another action arrives', () => {
  applyAgentHookEvent({
    agentId: 'two',
    taskId: 'child',
    state: 'waiting',
    event: 'PermissionRequest',
    at: Date.now(),
  });
  const question = rows()[0];
  question.focus();
  setStore('tasks', 'child', 'needsReview', true);
  expect(rows()).toHaveLength(2);
  expect(rows()[0]).toBe(question);
  expect(document.activeElement).toBe(question);
  // A click peeks at the question beside the row; the menu's Open goes to the asker.
  question.click();
  expect(openPromptPeek).toHaveBeenCalledWith('child', question);
  expect(store.activeTaskId).toBeNull();
  question.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 9, clientY: 9 }));
  [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find((item) => item.textContent?.trim() === 'Open')
    ?.click();
  expect(store.activeAgentId).toBe('two');
  expect(store.focusedPanel.child).toBe('ai-terminal:two');
  expect(store.tasks.child.needsReview).toBe(true);
  expect(clearTaskLandingReview).not.toHaveBeenCalled();
  expect(uncollapseTask).not.toHaveBeenCalled();
});

it('opens an unmerged child review in its task, where Finish merges it', () => {
  setStore('tasks', 'child', { collapsed: true, needsReview: true });
  setStore('taskOrder', []);
  setStore('collapsedTaskOrder', ['child']);
  expect(rows()[0].textContent).toContain('Resume and open');
  rows()[0].click();
  expect(uncollapseTask).toHaveBeenCalledWith('child');
  expect(invoke).not.toHaveBeenCalled();
  expect(clearTaskLandingReview).not.toHaveBeenCalled();
});

it('keeps an already merged result until explicit acknowledgment without requesting a merge', () => {
  setStore('tasks', 'child', {
    collapsed: true,
    landingState: 'landed_pending_review',
    landingSummary: 'Added search',
  });
  rows()[0].click();
  expect(document.body.textContent).toContain('Added search');
  expect(document.body.textContent).not.toContain('Approve and merge');
  expect(rows()).toHaveLength(1);
  expect(invoke).not.toHaveBeenCalled();
  expect(uncollapseTask).not.toHaveBeenCalled();
  const acknowledge = [...document.querySelectorAll('button')].find(
    (button) => button.textContent === 'Mark reviewed',
  );
  expect(acknowledge).toBeDefined();
  acknowledge?.click();
  expect(clearTaskLandingReview).toHaveBeenCalledWith('child');
});

it('labels a collapsed ordinary task action as a resume and leaves its reason unresolved', () => {
  setStore('tasks', 'child', {
    collapsed: true,
    coordinatedBy: undefined,
    integrationPolicy: undefined,
    needsReview: true,
  });
  expect(rows()[0].textContent).toContain('Resume and open');
  rows()[0].click();
  expect(uncollapseTask).toHaveBeenCalledWith('child');
  expect(store.tasks.child.needsReview).toBe(true);
  expect(clearTaskLandingReview).not.toHaveBeenCalled();
});

it('opens failure context without dismissing it or submitting terminal input', () => {
  setDelegationStates('child', {
    attempts: [
      {
        parentTaskId: 'child',
        requestId: 'failed',
        name: 'Worker',
        status: 'failed',
        error: 'Launch refused',
      },
    ],
    messages: [],
    paused: false,
  });
  expect(rows()[0].title).toContain('Launch refused');
  rows()[0].click();
  expect(store.activeTaskId).toBe('child');
  expect(rows()).toHaveLength(1);
  expect(invoke).not.toHaveBeenCalled();
});

it('says what waits and for how long in two lines, the longest wait first', () => {
  setStore('tasks', 'child', 'needsReview', true);
  setStore('tasks', 'older', {
    ...task,
    id: 'older',
    name: 'Older',
    agentIds: [],
    needsReview: true,
  });
  setStore('taskOrder', ['child', 'older']);
  const names = () =>
    rows().map((row) => row.querySelector('.sidebar-attention-name')?.textContent);
  expect(names().sort()).toEqual(['Child result', 'Older']);
  expect(rows()[0].children).toHaveLength(2);
});

it('keeps the list below to three rows until the user asks for the rest', () => {
  const ids = ['t1', 't2', 't3', 't4', 't5'];
  for (const id of ids)
    setStore('tasks', id, { ...task, id, name: id, agentIds: [], needsReview: true });
  setStore('taskOrder', ids);
  const more = () => host.querySelector<HTMLElement>('.sidebar-attention-more');
  expect(host.querySelector('h2')?.textContent).toBe('Needs you (5)');
  expect(rows()).toHaveLength(3);
  expect(more()?.textContent).toBe('Show 2 more');
  more()?.click();
  expect(rows()).toHaveLength(5);
  expect(more()?.textContent).toBe('Show fewer');
});

it('says what waits in the projects a filter hides, and shows them on click', () => {
  setStore('projects', [
    ...store.projects,
    { id: 'other', name: 'Other', path: '/other', color: '#000' },
  ]);
  setStore('tasks', 'child', 'needsReview', true);
  setStore('taskProjectFilter', 'other');
  expect(rows()).toHaveLength(0);
  const elsewhere = host.querySelector<HTMLElement>('.sidebar-attention-more');
  expect(elsewhere?.textContent).toBe('1 in other projects');
  elsewhere?.click();
  expect(store.taskProjectFilter).toBeNull();
  expect(rows()).toHaveLength(1);
});

it('lists a Project chat that failed, and opens it on the project page', () => {
  const chat = kanbanAgentTaskId('project');
  setStore('tasks', chat, { ...task, id: chat, name: 'Planning', agentIds: ['one'] });
  setStore('tasks', chat, 'coordinatedBy', undefined);
  setStore('agents', 'one', { taskId: chat, status: 'exited', exitCode: 1 });
  expect(rows()[0].querySelector('.sidebar-attention-name')?.textContent).toBe(
    'Project chat · Hidden project',
  );

  rows()[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  expect(document.querySelector('[role="menu"]')).toBeNull();
  rows()[0].click();
  expect(store.libraryProjectId).toBe('project');
  expect(projectChatOpenOnPage('project')).toBe(true);
  setStore('libraryProjectId', null);
});

it('offers the shared task menu on a row, whose Open acts like a click on it', () => {
  setStore('tasks', 'child', 'needsReview', true);
  rows()[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 9, clientY: 9 }));
  const items = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
  const labels = items.map((item) => item.textContent?.trim());
  expect(labels).toEqual(expect.arrayContaining(['Open', 'Finish and close', 'Close']));
  items.find((item) => item.textContent?.trim() === 'Open')?.click();
  expect(store.activeTaskId).toBe('child');
});

function setHead(headSha: string): void {
  setStore('taskGitStatus', 'child', {
    has_committed_changes: true,
    has_uncommitted_changes: false,
    current_branch: 'child',
    base_branch: 'main',
    head_sha: headSha,
    refreshedAt: Date.now(),
  });
}
const changesText = () => rows()[0].querySelector('[data-testid="attention-changes"]')?.textContent;

it('shows app-attested changes since the last visit, but not agent self-reports', () => {
  setStore('tasks', 'child', {
    needsReview: true,
    lastVisit: { at: 1_000, headSha: 'old' },
    verificationRun: {
      command: 'npm test',
      status: 'failed',
      exitCode: 1,
      headSha: 'new',
      dirty: false,
      startedAt: new Date(2_000).toISOString(),
      finishedAt: new Date(3_000).toISOString(),
      outputTail: '',
    },
    // The agent's own claim must not appear in the line.
    verification: { checks: [{ name: 'tests', command: 'npm test', result: 'passed' }] },
  });
  setHead('new');
  expect(changesText()).toBe('new commits · verify failed');
  expect(rows()[0].title).toContain('Since you looked: new commits · verify failed');
});

it('says nothing about changes while there are none or the task is open', () => {
  setStore('tasks', 'child', { needsReview: true, lastVisit: { at: 1_000, headSha: 'old' } });
  setHead('old');
  expect(changesText()).toBeUndefined();
  setHead('new');
  expect(changesText()).toBe('new commits');
  setStore('activeTaskId', 'child');
  expect(changesText()).toBeUndefined();
});

it('adds the line to review rows only; a question is answered either way', () => {
  setStore('tasks', 'child', { needsReview: true, lastVisit: { at: 1_000, headSha: 'old' } });
  setHead('new');
  applyAgentHookEvent({
    agentId: 'two',
    taskId: 'child',
    state: 'waiting',
    event: 'PermissionRequest',
    at: Date.now(),
  });
  const [question, review] = rows();
  expect(question.querySelector('[data-testid="attention-changes"]')).toBeNull();
  expect(review.querySelector('[data-testid="attention-changes"]')?.textContent).toBe(
    'new commits',
  );
});

it('stamps the visit with the current HEAD when the user leaves a task', () => {
  const stop = startTaskVisitTracker();
  try {
    setHead('first');
    setStore('activeTaskId', 'child');
    expect(store.tasks.child.lastVisit?.headSha).toBe('first');
    setHead('second');
    setStore('activeTaskId', null);
    expect(store.tasks.child.lastVisit?.headSha).toBe('second');
    // A HEAD that can no longer be read must not leave the old one behind.
    setStore('taskGitStatus', 'child', 'error', 'unreadable');
    setStore('activeTaskId', 'child');
    expect(store.tasks.child.lastVisit?.headSha).toBeUndefined();
  } finally {
    stop();
  }
});
