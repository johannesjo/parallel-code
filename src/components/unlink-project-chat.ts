import { confirm } from '../lib/dialog';
import { errMessage } from '../lib/log';
import { store } from '../store/core';
import { showNotification } from '../store/notification';
import { projectChatSchedules, unlinkProjectChat } from '../store/project-chat-unlink';
import type { Project } from '../store/types';

export const UNLINK_PROJECT_CHAT_TITLE =
  'Stops Project chat for this project until you start it again';

function schedulesNote(count: number): string {
  if (count === 0) return '';
  return count === 1
    ? ' The schedule that sends it prompts is turned off.'
    : ` The ${count} schedules that send it prompts are turned off.`;
}

/** Else unlinking the project in use looks as if it had not worked. */
function sidebarNote(): string {
  return store.sidebarHidesIdleProjects
    ? ' The sidebar hides the project while it has no tasks, once you move on to another project.'
    : '';
}

/** Asks first: the session ends, and what waits in it is lost. */
export async function confirmUnlinkProjectChat(project: Project): Promise<void> {
  const schedules = projectChatSchedules(project.id).length;
  const ok = await confirm(
    `Its session ends, even mid-turn, and does not start again by itself. Messages that still wait there are dropped; its task proposals and tasks in line become ideas on the Board.${schedulesNote(schedules)} Tasks it started stay open.${sidebarNote()} You can start Project chat again at any time, with a new conversation; the old one stays in the session history.`,
    { title: `Unlink Project chat from ${project.name}?`, okLabel: 'Unlink' },
  );
  if (!ok) return;
  await unlinkProjectChat(project.id).catch((error: unknown) =>
    showNotification(`Could not unlink Project chat: ${errMessage(error)}`, { tone: 'error' }),
  );
}
