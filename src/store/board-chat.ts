// Project chat on the running-tasks Board: its shortcut or a Needs you card
// opens one project's chat in a panel over the lanes. The Board shows every
// project, so it picks whose chat: the one last opened under the current project
// filter, else the filtered project, else the last one opened, else the first with a chat,
// else the first.
// Not saved: a restart starts from the filter again.

import { createSignal } from 'solid-js';
import { kanbanAgentTaskId } from '../documents/task-id';
import { getTaskAttentionState } from './taskStatus';
import { store } from './core';
import { triggerFocus } from './focused-panel';
import { showNotification } from './notification';
import { hasProjectChat } from './project-page-chat';
import { boardShown } from './project-pages';
import { codeProjects, isPlannableProject } from './projects';
import { taskProjectFilter } from './task-project-filter';
import type { Project } from './types';

interface Pick {
  projectId: string;
  /** The project filter when it was picked; a new filter outranks the pick. */
  filter: string | null;
}

const [picked, setPicked] = createSignal<Pick | null>(null);
const [open, setOpen] = createSignal(false);

/** Whether the running-tasks Board is on screen, not Plan or a project page. */
export function runningBoardShown(): boolean {
  return boardShown() && !store.kanbanProjectId;
}

/** The projects that have a Project chat. */
export function boardChatProjects(): Project[] {
  return codeProjects().filter((p) => isPlannableProject(p.id));
}

/** Whose Project chat the Board's panel shows; null without a code project. */
export function boardChatProjectId(): string | null {
  const filter = taskProjectFilter();
  const pick = picked();
  if (pick && pick.filter === filter && isPlannableProject(pick.projectId)) return pick.projectId;
  if (isPlannableProject(filter)) return filter;
  if (pick && isPlannableProject(pick.projectId)) return pick.projectId;
  const projects = boardChatProjects();
  return (projects.find((p) => hasProjectChat(p.id)) ?? projects[0])?.id ?? null;
}

/** Shows this project's chat in the panel, now if it is open, else when it next opens. */
export function pickBoardChatProject(projectId: string): void {
  setPicked({ projectId, filter: taskProjectFilter() });
}

/** Whether the Board shows the chat panel now. */
export function boardChatOpen(): boolean {
  return open() && runningBoardShown() && boardChatProjectId() !== null;
}

/** Whether the Board's panel shows this project's chat now. */
export function boardChatShows(projectId: string): boolean {
  return boardChatOpen() && boardChatProjectId() === projectId;
}

/** Opens the panel with the project's chat (the Board's chosen one by default) and focuses its prompt box. */
export function openBoardChat(projectId = boardChatProjectId()): void {
  if (!projectId || !isPlannableProject(projectId)) return;
  pickBoardChatProject(projectId);
  setOpen(true);
  // The prompt box registers its focus function once the panel has mounted.
  queueMicrotask(() => triggerFocus(`${kanbanAgentTaskId(projectId)}:prompt`));
}

export function closeBoardChat(): void {
  setOpen(false);
}

/** For a chat the user unlinks: closes the panel if it shows it, and no longer picks it. */
export function forgetBoardChat(projectId: string): void {
  if (boardChatShows(projectId)) closeBoardChat();
  if (picked()?.projectId === projectId) setPicked(null);
}

/** Whether the keyboard is in the chat panel, whose task is not the Board's active one. */
export function boardChatHasFocus(): boolean {
  return document.activeElement?.closest('.board-chat-sheet') instanceof Element;
}

/** The shortcut on the Board: closes the panel, or opens it for the Board's chosen project. */
export function toggleBoardChat(): void {
  if (boardChatOpen()) {
    closeBoardChat();
    return;
  }
  if (!boardChatProjectId()) {
    showNotification('Link a code project to use its Project chat');
    return;
  }
  openBoardChat();
}

/** Whether the project's Project chat waits on the user (a question or permission prompt) or
 *  stopped with an error. */
export function projectChatAsk(projectId: string): 'needs_input' | 'error' | null {
  const taskId = kanbanAgentTaskId(projectId);
  if (!store.tasks[taskId]) return null;
  const state = getTaskAttentionState(taskId);
  return state === 'needs_input' || state === 'error' ? state : null;
}

/**
 * Projects whose Project chat waits on the user or stopped with an error, among those the Board's project filter
 * and text filter show; the text matches "Project chat" or the project's name.
 * One whose chat the panel already shows is left out.
 */
export function boardChatAsks(query = ''): { projectId: string; state: 'needs_input' | 'error' }[] {
  const filter = taskProjectFilter();
  const text = query.trim().toLowerCase();
  return boardChatProjects().flatMap((p) => {
    if ((filter && filter !== p.id) || boardChatShows(p.id)) return [];
    if (text && !`project chat ${p.name}`.toLowerCase().includes(text)) return [];
    const state = projectChatAsk(p.id);
    return state ? [{ projectId: p.id, state }] : [];
  });
}

/** Test seam: forgets the pick and closes the panel. */
export function resetBoardChatState(): void {
  setPicked(null);
  setOpen(false);
}
