import { errMessage } from '../lib/log';
import { createRateLimit } from './action-gate';
import { parseFrameMessage } from './messages';
import type { VizAction, VizSnapshot } from './types';

export interface VizFrameHostOptions {
  frame: Pick<HTMLIFrameElement, 'contentWindow'>;
  /** The visualization's page, written into the frame once it says it is ready. */
  html: string;
  /** The stylesheet of the cards and controls the page may use, sent along with it. */
  css: string;
  onAction(action: VizAction): Promise<unknown>;
  onClose(): void;
  /** The page sent more than the app can keep up with. Nothing more is read from it. */
  onFlood(): void;
}

/**
 * Far above what a page has reason to send (one message per click), and far
 * below what stalls the app: a page posting thousands of messages per tick
 * froze the whole window before this limit.
 */
const MESSAGES_PER_SECOND = 200;

export interface VizFrameHost {
  /** Sends the latest data; data from before the page loaded reaches it on load. */
  sendData(snapshot: VizSnapshot): void;
  /** Sends the stylesheet again after the app's theme changed; sent with the page if not loaded. */
  sendCss(css: string): void;
  dispose(): void;
}

/**
 * The app's end of the conversation with a visualization's frame. The page is
 * untrusted: only messages from this frame are read, and each is checked
 * before anything acts on it.
 */
export function connectVizFrame(options: VizFrameHostOptions): VizFrameHost {
  let loaded = false;
  let latest: VizSnapshot | undefined;
  let css = options.css;
  // '*' because a sandboxed frame has no origin to name. The frame cannot
  // leave its page (see guardFrameNavigation), so nothing else can be listening.
  const post = (message: Record<string, unknown>) =>
    options.frame.contentWindow?.postMessage({ pcViz: 1, ...message }, '*');
  const answer = (id: number, action: VizAction) =>
    options.onAction(action).then(
      (value) => post({ type: 'result', id, ok: true, value }),
      (error: unknown) => post({ type: 'result', id, ok: false, error: errMessage(error) }),
    );
  const withinBudget = createRateLimit(MESSAGES_PER_SECOND, 1000);
  const onMessage = (event: MessageEvent) => {
    const frameWindow = options.frame.contentWindow;
    // A frame with no window yet has said nothing; without this, a message from nowhere would match it.
    if (!frameWindow || event.source !== frameWindow) return;
    // Counted before it is read: nonsense costs the app as much as an action does.
    if (!withinBudget()) {
      window.removeEventListener('message', onMessage);
      return options.onFlood();
    }
    const message = parseFrameMessage(event.data);
    if (!message) return;
    if (message.type === 'close') return options.onClose();
    if (message.type === 'action') return void answer(message.id, message.action);
    // A page that says "ready" again gets nothing: it is already loaded.
    if (loaded) return;
    loaded = true;
    post({ type: 'load', html: options.html, css });
    if (latest) post({ type: 'data', data: latest });
  };
  window.addEventListener('message', onMessage);
  return {
    sendData(snapshot) {
      latest = snapshot;
      if (loaded) post({ type: 'data', data: snapshot });
    },
    sendCss(next) {
      if (next === css) return;
      css = next;
      if (loaded) post({ type: 'style', css });
    },
    dispose: () => window.removeEventListener('message', onMessage),
  };
}
