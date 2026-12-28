import type { IncomingMessage, ServerResponse } from 'http';
import { existsSync, readFile, statSync } from 'fs';
import { extname, isAbsolute, join, relative, resolve } from 'path';
import { warn } from '../log.js';
import { SECURITY_HEADERS } from './http-helpers.js';

/**
 * Content-Security-Policy for the mobile SPA. The SPA is a Solid bundle with
 * inline `style` attributes, an xterm canvas, and one WebSocket back to this
 * server; nothing loads from anywhere else. Scripts are restricted to the
 * bundle so an injected string can never become code in the page that holds
 * the terminal token. The socket target is derived from the request's Host so
 * `connect-src` stays tight whichever IP the phone reached us on.
 */
export function buildRemoteCsp(host: string | undefined): string {
  // Host lands inside a header value: only accept hostname/IP/port characters
  // so a crafted Host cannot append directives.
  const safeHost = host && /^[A-Za-z0-9.\-:[\]]{1,255}$/.test(host) ? host : null;
  const socketSources = safeHost ? ` ws://${safeHost} wss://${safeHost}` : '';
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self'${socketSources}`,
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
  ].join('; ');
}

const MIME: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

/** Whether a phone UI path can be served; like existsSync, a failed stat means no. */
function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** Serves the phone UI: its files, and its page for every app route. */
export function serveStaticFile(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  staticDir: string,
): void {
  const filePath = pathname === '/' ? '/index.html' : pathname;
  const fullPath = resolve(staticDir, filePath.replace(/^\/+/, ''));
  const rel = relative(staticDir, fullPath);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    res.writeHead(400, SECURITY_HEADERS);
    res.end('Bad request');
    return;
  }

  const serveFile = (path: string, ct: string, cc: string) => {
    // Electron streams ASAR entries through cached temporary extractions, which
    // can disappear while the app is running. readFile reads the archive directly.
    readFile(path, (error, data) => {
      if (error) {
        warn('remote', 'Failed to read phone UI asset', { code: error.code });
        res.writeHead(500, {
          ...SECURITY_HEADERS,
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end('Unable to load the phone app. Restart Parallel Code and try again.');
        return;
      }
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        // The policy governs documents; assets only need to be served by one.
        ...(ct.startsWith('text/html')
          ? { 'Content-Security-Policy': buildRemoteCsp(req.headers.host) }
          : {}),
        'Content-Type': ct,
        'Cache-Control': cc,
      });
      res.end(data);
    });
  };

  if (!isFile(fullPath)) {
    const indexPath = join(staticDir, 'index.html');
    // Only app routes fall back to the page. A missing asset, such as a hashed
    // bundle from before an update, must fail: HTML in its place breaks the import.
    if (!extname(fullPath) && existsSync(indexPath)) {
      serveFile(indexPath, 'text/html', 'no-cache');
      return;
    }
    res.writeHead(404, SECURITY_HEADERS);
    res.end('Not found');
    return;
  }

  const ext = extname(fullPath);
  const contentType = MIME[ext] ?? 'application/octet-stream';
  // HTML and the web manifest must revalidate so app/manifest changes reach
  // already-installed PWA clients. Icons live at stable (non-content-hashed)
  // URLs, so cache them briefly rather than immutably. Only Vite's hashed
  // JS/CSS bundles are safe to pin immutable for a year.
  let cacheControl: string;
  if (ext === '.html' || ext === '.webmanifest' || filePath === '/sw.js') {
    cacheControl = 'no-cache';
  } else if (ext === '.png' || ext === '.svg' || ext === '.ico') {
    cacheControl = 'public, max-age=86400';
  } else {
    cacheControl = 'public, max-age=31536000, immutable';
  }
  serveFile(fullPath, contentType, cacheControl);
}
