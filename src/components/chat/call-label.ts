import type { ChatItem } from '../../../electron/shared/agent-chat-types';

/**
 * A call's label and, while it runs a sub-agent, the step that sub-agent is on;
 * otherwise a long delegation reads as one call that never moves.
 */
export function callLabel(activity: ChatItem['activity']): string {
  if (!activity?.label) return '';
  return activity.status === 'running' && activity.progress
    ? `${activity.label} › ${activity.progress}`
    : activity.label;
}
