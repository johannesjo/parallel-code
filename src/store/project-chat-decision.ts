// A decision Project chat waits on, flagged through its `flag_decision` MCP
// tool. Agents often end a turn on a question asked only in their reply text;
// the flag makes that a Needs you card on the Board and a "Needs input" row on
// the phone, as a prompt that waits does. It clears when the user sends Project
// chat a message or Project chat starts a new turn.
// shortcut: kept in memory, so an app restart drops it — save it with the task
// if a restart should keep the card.

import { createSignal } from 'solid-js';
import {
  parseDecisionFlag,
  type DecisionFlagInput,
} from '../../electron/shared/project-chat-decision';
import { isKanbanAgentTaskId } from '../../electron/shared/project-page-agents';
import { store } from './core';

export interface ProjectChatDecision extends DecisionFlagInput {
  /** The agent that flagged it; another agent, or this one once exited, has not asked it. */
  agentId: string;
  /** The agent's session when it flagged it; a restart starts a session that never asked. */
  generation: number | undefined;
  /** Switching native conversations preserves the agent generation. */
  threadId?: string;
  /** When it was flagged (epoch ms); a turn that started earlier does not clear it. */
  since: number;
}

const [flags, setFlags] = createSignal<ReadonlyMap<string, ProjectChatDecision>>(new Map());

/** The MCP tool's handler: flags the calling Project chat. Throws for any other task. */
export function flagProjectChatDecision(
  taskId: string,
  input: unknown,
  now = Date.now(),
): { ok: true; message: string } {
  if (!isKanbanAgentTaskId(taskId)) throw new Error('Only Project chat can flag a decision.');
  const agentId = store.tasks[taskId]?.agentIds[0];
  if (!agentId) throw new Error('Project chat is not open.');
  const decision = parseDecisionFlag(input);
  const generation = store.agents[agentId]?.generation;
  const threadId = store.agents[agentId]?.chatState?.threadId;
  setFlags((current) =>
    new Map(current).set(taskId, { ...decision, agentId, generation, threadId, since: now }),
  );
  return {
    ok: true,
    message:
      'The Board and the phone show that you wait for the user’s decision until they reply. Ask the question in your reply too, then end your turn.',
  };
}

/** The decision Project chat waits on, while the session that flagged it still runs. */
export function projectChatDecision(taskId: string): ProjectChatDecision | undefined {
  const flag = flags().get(taskId);
  if (!flag || store.tasks[taskId]?.agentIds[0] !== flag.agentId) return undefined;
  const agent = store.agents[flag.agentId];
  return agent?.status === 'running' &&
    agent.generation === flag.generation &&
    agent.chatState?.threadId === flag.threadId
    ? flag
    : undefined;
}

/**
 * Clears the flag: the user sent a message, or a new turn started at `turnStartedAt`.
 * A turn that started before the flag is the one that flagged it, so it stays.
 */
export function clearProjectChatDecision(taskId: string, turnStartedAt = Infinity): void {
  const flag = flags().get(taskId);
  if (!flag || turnStartedAt < flag.since) return;
  setFlags((current) => {
    const next = new Map(current);
    next.delete(taskId);
    return next;
  });
}

/** Test seam: forgets every flag. */
export function resetProjectChatDecisions(): void {
  setFlags(new Map());
}
