import type { ApiRequest } from './api-request.js';
import {
  type CoordinatorRoute,
  type CoordinatorRouteContext,
  readCoordinatorBody,
  requireOwnedTask,
} from './coordinator-handlers.js';
import { abortOnClientClose } from './http-helpers.js';
import { findRoute } from './route-dispatch.js';
import { COORDINATOR_ROUTES } from './route-table.js';
import { doneTokenMatches } from './tokens.js';

const ORCHESTRATION_DISABLED = 'Agent orchestration is disabled in Settings > Orchestration.';

/** Whether a path belongs to the coordinators' own API, where they reach only their own tasks. */
function isTaskPath(pathname: string): boolean {
  return (
    pathname === '/api/tasks' ||
    pathname === '/api/wait-signal' ||
    pathname.startsWith('/api/tasks/')
  );
}

/** Who may learn that a path has no route: coordinators, and their agents among task paths. */
function mayAsk(ctx: ApiRequest, route: CoordinatorRoute | undefined): boolean {
  if (route) return route.roles.includes(ctx.role);
  if (ctx.role === 'coordinator') return true;
  return ctx.role === 'coordinator-agent' && isTaskPath(ctx.url.pathname);
}

/** What every coordinator handler works with, for a caller checked by `answerCoordinator`. */
function routeContext(
  ctx: ApiRequest,
  shared: Pick<CoordinatorRouteContext, 'orch' | 'callerCoordinatorId'>,
  isDisabled: () => boolean,
): CoordinatorRouteContext {
  const { req, reply: jsonReply } = ctx;
  const { orch, callerCoordinatorId } = shared;
  return {
    ...shared,
    role: ctx.role,
    jsonReply,
    readBody: async () => {
      const body = await readCoordinatorBody(req, jsonReply);
      if (isDisabled()) {
        jsonReply(403, { error: ORCHESTRATION_DISABLED });
        throw new Error('Agent orchestration disabled while reading the request');
      }
      return body;
    },
    requireTask: (taskId) => requireOwnedTask(orch, taskId, callerCoordinatorId, jsonReply),
    hasMatchingDoneToken: (taskId) => doneTokenMatches(req, orch.getTaskDoneToken(taskId)),
    clientGone: abortOnClientClose(ctx.res),
  };
}

/** Answer whatever no other table did: the coordinator routes, or "not found". */
export function answerCoordinator(ctx: ApiRequest): void {
  const { req, url, role, reply, opts } = ctx;
  const match = findRoute(COORDINATOR_ROUTES, req.method, url.pathname);
  if (!mayAsk(ctx, match?.route)) return reply(403, { error: 'forbidden' });

  const onTaskPath = isTaskPath(url.pathname);
  const isDisabled = () =>
    onTaskPath && !match?.route.evenWhenDisabled && opts.isOrchestrationEnabled?.() === false;
  if (isDisabled()) return reply(403, { error: ORCHESTRATION_DISABLED });
  const orch = opts.getCoordinator();
  if (!orch) {
    return onTaskPath
      ? reply(503, { error: 'coordinator not available' })
      : reply(404, { error: 'not found' });
  }

  // Extract the coordinator ID from the header (set by MCP coordinator clients).
  // Only honor it if it is a registered coordinator — prevents a caller from
  // injecting an arbitrary ID to scope against another coordinator's tasks.
  const header = req.headers['x-coordinator-id'];
  const callerCoordinatorId =
    typeof header === 'string' && header && orch.isRegisteredCoordinator(header)
      ? header
      : undefined;
  // Coordinator-class tokens must include a valid X-Coordinator-Id so they can
  // only access their own tasks. Without it, a stolen coordinator token could
  // list and control all coordinators' tasks. This guard applies to ALL
  // coordinator routes including wait-signal.
  if (role !== 'subtask' && !callerCoordinatorId)
    return reply(403, { error: 'X-Coordinator-Id header required for task routes' });
  if (!match) return reply(404, { error: 'not found' });

  let taskId: string;
  try {
    taskId = decodeURIComponent(match.param);
  } catch {
    // The request handler would not catch the URIError of a malformed escape
    // (e.g. "%"), and agent tokens reach this route.
    return reply(400, { error: 'invalid task id' });
  }
  match.route.handler(routeContext(ctx, { orch, callerCoordinatorId }, isDisabled), taskId);
}
