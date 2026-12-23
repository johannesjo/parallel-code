// What a project's Threads list holds, for the counts that stand where the list itself is
// out of sight: Project chat's header, Plan's toggle, the Threads tab and the phone.

import { createMemo, type Accessor } from 'solid-js';
import { kanbanAgentTaskId } from '../documents/task-id';
import { agentThreads } from './agent-threads';
import { chatNeedsUser, failedLaunches } from './project-chat-needs';
import { createThreadUpdates, type ThreadUpdate } from './project-catch-up';
import { scheduleProposals } from './schedule-proposals';
import { taskProposals } from './task-proposals';
import { queuedTasks, queueFailure } from './task-queue';
import { threadPlace, type ThreadSection } from './thread-sections';

export interface ThreadCounts {
  needYou: number;
  toReview: number;
  proposed: number;
  working: number;
}

const NOTHING: ThreadCounts = { needYou: 0, toReview: 0, proposed: 0, working: 0 };

/** What the project memory adds; it is read from disk, so only where the list is shown. */
export interface MemoryCounts {
  proposed: number;
  unreadable: boolean;
}

const NO_MEMORY: MemoryCounts = { proposed: 0, unreadable: false };

/** Counts a project's list, given its `rows`. */
export function countThreads(
  projectId: string,
  rows: readonly ThreadUpdate[],
  memory: MemoryCounts = NO_MEMORY,
): ThreadCounts {
  const chatId = kanbanAgentTaskId(projectId);
  const sections = rows.map((row) => threadPlace(row).section);
  const inSection = (section: ThreadSection) => sections.filter((s) => s === section).length;
  return {
    needYou:
      inSection('Needs you') +
      (chatNeedsUser(projectId) ? 1 : 0) +
      queuedTasks(chatId).filter((task) => queueFailure(task.id)).length +
      failedLaunches(chatId).length +
      (memory.unreadable ? 1 : 0),
    toReview: inSection('Ready for review'),
    proposed: taskProposals(chatId).length + scheduleProposals(projectId).length + memory.proposed,
    working: inSection('Working'),
  };
}

/** The counts, kept up to date, and the way from one question to the next. */
export function createWaitingThreads(
  projectId: Accessor<string | null>,
  memory: Accessor<MemoryCounts> = () => NO_MEMORY,
) {
  const rows = createThreadUpdates(() => {
    const id = projectId();
    return id ? agentThreads(kanbanAgentTaskId(id)) : [];
  });
  const counts = createMemo<ThreadCounts>(
    () => {
      const id = projectId();
      const list = rows().map((row) => row());
      return id ? countThreads(id, list, memory()) : NOTHING;
    },
    NOTHING,
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  );
  /** The other threads with an open question, in list order from the one after `openId`. */
  const questionsAfter = (openId: string | null): string[] => {
    const threads = rows().map((row) => row());
    const open = threads.findIndex((row) => row.task.id === openId);
    return [...threads.slice(open + 1), ...threads.slice(0, Math.max(open, 0))].flatMap((row) =>
      row.group === 'Decisions' ? [row.task.id] : [],
    );
  };
  return { counts, needYou: () => counts().needYou, questionsAfter };
}

export const needYouLabel = (count: number): string =>
  count === 1 ? '1 needs you' : `${count} need you`;

/** What stands after the count of what needs the user; says so when nothing waits for them. */
export function otherCounts({ needYou, toReview, proposed, working }: ThreadCounts): string[] {
  return [
    ...(toReview ? [`${toReview} to review`] : []),
    ...(proposed ? [`${proposed} proposed`] : []),
    ...(working ? [`${working} working`] : []),
    ...(needYou || toReview || proposed ? [] : ['Nothing needs you']),
  ];
}
