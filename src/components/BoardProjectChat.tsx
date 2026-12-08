import './board-project-chat.css';
import { For, Show, untrack } from 'solid-js';
import { kanbanAgentTaskId } from '../documents/task-id';
import { formatKeyCombo } from '../lib/keybindings/format';
import {
  boardChatAsks,
  boardChatOpen,
  boardChatProjectId,
  boardChatProjects,
  boardChatShows,
  closeBoardChat,
  openBoardChat,
  pickBoardChatProject,
} from '../store/board-chat';
import { store } from '../store/core';
import { openKanban } from '../store/kanban';
import { resolvedBindings, shortcutHint } from '../store/keybindings';
import { projectChatWaitingCount } from '../store/project-chat-send';
import { taskProposals } from '../store/task-proposals';
import { taskProjectFilter } from '../store/task-project-filter';
import { getTaskAttentionState } from '../store/taskStatus';
import type { Project } from '../store/types';
import { BoardLane } from './board/BoardLane';
import { TaskGlyph } from './board/TaskStatus';
import type { AgentPaneState } from './GitHubAgentPane';
import { ProjectChatPane } from './ProjectChatHost';
import { BoardProjectLabel } from './TaskBoardCard';
import { TaskProposalCards } from './TaskSuggestionCards';

const SHORTCUT_ID = 'app.toggle-project-chat';

/** What the project's Project chat is doing, as one plain line for the bar. */
function chatStatus(projectId: string): string {
  const taskId = kanbanAgentTaskId(projectId);
  const agentId = store.tasks[taskId]?.agentIds[0];
  const running = agentId !== undefined && store.agents[agentId]?.status === 'running';
  const attention = getTaskAttentionState(taskId);
  let state = 'Idle';
  if (attention === 'error') state = 'Stopped with an error';
  else if (!running) state = 'Not running';
  else if (attention === 'needs_input') state = 'Asks you something';
  else if (attention === 'active') state = 'Working';
  const waiting = projectChatWaitingCount(projectId);
  return waiting > 0 ? `${state} · ${waiting} waiting` : state;
}

function shortcutLabel(): string {
  const binding = resolvedBindings().find((b) => b.id === SHORTCUT_ID);
  return binding ? formatKeyCombo(binding) : '';
}

/**
 * Under the lanes: whose Project chat, what it is doing, and the field that
 * opens it over the board. The field opens the chat's own prompt box rather
 * than sending, so drafts, reports and proposals work as on Plan.
 */
export function BoardChatBar() {
  return (
    <Show when={boardChatProjectId()}>
      {(projectId) => (
        <div class="board-chat-bar">
          <select
            class="board-chat-project"
            aria-label="Project chat's project"
            onChange={(e) => pickBoardChatProject(e.currentTarget.value)}
          >
            <For each={boardChatProjects()}>
              {(p) => (
                <option value={p.id} selected={p.id === projectId()}>
                  {p.name}
                </option>
              )}
            </For>
          </select>
          <button
            type="button"
            class="board-chat-open"
            aria-expanded={boardChatOpen()}
            title={`Ask this project's agent to plan, start tasks or follow up on them${shortcutHint(SHORTCUT_ID)}`}
            onClick={() => (boardChatOpen() ? closeBoardChat() : openBoardChat())}
          >
            <span>Ask Project chat…</span>
            <Show when={shortcutLabel()}>{(label) => <kbd>{label()}</kbd>}</Show>
          </button>
          <span
            class="board-chat-status"
            classList={{ [`state-${getTaskAttentionState(kanbanAgentTaskId(projectId()))}`]: true }}
            title={chatStatus(projectId())}
          >
            {chatStatus(projectId())}
          </span>
        </div>
      )}
    </Show>
  );
}

/** Over the lanes, above the bar: the bar's project's Project chat, as on Plan. */
export function BoardChatPanel() {
  return (
    <Show when={boardChatOpen() && boardChatProjectId()}>
      {(projectId) => (
        <Show when={store.projects.find((p) => p.id === projectId())} keyed>
          {(project) => <BoardChatSheet project={project} />}
        </Show>
      )}
    </Show>
  );
}

function BoardChatSheet(props: { project: Project }) {
  const pane: AgentPaneState = {
    open: () => true,
    setOpen: (open) => {
      if (!open) closeBoardChat();
    },
  };
  const projectId = untrack(() => props.project.id);
  function onKeyDown(e: KeyboardEvent) {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    // Escape in the terminal or a field belongs to them.
    if ((e.target as HTMLElement).closest('.xterm, input, textarea, select, [contenteditable]'))
      return;
    // Handled: the app's own Escape would leave the board as well.
    e.preventDefault();
    closeBoardChat();
  }
  return (
    <div class="board-chat-sheet" onKeyDown={onKeyDown}>
      <ProjectChatPane
        project={props.project}
        agentPane={pane}
        hint={
          <>
            {props.project.name}: plans with you, starts and follows its tasks.{' '}
            <button
              type="button"
              class="board-chat-plan"
              onClick={() => {
                closeBoardChat();
                openKanban(projectId);
              }}
            >
              Open Plan
            </button>
          </>
        }
      />
    </div>
  );
}

/**
 * Projects with proposals waiting, among those the project filter shows; the
 * panel's chat shows its own above its prompt box.
 */
function proposingProjects(): string[] {
  const filter = taskProjectFilter();
  return boardChatProjects()
    .filter(
      (p) =>
        (!filter || filter === p.id) &&
        !boardChatShows(p.id) &&
        taskProposals(kanbanAgentTaskId(p.id)).length,
    )
    .map((p) => p.id);
}

/**
 * Tasks Project chat proposed while the user confirms tasks first, from every
 * project the filter shows; shown only while one waits. The cards are the
 * chat tray's own, so Start, Edit first and Dismiss behave as on Plan.
 */
export function ProposedLane() {
  const count = () =>
    proposingProjects().reduce((n, id) => n + taskProposals(kanbanAgentTaskId(id)).length, 0);
  return (
    <Show when={proposingProjects().length > 0}>
      <BoardLane
        class="lane-proposed"
        aria-labelledby="task-board-lane-proposed"
        headingId="task-board-lane-proposed"
        title="Proposed"
        count={count()}
      >
        <For each={proposingProjects()}>
          {(projectId) => (
            <li class="board-chat-proposals">
              <BoardProjectLabel projectId={projectId} />
              <TaskProposalCards creatorTaskId={kanbanAgentTaskId(projectId)} />
            </li>
          )}
        </For>
      </BoardLane>
    </Show>
  );
}

/** Needs you cards for Project chats that wait on the user or stopped with an error. */
export function ProjectChatAskCards(props: { query: string }) {
  return (
    <For each={boardChatAsks(props.query)}>
      {(ask) => (
        <li
          class={`task-board-card state-${ask.state}`}
          data-board-card={`project-chat:${ask.projectId}`}
        >
          <button
            type="button"
            class="task-board-title"
            title="Open this Project chat"
            onClick={() => openBoardChat(ask.projectId)}
          >
            <TaskGlyph taskId={kanbanAgentTaskId(ask.projectId)} />
            <span class="task-board-name">Project chat</span>
          </button>
          <p class="task-board-meta">
            <BoardProjectLabel projectId={ask.projectId} />
          </p>
          <p class="task-board-ask">
            <span class="task-board-ask-label">
              {ask.state === 'error' ? 'Stopped with an error' : 'Asks you something'}
            </span>
            <button
              type="button"
              class="task-board-act"
              onClick={() => openBoardChat(ask.projectId)}
            >
              {ask.state === 'error' ? 'Open' : 'Answer'}
            </button>
          </p>
        </li>
      )}
    </For>
  );
}

/** Whether the Board shows Project chat cards, so it is not empty without tasks. */
export function boardHasProjectChatCards(query: string): boolean {
  return boardChatAsks(query).length > 0 || proposingProjects().length > 0;
}
