// "Set up this project", from Project chat's empty conversation and its menu.

import { NOTIFICATION_ERROR_MS, showNotification } from './notification';
import {
  PROJECT_CHAT_OUTBOX_FULL,
  projectChatOutbox,
  sendToProjectChat,
} from './project-chat-send';

/** Whether a setup the user asked for still waits for Project chat. */
export function projectSetupWaits(projectId: string): boolean {
  return projectChatOutbox(projectId).some((item) => item.kind === 'setup');
}

/** Has Project chat set the project up as soon as it can take the message; once at a time. */
export function setUpProject(projectId: string): void {
  if (projectSetupWaits(projectId)) return;
  if (sendToProjectChat(projectId, { kind: 'setup' }) === 'full')
    showNotification(PROJECT_CHAT_OUTBOX_FULL, { durationMs: NOTIFICATION_ERROR_MS });
}
