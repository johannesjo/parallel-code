import type { ChatItem } from '../../electron/shared/agent-chat-types';
import { agentThreads, openThread } from '../store/agent-threads';
import { getTaskDotStatus } from '../store/store';
import { getTaskAttentionState } from '../store/taskStatus';
import type { ChatThread } from './chat/ActivityGroup';
import { getDotTooltip } from './StatusDot';

/** Claude labels MCP calls `mcp__server__tool`; Codex labels them `server / tool`. */
const CREATE_TASK = /(?:__| \/ )create_task$/;

/**
 * The open tasks that `items`' create_task calls started for the agent of
 * `ownerTaskId`. A call's text holds the new task's ID in its result.
 */
export function chatThreadsIn(ownerTaskId: string, items: readonly ChatItem[]): ChatThread[] {
  // shortcut: Codex records no MCP result, so its calls link nothing; adding the
  // call's result to its item text in electron/ipc/codex-chat.ts would link them.
  const calls = items.filter((item) => item.activity && CREATE_TASK.test(item.activity.label));
  if (!calls.length) return [];
  return agentThreads(ownerTaskId)
    .filter((task) => calls.some((call) => call.text.includes(task.id)))
    .map((task) => {
      const attention = getTaskAttentionState(task.id);
      return {
        taskId: task.id,
        name: task.name,
        status: getDotTooltip(getTaskDotStatus(task.id), attention, task.id).split(' — ')[0],
        urgent: attention === 'needs_input' || attention === 'error',
        open: () => openThread(task.id),
      };
    });
}
