import type { IncomingMessage } from 'http';
import type { Coordinator } from '../mcp/coordinator.js';
import { validateBranchName } from '../mcp/validation.js';
import type { ApiTaskDetail } from '../mcp/types.js';
import { parseLandSelfInput } from '../mcp/land-self-input.js';
import { parseSignalDoneInput } from '../shared/completion-report.js';
import { type JsonReply, readJsonBody } from './http-helpers.js';
import { mcpLog } from './mcp-log.js';
import { validateRestPrompt } from './prompt-text.js';
import type { Route } from './route-dispatch.js';
import type { TokenRole } from './tokens.js';

const REST_COORDINATOR_SENTINEL = 'api';

export async function readCoordinatorBody(
  req: IncomingMessage,
  jsonReply: JsonReply,
): Promise<Record<string, unknown>> {
  try {
    return await readJsonBody(req, 1_000_000);
  } catch (err) {
    if (err instanceof Error && err.message === 'Body too large') {
      jsonReply(413, { error: 'Request body too large' });
    } else if (err instanceof Error && err.message === 'Invalid JSON request body') {
      jsonReply(400, { error: 'Invalid JSON request body' });
    }
    throw err;
  }
}

export function requireOwnedTask(
  orch: Coordinator,
  taskId: string,
  callerCoordinatorId: string | undefined,
  jsonReply: JsonReply,
): ApiTaskDetail | null {
  const detail = orch.getTaskStatus(taskId);
  if (!detail) {
    jsonReply(404, { error: 'task not found' });
    return null;
  }
  if (callerCoordinatorId && detail.coordinatorTaskId !== callerCoordinatorId) {
    jsonReply(403, { error: 'forbidden' });
    return null;
  }
  return detail;
}

/** Shared per-request context passed to every coordinator route handler. */
export interface CoordinatorRouteContext {
  orch: Coordinator;
  role: TokenRole;
  callerCoordinatorId: string | undefined;
  jsonReply: JsonReply;
  readBody: () => Promise<Record<string, unknown>>;
  requireTask: (taskId: string) => ApiTaskDetail | null;
  hasMatchingDoneToken: (taskId: string) => boolean;
  /** Aborted when the client disconnects before the reply. */
  clientGone: AbortSignal;
}

/** Largest delay setTimeout accepts; larger values fire immediately. */
export const MAX_WAIT_TIMEOUT_MS = 2 ** 31 - 1;

export function parseWaitTimeout(
  raw: unknown,
): { ok: true; value: number | undefined } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, value: undefined };
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0)
    return { ok: false, error: 'timeoutMs must be a positive finite number' };
  return { ok: true, value: Math.min(raw, MAX_WAIT_TIMEOUT_MS) };
}

export function handleWaitSignal(ctx: CoordinatorRouteContext): void {
  ctx
    .readBody()
    .then(async (body) => {
      // Use the verified header coordinator ID exclusively — any caller with
      // a valid coordinator token must supply X-Coordinator-Id (enforced above).
      // Ignoring the body field matches the create_task pattern and prevents
      // an unscoped body value from flowing unchecked to waitForSignalDone.
      const coordinatorTaskId = ctx.callerCoordinatorId ?? REST_COORDINATOR_SENTINEL;
      const timeout = parseWaitTimeout(body.timeoutMs);
      if (!timeout.ok) return ctx.jsonReply(400, { error: timeout.error });
      const requestId = body.requestId;
      // Kept as a map key for the whole wait; the MCP client sends a UUID.
      if (requestId !== undefined && (typeof requestId !== 'string' || requestId.length > 128))
        return ctx.jsonReply(400, {
          error: 'requestId must be a string of 128 characters or fewer',
        });
      mcpLog('info', `wait_for_signal_done coordinator=${coordinatorTaskId}`);
      const result = await ctx.orch.waitForSignalDone(coordinatorTaskId, timeout.value, {
        requestId,
        signal: ctx.clientGone,
      });
      mcpLog(
        'info',
        `wait_for_signal_done OK taskId=${result.taskId} remaining=${result.remaining}`,
      );
      ctx.jsonReply(200, result);
    })
    .catch((err) => {
      mcpLog('error', `wait_for_signal_done FAIL: ${String(err)}`);
      ctx.jsonReply(500, { error: String(err) });
    });
}

export function handleCreateTask(ctx: CoordinatorRouteContext): void {
  ctx
    .readBody()
    .then(async (body) => {
      if (typeof body.name !== 'string' || !body.name)
        return ctx.jsonReply(400, { error: 'name must be a non-empty string' });
      if (body.name.length > 200)
        return ctx.jsonReply(400, { error: 'name must be 200 characters or fewer' });
      // Strip control characters to prevent prompt injection via task name
      // appearing verbatim in coordinator notification messages.
      // eslint-disable-next-line no-control-regex
      body.name = (body.name as string).replace(/[\x00-\x1f\x7f]/g, ' ').trim();
      if (!body.name) return ctx.jsonReply(400, { error: 'name must be a non-empty string' });
      const prompt = validateRestPrompt(body.prompt);
      if (typeof prompt !== 'string') return ctx.jsonReply(400, prompt);
      if (body.projectId !== undefined && typeof body.projectId !== 'string')
        return ctx.jsonReply(400, { error: 'projectId must be a string' });
      if (body.gitIsolation !== undefined)
        return ctx.jsonReply(400, {
          error: 'gitIsolation is not supported; only worktree isolation is implemented',
        });
      let baseBranch: string | undefined;
      if (body.baseBranch !== undefined) {
        try {
          baseBranch = validateBranchName(body.baseBranch, 'baseBranch');
        } catch (e) {
          return ctx.jsonReply(400, { error: String(e) });
        }
      }
      // For coordinator-token callers, the authoritative coordinator ID is
      // the verified X-Coordinator-Id header (callerCoordinatorId). Reject
      // any body value that tries to create a task under a different coordinator,
      // since that would let coordinator A impersonate coordinator B.
      if (
        ctx.callerCoordinatorId &&
        typeof body.coordinatorTaskId === 'string' &&
        body.coordinatorTaskId !== ctx.callerCoordinatorId
      ) {
        return ctx.jsonReply(403, {
          error: 'coordinatorTaskId in body does not match X-Coordinator-Id header',
        });
      }
      const coordinatorTaskId = ctx.callerCoordinatorId ?? REST_COORDINATOR_SENTINEL;
      mcpLog(
        'info',
        `create_task name=${body.name} baseBranch=${baseBranch ?? 'default'} promptBytes=${Buffer.byteLength(prompt, 'utf8')}`,
      );
      const result = await ctx.orch.createTask({
        name: body.name as string,
        prompt,
        coordinatorTaskId,
        projectId: body.projectId as string | undefined,
        baseBranch,
      });
      mcpLog('info', `create_task OK id=${result.id}`);
      ctx.jsonReply(201, ctx.orch.getTaskStatus(result.id));
    })
    .catch((err) => {
      mcpLog('error', `create_task FAIL: ${String(err)}`);
      ctx.jsonReply(500, { error: String(err) });
    });
}

export function handleListTasks(ctx: CoordinatorRouteContext): void {
  mcpLog('info', 'list_tasks');
  const all = ctx.orch.listTasks();
  const tasks = ctx.callerCoordinatorId
    ? all.filter((t) => t.coordinatorTaskId === ctx.callerCoordinatorId)
    : all;
  ctx.jsonReply(200, tasks);
}

export function handleGetTaskStatus(ctx: CoordinatorRouteContext, taskId: string): void {
  mcpLog('info', `get_task_status id=${taskId}`);
  const detail = ctx.requireTask(taskId);
  if (detail) ctx.jsonReply(200, detail);
}

export function handleSendPrompt(ctx: CoordinatorRouteContext, taskId: string): void {
  ctx
    .readBody()
    .then(async (body) => {
      const prompt = validateRestPrompt(body.prompt);
      if (typeof prompt !== 'string') return ctx.jsonReply(400, prompt);
      if (!ctx.requireTask(taskId)) return;
      mcpLog('info', `send_prompt id=${taskId}`);
      const result = await ctx.orch.sendPrompt(taskId, prompt);
      ctx.jsonReply(200, { ok: true, ...result });
    })
    .catch((err) => {
      mcpLog('error', `send_prompt FAIL: ${String(err)}`);
      ctx.jsonReply(500, { error: String(err) });
    });
}

export function handleWaitForIdle(ctx: CoordinatorRouteContext, taskId: string): void {
  ctx
    .readBody()
    .then(async (body) => {
      const timeout = parseWaitTimeout(body.timeoutMs);
      if (!timeout.ok) return ctx.jsonReply(400, { error: timeout.error });
      if (!ctx.requireTask(taskId)) return;
      mcpLog('info', `wait_for_idle id=${taskId}`);
      const idleResult = await ctx.orch.waitForIdle(taskId, timeout.value);
      const status = ctx.orch.getTaskStatus(taskId);
      mcpLog(
        'info',
        `wait_for_idle OK id=${taskId} status=${status?.status} reason=${idleResult.reason}`,
      );
      ctx.jsonReply(200, { status: status?.status ?? 'unknown', reason: idleResult.reason });
    })
    .catch((err) => {
      mcpLog('error', `wait_for_idle FAIL: ${String(err)}`);
      ctx.jsonReply(500, { error: String(err) });
    });
}

export function handleReviewAndMerge(ctx: CoordinatorRouteContext, taskId: string): void {
  ctx
    .readBody()
    .then(async (body) => {
      if (body.squash !== undefined && typeof body.squash !== 'boolean')
        return ctx.jsonReply(400, { error: 'squash must be a boolean' });
      if (body.message !== undefined && typeof body.message !== 'string')
        return ctx.jsonReply(400, { error: 'message must be a string' });
      if (!ctx.requireTask(taskId)) return;
      mcpLog('info', `review_and_merge_task id=${taskId}`);
      const result = await ctx.orch.reviewAndMergeTask(taskId, {
        squash: body.squash as boolean | undefined,
        message: body.message as string | undefined,
      });
      mcpLog('info', `review_and_merge_task OK id=${taskId}`);
      ctx.jsonReply(200, result);
    })
    .catch((err) => {
      mcpLog('error', `review_and_merge_task FAIL: ${String(err)}`);
      ctx.jsonReply(500, { error: String(err) });
    });
}

export function handleGetTaskDiff(ctx: CoordinatorRouteContext, taskId: string): void {
  if (!ctx.requireTask(taskId)) return;
  mcpLog('info', `get_task_diff id=${taskId}`);
  ctx.orch
    .getTaskDiff(taskId)
    .then((result) => ctx.jsonReply(200, result))
    .catch((err) => {
      mcpLog('error', `get_task_diff FAIL: ${String(err)}`);
      ctx.jsonReply(500, { error: String(err) });
    });
}

export function handleGetTaskOutput(ctx: CoordinatorRouteContext, taskId: string): void {
  if (!ctx.requireTask(taskId)) return;
  mcpLog('info', `get_task_output id=${taskId}`);
  try {
    const output = ctx.orch.getTaskOutput(taskId);
    ctx.jsonReply(200, { output });
  } catch (err) {
    mcpLog('error', `get_task_output FAIL: ${String(err)}`);
    ctx.jsonReply(500, { error: String(err) });
  }
}

export function handleSignalDone(ctx: CoordinatorRouteContext, taskId: string): void {
  if (!ctx.requireTask(taskId)) return;
  // Subtask callers must provide the per-task X-Done-Token header so a compromised
  // sub-task cannot signal completion for tasks it doesn't own.
  // Coordinator-class callers are intentionally exempt: a coordinator token is
  // scoped to its own sub-tasks via callerCoordinatorId (enforced above), and
  // trusting coordinators to call signal_done on their children matches the
  // intended authority model. The done-token is a sub-task ownership proof, not
  // a coordinator authority proof.
  if (ctx.role === 'subtask') {
    if (!ctx.hasMatchingDoneToken(taskId)) {
      return ctx.jsonReply(403, { error: 'forbidden' });
    }
  }
  ctx
    .readBody()
    .then(async (body) => {
      let input;
      try {
        input = parseSignalDoneInput(body);
      } catch (err) {
        return ctx.jsonReply(400, { error: String(err) });
      }
      const assertCurrent = () => {
        if (!ctx.requireTask(taskId)) throw new Error('Completion task is no longer available.');
        if (ctx.role === 'subtask' && !ctx.hasMatchingDoneToken(taskId)) {
          ctx.jsonReply(403, { error: 'forbidden' });
          throw new Error('Completion task ownership changed.');
        }
      };
      assertCurrent();
      mcpLog('info', `signal_done id=${taskId}`);
      const result = await ctx.orch.signalDone(taskId, input, assertCurrent);
      ctx.jsonReply(200, result);
    })
    .catch((err) => {
      mcpLog('error', `signal_done FAIL: ${String(err)}`);
      ctx.jsonReply(
        err instanceof Error && err.message === 'Invalid JSON request body' ? 400 : 409,
        { error: String(err) },
      );
    });
}

export function handleLandSelf(ctx: CoordinatorRouteContext, taskId: string): void {
  ctx
    .readBody()
    .then(async (body) => {
      const landDetail = ctx.orch.getTaskStatus(taskId);
      if (!landDetail) return ctx.jsonReply(404, { error: 'task not found' });
      if (!ctx.hasMatchingDoneToken(taskId)) return ctx.jsonReply(403, { error: 'forbidden' });

      const parsed = parseLandSelfInput(body);
      if (typeof parsed === 'string') return ctx.jsonReply(400, { error: parsed });

      mcpLog('info', `land_self id=${taskId}`);
      const result = await ctx.orch.landSelf(taskId, parsed);
      mcpLog('info', `land_self OK id=${taskId}`);
      ctx.jsonReply(200, result);
    })
    .catch((err) => {
      mcpLog('error', `land_self FAIL: ${String(err)}`);
      ctx.jsonReply(500, { error: String(err) });
    });
}

export function handleMergeTask(ctx: CoordinatorRouteContext, taskId: string): void {
  ctx
    .readBody()
    .then(async (body) => {
      if (body.squash !== undefined && typeof body.squash !== 'boolean')
        return ctx.jsonReply(400, { error: 'squash must be a boolean' });
      if (body.message !== undefined && typeof body.message !== 'string')
        return ctx.jsonReply(400, { error: 'message must be a string' });
      if (body.cleanup !== undefined && typeof body.cleanup !== 'boolean')
        return ctx.jsonReply(400, { error: 'cleanup must be a boolean' });
      if (body.skipVerification !== undefined && typeof body.skipVerification !== 'boolean')
        return ctx.jsonReply(400, { error: 'skipVerification must be a boolean' });
      if (!ctx.requireTask(taskId)) return;
      mcpLog('info', `merge_task id=${taskId} squash=${body.squash ?? false}`);
      const result = await ctx.orch.mergeTask(taskId, {
        squash: body.squash as boolean | undefined,
        message: body.message as string | undefined,
        cleanup: body.cleanup as boolean | undefined,
        skipVerification: body.skipVerification as boolean | undefined,
      });
      mcpLog('info', `merge_task OK id=${taskId}`);
      ctx.jsonReply(200, result);
    })
    .catch((err) => {
      mcpLog('error', `merge_task FAIL: ${String(err)}`);
      ctx.jsonReply(500, { error: String(err) });
    });
}

export function handleCloseTask(ctx: CoordinatorRouteContext, taskId: string): void {
  if (!ctx.requireTask(taskId)) return;
  mcpLog('info', `close_task id=${taskId}`);
  ctx.orch
    .closeTask(taskId)
    .then(() => {
      mcpLog('info', `close_task OK id=${taskId}`);
      ctx.jsonReply(200, { ok: true });
    })
    .catch((err) => {
      mcpLog('error', `close_task FAIL: ${String(err)}`);
      ctx.jsonReply(500, { error: String(err) });
    });
}

/** A route of the coordinators' own API, which Settings > Orchestration can turn off.
 *  `answerCoordinator` turns callers away by role alone, always with "forbidden". */
export type CoordinatorRoute = Omit<Route<CoordinatorRouteContext>, 'only' | 'denied'> & {
  /** A sub-task that is still running may report its result after orchestration went off. */
  evenWhenDisabled?: true;
};
