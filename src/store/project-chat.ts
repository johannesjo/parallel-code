// Project chat in the renderer: a project's choices for it, whether Plan shows
// it, and how other places open it. Project chat is the Plan page's planning
// agent (`kanbanAgentTaskId`), a hidden task in the project checkout that can
// start tasks and follow up on them; see `coordinatorFollows`.

import { batch } from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import { kanbanAgentTaskId } from '../documents/task-id';
import { invoke } from '../lib/ipc';
import {
  withProjectChatSetting,
  type ProjectChatSetting,
  type ProjectChatSettings,
} from '../lib/project-chat';
import { boardChatShows, openBoardChat, runningBoardShown, toggleBoardChat } from './board-chat';
import { setStore, store } from './core';
import { delegationRequest } from './delegation';
import { triggerFocus } from './focused-panel';
import { openKanban, planViewProjectId } from './kanban';
import { chatIsTab, chatTabShown, openLibrary, showChatTab } from './library-page';
import { errMessage } from '../lib/log';
import { showNotification, type NotificationAction } from './notification';
import { askForProjectChat, projectChatOpenOnPage } from './project-page-chat';
import { boardShown, boardSidePanelOpen, closeBoardSidePanel } from './project-pages';
import { delegationPolicy, isPlannableProject, onlyPlannableProjectId } from './projects';
import { uncover } from './uncover';
import { toggleVisualizations } from './visualizations';

export function projectChatSettings(projectId: string): ProjectChatSettings {
  return store.projects.find((p) => p.id === projectId)?.projectChat ?? {};
}

/** Turns one of the project's Project chat choices on or off; autosave keeps it. */
export function setProjectChatSetting(
  projectId: string,
  key: ProjectChatSetting,
  on: boolean,
): void {
  const index = store.projects.findIndex((p) => p.id === projectId);
  if (index < 0) return;
  // Set from the project, which replaces the object: setting it at its own path
  // would merge, keeping a choice turned off.
  setStore('projects', index, {
    projectChat: withProjectChatSetting(store.projects[index].projectChat, key, on),
  });
}

/**
 * Turns confirming the tasks Project chat creates unasked on or off. The main process
 * goes by it too, so the change takes effect there before the menu shows it.
 */
export async function setProjectChatConfirmTasks(projectId: string, on: boolean): Promise<void> {
  const project = store.projects.find((p) => p.id === projectId);
  if (!project) return;
  await delegationRequest({
    action: 'projectPolicy',
    policy: { ...delegationPolicy(project), confirmTasks: on },
  });
  setProjectChatSetting(projectId, 'confirmTasks', on);
}

/** `setProjectChatConfirmTasks` for a click: a refusal is shown, not thrown. */
export function changeProjectChatConfirmTasks(projectId: string, on: boolean): void {
  setProjectChatConfirmTasks(projectId, on).catch((error: unknown) =>
    showNotification(`Could not change confirming tasks: ${errMessage(error)}`, { tone: 'error' }),
  );
}

/**
 * Lets Codex's automatic review answer what Codex asks, or has it ask the user again: in
 * Project chat from its next message, or in a terminal from its next start, and in the
 * tasks it starts from now on.
 */
export async function setProjectChatAutoReview(projectId: string, on: boolean): Promise<void> {
  const taskId = kanbanAgentTaskId(projectId);
  const agentId = store.tasks[taskId]?.agentIds[0];
  if (agentId) {
    await invoke(IPC.AgentChat, { action: 'setAutoReview', agentId, autoReview: on });
    setStore('tasks', taskId, 'codexAutoReview', on);
  }
  setProjectChatSetting(projectId, 'codexAutoReview', on);
}

/** `setProjectChatAutoReview` for a click: a failure is shown, not thrown. */
export function changeProjectChatAutoReview(projectId: string, on: boolean): void {
  setProjectChatAutoReview(projectId, on).catch((error: unknown) =>
    showNotification(`Could not change who answers Codex: ${errMessage(error)}`, {
      tone: 'error',
    }),
  );
}

/**
 * Whether the task came from one of Project chat's proposal cards, which the
 * user started, or from its line, rather than from Project chat just now.
 */
export function startedFromProjectChatCard(projectId: string, taskId: string): boolean {
  const cards = store.tasks[kanbanAgentTaskId(projectId)]?.taskSuggestions ?? [];
  return cards.some((card) => card.startedTaskId === taskId);
}

/** The open tasks Project chat created, not ones the user handed it. */
export function projectChatCreatedTaskIds(projectId: string): string[] {
  const chatTaskId = kanbanAgentTaskId(projectId);
  return Object.values(store.tasks)
    .filter(
      (task) =>
        task.projectId === projectId && task.createdByTaskId === chatTaskId && !task.closingStatus,
    )
    .map((task) => task.id);
}

/**
 * Whether Plan shows Project chat beside the board: unless the user closed it
 * there. A task or draft beside the board takes its place while it is open,
 * which is not the user closing it, so the chat comes back afterwards.
 */
export function projectChatOpenOnPlan(projectId: string): boolean {
  return projectChatSettings(projectId).closed !== true && !boardSidePanelOpen();
}

/** The user's own choice on Plan: the toggle, the close button or the scrim. */
export function setProjectChatClosed(projectId: string, closed: boolean): void {
  setProjectChatSetting(projectId, 'closed', closed);
}

/** Whether Plan shows the project with Project chat open. */
function projectChatShownOnPlan(projectId: string): boolean {
  return store.kanbanProjectId === projectId && boardShown() && projectChatOpenOnPlan(projectId);
}

/**
 * Shows or hides Project chat on the project page; showing it the first time starts it.
 * Hiding it also closes the task beside it, so the page is back in its place.
 */
export function setProjectChatOpenOnPage(projectId: string, open: boolean): void {
  batch(() => {
    setProjectChatSetting(projectId, 'closedOnPage', !open);
    if (open) askForProjectChat(projectId);
    else setStore('projects', (p) => p.id === projectId, 'projectChatThreadTaskId', undefined);
  });
}

/** Whether the project page on screen has Project chat, beside the page or as a tab. */
function projectChatShownOnPage(projectId: string): boolean {
  return store.libraryProjectId === projectId && projectChatOpenOnPage(projectId);
}

/** Whether Project chat is on screen now: on Plan, the project page or the Board's chat panel. */
export function projectChatOnScreen(projectId: string): boolean {
  return (
    projectChatShownOnPlan(projectId) ||
    (projectChatShownOnPage(projectId) && (!chatIsTab() || chatTabShown())) ||
    boardChatShows(projectId)
  );
}

const promptKey = (projectId: string) => `${kanbanAgentTaskId(projectId)}:prompt`;

/**
 * Opens the project's Plan with Project chat showing and its prompt box
 * focused. A task shown beside the board gives the chat its place; an open
 * new-task draft keeps it, since closing the draft would discard what was typed.
 * On the project page it opens beside the page; on the running-tasks Board it
 * opens in the Board's chat panel, so the user stays there.
 */
export function openProjectChat(projectId: string): boolean {
  if (!isPlannableProject(projectId)) return false;
  if (runningBoardShown()) {
    openBoardChat(projectId);
    return true;
  }
  if (store.libraryProjectId === projectId) {
    showChatOnPage(projectId);
    return true;
  }
  const draftOpen = store.showNewTaskPanel;
  batch(() => {
    setProjectChatClosed(projectId, false);
    openKanban(projectId);
    if (!draftOpen) closeBoardSidePanel();
  });
  if (draftOpen) {
    showNotification('Create or close the new task first; Project chat opens in its place');
    return true;
  }
  // The prompt box registers its focus function once the pane has mounted.
  queueMicrotask(() => triggerFocus(promptKey(projectId)));
  return true;
}

/** Shows the chat on the project page that is open or just opening, with its prompt box focused. */
function showChatOnPage(projectId: string): void {
  batch(() => {
    setProjectChatOpenOnPage(projectId, true);
    showChatTab();
  });
  // The prompt box registers its focus function once the pane has mounted.
  queueMicrotask(() => triggerFocus(promptKey(projectId)));
}

/**
 * Shows a Project chat that waits on the user: where the Board or Plan on screen
 * has it, else on the project page.
 */
export function openWaitingProjectChat(projectId: string): void {
  if (!isPlannableProject(projectId)) return;
  const onPlan = store.kanbanProjectId === projectId && boardShown();
  if (!runningBoardShown() && !onPlan && store.libraryProjectId !== projectId)
    openLibrary(projectId, 'threads');
  openProjectChat(projectId);
}

/** The button of a notice about something in the project's chat. */
export const openProjectChatAction = (projectId: string): NotificationAction => ({
  label: 'Open Project chat',
  run: () => {
    // The notice lies over these, the chat would open behind them.
    toggleVisualizations(false);
    openProjectChat(projectId);
    uncover('Project chat');
  },
  available: () => isPlannableProject(projectId),
});

/**
 * The project the shortcut opens Project chat for: the project page, GitHub
 * issues or plan on screen, the selected project, the active task's, else the
 * only one there is. The plan stays set under the pages, so they come first.
 */
function projectChatTargetProjectId(): string | null {
  if (isPlannableProject(store.libraryProjectId)) return store.libraryProjectId;
  if (isPlannableProject(store.githubIssuesProjectId)) return store.githubIssuesProjectId;
  if (isPlannableProject(store.kanbanProjectId)) return store.kanbanProjectId;
  const selected = planViewProjectId();
  if (selected) return selected;
  const id = store.activeTaskId;
  const taskProject = id ? store.tasks[id]?.projectId : undefined;
  return taskProject && isPlannableProject(taskProject) ? taskProject : onlyPlannableProjectId();
}

/**
 * The shortcut: closes Project chat while Plan or the project page shows it, else
 * opens it for the project in context. The running-tasks Board opens or closes its
 * own chat panel instead.
 */
export function toggleProjectChat(): void {
  if (runningBoardShown()) {
    toggleBoardChat();
    return;
  }
  const page = store.libraryProjectId;
  if (page && projectChatShownOnPage(page) && projectChatOnScreen(page)) {
    setProjectChatOpenOnPage(page, false);
    return;
  }
  const shown = store.kanbanProjectId;
  if (shown && projectChatShownOnPlan(shown)) {
    setProjectChatClosed(shown, true);
    return;
  }
  const projectId = projectChatTargetProjectId();
  if (!projectId) {
    showNotification('Select a project or task to open its Project chat');
    return;
  }
  openProjectChat(projectId);
}
