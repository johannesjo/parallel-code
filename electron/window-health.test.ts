import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock('./log.js', () => ({ warn: mocks.warn }));

import {
  optInToHangStacks,
  watchWindowHealth,
  type HealthWindow,
  type HeadersSession,
} from './window-health.js';

type Listener = (...args: unknown[]) => void;

interface FakeWindow extends HealthWindow {
  emit(event: string, ...args: unknown[]): void;
  reloads: number;
  destroyed: boolean;
}

function fakeWindow(collectStack: () => Promise<unknown>): FakeWindow {
  const listeners = new Map<string, Listener[]>();
  const on = (event: string, listener: Listener) => {
    listeners.set(event, [...(listeners.get(event) ?? []), listener]);
  };
  const win: FakeWindow = {
    reloads: 0,
    destroyed: false,
    emit: (event, ...args) => listeners.get(event)?.forEach((l) => l(...args)),
    isDestroyed: () => win.destroyed,
    on,
    webContents: {
      on: on as HealthWindow['webContents']['on'],
      isDestroyed: () => win.destroyed,
      reload: () => void win.reloads++,
      mainFrame: { collectJavaScriptCallStack: collectStack },
    },
  };
  return win;
}

const gone = (win: FakeWindow) =>
  win.emit('render-process-gone', {}, { reason: 'clean-exit', exitCode: 0 });

describe('watchWindowHealth', () => {
  beforeEach(() => mocks.warn.mockClear());
  afterEach(() => vi.useRealTimers());

  // The reported freeze: the page died 35 s into a hang with reason
  // "clean-exit", and the window stayed dead until the app was restarted.
  it('reloads the page when its renderer dies, even on a clean exit', () => {
    const win = fakeWindow(() => Promise.resolve());
    watchWindowHealth(win);
    gone(win);
    expect(win.reloads).toBe(1);
  });

  it('does not reload a window that is being destroyed', () => {
    const win = fakeWindow(() => Promise.resolve());
    watchWindowHealth(win);
    win.destroyed = true;
    gone(win);
    expect(win.reloads).toBe(0);
  });

  // A page that dies while loading would otherwise reload forever.
  it('stops reloading when the page dies again within a minute', () => {
    let now = 1_000_000;
    const win = fakeWindow(() => Promise.resolve());
    watchWindowHealth(win, () => now);
    gone(win);
    now += 59_000;
    gone(win);
    expect(win.reloads).toBe(1);
    now += 2_000;
    gone(win);
    expect(win.reloads).toBe(2);
  });

  it('logs the script that was running when the window hangs', async () => {
    const win = fakeWindow(() => Promise.resolve('\n    at onSelect (index.js:1:2)'));
    watchWindowHealth(win);
    win.emit('unresponsive');
    await vi.waitFor(() =>
      expect(mocks.warn).toHaveBeenCalledWith('window', 'hung page stack', {
        stack: '\n    at onSelect (index.js:1:2)',
      }),
    );
  });

  // Chromium never settles the request when no script is running, which is
  // itself the answer: the hang is in layout, paint or the engine.
  it('logs that no script was running when the stack never arrives', async () => {
    vi.useFakeTimers();
    const win = fakeWindow(() => new Promise(() => {}));
    watchWindowHealth(win);
    win.emit('unresponsive');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(mocks.warn).toHaveBeenCalledWith('window', 'hung page stack', {
      stack: expect.stringContaining('no script was running'),
    });
  });

  it('logs why the stack could not be read', async () => {
    const win = fakeWindow(() => Promise.reject(new Error('Website owner has not opted in')));
    watchWindowHealth(win);
    win.emit('unresponsive');
    await vi.waitFor(() =>
      expect(mocks.warn).toHaveBeenCalledWith('window', 'could not read the hung page stack', {
        err: 'Error: Website owner has not opted in',
      }),
    );
  });
});

describe('optInToHangStacks', () => {
  type Details = {
    resourceType: string;
    webContentsId?: number;
    responseHeaders?: Record<string, string[]>;
  };
  type HeadersListener = (details: Details, callback: (response: object) => void) => void;

  function capture(): { session: HeadersSession; respond: (details: Details) => object } {
    let listener: HeadersListener | undefined;
    const session = {
      webRequest: { onHeadersReceived: (_filter: unknown, l: HeadersListener) => (listener = l) },
    } as unknown as HeadersSession;
    const respond = (details: Details) => {
      let response: object = {};
      listener?.(details, (r) => (response = r));
      return response;
    };
    return { session, respond };
  }

  it("opts the window's page in so a hang's stack can be read", () => {
    const { session, respond } = capture();
    optInToHangStacks(session, 7);
    const response = respond({
      resourceType: 'mainFrame',
      webContentsId: 7,
      responseHeaders: { 'Content-Type': ['text/html'] },
    });
    expect(response).toEqual({
      responseHeaders: {
        'Content-Type': ['text/html'],
        'Document-Policy': ['include-js-call-stacks-in-crash-reports'],
      },
    });
  });

  it('leaves other pages and subresources untouched', () => {
    const { session, respond } = capture();
    optInToHangStacks(session, 7);
    expect(respond({ resourceType: 'mainFrame', webContentsId: 8 })).toEqual({});
    expect(respond({ resourceType: 'script', webContentsId: 7 })).toEqual({});
  });
});
