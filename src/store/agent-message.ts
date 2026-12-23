import type { ChatItem } from '../../electron/shared/agent-chat-types';
import { isAgentChat } from './agent-chat';
import { getAgentHookStatus } from './agentHookStatus';
import { store } from './core';
import { getAgentOutputTail, normalizeCurrentFrame } from './taskStatus';
import type { Task } from './types';

export interface AgentMessage {
  text: string;
  /** A reply the agent ended its turn with, as opposed to a snapshot of its screen. */
  isReply: boolean;
}

export interface AgentReply {
  agentId: string;
  /** When the hook reported it; chat replies carry no time and count as 0. */
  at: number;
  /** Newest first, never empty. */
  texts: string[];
}

const isReplyText = (item: ChatItem) => item.kind === 'assistant' && !!item.text.trim();

/**
 * The reply of the selected pane's agent, else the newest: a chat's latest
 * message, or with `wholeTurn` every message since the user's last; a
 * terminal agent's hook-reported message, the only one its hook keeps.
 */
function pickReply(task: Task, thisTurn: boolean, wholeTurn: boolean): AgentReply | undefined {
  const replies = new Map<string, AgentReply>();
  for (const agentId of task.agentIds) {
    if (isAgentChat(task, agentId)) {
      const items = store.agents[agentId]?.chatState?.items ?? [];
      const turnStart = thisTurn ? items.findLastIndex((item) => item.kind === 'user') + 1 : 0;
      const turn = items.slice(turnStart);
      const last = turn.findLast(isReplyText);
      const found = wholeTurn ? turn.filter(isReplyText).reverse() : last ? [last] : [];
      // Chat items carry no time, so a hook-reported message counts as newer.
      if (found.length)
        replies.set(agentId, { agentId, at: 0, texts: found.map((i) => i.text.trim()) });
      continue;
    }
    const hook = getAgentHookStatus(agentId);
    const text = hook?.lastAssistantMessage?.trim();
    if (hook && text) replies.set(agentId, { agentId, at: hook.updatedAt, texts: [text] });
  }
  const selected = task.selectedAgentId ? replies.get(task.selectedAgentId) : undefined;
  const newest = [...replies.values()].reduce<AgentReply | undefined>(
    (best, reply) => (!best || reply.at > best.at ? reply : best),
    undefined,
  );
  return selected ?? newest;
}

/**
 * The agent's own end-of-turn message: the selected pane's chat reply or
 * hook-reported message, else the newest one, else the visible terminal screen.
 * With `thisTurn`, a chat reply counts only after the user's last message, so a
 * turn that ended without one never shows the turn before's reply.
 */
export function latestAgentMessage(task: Task, { thisTurn = false } = {}): AgentMessage {
  const reply = pickReply(task, thisTurn, false);
  if (reply) return { text: reply.texts[0], isReply: true };
  const agentId = task.agentIds.find((id) => !isAgentChat(task, id));
  return {
    text: agentId ? normalizeCurrentFrame(getAgentOutputTail(agentId)) : '',
    isReply: false,
  };
}

/**
 * Every message the agent wrote in its latest turn, newest first, and which
 * agent that is: the same one `latestAgentMessage` reads. A chat keeps them
 * all; a terminal agent's hook reports only the last.
 */
export function turnAgentReply(task: Task): AgentReply | undefined {
  return pickReply(task, true, true);
}
