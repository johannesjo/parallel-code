import { batch, createMemo, createRoot } from 'solid-js';
import { isDocumentAgentTaskId } from '../documents/task-id';
import { topDialog } from '../lib/dialog-stack';
import { withViewTransition, withoutViewTransition } from '../lib/viewTransition';
import { windowIsNarrow } from '../lib/window-size';
import { store, setStore } from './core';
import { vizSidePanelOpen } from './visualizations';

/** Whether a project page (GitHub issues or the Library) covers the task area. */
export function projectPageOpen(): boolean {
  return store.projects.some(
    (p) => p.id === store.githubIssuesProjectId || p.id === store.libraryProjectId,
  );
}

/**
 * Whether the board is on screen, showing all tasks or a project's plan
 * (`kanbanProjectId`); a project page covers it while open.
 */
export function boardShown(): boolean {
  return store.boardView && !projectPageOpen();
}

export interface CoveredBoard {
  /** The project whose plan the board showed; null for the running tasks. */
  planProjectId: string | null;
  sidePanel: boolean;
}

let coveredBoard: CoveredBoard | null = null;

/** The board focus mode was opened from, shown again on leaving; null when it was opened from tiles. */
export function boardBeforeFocus(): CoveredBoard | null {
  return coveredBoard;
}

export function setBoardBeforeFocus(board: CoveredBoard | null): void {
  coveredBoard = board;
}

/** The board that leaving focus mode should show if it is entered now: the open
 *  one, else the one that focus mode, already on, was opened from. */
export function boardToReturnTo(): CoveredBoard | null {
  if (store.boardView) return { planProjectId: store.kanbanProjectId, sidePanel: store.boardPeek };
  return store.focusMode ? coveredBoard : null;
}

/**
 * Applies a view change at once while the board is open, else as a view
 * transition. There it only opens or swaps the board's side panel, as a new-task
 * draft does, and a transition would restyle and snapshot the whole board first, a long frame.
 */
export function withViewTransitionOffBoard(update: () => void): void {
  if (store.boardView) withoutViewTransition(update);
  else withViewTransition(update);
}

/** Whether the all-tasks board shows the active task, or a new-task draft, beside it. */
export function boardSidePanelOpen(): boolean {
  return store.boardView && (store.boardPeek || store.showNewTaskPanel);
}

/** Whether the all-tasks board hides the task workspace: open, without its side
 *  panel, and with no task shown beside the Visualizations view over it. */
export function boardCoversWorkspace(): boolean {
  return store.boardView && !boardSidePanelOpen() && !vizSidePanelOpen();
}

/**
 * Which view is on screen, as one value: it changes with every move to another
 * task, page or view the title bar offers, and with nothing else.
 */
export function shownView(): string {
  return JSON.stringify([
    store.activeTaskId,
    store.focusMode,
    store.showNewTaskPanel,
    store.boardView && store.kanbanProjectId,
    store.githubIssuesProjectId,
    store.libraryProjectId,
    store.showVisualizations,
  ]);
}

/**
 * Whether a document fills the window in focus mode: checking a document needs
 * full attention, so the sidebar steps aside and the document reads as a dialog.
 * Side panels and project pages keep their own layout.
 */
export function documentFocused(): boolean {
  return (
    store.focusMode &&
    store.activeDocumentProjectId !== null &&
    isDocumentAgentTaskId(store.activeTaskId) &&
    !store.showNewTaskPanel &&
    !store.boardView &&
    !projectPageOpen() &&
    !vizSidePanelOpen()
  );
}

/**
 * Whether the window is too narrow for the sidebar. One that gets narrow under a dialog counts
 * once the dialog is closed: the sidebar may hold it, and would take what is typed in it along.
 */
export const sidebarLacksRoom = createRoot(() => {
  const lacksRoom = createMemo<boolean>(
    (lacked) => windowIsNarrow() && (lacked || topDialog() === null),
    false,
  );
  return lacksRoom;
});

/** Whether the sidebar is switched on: a narrow window hides it until the user opens it there. */
export function sidebarOpen(): boolean {
  return sidebarLacksRoom() ? store.sidebarInNarrowWindow : store.sidebarVisible;
}

/** Whether the sidebar is on screen: a focused document hides it without changing the setting. */
export function sidebarShown(): boolean {
  return sidebarOpen() && !documentFocused();
}

/** Opens the board's side panel; the task to show is whichever becomes active. */
export function openBoardSidePanel(): void {
  setStore('boardPeek', true);
}

export function closeBoardSidePanel(): void {
  setStore('boardPeek', false);
}

/**
 * Closes the side panel showing a task that is leaving, as its own view change;
 * the card shows the teardown. Left to the task's removal, the board would
 * widen, and could unstack its lanes, in the frame its card goes.
 */
export function releaseBoardSidePanel(taskId: string): void {
  if (!store.boardView || !store.boardPeek || store.activeTaskId !== taskId) return;
  // At once, as the side panel's other changes: a transition snapshots the whole board first.
  withoutViewTransition(() => {
    // After queued transition updates: one may have opened another task beside the board.
    if (store.activeTaskId === taskId) closeBoardSidePanel();
  });
}

/** Moves the side panel to the board's other side; the choice persists. */
export function toggleBoardSidePanelSide(): void {
  setStore('boardSidePanelLeft', !store.boardSidePanelLeft);
}

/** The arrow key that leads from the side panel towards the board beside it. */
export function towardBoard(): 'left' | 'right' {
  return store.boardSidePanelLeft ? 'right' : 'left';
}

/** Closes the board; it opens again on all tasks, not on the plan it showed. */
export function closeBoard(): void {
  batch(() => {
    setStore('boardView', false);
    setStore('boardPeek', false);
    setStore('kanbanProjectId', null);
  });
}

/**
 * Closes whichever page (GitHub issues or the board) covers the task area.
 * Every path that shows a task or another workspace calls this, so a new page
 * type only has to be added here. The board, all tasks or a plan, stays while
 * its side panel is open, or with `keepBoard`: the task or draft then shows in
 * that panel.
 */
export function closeProjectPages(opts: { keepBoard?: boolean } = {}): void {
  // Focus mode kept on beneath the board shows once the board closes.
  const board = boardToReturnTo();
  batch(() => {
    setStore('githubIssuesProjectId', null);
    setStore('libraryProjectId', null);
    if (opts.keepBoard || boardSidePanelOpen()) return;
    if (store.focusMode) coveredBoard = board;
    closeBoard();
  });
}
