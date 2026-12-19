import { randomUUID } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import { HTML_PAGE_SCHEME } from '../shared/html-page.js';
import { HTML_PAGE_CSP, pageContentType, preparePage } from './page.js';

const HTML_RE = /\.html?$/i;

export interface HtmlPageServer {
  /** Grants the page's folder an origin of its own; resolves to the page's address there. */
  open(filePath: string): Promise<string>;
  /** Answers a request under the scheme, from the folder its origin was granted. */
  handle(request: Request): Promise<Response>;
}

/**
 * Serves viewed HTML pages. Each folder a page was opened from gets a random
 * origin, so a page reaches nothing but the web files under its own folder,
 * and pages from different folders cannot read each other's.
 *
 * shortcut: grants last until the app quits — revoke them on close if pages
 * should lose access as soon as their viewer does.
 */
export function createHtmlPageServer(): HtmlPageServer {
  const rootByToken = new Map<string, string>();
  const tokenByRoot = new Map<string, string>();

  async function open(filePath: string): Promise<string> {
    // The name may be a link; what gets served is its target, so both must be pages.
    const real = await fs.realpath(filePath);
    if (![filePath, real].every((p) => HTML_RE.test(p)))
      throw new Error('Only HTML files can be viewed as pages.');
    if (!(await fs.stat(real)).isFile()) throw new Error(`${filePath} is not a file.`);
    if ([filePath, real].some((p) => path.basename(p).startsWith('.')))
      throw new Error('Hidden pages are not shown here; open it in the browser.');
    // The folder the user sees the page in is what it may read; a link out of
    // it would hand the page another folder's files.
    const root = await fs.realpath(path.dirname(filePath));
    if (path.dirname(real) !== root)
      throw new Error('This page links to a file in another folder; open it in the browser.');
    let token = tokenByRoot.get(root);
    if (!token) {
      token = randomUUID();
      tokenByRoot.set(root, token);
      rootByToken.set(token, root);
    }
    return `${HTML_PAGE_SCHEME}://${token}/${encodeURIComponent(path.basename(real))}`;
  }

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const root = rootByToken.get(url.host);
    if (!root) return refuse(404, 'Not found');
    const file = await servableFile(root, url.pathname);
    if (typeof file === 'number') return refuse(file, file === 404 ? 'Not found' : 'Forbidden');
    const headers = {
      'content-security-policy': HTML_PAGE_CSP,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    };
    if (file.type === 'text/html') {
      // The page may have gone since it was checked; say so, not a network error.
      const page = await fs.readFile(file.path).catch(() => undefined);
      if (!page) return refuse(404, 'Not found');
      const { body, charset } = preparePage(page);
      return new Response(new Uint8Array(body), {
        headers: { ...headers, 'content-type': `text/html; charset=${charset}` },
      });
    }
    // Streamed: a page's video or data file may be far larger than the page.
    const body = Readable.toWeb(createReadStream(file.path)) as ReadableStream<Uint8Array>;
    return new Response(body as unknown as BodyInit, {
      headers: { ...headers, 'content-type': file.type },
    });
  }

  return { open, handle };
}

function refuse(status: number, text: string): Response {
  return new Response(text, {
    status,
    headers: { 'content-type': 'text/plain', 'content-security-policy': "default-src 'none'" },
  });
}

/**
 * The file a request may read, or the status refusing it. Hidden files and
 * folders (`.env`, `.git`) stay out of reach, as does anything a link leads to
 * outside the folder.
 */
async function servableFile(
  root: string,
  pathname: string,
): Promise<{ path: string; type: string } | number> {
  let segments: string[];
  try {
    segments = pathname.split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    // A malformed escape names no file.
    return 404;
  }
  if (segments.length === 0) return 404;
  if (segments.some((s) => s.startsWith('.') || /[\\/\0]/.test(s))) return 403;
  let real: string;
  try {
    real = await fs.realpath(path.join(root, ...segments));
  } catch {
    return 404;
  }
  const relative = path.relative(root, real);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return 403;
  if (relative.split(path.sep).some((s) => s.startsWith('.'))) return 403;
  const type = pageContentType(real);
  if (!type) return 403;
  const stat = await fs.stat(real).catch(() => undefined);
  if (!stat?.isFile()) return 404;
  return { path: real, type };
}
