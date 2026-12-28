import { For, Show, createSignal } from 'solid-js';
import { closeDocumentWorkspace, openDocumentWorkspace } from '../documents/store';
import { docWorkLabel } from '../documents/doc-status';
import { documentTaskFor } from '../documents/document-task';
import { documentAgentTaskId } from '../documents/task-id';
import { store } from '../store/core';
import { setActiveTask } from '../store/navigation';
import { isDocumentProject, isProjectMissing } from '../store/projects';
import { isAgentIdle } from '../store/taskStatus';
import { closeTerminal } from '../store/terminals';
import type { Project, Terminal } from '../store/types';
import { BoardLane } from './board/BoardLane';
import { CardAnswers, createCardQuestion, pressAnswerKey, questionText } from './board/CardAnswers';
import { createCardMenu } from './board/card-menu';
import { openBesideBoard } from '../store/board-side-panel';
import { AskRow, TaskLine } from './board/TaskStatus';
import type { MoreMenuItem } from './chat/MoreMenu';
import { DocStatusGlyph, heldDocState } from './DocStatusGlyph';
import { CloseIcon, MinusIcon, TerminalIcon } from './icons';
import { openPromptPeek } from './PromptPeek';
import { holdWorking } from '../store/task-board-hold';

/** Open standalone terminals in sidebar order, matching the board search. */
export function boardTerminals(query: string): Terminal[] {
  const needle = query.trim().toLowerCase();
  return store.taskOrder
    .map((id) => store.terminals[id])
    .filter((terminal): terminal is Terminal => terminal !== undefined)
    .filter((terminal) => !terminal.closingStatus && terminal.name.toLowerCase().includes(needle));
}

/** The open document workspace, matching the board search; a minimized one stays in the sidebar or under Documents. */
export function boardDocs(query: string): Project[] {
  if (!store.documentWorkspacesEnabled) return [];
  const needle = query.trim().toLowerCase();
  return store.projects.filter(
    (project) =>
      project.id === store.activeDocumentProjectId &&
      isDocumentProject(project) &&
      !isProjectMissing(project.id) &&
      project.name.toLowerCase().includes(needle),
  );
}

/** Whether the terminal printed lately, smoothed over short pauses like a task. */
function isRunning(terminal: Terminal): boolean {
  const state = isAgentIdle(terminal.agentId) ? 'idle' : 'active';
  return holdWorking(terminal.id, state) === 'active';
}

/** Shows the terminal in the board's side panel, as a task card does. */
function openTerminalBeside(terminalId: string, otherSide = false): void {
  openBesideBoard(() => setActiveTask(terminalId), otherSide);
}

/** Open, and open with the side panel moved across, as a task card's menu offers. */
function openItems(id: string, open: (id: string, otherSide?: boolean) => void): MoreMenuItem[] {
  return [
    { label: 'Open', run: () => open(id) },
    {
      label: `Open on the ${store.boardSidePanelLeft ? 'right' : 'left'}`,
      run: () => open(id, true),
    },
  ];
}

/** A plain terminal's card: lighter than a task's, with only its name and state. */
function TerminalBoardCard(props: { terminal: Terminal }) {
  const shown = () => store.boardPeek && store.activeTaskId === props.terminal.id;
  const menu = createCardMenu({
    label: () => `Terminal ${props.terminal.name}`,
    items: () => [
      ...openItems(props.terminal.id, openTerminalBeside),
      {
        label: 'Close',
        icon: <CloseIcon size={14} />,
        run: () => void closeTerminal(props.terminal.id),
      },
    ],
  });
  return (
    <li
      class="task-board-card task-board-terminal-card"
      classList={{ shown: shown() }}
      data-board-card={props.terminal.id}
      data-board-task-id={props.terminal.id}
      onContextMenu={(event) => menu.onContextMenu(event)}
    >
      <button
        type="button"
        class="task-board-title"
        aria-current={shown() ? 'true' : undefined}
        title={props.terminal.name}
        onClick={() => openTerminalBeside(props.terminal.id)}
      >
        <span class="task-board-glyph" aria-hidden="true">
          <TerminalIcon size={12} />
        </span>
        <span class="task-board-name">{props.terminal.name}</span>
      </button>
      <p class="task-board-meta">{isRunning(props.terminal) ? 'Running' : 'Idle'}</p>
      <menu.Menu />
    </li>
  );
}

/** Shows the document workspace in the board's side panel, as a terminal card does. */
function openDocBeside(projectId: string, otherSide = false): void {
  openBesideBoard(() => void openDocumentWorkspace(projectId, { fullPage: false }), otherSide);
}

/**
 * The open document workspace's card: its name and state, and the agent's
 * question with its choices while it asks; Minimize takes it off the board.
 */
function DocBoardCard(props: { project: Project }) {
  const taskId = () => documentAgentTaskId(props.project.id);
  const shown = () => store.boardPeek && store.activeTaskId === taskId();
  const state = () => heldDocState(props.project.id);
  const asking = () => state() === 'needs_input';
  // The document has no agent of its own: the question is its task's.
  const agentTaskId = () => documentTaskFor(props.project)?.id ?? '';
  const answers = createCardQuestion(agentTaskId, asking);
  const [whole, setWhole] = createSignal(false);
  let cardEl: HTMLLIElement | undefined;
  const menu = createCardMenu({
    label: () => `Document ${props.project.name}`,
    items: () => [
      ...openItems(props.project.id, openDocBeside),
      {
        label: 'Minimize',
        icon: <MinusIcon size={14} />,
        // As the workspace's own Minimize, which also decides what the side panel shows next.
        run: closeDocumentWorkspace,
      },
    ],
  });
  return (
    <li
      ref={cardEl}
      class="task-board-card task-board-terminal-card task-board-doc-card"
      classList={{ shown: shown() }}
      data-board-card={taskId()}
      data-board-task-id={taskId()}
      onContextMenu={(event) => menu.onContextMenu(event)}
      onKeyDown={(event) => answers() && pressAnswerKey(event, cardEl)}
    >
      <button
        type="button"
        class="task-board-title"
        aria-current={shown() ? 'true' : undefined}
        title={props.project.name}
        onClick={() => openDocBeside(props.project.id)}
      >
        <span class="task-board-glyph" aria-hidden="true">
          <DocStatusGlyph state={state()} />
        </span>
        <span class="task-board-name">{props.project.name}</span>
      </button>
      <p class="task-board-meta">{docWorkLabel(state())}</p>
      <Show when={answers()}>
        {(a) => (
          <>
            <TaskLine
              text={questionText(a().menu)}
              classList={{ question: true }}
              onQuestionFit={setWhole}
            />
            <CardAnswers
              target={a().target}
              menu={a().menu}
              whole={whole()}
              onPeek={(anchor, reply) => openPromptPeek(agentTaskId(), anchor, reply)}
            />
          </>
        )}
      </Show>
      {/* A question with no choices on screen is answered in the document's own panel. */}
      <Show when={asking() && !answers()}>
        <AskRow
          label="The agent asks you"
          action="Answer"
          onAct={() => openDocBeside(props.project.id)}
        />
      </Show>
      <menu.Menu />
    </li>
  );
}

/** Names the lane by what is open; a search leaves it as is so the title never jumps while typing. */
function laneTitle(hasTerminals: boolean, hasDocs: boolean): string {
  if (hasTerminals && hasDocs) return 'Terminals & docs';
  return hasDocs ? 'Docs' : 'Terminals';
}

/**
 * Standalone terminals and the open document workspace, in a lane of their own
 * past the task lanes: neither ever needs you, and printing is too weak a signal
 * to sort a shell by, so they stay out of the lanes that do. Shown while any
 * terminal or document workspace is open; filtering never hides it.
 */
export function TerminalsLane(props: { terminals: Terminal[]; docs: Project[] }) {
  const title = () => laneTitle(boardTerminals('').length > 0, boardDocs('').length > 0);
  return (
    <Show when={boardTerminals('').length > 0 || boardDocs('').length > 0}>
      <BoardLane
        class="lane-terminals"
        aria-labelledby="task-board-lane-terminals"
        headingId="task-board-lane-terminals"
        title={title()}
        count={props.terminals.length + props.docs.length}
      >
        <For each={props.terminals}>{(terminal) => <TerminalBoardCard terminal={terminal} />}</For>
        <For each={props.docs}>{(project) => <DocBoardCard project={project} />}</For>
      </BoardLane>
    </Show>
  );
}
