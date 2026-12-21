import type { ChatItem } from '../../electron/shared/agent-chat-types';
import { agentThreads, openThread } from '../store/agent-threads';
import { store } from '../store/core';
import { getTaskDotStatus } from '../store/store';
import { getTaskAttentionState } from '../store/taskStatus';
import type { ChatThread } from './chat/ActivityGroup';
import { getDotTooltip } from './StatusDot';

/** Claude labels MCP calls `mcp__server__tool`; Codex labels them `server / tool`. */
const THREAD_CALL = /^(?:mcp__parallel-code__|parallel-code \/ )(?:create_task|send_agent_prompt)$/;

/**
 * Both providers put the JSON receipt last, after a blank line. Read that
 * alone, since a task's instructions can mention other tasks by id.
 */
export function chatThreadsIn(ownerTaskId: string, items: readonly ChatItem[]): ChatThread[] {
  const ids = new Set<string>();
  for (const item of items) {
    if (item.activity?.status !== 'completed' || !THREAD_CALL.test(item.activity.label)) continue;
    try {
      const receipt: unknown = JSON.parse(item.text.split('\n\n').at(-1) ?? '');
      if (!receipt || typeof receipt !== 'object') continue;
      if ('proposalId' in receipt) {
        const proposal = store.tasks[ownerTaskId]?.taskSuggestions?.find(
          (s) => s.id === receipt.proposalId,
        );
        if (proposal?.startedTaskId) ids.add(proposal.startedTaskId);
      }
      if ('taskId' in receipt && typeof receipt.taskId === 'string') ids.add(receipt.taskId);
      else if ('id' in receipt && typeof receipt.id === 'string') ids.add(receipt.id);
    } catch {
      // A tool response can be truncated or plain text.
    }
  }
  if (!ids.size) return [];
  return agentThreads(ownerTaskId)
    .filter((task) => ids.has(task.id))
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
