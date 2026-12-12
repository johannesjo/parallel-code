/**
 * What a viewed HTML page is served with: its content policy, the small script
 * the app adds to it, and the file types it may load from its folder.
 */

/**
 * No network: the page may load and fetch only from its own origin, which the
 * server limits to the page's folder. Inline code, eval and WebAssembly are
 * allowed because pages built by a script need them; the sandbox, not the
 * policy, keeps that code away from the app.
 *
 * shortcut: peer connections (WebRTC) and DNS prefetches are not fetches and
 * Chromium has no policy directive for them, so a hostile page could still
 * signal out that way (as in the visualization frame). Upgrade path: view pages in a
 * WebContentsView of their own, in a session with WebRTC switched off.
 */
export const HTML_PAGE_CSP = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:",
  "style-src 'self' 'unsafe-inline' blob: data:",
  "img-src 'self' data: blob:",
  "font-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "connect-src 'self' data: blob:",
  "worker-src 'self' blob:",
  // A sibling page in a frame, such as one side of a before/after comparison.
  "frame-src 'self'",
  "form-action 'none'",
  "base-uri 'self'",
].join('; ');

/**
 * Runs before the page's own code. Escape inside the frame never reaches the
 * app's keyboard handling, so it is passed on unless the page kept it; a load
 * the policy refused tells the app the page may be missing parts.
 * Plain text, free of backticks, `${` and a closing script tag.
 */
const BRIDGE = `(() => {
  const post = (pcPage) => parent.postMessage({ pcPage }, '*');
  let told = false;
  addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.isComposing) return;
    // Asked once every listener has heard the press: the page may keep it for itself.
    setTimeout(() => {
      if (!event.defaultPrevented) post('close');
    }, 0);
  });
  const blocked = () => {
    if (told) return;
    told = true;
    post('blocked');
  };
  addEventListener('securitypolicyviolation', blocked);
  // A page framed inside this one (a before/after pair) speaks through it.
  addEventListener('message', (event) => {
    const said = event.source !== parent && event.data && event.data.pcPage;
    if (said === 'close') post('close');
    if (said === 'blocked') blocked();
  });
})();`;

const INJECTED =
  `<meta http-equiv="Content-Security-Policy" content="${HTML_PAGE_CSP}">` +
  `<script>${BRIDGE}</script>`;

/**
 * Where the added markup goes: after a leading doctype, so the page keeps its
 * standards mode, and otherwise at the very start. Read as Latin-1 so each
 * character is one byte, whatever the page's encoding.
 */
const LEADING_DOCTYPE = /^(?:\xEF\xBB\xBF)?\s*(?:<!--[\s\S]*?-->\s*)*<!doctype[^>]*>/i;
const LEADING_BOM = /^\xEF\xBB\xBF/;
const META_CHARSET = /<meta[^>]+charset\s*=\s*["']?\s*([\w-]+)/i;

/** The page with the policy and bridge added, and the charset to serve it in. */
export function preparePage(page: Buffer): { body: Buffer; charset: string } {
  const head = page.subarray(0, 4096).toString('latin1');
  const at = LEADING_DOCTYPE.exec(head)?.[0].length ?? LEADING_BOM.exec(head)?.[0].length ?? 0;
  // The added markup pushes the page's own charset past where browsers look for
  // it (the first 1024 bytes), so it is sent in the header instead.
  const charset = META_CHARSET.exec(page.subarray(0, 1024).toString('latin1'))?.[1] ?? 'utf-8';
  return {
    body: Buffer.concat([page.subarray(0, at), Buffer.from(INJECTED), page.subarray(at)]),
    charset: charset.toLowerCase(),
  };
}

/**
 * The files a page may load, by extension: what pages are built from. Other
 * files in the folder, such as keys or databases, are refused.
 */
const CONTENT_TYPES: Record<string, string> = {
  html: 'text/html',
  htm: 'text/html',
  css: 'text/css',
  js: 'text/javascript',
  mjs: 'text/javascript',
  cjs: 'text/javascript',
  json: 'application/json',
  geojson: 'application/geo+json',
  topojson: 'application/json',
  map: 'application/json',
  wasm: 'application/wasm',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  txt: 'text/plain',
  md: 'text/markdown',
  xml: 'application/xml',
  yaml: 'text/yaml',
  yml: 'text/yaml',
  gltf: 'model/gltf+json',
  glb: 'model/gltf-binary',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  bmp: 'image/bmp',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
};

/** The content type to serve `fileName` as, or undefined when pages may not load it. */
export function pageContentType(fileName: string): string | undefined {
  const dot = fileName.lastIndexOf('.');
  if (dot <= 0) return undefined;
  return CONTENT_TYPES[fileName.slice(dot + 1).toLowerCase()];
}
