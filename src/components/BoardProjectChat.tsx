import './board-project-chat.css';
import { For, Show, untrack } from 'solid-js';
import { kanbanAgentTaskId } from '../documents/task-id';
import {
  boardChatAsks,
  boardChatOpen,
  boardChatProjectId,
  boardChatProjects,
  boardChatShows,
  closeBoardChat,
  openBoardChat,
} from '../store/board-chat';
import { store } from '../store/core';
import { getProject } from '../store/projects';
import { openKanban } from '../store/kanban';
import { projectChatDecision } from '../store/project-chat-decision';
import { taskProposals } from '../store/task-proposals';
import { taskProjectFilter } from '../store/task-project-filter';
import type { Project } from '../store/types';
import { BoardLane } from './board/BoardLane';
import { TaskGlyph } from './board/TaskStatus';
import type { AgentPaneState } from './GitHubAgentPane';
import { ProjectChatPane } from './ProjectChatHost';
import { BoardProjectLabel } from './TaskBoardCard';
import { TaskProposalCards } from './TaskSuggestionCards';

/** Over the lanes: the Board's chosen project's Project chat, as on Plan. */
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
              <BoardProjectLabel projectId={projectId} tooltip />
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
            // The title's click area covers the card, so this names the project the label may
            // cut, and the decision Project chat flagged.
            title={[
              'Open this Project chat',
              getProject(ask.projectId)?.name,
              projectChatDecision(kanbanAgentTaskId(ask.projectId))?.question,
            ]
              .filter(Boolean)
              .join('\n')}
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
