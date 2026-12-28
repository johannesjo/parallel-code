import { createHash } from 'crypto';
import { parsePushSubscription } from './push.js';
import { deviceNameFromUserAgent } from './paired-devices.js';
import { getAgentMeta, getAgentScrollback } from '../ipc/pty.js';
import type { RemoteProjectChatSendResult } from './protocol.js';
import { CODEX_MODEL_PATTERN } from '../shared/ask-code-models.js';
import type { ApiRequest } from './api-request.js';
import { readJsonBody } from './http-helpers.js';
import { isPrototypeKey, replyWith, withPairedBody } from './phone-request.js';
import { projectChatMessage, validateRestPrompt } from './prompt-text.js';
import type { MobileTaskRequest } from './server-options.js';

export function listAgents({ agentList, reply }: ApiRequest): void {
  reply(200, agentList());
}

/** One agent's terminal text. The path names the agent as it is, without decoding. */
export function readAgent({ opts, reply }: ApiRequest, agentId: string): void {
  const scrollback = getAgentScrollback(agentId);
  if (scrollback === null) return reply(404, { error: 'agent not found' });
  const info = getAgentMeta(agentId) ? opts.getAgentStatus(agentId) : null;
  reply(200, {
    agentId,
    scrollback,
    status: info?.status ?? 'exited',
    exitCode: info?.exitCode ?? null,
  });
}

// Device pairing (mobile → paired elevation).
// A phone holding the read-only mobile token submits the PIN shown on the
// desktop to obtain a "paired" token allowed to create tasks. Proving the
// user can read the desktop screen is the same trust basis as the QR code.
export function verifyPairing({ phones, req, reply }: ApiRequest): void {
  readJsonBody(req)
    .then((body) => {
      const pin = typeof body.pin === 'string' ? body.pin.trim() : '';
      if (!/^\d{6}$/.test(pin)) return reply(400, { error: 'pin must be 6 digits' });
      if (body.remember !== undefined && typeof body.remember !== 'boolean') {
        return reply(400, { error: 'remember must be a boolean' });
      }
      let outcome;
      try {
        outcome = phones.verifyPairingPin(
          pin,
          body.remember === true,
          deviceNameFromUserAgent(req.headers['user-agent']),
        );
      } catch {
        return reply(500, {
          error:
            'Could not remember this device. Try a new code or uncheck Keep this device authenticated.',
        });
      }
      if (!outcome.ok)
        return reply(401, {
          error: 'That code is wrong or has expired. Check Connect phone on your computer.',
        });
      reply(201, { token: outcome.token });
    })
    .catch(() => reply(400, { error: 'bad request' }));
}

/** The name under which a paired phone's notification settings are kept. */
function pushOwner(ctx: ApiRequest): string {
  return createHash('sha256').update(ctx.rawToken).digest('hex');
}

export function readPushStatus(ctx: ApiRequest): void {
  try {
    ctx.reply(200, ctx.phones.push.status(pushOwner(ctx)));
  } catch {
    ctx.reply(503, { error: 'Phone notifications unavailable' });
  }
}

/** Check a push change from a phone, then save it. */
function changePush(
  ctx: ApiRequest,
  check: (body: Record<string, unknown>) => void,
  save: (owner: string, body: Record<string, unknown>) => void,
): void {
  readJsonBody(ctx.req, 4096)
    .then((body) => {
      // Authentication happened before reading the body; disconnect may have happened since.
      if (!ctx.stillPaired()) return ctx.reply(401, { error: 'Phone disconnected' });
      check(body);
      try {
        save(pushOwner(ctx), body);
        ctx.reply(200, { ok: true });
      } catch {
        ctx.reply(503, { error: 'Could not save phone notification settings' });
      }
    })
    .catch(() => ctx.reply(400, { error: 'Invalid push subscription' }));
}

export function subscribePush(ctx: ApiRequest): void {
  changePush(ctx, parsePushSubscription, (owner, body) => ctx.phones.push.replace(owner, body));
}

export function unsubscribePush(ctx: ApiRequest): void {
  changePush(
    ctx,
    (body) => {
      if (typeof body.endpoint !== 'string') throw new Error('Invalid push endpoint');
    },
    (owner, body) => ctx.phones.push.remove(owner, String(body.endpoint)),
  );
}

export function listProjects(ctx: ApiRequest): void {
  if (!ctx.opts.getProjects) return ctx.reply(503, { error: 'task creation unavailable' });
  replyWith(ctx, ctx.opts.getProjects());
}

export function listAgentChoices(ctx: ApiRequest): void {
  if (!ctx.opts.getAgentChoices) return ctx.reply(503, { error: 'task creation unavailable' });
  replyWith(ctx, ctx.opts.getAgentChoices());
}

/** The task a phone asks for, or why it cannot be created. */
function parseTaskRequest(body: Record<string, unknown>): MobileTaskRequest | { error: string } {
  const rawName = typeof body.name === 'string' ? body.name : '';
  // Strip control chars so a task name can't inject terminal/log escapes.
  // eslint-disable-next-line no-control-regex
  const name = rawName.replace(/[\x00-\x1f\x7f]/g, ' ').trim();
  if (!name) return { error: 'name must be a non-empty string' };
  if (name.length > 200) return { error: 'name must be 200 characters or fewer' };
  const prompt = validateRestPrompt(body.prompt);
  if (typeof prompt !== 'string') return prompt;
  const projectId = typeof body.projectId === 'string' ? body.projectId : '';
  if (!projectId) return { error: 'projectId must be a non-empty string' };
  const request: MobileTaskRequest = { projectId, name, prompt };
  // Optional: older phones omit both and get the desktop default agent.
  if (body.agentId !== undefined) {
    if (typeof body.agentId !== 'string' || !body.agentId || body.agentId.length > 200)
      return { error: 'agentId must be a non-empty string' };
    request.agentId = body.agentId;
  }
  if (body.model !== undefined) {
    // The renderer checks the model against the agent's list; this
    // only keeps the value a plain CLI argument.
    if (typeof body.model !== 'string' || !CODEX_MODEL_PATTERN.test(body.model))
      return { error: 'model is not a valid model name' };
    request.model = body.model;
  }
  if (body.effort !== undefined) {
    // The renderer checks the level against the agent's choices.
    if (typeof body.effort !== 'string' || !/^[a-z]{1,20}$/.test(body.effort))
      return { error: 'effort is not a valid reasoning level' };
    request.effort = body.effort;
  }
  return request;
}

export function createTask(ctx: ApiRequest): void {
  const create = ctx.opts.createTaskFromMobile;
  if (!create) return ctx.reply(503, { error: 'task creation unavailable' });
  withPairedBody(ctx, (body) => {
    const request = parseTaskRequest(body);
    if ('error' in request) return ctx.reply(400, request);
    replyWith(
      ctx,
      create(request).then((r) => ({ taskId: r.taskId })),
      201,
    );
  });
}

/** The renderer's answer, as the phone may see it. */
function projectChatSendResult(value: unknown): RemoteProjectChatSendResult {
  const raw = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  return {
    status: raw.status === 'sending' ? 'sending' : 'waiting',
    ...(typeof raw.reason === 'string' && raw.reason && { reason: raw.reason.slice(0, 200) }),
  };
}

/**
 * A message for a project's Project chat. It reaches only Project chat and
 * follows the desktop's rules for it: never over a draft, held while it
 * works, kept in its outbox while it does not run.
 */
export function sendToProjectChat({ opts, req, reply }: ApiRequest): void {
  const send = opts.sendToProjectChatFromMobile;
  if (!send) return reply(503, { error: 'Project chat unavailable' });
  // Unlike the other writes, this one does not check again that the phone is still paired.
  readJsonBody(req)
    .then((body) => {
      const { projectId } = body;
      if (
        typeof projectId !== 'string' ||
        !projectId ||
        projectId.length > 200 ||
        isPrototypeKey(projectId)
      )
        return reply(400, { error: 'projectId must be a project id' });
      const text = projectChatMessage(body.text);
      if (typeof text !== 'string') return reply(400, text);
      send({ projectId, text })
        .then((result) => reply(200, projectChatSendResult(result)))
        .catch((err) => reply(500, { error: err instanceof Error ? err.message : String(err) }));
    })
    .catch(() => reply(400, { error: 'bad request' }));
}
