import { render } from 'solid-js/web';
import { produce } from 'solid-js/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  boardChatAsks,
  boardChatOpen,
  closeBoardChat,
  openBoardChat,
  boardChatProjectId,
  pickBoardChatProject,
  resetBoardChatState,
  toggleBoardChat,
} from '../store/board-chat';
import { setStore } from '../store/core';
import {
  clearProjectChatDecision,
  flagProjectChatDecision,
  resetProjectChatDecisions,
} from '../store/project-chat-decision';
import { reconcile } from 'solid-js/store';
import type { Agent, Task } from '../store/types';
import { boardHasFocus } from './task-board-keys';
import { BoardChatPanel, ProjectChatAskCards, ProposedLane } from './BoardProjectChat';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(async () => ({})), Channel: vi.fn() }));
// The chat itself has its own tests; here only which project the panel shows matters.
vi.mock('./ProjectChatHost', () => ({
  ProjectChatPane: (props: { project: { id: string } }) => (
    <section class="chat-stub" data-project={props.project.id} />
  ),
}));

const attention = vi.hoisted(() => ({
  force: (_states: Record<string, string>): void => undefined,
}));
vi.mock('../store/taskStatus', async (importOriginal) => {
  const original = await importOriginal<typeof import('../store/taskStatus')>();
  const { createSignal } = await import('solid-js');
  const [forced, setForced] = createSignal<Record<string, string>>({});
  attention.force = setForced;
  return {
    ...original,
    getTaskAttentionState: (id: string) =>
      (forced()[id] as ReturnType<typeof original.getTaskAttentionState> | undefined) ??
      original.getTaskAttentionState(id),
  };
});

const project = (id: string, name: string) => ({ id, name, path: `/${id}`, color: '#888' });

function chatTask(projectId: string, titles: string[] = []): Task {
  return {
    id: `kanban-agent-${projectId}`,
    projectId,
    agentIds: [],
    shellAgentIds: [],
    taskSuggestions: titles.map((title, i) => ({
      id: `suggestion_${projectId}${i}aaaaaa`.slice(0, 19),
      title,
      tldr: `${title}, in short.`,
      prompt: `Do ${title}.`,
      createdAt: 1,
      status: 'pending' as const,
      requestId: `request-${projectId}-${i}`,
    })),
  } as unknown as Task;
}

let host: HTMLDivElement;
let dispose: (() => void) | undefined;

/** The button by its text or label. */
function button(name: string): HTMLButtonElement {
  const found = [...host.querySelectorAll('button')].find(
    (b) =>
      b.textContent?.trim() === name ||
      b.firstElementChild?.textContent === name ||
      b.getAttribute('aria-label') === name,
  );
  if (!found) throw new Error(`No button ${name}`);
  return found;
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  setStore(
    produce((s) => {
      s.projects = [project('web', 'Web'), project('api', 'API')];
      s.tasks = {};
      s.boardView = true;
      s.kanbanProjectId = null;
      s.libraryProjectId = null;
      s.githubIssuesProjectId = null;
      s.taskProjectFilter = null;
    }),
  );
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  host.remove();
  attention.force({});
  resetBoardChatState();
  resetProjectChatDecisions();
  setStore('agents', reconcile({}));
});

describe('which project the Board chats with', () => {
  it('follows the project filter, keeps a pick under that filter, and drops it for a new one', () => {
    expect(boardChatProjectId()).toBe('web');
    setStore('taskProjectFilter', 'api');
    expect(boardChatProjectId()).toBe('api');
    pickBoardChatProject('web');
    expect(boardChatProjectId()).toBe('web');
    setStore('taskProjectFilter', 'api');
    setStore('taskProjectFilter', null);
    // The pick was made under another filter; with none set, the last pick still holds.
    expect(boardChatProjectId()).toBe('web');
  });
});

describe('BoardChatPanel', () => {
  it("opens the chosen project's chat over the board and closes it again", () => {
    dispose = render(() => <BoardChatPanel />, host);
    expect(host.querySelector('.chat-stub')).toBeNull();
    setStore('taskProjectFilter', 'api');
    toggleBoardChat();
    expect(host.querySelector('.chat-stub')?.getAttribute('data-project')).toBe('api');
    toggleBoardChat();
    expect(host.querySelector('.chat-stub')).toBeNull();
  });

  it('closes on Escape outside a field, and hides once Plan replaces the board', () => {
    // Inside the board, as the app renders it.
    dispose = render(
      () => (
        <section class="task-board">
          <BoardChatPanel />
        </section>
      ),
      host,
    );
    toggleBoardChat();
    const sheet = host.querySelector('.board-chat-sheet');
    if (!sheet) throw new Error('No panel');
    const field = document.createElement('input');
    sheet.appendChild(field);
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(boardChatOpen()).toBe(true);
    // Alt+Arrows and the board's other keys leave the chat's keyboard alone.
    field.focus();
    expect(boardHasFocus()).toBe(false);
    sheet.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(boardChatOpen()).toBe(false);

    toggleBoardChat();
    setStore('kanbanProjectId', 'web');
    expect(host.querySelector('.board-chat-sheet')).toBeNull();
  });
});

describe('ProposedLane', () => {
  it("shows each filtered project's proposals and drops one once dismissed", () => {
    setStore('tasks', {
      'kanban-agent-web': chatTask('web', ['Fix auth', 'Docs']),
      'kanban-agent-api': chatTask('api', ['Rate limit']),
    });
    dispose = render(() => <ProposedLane />, host);
    expect(host.querySelector('.lane-proposed')).not.toBeNull();
    expect(host.querySelector('.task-board-count')?.textContent).toBe('3');
    expect(host.querySelectorAll('[aria-label^="Proposed by Project chat"]')).toHaveLength(3);

    // The panel's chat shows its own proposals, so the lane leaves them out.
    openBoardChat('web');
    expect(host.querySelectorAll('[aria-label^="Proposed by Project chat"]')).toHaveLength(1);
    closeBoardChat();

    setStore('taskProjectFilter', 'api');
    expect(host.querySelectorAll('[aria-label^="Proposed by Project chat"]')).toHaveLength(1);
    button('Dismiss').click();
    expect(host.querySelector('.lane-proposed')).toBeNull();
  });

  it('keeps the project name a hover away, since no card covers it here', () => {
    setStore('tasks', { 'kanban-agent-web': chatTask('web', ['Fix auth']) });
    dispose = render(() => <ProposedLane />, host);
    expect(
      host.querySelector('.board-chat-proposals > .task-board-project')?.getAttribute('title'),
    ).toBe('Web');
  });
});

describe('ProjectChatAskCards', () => {
  it('shows a Needs you card while a chat asks, and Answer opens it in the panel', () => {
    setStore('tasks', { 'kanban-agent-api': chatTask('api') });
    dispose = render(
      () => (
        <>
          <ul>
            <ProjectChatAskCards query="" />
          </ul>
          <BoardChatPanel />
        </>
      ),
      host,
    );
    expect(host.querySelector('[data-board-card]')).toBeNull();
    attention.force({ 'kanban-agent-api': 'needs_input' });
    expect(host.querySelector('[data-board-card="project-chat:api"]')?.textContent).toContain(
      'Asks you something',
    );
    button('Answer').click();
    expect(host.querySelector('.chat-stub')?.getAttribute('data-project')).toBe('api');
    // The panel shows that chat, so its card leaves Needs you.
    expect(host.querySelector('[data-board-card]')).toBeNull();
  });

  it('shows the card while Project chat flags a decision, with its question, until it clears', () => {
    setStore('tasks', { 'kanban-agent-api': { ...chatTask('api'), agentIds: ['chat-api'] } });
    setStore('agents', { 'chat-api': { id: 'chat-api', status: 'running' } as Agent });
    dispose = render(
      () => (
        <ul>
          <ProjectChatAskCards query="" />
        </ul>
      ),
      host,
    );
    expect(host.querySelector('[data-board-card]')).toBeNull();
    flagProjectChatDecision('kanban-agent-api', { question: 'Ship the API first?' });
    const card = host.querySelector('[data-board-card="project-chat:api"]');
    expect(card?.textContent).toContain('Asks you something');
    expect(card?.querySelector('.task-board-title')?.getAttribute('title')).toBe(
      'Open this Project chat\nAPI\nShip the API first?',
    );
    expect(button('Answer')).toBeDefined();
    clearProjectChatDecision('kanban-agent-api');
    expect(host.querySelector('[data-board-card]')).toBeNull();
  });

  it("follows the Board's text filter: Project chat or the project's name", () => {
    setStore('tasks', { 'kanban-agent-api': chatTask('api') });
    attention.force({ 'kanban-agent-api': 'error' });
    expect(boardChatAsks('chat')).toHaveLength(1);
    expect(boardChatAsks('API')).toHaveLength(1);
    expect(boardChatAsks('login')).toHaveLength(0);
  });

  // The title's click area covers the card, so its tooltip is the one a mouse reaches.
  it("names the project in the card's tooltip, not on the label it covers", () => {
    setStore('tasks', { 'kanban-agent-api': chatTask('api') });
    attention.force({ 'kanban-agent-api': 'needs_input' });
    dispose = render(
      () => (
        <ul>
          <ProjectChatAskCards query="" />
        </ul>
      ),
      host,
    );
    const card = host.querySelector('[data-board-card="project-chat:api"]');
    expect(card?.querySelector('.task-board-title')?.getAttribute('title')).toBe(
      'Open this Project chat\nAPI',
    );
    expect(card?.querySelectorAll('.task-board-meta [title]')).toHaveLength(0);
  });
});
