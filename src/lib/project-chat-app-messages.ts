// Messages the app, not the user, sends to Project chat: task reports, scheduled
// prompts and the brief of a fresh session. Project chat's transcript shows each
// as one short line the reader can open, so the conversation stays about decisions.

import { FRESH_BRIEF_HEAD } from './project-chat-fresh';
import { SCHEDULED_HEAD, TASK_REPORTS_HEAD } from './project-chat-outbox';

/** A one-line label for a message the app sent, or undefined for the user's own. */
export function appMessageLabel(text: string): string | undefined {
  if (text.startsWith(TASK_REPORTS_HEAD)) {
    const count = text.split('\n').filter((line) => line.startsWith('- ')).length;
    return count === 1 ? '1 task report' : `${count} task reports`;
  }
  if (text.startsWith(SCHEDULED_HEAD)) {
    const name = /^Scheduled prompt “([^”]*)”/.exec(text)?.[1];
    return name ? `Scheduled: ${name}` : 'Scheduled prompt';
  }
  // The memory block can come first in a session's first prompt.
  if (text.startsWith(FRESH_BRIEF_HEAD) || text.includes(`\n${FRESH_BRIEF_HEAD}`))
    return 'Fresh session brief';
  return undefined;
}
