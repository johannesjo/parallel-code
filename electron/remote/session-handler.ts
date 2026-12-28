import type { ApiRequest } from './api-request.js';
import { abortOnClientClose, readJsonBody } from './http-helpers.js';

/** Whether the caller is an agent session that may coordinate others. */
export function hasSessionTools({ canvasAgents, rawToken }: ApiRequest): boolean {
  const owner = canvasAgents.ownerOf(rawToken);
  return !!owner?.[1].session && canvasAgents.isActive(owner);
}

/** Run one coordination tool for the agent session that asks. */
export function callSessionTool({ opts, req, res, reply, canvasAgents, rawToken }: ApiRequest) {
  if (!opts.callSessionTool) return reply(503, { error: 'Coordination unavailable' });
  const owner = canvasAgents.ownerOf(rawToken);
  const session = owner?.[1].session;
  if (!owner || !session) return reply(403, { error: 'Session unavailable' });
  const [agentId, record] = owner;
  const release = canvasAgents.acquireSlot(`session:${agentId}`);
  if (!release) return reply(429, { error: 'Too many concurrent session requests' });
  // Listen before reading the body; a client gone by dispatch time never emits `close` again.
  const clientGone = abortOnClientClose(res);
  void readJsonBody(req, 1_000_000)
    .then(async (body) => {
      if (
        typeof body.name !== 'string' ||
        !body.params ||
        typeof body.params !== 'object' ||
        Array.isArray(body.params)
      )
        return reply(400, { error: 'Invalid session tool request' });
      if (canvasAgents.get(agentId) !== record || !canvasAgents.isActive(owner))
        return reply(403, { error: 'Session expired' });
      if (opts.isOrchestrationEnabled?.() === false && body.name !== 'signal_done')
        return reply(403, {
          error: 'Agent orchestration is disabled in Settings > Orchestration.',
        });
      const result = await opts.callSessionTool?.(
        { taskId: record.taskId, agentId, ...session, signal: clientGone },
        body.name,
        body.params as Record<string, unknown>,
      );
      reply(200, result);
    })
    .catch((err: unknown) => {
      const status =
        err && typeof err === 'object' && 'statusCode' in err && typeof err.statusCode === 'number'
          ? err.statusCode
          : 400;
      reply(status, {
        error: err instanceof Error ? err.message : 'Session request failed',
      });
    })
    .finally(release);
}
