import { reconcile } from 'solid-js/store';
import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import { parsePromptMenu } from '../../electron/shared/prompt-menu';
import { invoke } from '../lib/ipc';
import { setStore, store } from '../store/core';
import { applyAgentHookEvent, clearAgentHookStatus } from '../store/agentHookStatus';
import { clearAgentActivity, markAgentBusy } from '../store/taskStatus';
import type { Project, Task } from '../store/types';
import { setBoardQuery } from './BoardSearch';
import { TaskBoard } from './TaskBoard';
import { forgetWorkingHolds } from '../store/task-board-hold';
import { navigateBoardTask } from './task-board-keys';

const { openDocumentWorkspace, closeDocumentWorkspace, docs } = vi.hoisted(() => ({
  openDocumentWorkspace: vi.fn(),
  closeDocumentWorkspace: vi.fn(),
  docs: {
    projectId: null as string | null,
    runOrder: [] as string[],
    runs: {} as Record<string, { status: string }>,
    reviewable: [] as unknown[],
  },
}));
vi.mock('../lib/ipc', () => ({ invoke: vi.fn(async () => ({})) }));
vi.mock('../documents/store', () => ({
  openDocumentWorkspace,
  closeDocumentWorkspace,
  documentStore: docs,
  reviewableRuns: () => docs.reviewable,
}));

function docProject(id: string, name: string): Project {
  return {
    id,
    name,
    path: `/notes/${id}`,
    color: '#0af',
    kind: 'document',
    documentPath: `${id}.md`,
  };
}

let host: HTMLDivElement;
let dispose: () => void;
const laneTitles = () =>
  [...host.querySelectorAll('.task-board-lane h3')].map((el) => el.firstChild?.textContent?.trim());
const lane = (title: string) =>
  [...host.querySelectorAll('.task-board-lane')].find(
    (el) => el.querySelector('h3')?.firstChild?.textContent?.trim() === title,
  );
const cardNames = (title: string) =>
  [...(lane(title)?.querySelectorAll('.task-board-name') ?? [])].map((el) => el.textContent);
const docCard = (name: string) =>
  [...host.querySelectorAll<HTMLElement>('.task-board-doc-card')].find(
    (el) => el.querySelector('.task-board-name')?.textContent === name,
  );

const docMeta = (name: string) => docCard(name)?.querySelector('.task-board-meta')?.textContent;
const docGlyph = (name: string, cls: string) =>
  docCard(name)?.querySelector(`.task-board-glyph .${cls}`) ?? null;

/** The coding task a document borrows its agent from, with one running agent; the document points at it. */
function docAgentTask(projectId: string, agentId: string): Task {
  const id = `work-${projectId}`;
  setStore('projects', (p) => p.id === projectId, 'documentTaskId', id);
  return {
    id,
    name: 'Plan work',
    projectId,
    branchName: '',
    worktreePath: `/notes/${projectId}`,
    agentIds: [agentId],
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
    gitIsolation: 'direct',
  };
}

const pickFromMenu = (name: string, label: string) => {
  docCard(name)?.dispatchEvent(
    new MouseEvent('contextmenu', { bubbles: true, clientX: 10, clientY: 10 }),
  );
  [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find((item) => item.textContent?.trim() === label)
    ?.click();
};

beforeEach(() => {
  openDocumentWorkspace.mockReset();
  closeDocumentWorkspace.mockReset();
  closeDocumentWorkspace.mockImplementation(() => setStore('activeDocumentProjectId', null));
  setStore('tasks', reconcile({}));
  setStore(
    'terminals',
    reconcile({ 'term-dev': { id: 'term-dev', name: 'Dev server', agentId: 'agent-dev' } }),
  );
  setStore('projects', [
    { id: 'web', name: 'Website', path: '/repo', color: '#0af' },
    docProject('spec', 'Sync spec'),
    docProject('adr', 'Storage ADR'),
  ]);
  setStore('missingProjectIds', reconcile({}));
  setStore('documentWorkspacesEnabled', true);
  setStore('activeDocumentProjectId', 'spec');
  setStore('taskOrder', ['term-dev']);
  setStore('collapsedTaskOrder', []);
  setStore('taskProjectFilter', null);
  setStore('activeTaskId', null);
  setStore('boardView', true);
  setStore('boardPeek', false);
  setStore('showNewTaskPanel', false);
  host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <TaskBoard />, host);
});

afterEach(() => {
  dispose();
  document.body.replaceChildren();
  setBoardQuery('');
  setStore('terminals', reconcile({}));
  setStore('taskOrder', []);
  setStore('projects', []);
  setStore('documentWorkspacesEnabled', false);
  setStore('agents', reconcile({}));
  forgetWorkingHolds();
  Object.assign(docs, { projectId: null, runOrder: [], runs: {}, reviewable: [] });
});

it('turns the terminals lane into Terminals & docs while a document is open', () => {
  expect(laneTitles().at(-1)).toBe('Terminals & docs');
  expect(cardNames('Terminals & docs')).toEqual(['Dev server', 'Sync spec']);
  expect(lane('Terminals & docs')?.querySelector('.task-board-count')?.textContent).toBe('2');
});

it('leaves minimized documents off the board', () => {
  setStore('activeDocumentProjectId', null);
  expect(cardNames('Terminals')).toEqual(['Dev server']);
  expect(docCard('Sync spec')).toBeUndefined();
  expect(docCard('Storage ADR')).toBeUndefined();
});

it('keeps the plain Terminals lane while document workspaces are off', () => {
  setStore('documentWorkspacesEnabled', false);
  expect(cardNames('Terminals')).toEqual(['Dev server']);
  expect(docCard('Sync spec')).toBeUndefined();
});

it('shows a Docs lane when a document is open without terminals', () => {
  setStore('terminals', reconcile({}));
  setStore('taskOrder', []);
  expect(cardNames('Docs')).toEqual(['Sync spec']);
});

it('hides the lane once its only document is minimized', () => {
  setStore('terminals', reconcile({}));
  setStore('taskOrder', []);
  setStore('activeDocumentProjectId', null);
  expect(lane('Docs')).toBeUndefined();
});

it('leaves out a document whose folder is missing and filters by the board search', () => {
  setStore('missingProjectIds', { spec: true });
  expect(docCard('Sync spec')).toBeUndefined();
  setStore('missingProjectIds', reconcile({}));
  setBoardQuery('adr');
  expect(docCard('Sync spec')).toBeUndefined();
  setBoardQuery('sync');
  expect(cardNames('Terminals & docs')).toEqual(['Sync spec']);
});

it('opens the document in the side panel and keeps the board', () => {
  docCard('Sync spec')?.querySelector('button')?.click();
  expect(openDocumentWorkspace).toHaveBeenCalledWith('spec', { fullPage: false });
  expect(store.boardView).toBe(true);
  expect(store.boardPeek).toBe(true);
});

it('opens the document from its right-click menu', () => {
  pickFromMenu('Sync spec', 'Open');
  expect(openDocumentWorkspace).toHaveBeenCalledWith('spec', { fullPage: false });
  expect(store.boardPeek).toBe(true);
});

it('minimizes the document from its right-click menu', () => {
  pickFromMenu('Sync spec', 'Minimize');
  expect(closeDocumentWorkspace).toHaveBeenCalled();
  expect(docCard('Sync spec')).toBeUndefined();
});

it('steps the side panel onto the open document', () => {
  setStore('boardPeek', true);
  setStore('activeTaskId', 'term-dev');
  (document.activeElement as HTMLElement | null)?.blur();
  navigateBoardTask('right');
  expect(store.activeTaskId).toBe('doc-agent-spec');
});

it('opens the document on the other side from its menu, without the card click', () => {
  setStore('boardSidePanelLeft', false);
  pickFromMenu('Sync spec', 'Open on the left');
  expect(store.boardSidePanelLeft).toBe(true);
  expect(store.boardPeek).toBe(true);
  // Opened once by the menu; a click reaching the card would open it again.
  expect(openDocumentWorkspace).toHaveBeenCalledTimes(1);
  setStore('boardSidePanelLeft', false);
});

it('labels a document without an agent as a document', () => {
  expect(docMeta('Sync spec')).toBe('Document');
});

it('shows whether the document agent is working or idle', () => {
  setStore('tasks', 'work-spec', docAgentTask('spec', 'agent-doc'));
  setStore('agents', 'agent-doc', { id: 'agent-doc', taskId: 'work-spec', status: 'running' });
  expect(docMeta('Sync spec')).toBe('Idle');
  markAgentBusy('agent-doc');
  expect(docMeta('Sync spec')).toBe('Working');
  clearAgentActivity('agent-doc');
});

it('drops back to Document once the agent exits', () => {
  setStore('tasks', 'work-spec', docAgentTask('spec', 'agent-doc'));
  setStore('agents', 'agent-doc', { id: 'agent-doc', taskId: 'work-spec', status: 'exited' });
  expect(docMeta('Sync spec')).toBe('Document');
});

it('shows Needs input while the document agent waits for an answer', () => {
  setStore('tasks', 'work-spec', docAgentTask('spec', 'agent-doc'));
  setStore('agents', 'agent-doc', { id: 'agent-doc', taskId: 'work-spec', status: 'running' });
  applyAgentHookEvent({
    agentId: 'agent-doc',
    taskId: 'work-spec',
    at: Date.now(),
    state: 'waiting',
    event: 'Notification',
  });
  expect(docMeta('Sync spec')).toBe('Needs input');
  clearAgentHookStatus('agent-doc');
});

/** The document agent asks, as its hook reports it. */
function docAgentAsks(): void {
  setStore('tasks', 'work-spec', docAgentTask('spec', 'agent-doc'));
  setStore('agents', 'agent-doc', { id: 'agent-doc', taskId: 'work-spec', status: 'running' });
  applyAgentHookEvent({
    agentId: 'agent-doc',
    taskId: 'work-spec',
    at: Date.now(),
    state: 'waiting',
    event: 'Notification',
  });
}

const docAnswers = (name: string) =>
  [...(docCard(name)?.querySelectorAll<HTMLButtonElement>('[data-answer]') ?? [])].map((b) =>
    b.textContent?.trim(),
  );

it("answers the document agent's question from its card", async () => {
  const menu = parsePromptMenu(
    [
      '─'.repeat(60),
      ' Edit file',
      '',
      ' Do you want to make this edit to spec.md?',
      ' ❯ 1. Yes',
      '   2. No',
    ].join('\n'),
  );
  vi.mocked(invoke).mockImplementation(async (channel) => {
    if (channel === IPC.PeekAgentPrompt) return structuredClone({ menu, tail: [] });
    if (channel === IPC.AnswerAgentPrompt) return true;
    return {};
  });
  docAgentAsks();
  await vi.waitFor(() => expect(docAnswers('Sync spec')).toEqual(['1Yes', '2No']));
  expect(docCard('Sync spec')?.querySelector('.task-board-activity.question')?.textContent).toBe(
    'Edit file\nDo you want to make this edit to spec.md?',
  );
  // A number key on the focused card presses that answer, as on a task card.
  const title = docCard('Sync spec')?.querySelector<HTMLButtonElement>('.task-board-title');
  title?.focus();
  title?.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true }));
  expect(
    vi.mocked(invoke).mock.calls.find(([channel]) => channel === IPC.AnswerAgentPrompt)?.[1],
  ).toMatchObject({ taskId: 'work-spec', agentId: 'agent-doc', n: 1 });
  clearAgentHookStatus('agent-doc');
  vi.mocked(invoke).mockImplementation(async () => ({}));
});

it("offers no choice while the document agent's dialog is clipped", async () => {
  const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(112);
  const room = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(96);
  onTestFinished(() => {
    height.mockRestore();
    room.mockRestore();
    clearAgentHookStatus('agent-doc');
    vi.mocked(invoke).mockImplementation(async () => ({}));
  });
  const menu = parsePromptMenu(
    ['─'.repeat(40), ' Bash command', ' ❯ 1. Yes', '   2. No'].join('\n'),
  );
  vi.mocked(invoke).mockClear();
  vi.mocked(invoke).mockImplementation(async (channel) =>
    channel === IPC.PeekAgentPrompt ? structuredClone({ menu, tail: [] }) : {},
  );
  docAgentAsks();
  await vi.waitFor(() =>
    expect(docCard('Sync spec')?.querySelector('.task-board-activity.question')).toBeTruthy(),
  );
  expect(docAnswers('Sync spec')).toEqual([]);
  const title = docCard('Sync spec')?.querySelector<HTMLButtonElement>('.task-board-title');
  title?.focus();
  title?.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true }));
  expect(vi.mocked(invoke).mock.calls.some(([c]) => c === IPC.AnswerAgentPrompt)).toBe(false);
  expect(docCard('Sync spec')?.querySelector('.task-board-act')?.textContent).toBe('Answer');
});

it('offers Answer, opening the document, while no choices can be read', async () => {
  docAgentAsks();
  await vi.waitFor(() =>
    expect(vi.mocked(invoke).mock.calls.some(([c]) => c === IPC.PeekAgentPrompt)).toBe(true),
  );
  expect(docAnswers('Sync spec')).toEqual([]);
  docCard('Sync spec')?.querySelector<HTMLButtonElement>('.task-board-act')?.click();
  expect(openDocumentWorkspace).toHaveBeenCalledWith('spec', { fullPage: false });
  clearAgentHookStatus('agent-doc');
});

it('spins while the document agent works', () => {
  setStore('tasks', 'work-spec', docAgentTask('spec', 'agent-doc'));
  setStore('agents', 'agent-doc', { id: 'agent-doc', taskId: 'work-spec', status: 'running' });
  expect(docGlyph('Sync spec', 'status-glyph-spinner')).toBeNull();
  markAgentBusy('agent-doc');
  expect(docGlyph('Sync spec', 'status-glyph-spinner')).not.toBeNull();
  clearAgentActivity('agent-doc');
});

it('shows Working with a spinner while a Rewrite runs, without the agent', () => {
  Object.assign(docs, {
    projectId: 'spec',
    runOrder: ['run-1'],
    runs: { 'run-1': { status: 'running' } },
  });
  setStore('activeDocumentProjectId', null);
  setStore('activeDocumentProjectId', 'spec');
  expect(docMeta('Sync spec')).toBe('Working');
  expect(docGlyph('Sync spec', 'status-glyph-spinner')).not.toBeNull();
});

it('shows Ready for review with a checkmark while proposals wait', () => {
  Object.assign(docs, { projectId: 'spec', reviewable: [{ id: 'run-1' }] });
  setStore('activeDocumentProjectId', null);
  setStore('activeDocumentProjectId', 'spec');
  expect(docMeta('Sync spec')).toBe('Ready for review');
  expect(docGlyph('Sync spec', 'status-glyph-ready')).not.toBeNull();
  expect(docGlyph('Sync spec', 'status-glyph')?.getAttribute('aria-label')).toBe(
    'Ready for review',
  );
});

it('ignores the runs of another document', () => {
  Object.assign(docs, { projectId: 'adr', reviewable: [{ id: 'run-1' }] });
  setStore('activeDocumentProjectId', null);
  setStore('activeDocumentProjectId', 'spec');
  expect(docMeta('Sync spec')).toBe('Document');
});

it('does not flash Working once proposals are decided after the agent worked', () => {
  setStore('tasks', 'work-spec', docAgentTask('spec', 'agent-doc'));
  setStore('agents', 'agent-doc', { id: 'agent-doc', taskId: 'work-spec', status: 'running' });
  markAgentBusy('agent-doc');
  expect(docMeta('Sync spec')).toBe('Working');
  Object.assign(docs, { projectId: 'spec', reviewable: [{ id: 'run-1' }] });
  clearAgentActivity('agent-doc');
  setStore('activeDocumentProjectId', null);
  setStore('activeDocumentProjectId', 'spec');
  expect(docMeta('Sync spec')).toBe('Ready for review');
  docs.reviewable = [];
  setStore('activeDocumentProjectId', null);
  setStore('activeDocumentProjectId', 'spec');
  expect(docMeta('Sync spec')).toBe('Idle');
});
