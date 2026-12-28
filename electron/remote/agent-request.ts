import type { ApiRequest } from './api-request.js';
import type { CanvasAgent } from './canvas-agents.js';
import { doneTokenMatches } from './tokens.js';

/** A request from an agent about its own task. */
export interface AgentRequest extends ApiRequest {
  taskId: string;
  /** The session the token belongs to; unset for the tokens shared across tasks. */
  agent?: { agentId: string; record: CanvasAgent };
}

/** Whether the caller's token was issued for this task, or it proves the task is its own. */
function ownsTask({ role, req, rawToken, canvasAgents, opts }: ApiRequest, taskId: string) {
  const orch = opts.getCoordinator();
  switch (role) {
    case 'canvas': {
      const owner = canvasAgents.ownerOf(rawToken);
      return owner?.[1].taskId === taskId && canvasAgents.isActive(owner);
    }
    case 'coordinator':
    case 'coordinator-agent':
      return req.headers['x-coordinator-id'] === taskId && !!orch?.isRegisteredCoordinator(taskId);
    case 'subtask':
      return doneTokenMatches(req, orch?.getTaskDoneToken(taskId));
    default:
      return false;
  }
}

/** Refuse a request about another task, or add the task and its agent to it. */
export function forOwnTask(ctx: ApiRequest, param: string): AgentRequest | null {
  let taskId = '';
  try {
    taskId = decodeURIComponent(param);
  } catch {
    // Left empty: a malformed escape is no task ID, which the check below says.
  }
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(taskId)) {
    ctx.reply(400, { error: 'Invalid task ID' });
    return null;
  }
  if (!ownsTask(ctx, taskId)) {
    ctx.reply(403, { error: 'This session can only access its own task’s canvas.' });
    return null;
  }
  const owner = ctx.canvasAgents.ownerOf(ctx.rawToken);
  return { ...ctx, taskId, ...(owner && { agent: { agentId: owner[0], record: owner[1] } }) };
}
