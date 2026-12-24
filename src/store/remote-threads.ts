// A project's Open tasks list as phones show it: to read, with each task leading to itself.
// What is decided on a card, such as a proposal, is decided on the computer.

import { threadRowLine } from '../components/thread-line';
import { kanbanAgentTaskId } from '../../electron/shared/project-page-agents';
import type { RemoteThread, RemoteThreads } from '../../electron/remote/protocol';
import { openProjectTasks } from './agent-threads';
import { chatNeedsUser, failedLaunches } from './project-chat-needs';
import { threadUpdate } from './project-catch-up';
import { scheduleProposals } from './schedule-proposals';
import { taskProposals } from './task-proposals';
import { queuedTasks, queueFailure } from './task-queue';
import { threadPlace, threadSections, type ThreadSection } from './thread-sections';
import { countThreads, otherCounts } from './waiting-threads';

export function remoteThreads(projectId: string): RemoteThreads {
  const chatId = kanbanAgentTaskId(projectId);
  const rows = openProjectTasks(projectId).map((task) => threadUpdate(task, false));
  const queued = queuedTasks(chatId);
  const question = chatNeedsUser(projectId);
  const others: Partial<Record<ThreadSection, RemoteThread[]>> = {
    'Needs you': [
      ...(question ? [{ name: 'Project chat', line: question }] : []),
      ...queued.flatMap((task) => {
        const failure = queueFailure(task.id);
        return failure ? [{ name: task.title, line: `Could not start: ${failure}` }] : [];
      }),
      ...failedLaunches(chatId).map(({ name, error }) => ({
        name,
        line: `Could not be created${error ? `: ${error}` : ''}`,
      })),
    ],
    Proposed: [
      ...taskProposals(chatId).map((task) => ({ name: task.title, line: task.tldr })),
      ...scheduleProposals(projectId).map(({ name }) => ({ name, line: 'Schedule' })),
    ],
    'Up next': queued
      .filter((task) => !queueFailure(task.id))
      .map((task) => ({ name: task.title, line: task.tldr })),
  };
  const counts = countThreads(projectId, rows);
  return {
    needYou: counts.needYou,
    others: otherCounts(counts).join(' · '),
    groups: threadSections.flatMap((name) => {
      const threads = [
        ...(others[name] ?? []),
        ...rows
          .filter((row) => threadPlace(row).section === name)
          .map((row) => ({
            taskId: row.task.id,
            name: row.task.name,
            line: threadRowLine(row),
          })),
      ];
      return threads.length ? [{ name, threads }] : [];
    }),
  };
}
