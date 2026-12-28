import { claudeSessionUrl } from '../lib/claude-session-url';
import { matchesTaskProjectFilter } from './task-project-filter';
import { batch } from 'solid-js';
import { documentAgentTaskId, isProjectPageAgentTaskId } from '../documents/task-id';
import { store, setStore } from './core';
import { markTaskOpened } from './opened-tasks';
import { info as logInfo } from '../lib/log';
import {
  getTaskFocusedPanel,
  scheduleTaskFocus,
  setTaskFocusedPanel,
  triggerFocus,
} from './focused-panel';
import { showNotification } from './notification';
import { isPlannableProject, pickAndAddProject } from './projects';
import { matchProject, reorderTaskInTileOrder } from './tasks';
import { closeProjectPages, openBoardSidePanel } from './project-pages';
import { effectiveAgentId } from './agent-select';
import { projectThreadId, shownProjectId } from './project-thread-view';
import { moveOpenDraft, restoreFailedDraft, setOpenDraftAside } from './task-creation';
import { computeTileOrder, reorderBlock } from './sidebar-order';

const AI_TERMINAL_PREFIX = 'ai-terminal:';

function focusedAgentIdForTask(taskId: string, agentIds: string[]): string | null {
  const panel = store.focusedPanel[taskId];
  if (!panel?.startsWith(AI_TERMINAL_PREFIX)) return null;
  const agentId = panel.slice(AI_TERMINAL_PREFIX.length);
  return agentIds.includes(agentId) ? agentId : null;
}

function selectedAgentIdForTask(task: {
  agentIds: string[];
  selectedAgentId?: string;
}): string | null {
  return task.selectedAgentId && task.agentIds.includes(task.selectedAgentId)
    ? task.selectedAgentId
    : null;
}

/** Visible tile order; the single document workspace follows coding tasks. */
export function openPanelOrder(): string[] {
  const taskOrder = computeTileOrder();
  return store.activeDocumentProjectId
    ? [...taskOrder, documentAgentTaskId(store.activeDocumentProjectId)]
    : taskOrder;
}

/** Display name of an open item: a task, a terminal or the document workspace. */
export function openItemName(id: string): string {
  const documentProjectId = store.activeDocumentProjectId;
  return (
    (documentProjectId && id === documentAgentTaskId(documentProjectId)
      ? store.projects.find((p) => p.id === documentProjectId)?.name
      : undefined) ??
    store.tasks[id]?.name ??
    store.terminals[id]?.name ??
    'Open item'
  );
}

interface ActivateOptions {
  /** Selects the task without opening the board's side panel, for a task the user did not pick. */
  behindBoard?: boolean;
  /** Keeps Plan or the project page too: the task shows to its right. */
  besidePage?: boolean;
}

/** Sets an open new-task draft aside; it returns on the next New task. */
export function putDraftAside(): void {
  if (!store.showNewTaskPanel) return;
  setOpenDraftAside();
  toggleNewTaskPanel(false);
}

/**
 * Shows a task, terminal or the open document. The board is the layer below:
 * while it is open, also under a project page, the item shows in its side panel.
 * Only leaving the board itself (Escape, the view toggle, focus mode) closes it.
 */
export function setActiveTask(id: string, opts: ActivateOptions = {}): void {
  // At once, or the side panel would first show the task that was active before.
  batch(() => activate(id, opts));
}

function activate(id: string, opts: ActivateOptions): void {
  // Its panel lives on the GitHub page or the board, which an active task would close.
  if (isProjectPageAgentTaskId(id)) return;
  const task = store.tasks[id];
  const terminal = store.terminals[id];
  const isDocument =
    store.activeDocumentProjectId && id === documentAgentTaskId(store.activeDocumentProjectId);
  if (!task && !terminal && !isDocument) return;
  // Activating a snoozed task returns it; the stack says which path did it.
  const snoozed =
    task?.snoozedUntilCi || task?.snoozedUntilTaskId || task?.snoozedUntil !== undefined;
  if (snoozed && store.activeTaskId !== id) {
    logInfo('background-tasks', 'activating snoozed task', {
      taskId: id,
      stack: new Error().stack,
    });
  }
  // A task already open beside Project chat is activated again by every click
  // in it; that must not close the page around it.
  if (!opts.besidePage && projectThreadId() !== id) {
    // Beside a page the filter stays: it names the page's project, not the task's.
    if (!isDocument && !matchesTaskProjectFilter(id)) {
      // As in setTaskProjectFilter: all projects have no plan, so the Board shows instead.
      setStore({ taskProjectFilter: null, kanbanProjectId: null });
    }
    // Restoring a minimized task has dropped the filter already, but not another project's plan.
    if (task && !store.taskProjectFilter && task.projectId !== store.kanbanProjectId) {
      setStore('kanbanProjectId', null);
    }
    closeProjectPages({ keepBoard: true });
    if (store.boardView && !opts.behindBoard) {
      // The draft would hold the side panel, except beside Visualizations, which shows the task over it.
      if (!(store.showVisualizations && store.vizSidePanel)) putDraftAside();
      openBoardSidePanel();
    }
  }
  setStore('newTaskPanelFocused', false);
  setStore('placeholderFocused', false);
  let activeAgentId: string | null = null;
  if (task) {
    activeAgentId =
      focusedAgentIdForTask(id, task.agentIds) ??
      selectedAgentIdForTask(task) ??
      (store.activeAgentId && task.agentIds.includes(store.activeAgentId)
        ? store.activeAgentId
        : (task.agentIds[0] ?? null));
    if (activeAgentId) setStore('tasks', id, 'selectedAgentId', activeAgentId);
  }
  setStore('activeTaskId', id);
  setStore('activeAgentId', activeAgentId);
  markTaskOpened(id);
}

/** Makes a task the active one behind a page that stays open. Nobody sees it yet,
 *  so unlike `setActiveTask` this does not count it as opened. */
export function selectBehindPage(id: string | null): void {
  const task = id ? store.tasks[id] : undefined;
  setStore('activeTaskId', id);
  setStore('activeAgentId', task ? effectiveAgentId(task) : null);
}

/** Activate a task from a click or tap into its column. Unlike `setActiveTask`,
 *  which keyboard jumps share, this also takes focus away from the sidebar. */
export function activateTaskFromPointer(id: string): void {
  const leavingSidebar = store.sidebarFocused;
  const wasActive = store.activeTaskId === id;
  batch(() => {
    setActiveTask(id);
    // Only when the id was one setActiveTask accepted.
    if (store.activeTaskId === id) setStore('sidebarFocused', false);
  });
  // A column that was already active re-runs none of its focus effects, so
  // nothing else would move DOM focus back into it.
  if (leavingSidebar && wasActive && store.activeTaskId === id) {
    scheduleTaskFocus(id, getTaskFocusedPanel(id));
  }
}

export function setActiveAgent(agentId: string): void {
  setStore('activeAgentId', agentId);
  const taskId = store.activeTaskId;
  const task = taskId ? store.tasks[taskId] : undefined;
  if (task?.agentIds.includes(agentId)) {
    setStore('tasks', taskId as string, 'selectedAgentId', agentId);
  }
}

export function moveActiveTask(direction: 'left' | 'right'): void {
  if (store.newTaskPanelFocused) return;
  const { activeTaskId } = store;
  if (!activeTaskId) return;
  const visibleOrder = computeTileOrder();
  if (visibleOrder.length < 2) return;
  if (!visibleOrder.includes(activeTaskId)) return;
  // A coordinator moves with its children, so step past the whole block.
  const block = new Set(reorderBlock(activeTaskId));
  const members = visibleOrder.filter((id) => block.has(id));
  const neighbor =
    direction === 'left'
      ? visibleOrder[visibleOrder.indexOf(members[0] ?? activeTaskId) - 1]
      : visibleOrder[visibleOrder.indexOf(members.at(-1) ?? activeTaskId) + 1];
  if (!neighbor) return;
  // Step past the neighbour's whole block too, not into it.
  const neighborBlock = new Set(reorderBlock(neighbor));
  const span = visibleOrder.filter((id) => neighborBlock.has(id));
  const anchor = (direction === 'left' ? span[0] : span.at(-1)) ?? neighbor;
  const withoutMoved = visibleOrder.filter((id) => id !== activeTaskId);
  const target = withoutMoved.indexOf(anchor) + (direction === 'left' ? 0 : 1);
  reorderTaskInTileOrder(activeTaskId, target);
  // Re-focus the moved task and scroll it into view (DOM node move loses focus)
  setTaskFocusedPanel(activeTaskId, getTaskFocusedPanel(activeTaskId));
}

export function jumpToTask(index: number): void {
  // Index against visible panels so Cmd+N matches the left-to-right tile order
  // shown in the main area. Unlike Cmd+Left/Right, it can pick a snoozed tile.
  const id = openPanelOrder()[index];
  if (!id) return;
  setActiveTask(id);
  if (store.sidebarFocused) {
    setStore('sidebarFocusedTaskId', id);
    setStore('sidebarFocusedProjectId', null);
    triggerFocus('sidebar');
  }
}

export function toggleNewTaskPanel(show?: boolean): void {
  const shouldShow = show ?? !store.showNewTaskPanel;
  if (shouldShow && store.projects.length === 0) {
    showNotification('Add a project first');
    pickAndAddProject();
    return;
  }
  if (shouldShow) {
    if (!store.showNewTaskPanel) restoreFailedDraft();
    // On the board the draft opens in its side panel.
    closeProjectPages({ keepBoard: true });
    setStore('sidebarFocused', false);
    setStore('placeholderFocused', false);
  } else {
    setStore('newTaskPanelFocused', false);
    setStore('newTaskDropUrl', null);
    setStore('newTaskPrefillPrompt', null);
  }
  setStore('showNewTaskPanel', shouldShow);
  if (shouldShow) triggerFocus('new-task');
}

/**
 * Reopens the new-task form for a web session that `claude --teleport` refused
 * because it belongs to another repository. Preselects the project whose folder
 * matches that repository, or none so the user picks one.
 */
export function retryTeleportInRepo(sessionId: string, repo: string): void {
  openTeleportTask(sessionId, matchProject(repo));
}

/**
 * Opens the new-task form to continue a web session in a task of its own, on
 * `projectId` (null lets the user pick): the new worktree teleports it
 * (`claude --teleport`), so the session's branch is never checked out under an
 * agent that is still running.
 */
export function openTeleportTask(sessionId: string, projectId: string | null): void {
  // Cleared first so an open panel still holding this link applies the project.
  setStore({ lastTeleportProjectId: projectId, newTaskDropUrl: null });
  setStore('newTaskDropUrl', claudeSessionUrl(sessionId));
  toggleNewTaskPanel(true);
}

/** What a start that would replace an open task draft tells the user instead. */
export const DRAFT_OPEN_MESSAGE = 'Finish or dismiss your open task draft before starting another';

/**
 * Opens the new-task form filled in with `prompt`, on `projectId` or, with
 * null, the form's usual project. A form that is already open is shown with
 * its own draft and project, as with the other prefilled starts, and the
 * result is false.
 */
export function openNewTaskDraft(draft: {
  prompt: string;
  projectId: string | null;
  documentProjectId?: string;
}): boolean {
  const fresh = !store.showNewTaskPanel;
  // Without a project no form opens, and a prefill left behind would fill the next one.
  if (fresh && store.projects.length > 0) {
    setStore('newTaskDropUrl', null);
    // An empty name lets the model name the task from the prompt.
    setStore('newTaskPrefillPrompt', { ...draft, name: '' });
  }
  toggleNewTaskPanel(true);
  return fresh;
}

/**
 * Opens a blank new-task form for the project. A form that is already open
 * keeps what was typed and switches to the project, as its project field would.
 */
export function startProjectTask(projectId: string): void {
  if (openNewTaskDraft({ prompt: '', projectId })) return;
  if (!moveOpenDraft(projectId)) showNotification(DRAFT_OPEN_MESSAGE);
}

/**
 * Selects the project whose tasks show. On a plan this switches to the new
 * project's plan; all projects, or one without a plan, show the running tasks.
 */
export function setTaskProjectFilter(projectId: string | null): void {
  batch(() => {
    setStore('taskProjectFilter', projectId);
    if (store.kanbanProjectId && store.kanbanProjectId !== projectId) {
      setStore('kanbanProjectId', isPlannableProject(projectId) ? projectId : null);
    }
    setStore('sidebarFocusedTaskId', null);
    const { activeTaskId } = store;
    if (activeTaskId && openPanelOrder().includes(activeTaskId)) return;
    // The task beside the chosen project's page may belong to another project.
    if (activeTaskId && activeTaskId === projectThreadId() && projectId === shownProjectId())
      return;
    const nextId = openPanelOrder()[0];
    // Choosing the project whose page is open must not close that page, and
    // narrowing the board's cards must not close the board.
    const onItsPage = projectId !== null && projectId === store.libraryProjectId;
    if (!nextId || onItsPage) selectBehindPage(nextId ?? null);
    else setActiveTask(nextId, { behindBoard: true });
  });
}
