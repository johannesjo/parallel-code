// Keeping the main window usable when its page hangs or dies.
//
// A reported freeze while selecting chat text ended with the page's renderer
// exiting 35 s into the hang. Nothing brought it back: agents kept running in
// main, but the window stayed dead until the app was restarted. And the log
// said only "unresponsive", never where the page was stuck.
//
// Typed structurally instead of against `BrowserWindow` so the behaviour can be
// tested without an Electron runtime. `BrowserWindow` satisfies these shapes.
import { warn } from './log.js';

const HANG_STACK_POLICY = 'include-js-call-stacks-in-crash-reports';
// A page that dies again this soon after a reload is probably dying on load,
// and reloading it again would loop.
const RELOAD_COOLDOWN_MS = 60_000;
// Chromium never settles the stack request while no script runs.
const STACK_TIMEOUT_MS = 2_000;

export interface HealthWindow {
  isDestroyed(): boolean;
  on(event: 'unresponsive' | 'responsive', listener: () => void): unknown;
  readonly webContents: {
    isDestroyed(): boolean;
    reload(): void;
    on(
      event: 'render-process-gone',
      listener: (event: unknown, details: { reason: string; exitCode: number }) => void,
    ): unknown;
    // Electron types this as Promise<string> | Promise<void>.
    readonly mainFrame: { collectJavaScriptCallStack(): Promise<unknown> };
  };
}

interface HeadersDetails {
  resourceType: string;
  webContentsId?: number;
  responseHeaders?: Record<string, string[]>;
}

export interface HeadersSession {
  webRequest: {
    onHeadersReceived(
      filter: { urls: string[] },
      listener: (
        details: HeadersDetails,
        callback: (response: { responseHeaders?: Record<string, string[]> }) => void,
      ) => void,
    ): void;
  };
}

/**
 * Let main read the JS stack of the window's page while it hangs. Chromium
 * shares it only with pages that send this header; a meta tag is not enough.
 */
export function optInToHangStacks(session: HeadersSession, webContentsId: number): void {
  // file:// is the packaged page; localhost is the Vite dev server.
  const urls = ['file://*/*', 'http://localhost/*', 'http://127.0.0.1/*'];
  session.webRequest.onHeadersReceived({ urls }, (details, callback) => {
    if (details.resourceType !== 'mainFrame' || details.webContentsId !== webContentsId) {
      callback({});
      return;
    }
    const responseHeaders = { ...details.responseHeaders, 'Document-Policy': [HANG_STACK_POLICY] };
    callback({ responseHeaders });
  });
}

/**
 * Reload the window's page when its renderer dies, and log where the page is
 * stuck when it stops responding. `now` is injectable for tests.
 */
export function watchWindowHealth(win: HealthWindow, now: () => number = Date.now): void {
  let lastReload = -Infinity;
  win.webContents.on('render-process-gone', (_event, details) => {
    warn('window', 'renderer process gone', { ...details });
    // Destroying the window ends its renderer too; that is a close, not a crash.
    if (win.isDestroyed() || win.webContents.isDestroyed()) return;
    if (now() - lastReload < RELOAD_COOLDOWN_MS) {
      warn('window', 'not reloading: the page died again within a minute of the last reload');
      return;
    }
    lastReload = now();
    warn('window', 'reloading the page');
    // Running agents survive: their PTYs live in main and the page reattaches.
    win.webContents.reload();
  });
  win.on('unresponsive', () => {
    warn('window', 'window unresponsive');
    void logHangStack(win);
  });
  win.on('responsive', () => warn('window', 'window responsive again'));
}

async function logHangStack(win: HealthWindow): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), STACK_TIMEOUT_MS);
  });
  try {
    const stack = await Promise.race([
      win.webContents.mainFrame.collectJavaScriptCallStack(),
      timeout,
    ]);
    warn('window', 'hung page stack', { stack: describeStack(stack) });
  } catch (err) {
    warn('window', 'could not read the hung page stack', { err: String(err) });
  } finally {
    clearTimeout(timer);
  }
}

function describeStack(stack: unknown): string {
  if (stack === 'timeout') {
    return 'none: no script was running, so the hang is in layout, paint or the engine';
  }
  return typeof stack === 'string' ? stack : 'unavailable';
}
