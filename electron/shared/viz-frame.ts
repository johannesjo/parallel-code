import { HTML_PAGE_SCHEME } from './html-page.js';
import { VIZ_UI_KIT } from './viz-ui-kit.js';

/**
 * The page every visualization runs in. The main process serves it and the
 * renderer embeds it, so both read its address and rules from here.
 */

/** A scheme of its own, so the frame gets its own content policy instead of the app's. */
export const VIZ_SCHEME = 'pc-viz';
export const VIZ_FRAME_URL = `${VIZ_SCHEME}://frame/`;

/**
 * No network: a visualization is told what it needs by the app and has nowhere
 * else to fetch from or send to. Inline code is the point, so it is allowed.
 *
 * shortcut: peer connections (WebRTC) are not fetches and Chromium has no
 * policy directive for them, so a hostile page could still signal out that
 * way. Upgrade path: serve visualizations in a webview of their own with
 * WebRTC switched off.
 */
export const VIZ_FRAME_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'media-src data: blob:',
  'font-src data:',
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

/**
 * Whether a frame embedded in the app may show this address: a visualization
 * or a viewed HTML page, both served under a no-network policy. `about:` pages
 * carry their embedder's policy and load nothing, so they stay allowed.
 */
export function isAllowedFrameUrl(url: string): boolean {
  return (
    url.startsWith(`${VIZ_SCHEME}:`) ||
    url.startsWith(`${HTML_PAGE_SCHEME}:`) ||
    url.startsWith('about:')
  );
}

/**
 * What runs before the visualization's own code: `window.parallelCode`, and
 * the loader that swaps the visualization in. Plain text rather than a
 * function turned into text, because a bundler may rewrite a function's body.
 * Keep it free of backticks, `${` and a closing script tag.
 */
const BRIDGE = `(() => {
  const listeners = new Set();
  const pending = new Map();
  let data = null;
  let nextId = 1;
  let loaded = false;
  const post = (message) => parent.postMessage({ pcViz: 1, ...message }, '*');
  const act = (action, payload) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      post({ type: 'action', id, action: { ...payload, action } });
    });
  const settle = (message) => {
    const waiting = pending.get(message.id);
    if (!waiting) return;
    pending.delete(message.id);
    if (message.ok) waiting.resolve(message.value);
    else waiting.reject(new Error(message.error || 'The app refused this action.'));
  };
  const tell = (listener) => {
    try {
      listener(data);
    } catch (error) {
      console.error(error);
    }
  };
  const onKey = (event) => {
    if (event.key !== 'Escape') return;
    // Asked once the press has reached every listener: one the page adds to the
    // window is heard after this one, and may still keep the press for itself.
    setTimeout(() => {
      if (!event.defaultPrevented) post({ type: 'close' });
    }, 0);
  };
  const onMessage = (event) => {
    const message = event.data;
    if (event.source !== parent || !message || message.pcViz !== 1) return;
    if (message.type === 'data') {
      data = message.data;
      [...listeners].forEach(tell);
    } else if (message.type === 'result') settle(message);
    else if (message.type === 'load' && !loaded) load(message.html, message.css);
    else if (message.type === 'style' && typeof message.css === 'string') kit.style(message.css);
  };
  const listen = () => {
    addEventListener('message', onMessage);
    addEventListener('keydown', onKey);
  };
  const load = (html, css) => {
    loaded = true;
    document.open();
    // document.open() drops every listener on the window, these two included.
    listen();
    // Held before the page's own code runs, which may build a card at once.
    if (typeof css === 'string') kit.style(css);
    document.write(html);
    document.close();
    // A page that only uses the classes has built no card to add them.
    kit.style();
  };
  const openTask = (taskId) => act('openTask', { taskId });
  // Where the page drew the task, as plain numbers; the question opens beside it.
  // A near that throws when read rejects, so the page's catch sees it as with any action.
  const answerTask = (taskId, options) => {
    let near;
    try {
      near = options && kit.box(options.near);
    } catch (error) {
      return Promise.reject(error);
    }
    return act('answerTask', near ? { taskId, near } : { taskId });
  };
  const kit = (${VIZ_UI_KIT})({
    openTask,
    answerTask,
    projects: () => (data && data.projects) || [],
  });
  window.parallelCode = Object.freeze({
    getData: () => data,
    onData: (listener) => {
      listeners.add(listener);
      if (data) tell(listener);
      return () => listeners.delete(listener);
    },
    openTask,
    answerTask,
    finishTask: (taskId) => act('finishTask', { taskId }),
    stopAgent: (taskId) => act('stopAgent', { taskId }),
    sendMessage: (taskId, text) => act('sendMessage', { taskId, text }),
    newTask: (options) => act('newTask', { ...options }),
    openNewTask: (options) => act('openNewTask', { ...options }),
    ui: kit.ui,
  });
  listen();
  post({ type: 'ready' });
})();`;

/**
 * The empty page a visualization is written into. The policy is repeated as a
 * `<meta>` in case a response header is ever not applied to this scheme; a
 * policy on a document outlives `document.open()`.
 */
export function vizFrameDocument(): string {
  return (
    '<!doctype html><html><head><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="${VIZ_FRAME_CSP}">` +
    `</head><body><script>${BRIDGE}</script></body></html>`
  );
}
