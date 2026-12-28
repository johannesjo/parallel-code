import type { IncomingMessage, ServerResponse } from 'http';
import { forOwnTask } from './agent-request.js';
import { type ApiDeps, type ApiRequest, authenticate } from './api-request.js';
import { answerCoordinator } from './coordinator-request.js';
import { decodeTaskId } from './phone-request.js';
import {
  createJsonReply,
  isBrowserOriginAllowed,
  requestUrl,
  SECURITY_HEADERS,
} from './http-helpers.js';
import { dispatch, matchPath } from './route-dispatch.js';
import {
  AGENT_ROUTES,
  PHONE_ROUTES,
  PUSH_ROUTES,
  SESSION_ROUTES,
  SHARED_ROUTES,
} from './route-table.js';
import { serveStaticFile } from './static-files.js';

/** Answer a route that agents use for their own task; false for any other path. */
function answerAgent(ctx: ApiRequest): boolean {
  for (const { path } of AGENT_ROUTES) {
    const param = matchPath(path, ctx.url.pathname);
    if (param === null) continue;
    const own = forOwnTask(ctx, param);
    if (own) dispatch(AGENT_ROUTES, own, { wrongMethod: 'Method not allowed' });
    return true;
  }
  return false;
}

function answerApi(ctx: ApiRequest): void {
  if (answerAgent(ctx)) return;
  if (dispatch(SESSION_ROUTES, ctx, { wrongMethod: 'Method not allowed' })) return;
  // Canvas credentials have no access to task control, terminals or device pairing.
  if (ctx.role === 'canvas') return ctx.reply(403, { error: 'forbidden' });
  if (dispatch(PUSH_ROUTES, ctx, { wrongMethod: 'Method not allowed' })) return;
  if (dispatch(PHONE_ROUTES, ctx, { wrongMethod: 'method not allowed', decodeTaskId })) return;
  if (dispatch(SHARED_ROUTES, ctx, {})) return;
  answerCoordinator(ctx);
}

/** The server's answer to every HTTP request: the API behind a token, or the phone UI's files. */
export function createRequestHandler(deps: ApiDeps) {
  return (req: IncomingMessage, res: ServerResponse): void => {
    const url = requestUrl(req);
    if (!url) {
      res.writeHead(400, SECURITY_HEADERS);
      res.end();
      return;
    }
    if (!url.pathname.startsWith('/api/'))
      return serveStaticFile(req, res, url.pathname, deps.opts.staticDir);

    const reply = createJsonReply(res, SECURITY_HEADERS);
    if (!isBrowserOriginAllowed(req.headers)) return reply(403, { error: 'forbidden origin' });
    const ctx = authenticate(deps, { req, res, url, reply });
    if (ctx) answerApi(ctx);
  };
}
