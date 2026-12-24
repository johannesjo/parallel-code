// Which of a project's open tasks wait on the user, for the counts that stand where the
// project page's Open tasks are out of sight.

import { createMemo, type Accessor } from 'solid-js';
import { openProjectTasks } from './agent-threads';
import { createThreadUpdates, type ThreadUpdate } from './project-catch-up';
import { hasTrayEntry } from './sidebar-attention';

/** Counted as the sidebar's Needs you tray counts, with the questions and failures only the
 *  Open tasks list reads from a reply or a check. */
const needsUser = ({ group, task }: ThreadUpdate): boolean =>
  group === 'Decisions' || group === 'Failed' || hasTrayEntry(task.id);

export function createWaitingThreads(projectId: Accessor<string | null>) {
  const rows = createThreadUpdates(() => {
    const id = projectId();
    return id ? openProjectTasks(id) : [];
  });
  const needYou = createMemo(() => rows().filter((row) => needsUser(row())).length);
  /** The other tasks with an open question, in list order from the one after `openId`. */
  const questionsAfter = (openId: string | null): string[] => {
    const threads = rows().map((row) => row());
    const open = threads.findIndex((row) => row.task.id === openId);
    return [...threads.slice(open + 1), ...threads.slice(0, Math.max(open, 0))].flatMap((row) =>
      row.group === 'Decisions' ? [row.task.id] : [],
    );
  };
  return { needYou, questionsAfter };
}

export const needYouLabel = (count: number): string =>
  count === 1 ? '1 needs you' : `${count} need you`;
