import type { IncomingMessage, ServerResponse } from 'http';

export const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
};

interface OriginHeaders {
  origin?: string;
  host?: string;
}

/**
 * Browser clients send an `Origin` header on WebSocket upgrades and on
 * cross-site fetches; non-browser clients (the MCP coordinator client, curl)
 * send none. A page this server itself served has an Origin whose host equals
 * the request's `Host`; any other Origin is some other site — a tab open on
 * the LAN, a page that guessed the desktop's address — using the user's
 * browser to reach the server. WebSockets are exempt from the same-origin
 * policy, so without this a foreign page could at least open a socket and
 * probe. (Auth still needs the token, which lives in the SPA's own
 * localStorage and is unreadable cross-origin; that, not this check, is what
 * defeats DNS rebinding.) No Origin is allowed: the token still gates every
 * API route and socket.
 */
export function isBrowserOriginAllowed(headers: OriginHeaders): boolean {
  const origin = headers.origin;
  if (origin === undefined) return true;
  const host = headers.host;
  if (!host) return false;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false; // "null" (sandboxed/opaque origin) or garbage
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  return parsed.host.toLowerCase() === host.toLowerCase();
}

/**
 * The request's path and query, or null when its target cannot be parsed
 * (`//`, say), which would otherwise throw out of the handler before auth.
 * Routing needs no Host, and a client can send any Host.
 */
export function requestUrl(req: IncomingMessage): URL | null {
  try {
    return new URL(req.url ?? '/', 'http://localhost');
  } catch {
    return null;
  }
}

/** Query-string tokens leak into logs and history, so only the legacy WebSocket URL
 *  handshake may use them; every /api/* route requires the Authorization header. */
export function extractRawToken(req: IncomingMessage, allowQuery = false): string | null {
  const auth = req.headers.authorization;
  if (auth?.startsWith('Bearer ')) return auth.slice(7);
  if (!allowQuery) return null;
  return requestUrl(req)?.searchParams.get('token') ?? null;
}

/** Read and JSON-parse a request body with a hard size cap. */
export function readJsonBody(
  req: IncomingMessage,
  maxBytes = 64 * 1024,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk: Buffer) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > maxBytes) {
        tooLarge = true;
        // Reject but keep draining: destroying the socket here would tear down
        // the connection before the caller's error reply (e.g. 413) can be
        // written, and the client would see a reset instead of the response.
        reject(new Error('Body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) return;
      // Decode once from the full buffer so a multi-byte UTF-8 char split
      // across chunk boundaries isn't corrupted (matters for non-ASCII prompts).
      const data = Buffer.concat(chunks).toString('utf8');
      let parsed: unknown;
      try {
        parsed = data ? JSON.parse(data) : {};
      } catch {
        reject(new Error('Invalid JSON request body'));
        return;
      }
      // Every route reads named fields; `null` would throw on access and surface as a 500.
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        reject(new Error('Invalid JSON request body'));
        return;
      }
      resolve(parsed as Record<string, unknown>);
    });
    req.on('error', reject);
  });
}

export type JsonReply = (status: number, body: unknown) => void;

export function createJsonReply(
  res: ServerResponse,
  securityHeaders: Record<string, string>,
): JsonReply {
  return (status: number, body: unknown) => {
    if (res.headersSent) return;
    res.writeHead(status, { ...securityHeaders, 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
}

/** Long-polls must release server-side waiters when the agent cancels the tool call. */
export function abortOnClientClose(res: ServerResponse): AbortSignal {
  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });
  return controller.signal;
}
