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

/** Longest selection, and longest stretch of text around it, the bridge reports. */
const SELECTION_TEXT_CHARS = 2000;
const SELECTION_CONTEXT_CHARS = 80;
const SELECTION_QUIET_MS = 150;
/** How long the pointer rests on a block before the bridge reports it. */
const HOVER_REST_MS = 50;

/**
 * Runs before the page's own code. Escape inside the frame never reaches the
 * app's keyboard handling, so it is passed on unless the page kept it; a load
 * the policy refused tells the app the page may be missing parts; a text
 * selection, and the block under the pointer, are reported, so the app can
 * offer Comment and Ask beside them.
 * Plain text, free of backticks, `${` and a closing script tag. Its regular
 * expressions double their backslashes, which the template literal halves.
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
  // The selection, a moment after it stops changing, and once more when it clears.
  const squash = (text) => text.replace(/\\s+/g, ' ').trim();
  const blockOf = (node) => {
    let el = node && node.nodeType === 1 ? node : node && node.parentElement;
    while (el && el.parentElement && getComputedStyle(el).display.indexOf('inline') === 0)
      el = el.parentElement;
    return el;
  };
  const ownBlock = (block) => block && block !== document.body && block !== document.documentElement;
  // Where a block's text column starts: a list item's marker stands left of
  // its box, in the list's.
  const columnLeft = (block) => {
    const left = block.getBoundingClientRect().left;
    const list = block.tagName === 'LI' && block.parentElement;
    return list ? Math.min(left, list.getBoundingClientRect().left) : left;
  };
  // A box widened to the left edge of its block's column: the app's bar, in
  // the margin beyond that edge, then stays clear of the text before it.
  const fromColumn = (box, block) => {
    const left = ownBlock(block) ? Math.min(box.left, columnLeft(block)) : box.left;
    return { left, top: box.top, width: box.left + box.width - left, height: box.height };
  };
  // The text of the selection's block before its start (or after its end).
  const around = (node, offset, forward) => {
    const block = blockOf(node);
    if (!block) return '';
    const range = document.createRange();
    range.selectNodeContents(block);
    if (forward) range.setStart(node, offset);
    else range.setEnd(node, offset);
    const text = squash(range.toString());
    return forward ? text.slice(0, ${SELECTION_CONTEXT_CHARS}) : text.slice(-${SELECTION_CONTEXT_CHARS});
  };
  let selectionShown = false;
  const reportSelection = () => {
    const selection = getSelection();
    const text = selection && !selection.isCollapsed ? squash(selection.toString()) : '';
    if (!text) {
      if (!selectionShown) return;
      selectionShown = false;
      parent.postMessage({ pcPage: 'selection', text: '' }, '*');
      return;
    }
    const range = selection.getRangeAt(0);
    const box = range.getBoundingClientRect();
    selectionShown = true;
    parent.postMessage(
      {
        pcPage: 'selection',
        text: text.slice(0, ${SELECTION_TEXT_CHARS}),
        before: around(range.startContainer, range.startOffset, false),
        after: around(range.endContainer, range.endOffset, true),
        rect: fromColumn(box, blockOf(range.startContainer)),
      },
      '*',
    );
  };
  let quiet;
  const reportSoon = () => {
    clearTimeout(quiet);
    quiet = setTimeout(reportSelection, ${SELECTION_QUIET_MS});
  };
  document.addEventListener('selectionchange', reportSoon);
  // The text a block shows itself: blocks nested in it are blocks of their own.
  const ownText = (el) => {
    let text = '';
    for (const child of el.childNodes) {
      if (child.nodeType === 3) text += child.nodeValue;
      else if (child.nodeType === 1 && getComputedStyle(child).display.indexOf('inline') === 0)
        text += ownText(child);
    }
    return text;
  };
  // The page's text just before (or after) a block, from the nearest ancestor that has any.
  const beside = (el, forward) => {
    const range = document.createRange();
    let text = '';
    for (let scope = el.parentElement; scope && !text; scope = scope.parentElement) {
      range.selectNodeContents(scope);
      if (forward) range.setStartAfter(el);
      else range.setEndBefore(el);
      text = squash(range.toString());
    }
    return forward ? text.slice(0, ${SELECTION_CONTEXT_CHARS}) : text.slice(-${SELECTION_CONTEXT_CHARS});
  };
  // The block under the pointer, once it rests there, and once more when it leaves the blocks.
  let pointedAt = null;
  let pointerY = NaN;
  let hovered = null;
  let hoveredBox = '';
  const textOf = (block) => (ownBlock(block) ? squash(ownText(block)) : '');
  const levelWithHovered = () => {
    const box = hovered.getBoundingClientRect();
    return pointerY >= box.top && pointerY <= box.top + box.height;
  };
  const reportHover = () => {
    let block = blockOf(pointedAt);
    let text = textOf(block);
    // Over no other block but level with the hovered one, the pointer is
    // crossing the margin to the app's bar beside it: the block stays hovered.
    if (!text && pointedAt && hovered && levelWithHovered()) {
      block = hovered;
      text = textOf(block);
    }
    if (!text) {
      if (!hovered) return;
      hovered = null;
      parent.postMessage({ pcPage: 'hover', text: '' }, '*');
      return;
    }
    const box = block.getBoundingClientRect();
    const where = [box.left, box.top, box.width, box.height].join();
    if (block === hovered && where === hoveredBox) return;
    hovered = block;
    hoveredBox = where;
    parent.postMessage(
      {
        pcPage: 'hover',
        text: text.slice(0, ${SELECTION_TEXT_CHARS}),
        before: beside(block, false),
        after: beside(block, true),
        rect: fromColumn(box, block),
      },
      '*',
    );
  };
  let resting;
  const hoverSoon = () => {
    clearTimeout(resting);
    resting = setTimeout(reportHover, ${HOVER_REST_MS});
  };
  addEventListener('mouseover', (event) => {
    pointedAt = event.target;
    pointerY = event.clientY;
    hoverSoon();
  });
  // Off the hovered block, moving level with it or away from it.
  addEventListener('mousemove', (event) => {
    pointerY = event.clientY;
    if (hovered && blockOf(event.target) !== hovered) hoverSoon();
  });
  // Off the page, onto the app's own bar for instance.
  addEventListener('mouseout', (event) => {
    if (event.relatedTarget) return;
    pointedAt = null;
    hoverSoon();
  });
  // Scrolling moves the selection, or the block under the pointer, under the app's bar.
  addEventListener(
    'scroll',
    () => {
      if (selectionShown) reportSoon();
      if (hovered) hoverSoon();
    },
    true,
  );
  // A selection made in a framed page is passed up with its box moved into this frame.
  const relaySelection = (event) => {
    const frame = Array.prototype.find.call(
      document.querySelectorAll('iframe'),
      (candidate) => candidate.contentWindow === event.source,
    );
    const sent = event.data;
    if (!frame || !sent) return;
    const origin = frame.getBoundingClientRect();
    const rect = sent.rect;
    parent.postMessage(
      {
        pcPage: 'selection',
        text: sent.text,
        before: sent.before,
        after: sent.after,
        rect: rect && { left: rect.left + origin.left, top: rect.top + origin.top, width: rect.width, height: rect.height },
      },
      '*',
    );
  };
  // A page framed inside this one (a before/after pair) speaks through it.
  addEventListener('message', (event) => {
    const said = event.source !== parent && event.data && event.data.pcPage;
    if (said === 'close') post('close');
    if (said === 'blocked') blocked();
    if (said === 'selection') relaySelection(event);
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
