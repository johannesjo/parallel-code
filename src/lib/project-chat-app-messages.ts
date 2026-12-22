// Messages the app, not the user, sends to Project chat: task reports, scheduled
// prompts, a project setup, the brief of a fresh session and the request for a handover
// note before one. Its transcript shows each as one short line the reader can open, so
// the conversation stays about decisions, and a task Project chat creates on one was not
// asked for by the user. Each is known by its whole opening sentence, which the user is
// unlikely to type.

import { FRESH_BRIEF_HEAD, HANDOVER_PROMPT } from './project-chat-fresh';
import { SCHEDULED_TAIL, TASK_REPORTS_HEAD } from './project-chat-outbox';
import { PROJECT_SETUP_HEAD } from './project-setup';

/** The schedule's name, from a scheduled prompt's whole first line. */
const SCHEDULED = new RegExp(`^Scheduled prompt “([^”\\n]*)”${SCHEDULED_TAIL}\n`);

/** A one-line label for a message the app sent, or undefined for the user's own. */
export function appMessageLabel(text: string): string | undefined {
  if (text.startsWith(TASK_REPORTS_HEAD)) {
    const count = text.split('\n').filter((line) => line.startsWith('- ')).length;
    return count === 1 ? '1 task report' : `${count} task reports`;
  }
  const scheduled = SCHEDULED.exec(text);
  if (scheduled) return `Scheduled: ${scheduled[1]}`;
  if (text.startsWith(PROJECT_SETUP_HEAD)) return 'Project setup';
  // The memory block follows the brief, as it follows any first prompt.
  if (text.startsWith(`${FRESH_BRIEF_HEAD}, from the app.`)) return 'Fresh session brief';
  if (text.startsWith(HANDOVER_PROMPT)) return 'Handover note request';
  return undefined;
}

/** Whether the user wrote a message to Project chat, typed here or on a paired phone; false for none. */
export function isUsersMessage(text: string): boolean {
  return text.trim() !== '' && appMessageLabel(text) === undefined;
}
