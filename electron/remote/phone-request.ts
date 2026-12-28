import type { ApiRequest } from './api-request.js';
import { readJsonBody } from './http-helpers.js';

export function isPrototypeKey(id: string): boolean {
  return id === '__proto__' || id === 'constructor' || id === 'prototype';
}

/** The task ID that a phone's path names, or null when it cannot be one. */
export function decodeTaskId(param: string): string | null {
  try {
    const taskId = decodeURIComponent(param);
    // Reject prototype-chain keys at the boundary. The renderer also guards
    // with Object.hasOwn, but blocking here keeps a mobile-token request
    // from ever reaching a setStore path with a dangerous key.
    return isPrototypeKey(taskId) ? null : taskId;
  } catch {
    // decodeURIComponent throws URIError on a malformed escape (e.g. "%"). The request
    // handler has no outer try/catch, so an unguarded throw would take down the main process.
    return null;
  }
}

/** The file a phone's `path` query names, or null after refusing it. */
export function queryFilePath(ctx: ApiRequest): string | null {
  const filePath = ctx.url.searchParams.get('path');
  if (filePath && filePath.length <= 4096 && !filePath.includes('\0')) return filePath;
  ctx.reply(400, { error: 'invalid path' });
  return null;
}

/** Answer with what the desktop returns, or with why it failed. */
export function replyWith(ctx: ApiRequest, pending: Promise<unknown>, status = 200): void {
  pending
    .then((result) => ctx.reply(status, result))
    .catch((err) => ctx.reply(500, { error: String(err) }));
}

/** Read a paired phone's JSON body and act on it, unless the phone lost its pairing meanwhile. */
export function withPairedBody(
  ctx: ApiRequest,
  act: (body: Record<string, unknown>) => void,
  maxBytes?: number,
): void {
  readJsonBody(ctx.req, maxBytes)
    .then((body) => {
      if (!ctx.stillPaired()) return ctx.reply(401, { error: 'Phone disconnected' });
      act(body);
    })
    .catch(() => ctx.reply(400, { error: 'bad request' }));
}
