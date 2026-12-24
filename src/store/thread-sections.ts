// Where an open task of a project stands in the Open tasks list, and why. The list, the counts
// in Project chat's header and the phone all go by it, so "Needs you" means one thing.

import type { ThreadUpdate } from './project-catch-up';
import { projectChatTakesUp } from './project-chat-takes-up';
import { mostPressingAttention } from './sidebar-attention';

/** In the list's fixed order; one without anything in it does not show. */
export const threadSections = [
  'Needs you',
  'Ready for review',
  'Proposed',
  'Working',
  'Up next',
  'Idle',
] as const;
export type ThreadSection = (typeof threadSections)[number];

export interface ThreadPlace {
  section: ThreadSection;
  /** What puts it there, where the task's own line would not say so. */
  line?: string;
}

const joined = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(' · ');

/** A merge, a cleanup, a subtask's launch or a message that failed. */
function pressingIssue(taskId: string): string | undefined {
  const entry = mostPressingAttention(taskId);
  if (!entry || entry.kind === 'question' || entry.kind === 'review') return undefined;
  return joined(entry.label, entry.detail);
}

export function threadPlace(row: ThreadUpdate): ThreadPlace {
  const { task, group } = row;
  if (group === 'Decisions') return { section: 'Needs you' };
  const issue = pressingIssue(task.id);
  if (issue) return { section: 'Needs you', line: issue };
  if (group === 'Failed') {
    if (projectChatTakesUp(task))
      return { section: 'Working', line: 'Failed · Project chat is on it' };
    return { section: 'Needs you', line: row.detail || row.failures || 'Failed' };
  }
  if (group === 'Landing') return { section: 'Working', line: row.landing || undefined };
  if (group === 'Idle' && task.closeSuggestion)
    return { section: 'Idle', line: joined('Close suggested', task.closeSuggestion.reason) };
  return { section: group };
}
