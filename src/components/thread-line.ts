// What a thread's row says under its name, in the Open tasks list and on the phone.

import { plainMarkdownLine } from '../lib/plain-markdown';
import { latestAgentMessage } from '../store/agent-message';
import { finishRequest } from '../store/finish-request-state';
import { hasOpenFeedback } from '../store/pr-follow-up';
import type { ThreadUpdate } from '../store/project-catch-up';
import { taskPlanView } from '../store/task-plan';
import { threadPlace } from '../store/thread-sections';
import type { Task } from '../store/types';
import {
  activityLine,
  cardTaskState,
  firstLine,
  stateLabel,
  type CardTaskState,
} from './board/task-state';

/**
 * One line on the thread: the plan step in progress while it works, else what
 * its agent is doing or last said. A waiting thread names what it waits for.
 */
export function threadLine(task: Task, state: CardTaskState): string {
  const step =
    state === 'active'
      ? taskPlanView(task.id).steps.find((s) => s.status === 'in_progress')?.step
      : undefined;
  const reply = latestAgentMessage(task);
  const said =
    step ||
    (reply.isReply ? plainMarkdownLine(firstLine(reply.text)) : '') ||
    activityLine(task).text;
  if (state === 'active' || state === 'idle') return said;
  // GitHub may take the merge already, but the user hears so only once these are resolved.
  const isReviewOpen = state === 'ready' && hasOpenFeedback(task);
  const label = isReviewOpen ? 'Review comments open' : stateLabel(task, state);
  return said ? `${label} · ${said}` : label;
}

/** The row's line: what it needs the user for or why it stands where it does, else `threadLine`. */
export function threadRowLine(row: ThreadUpdate): string {
  const { task, group, detail } = row;
  if (group === 'Decisions') return detail;
  const why = threadPlace(row).line;
  if (why) return why;
  if (group === 'Idle' && row.done) return 'PR merged';
  // Its request, with the button below, says where it stands.
  if (group === 'Ready for review' && finishRequest(task.id)) return detail;
  return threadLine(task, cardTaskState(task));
}
