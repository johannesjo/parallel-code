// Whether the project page shows Project chat beside its tasks. The chat is optional there:
// nothing starts its agent until the user asks for it. Kept apart from project-chat.ts so that
// the thread view can ask without importing navigation.

import { createSignal } from 'solid-js';
import { kanbanAgentTaskId } from '../documents/task-id';
import { projectChatSettingOn } from '../lib/project-chat';
import { store } from './core';

/** Projects whose chat the user just asked for: its task follows once the agent list is known. */
const [asked, setAsked] = createSignal<ReadonlySet<string>>(new Set());

export function askForProjectChat(projectId: string): void {
  setAsked((current) => new Set(current).add(projectId));
}

/** Whether the project has a Project chat; opening it for the first time creates one. */
export function hasProjectChat(projectId: string): boolean {
  return store.tasks[kanbanAgentTaskId(projectId)] !== undefined || asked().has(projectId);
}

/** Whether the project page shows the chat: once there is one, until the user closes it there. */
export function projectChatOpenOnPage(projectId: string): boolean {
  const settings = store.projects.find((p) => p.id === projectId)?.projectChat;
  return hasProjectChat(projectId) && !projectChatSettingOn(settings, 'closedOnPage');
}

/** Test seam: forgets the chats asked for. */
export function resetProjectPageChat(): void {
  setAsked(new Set<string>());
}
