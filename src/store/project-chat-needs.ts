// What Project chat itself needs the user for, apart from the tasks it follows: a question of
// its own, a stop on an error, and tasks it could not create.

import { createSignal } from 'solid-js';
import type { DelegationAttempt } from '../../electron/shared/delegation-types';
import { kanbanAgentTaskId } from '../../electron/shared/project-page-agents';
import { delegationStates } from './delegation';
import { projectChatDecision } from './project-chat-decision';
import { getTaskAttentionState } from './taskStatus';

/** Why the project's Project chat stands still until the user acts; undefined while it does not. */
export function chatNeedsUser(projectId: string): string | undefined {
  const chatId = kanbanAgentTaskId(projectId);
  const state = getTaskAttentionState(chatId);
  if (state === 'error') return 'Stopped with an error';
  if (state !== 'needs_input') return undefined;
  return projectChatDecision(chatId)?.question || 'Asks you something';
}

// shortcut: kept in memory, as the attempts themselves are.
const [seen, setSeen] = createSignal<ReadonlySet<string>>(new Set());

/** Tasks Project chat could not create, until the user has read why. */
export function failedLaunches(chatTaskId: string): DelegationAttempt[] {
  const attempts = delegationStates[chatTaskId]?.attempts ?? [];
  // Project chat hears why, too, and may have created it on another try.
  const created = new Set(attempts.filter((a) => a.status === 'created').map((a) => a.name));
  return attempts.filter(
    (a) => a.status === 'failed' && !created.has(a.name) && !seen().has(a.requestId),
  );
}

export function dismissFailedLaunch(requestId: string): void {
  setSeen((current) => new Set(current).add(requestId));
}
