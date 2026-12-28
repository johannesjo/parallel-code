// Unlinking Project chat: ends the project's chat and forgets it, as if it had never been
// started. Nothing runs for it any more, and the sidebar can hide the project while it has
// no tasks. Tasks the chat started stay.

import { batch } from 'solid-js';
import { kanbanAgentTaskId } from '../../electron/shared/project-page-agents';
import { disposeHiddenAgentTask } from '../documents/agent-task';
import { errMessage, warn } from '../lib/log';
import type { ProjectSchedule } from '../lib/schedules';
import { forgetBoardChat } from './board-chat';
import { store } from './core';
import { saveState } from './persistence';
import { setProjectChatClosed, setProjectChatOpenOnPage } from './project-chat';
import { handedToProjectChat, takeTaskBack } from './project-chat-handover';
import { markProjectChatEnding } from './project-chat-host';
import { dropReports } from './project-chat-reports';
import { clearProjectChatOutbox } from './project-chat-send';
import { forgetAskedProjectChat } from './project-page-chat';
import { projectSchedules, setScheduleEnabled } from './schedules';
import { holdQueue } from './task-queue';

/** The schedules that send Project chat prompts, which unlinking turns off. */
export function projectChatSchedules(projectId: string): ProjectSchedule[] {
  return projectSchedules(projectId).filter((s) => s.enabled && s.target === 'project-chat');
}

export async function unlinkProjectChat(projectId: string): Promise<void> {
  const chatId = kanbanAgentTaskId(projectId);
  // Its line would otherwise go on starting tasks while the session ends.
  const releaseQueue = holdQueue(chatId);
  let ended = (): void => {};
  try {
    // First: an open pane starts the chat again as soon as its task is gone, and moving
    // the terminal off screen instead of removing it would resume a session that exited.
    batch(() => {
      ended = markProjectChatEnding(projectId);
      forgetBoardChat(projectId);
      setProjectChatClosed(projectId, true);
      setProjectChatOpenOnPage(projectId, false);
      for (const { id } of projectChatSchedules(projectId))
        setScheduleEnabled(projectId, id, false);
    });
    await takeTasksBack(projectId);
    await disposeHiddenAgentTask(chatId);
    // Last, with what taking the tasks back reported.
    batch(() => {
      forgetAskedProjectChat(projectId);
      dropReports(projectId);
      clearProjectChatOutbox(projectId);
    });
    void saveState();
  } finally {
    ended();
    releaseQueue();
  }
}

async function takeTasksBack(projectId: string): Promise<void> {
  const handed = Object.values(store.tasks).filter(
    (task) => task?.projectId === projectId && handedToProjectChat(task),
  );
  for (const { id } of handed)
    await takeTaskBack(id).catch((error: unknown) =>
      // The session ends either way, so the task is only still marked as handed over.
      warn('project-chat', 'Could not take a task back from Project chat', {
        taskId: id,
        error: errMessage(error),
      }),
    );
}
