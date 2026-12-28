import type { IncomingMessage, ServerResponse } from 'http';
import type { RemoteAgent } from './protocol.js';
import type { CanvasAgents } from './canvas-agents.js';
import { extractRawToken, type JsonReply } from './http-helpers.js';
import type { PhoneAccess } from './phone-access.js';
import type { StartRemoteServerOptions } from './server-options.js';
import type { TokenRole, Tokens } from './tokens.js';

/** What the server's routes work with. */
export interface ApiDeps {
  opts: StartRemoteServerOptions;
  phones: PhoneAccess;
  canvasAgents: CanvasAgents;
  tokens: Tokens;
  agentList: () => RemoteAgent[];
}

/** One authenticated request to `/api/`, as the route handlers see it. */
export interface ApiRequest extends Omit<ApiDeps, 'tokens'> {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  rawToken: string;
  role: TokenRole;
  reply: JsonReply;
  /** Authentication happens before the body arrives. A phone forgotten, or a server
   *  stopped, while its body was still uploading must not act on that token. */
  stillPaired: () => boolean;
}

/** Refuse a request without a valid token, or describe it for its handler. */
export function authenticate(
  deps: ApiDeps,
  request: Pick<ApiRequest, 'req' | 'res' | 'url' | 'reply'>,
): ApiRequest | null {
  const { tokens, ...shared } = deps;
  const rawToken = extractRawToken(request.req);
  const role = tokens.roleOf(request.req, rawToken);
  if (rawToken === null || role === null) {
    request.reply(401, { error: 'unauthorized' });
    return null;
  }
  const stillPaired = () =>
    !deps.phones.isStopping() && tokens.classifyCandidate(rawToken) === 'paired';
  return { ...shared, ...request, rawToken, role, stillPaired };
}
