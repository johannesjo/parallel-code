// Whether Project chat is already dealing with a task that failed. It hears of the failure by
// itself, so the user is only needed once it asks them, does not run, or ended the turn that
// had the report and the task still stands there failed.

import { kanbanAgentTaskId } from '../../electron/shared/project-page-agents';
import { store } from './core';
import { projectChatRelays } from './desktopNotifications';
import { projectChatDecision } from './project-chat-decision';
import { failureInHand } from './project-chat-reports';
import { getTaskAttentionState } from './taskStatus';
import type { Task } from './types';

export function projectChatTakesUp(task: Task): boolean {
  const chatId = kanbanAgentTaskId(task.projectId);
  return (
    failureInHand(task.id) &&
    projectChatRelays(task, store.tasks, store.agents) &&
    !projectChatDecision(chatId) &&
    getTaskAttentionState(chatId) !== 'needs_input'
  );
}
