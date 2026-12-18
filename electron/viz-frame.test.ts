import { describe, expect, it, vi } from 'vitest';

const { handle } = vi.hoisted(() => ({ handle: vi.fn() }));
vi.mock('electron', () => ({ protocol: { handle } }));

import { runInNewContext } from 'node:vm';
import { vizFrameDocument } from './shared/viz-frame.js';
import { guardFrameNavigation, registerVizFrameProtocol } from './viz-frame.js';

type Navigate = (event: { isMainFrame: boolean; url: string; preventDefault(): void }) => void;

/** Whether the guard stops this navigation. */
function blocks(isMainFrame: boolean, url: string): boolean {
  let listener: Navigate | undefined;
  guardFrameNavigation({ on: (_name: string, fn: Navigate) => (listener = fn) } as never);
  const preventDefault = vi.fn();
  listener?.({ isMainFrame, url, preventDefault });
  return preventDefault.mock.calls.length > 0;
}

describe('visualization frame protocol', () => {
  it('serves the bridge page under a policy with no network access', async () => {
    registerVizFrameProtocol();
    const [scheme, handler] = handle.mock.calls[0] as [string, () => Response];
    expect(scheme).toBe('pc-viz');

    const response = handler();
    const policy = response.headers.get('content-security-policy') ?? '';
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("form-action 'none'");
    expect(policy).not.toMatch(/https?:|connect-src|\*/);

    const page = await response.text();
    expect(page).toContain('window.parallelCode');
    // The policy travels in the page too, ahead of the first script.
    expect(page.indexOf('http-equiv="Content-Security-Policy"')).toBeGreaterThan(0);
    expect(page.indexOf('http-equiv="Content-Security-Policy"')).toBeLessThan(
      page.indexOf('<script>'),
    );
  });
});

interface PageApi {
  getData(): unknown;
  onData(listener: (data: unknown) => void): () => void;
  openTask(taskId: string): Promise<unknown>;
  answerTask(taskId: string, options?: { near?: unknown }): Promise<unknown>;
  sendMessage(taskId: string, text: string): Promise<unknown>;
  newTask(options: { projectId: string; prompt: string }): Promise<unknown>;
  openNewTask(options: { projectId?: string; prompt?: string }): Promise<unknown>;
  ui: { card(options: { title: string }): unknown };
}

/** Just enough of an element for the cards to be built from, to see where the sheet goes. */
function element() {
  const children: Record<string, unknown>[] = [];
  return {
    children,
    // Every element here stands in the page; the kit adds its sheet anew only once it is gone.
    isConnected: true,
    dataset: {},
    style: {},
    setAttribute: () => undefined,
    append: (...added: Record<string, unknown>[]) => children.push(...added),
    prepend: (...added: Record<string, unknown>[]) => children.unshift(...added),
  };
}

/** A key press as a listener sees it. */
interface KeyPress {
  key: string;
  defaultPrevented: boolean;
  preventDefault(): void;
}

/** Runs the served page's script against a stand-in for the frame's window. */
function runBridge() {
  const listeners = new Map<string, ((event: unknown) => void)[]>();
  const timers: (() => void)[] = [];
  const sent: Record<string, unknown>[] = [];
  const written: string[] = [];
  const head = element();
  const parent = { postMessage: (message: Record<string, unknown>) => sent.push(message) };
  const listen = (type: string, listener: (event: unknown) => void) =>
    listeners.set(type, [...(listeners.get(type) ?? []), listener]);
  const frame: Record<string, unknown> = {
    parent,
    console,
    addEventListener: listen,
    setTimeout: (run: () => void) => timers.push(run),
    document: {
      // As in a browser, opening the document anew drops the window's listeners.
      open: () => listeners.clear(),
      write: (html: string) => written.push(html),
      close: () => undefined,
      head,
      createElement: element,
    },
  };
  frame.window = frame;
  const script = /<script>([\s\S]*)<\/script>/.exec(vizFrameDocument())?.[1] ?? '';
  runInNewContext(script, frame);
  // As in a browser: every listener hears the event, in the order they were added,
  // and a timer set by one of them runs only after the last.
  const emit = (type: string, event: unknown) => {
    listeners.get(type)?.forEach((fn) => fn(event));
    timers.splice(0).forEach((run) => run());
  };
  const keyPress = (key: string): KeyPress => ({
    key,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
  });
  return {
    sent,
    written,
    head,
    api: frame.parallelCode as PageApi,
    fromApp: (message: Record<string, unknown>, source: unknown = parent) =>
      emit('message', { source, data: { pcViz: 1, ...message } }),
    /** A key listener of the page's own, on the window as the bridge's is. */
    pageHears: (listener: (press: KeyPress) => void) =>
      listen('keydown', (event) => listener(event as KeyPress)),
    press: (key: string) => emit('keydown', keyPress(key)),
    closes: () => sent.filter((message) => message.type === 'close').length,
  };
}

describe('the page API a visualization is given', () => {
  it('says it is ready, then writes in the page it is handed, once', () => {
    const bridge = runBridge();
    expect(bridge.sent).toEqual([{ pcViz: 1, type: 'ready' }]);

    bridge.fromApp({ type: 'load', html: '<p>map</p>' });
    bridge.fromApp({ type: 'load', html: '<p>another</p>' });
    expect(bridge.written).toEqual(['<p>map</p>']);
  });

  it('hands the page the latest data, on arrival and to a listener added later', () => {
    const bridge = runBridge();
    const first = { version: 1, projects: [], tasks: [] };
    const early: unknown[] = [];
    const late: unknown[] = [];
    expect(bridge.api.getData()).toBeNull();
    const stop = bridge.api.onData((data) => early.push(data));

    bridge.fromApp({ type: 'data', data: first });
    bridge.api.onData((data) => late.push(data));
    expect(bridge.api.getData()).toEqual(first);
    expect(early).toEqual([first]);
    expect(late).toEqual([first]);

    stop();
    bridge.fromApp({ type: 'data', data: { ...first, version: 2 } });
    expect(early).toHaveLength(1);
    expect(late).toHaveLength(2);
  });

  it('keeps working after the page is written in', () => {
    const bridge = runBridge();
    bridge.fromApp({ type: 'load', html: '<p>map</p>' });
    bridge.fromApp({ type: 'data', data: { version: 1, projects: [], tasks: [] } });
    expect(bridge.api.getData()).toEqual({ version: 1, projects: [], tasks: [] });

    bridge.press('a');
    bridge.press('Escape');
    expect(bridge.closes()).toBe(1);
  });

  it('leaves the view open when the page keeps an Escape press for itself', () => {
    const bridge = runBridge();
    bridge.fromApp({ type: 'load', html: '<p>map</p>' });
    // Added after the page is written in, so it hears the press after the bridge does.
    bridge.pageHears((press) => {
      if (press.key === 'Escape') press.preventDefault();
    });

    bridge.press('Escape');
    expect(bridge.closes()).toBe(0);
  });

  it('asks the app to act and settles each request with the app’s own answer', async () => {
    const bridge = runBridge();
    const opened = bridge.api.openTask('t1');
    const sent = bridge.api.sendMessage('t1', 'Add tests');
    const started = bridge.api.newTask({ projectId: 'p1', prompt: 'Fix login' });
    void bridge.api.openNewTask({ prompt: 'Add a cart' });
    void bridge.api.answerTask('t2');
    expect(bridge.sent.slice(1)).toEqual([
      { pcViz: 1, type: 'action', id: 1, action: { action: 'openTask', taskId: 't1' } },
      {
        pcViz: 1,
        type: 'action',
        id: 2,
        action: { action: 'sendMessage', taskId: 't1', text: 'Add tests' },
      },
      {
        pcViz: 1,
        type: 'action',
        id: 3,
        action: { action: 'newTask', projectId: 'p1', prompt: 'Fix login' },
      },
      { pcViz: 1, type: 'action', id: 4, action: { action: 'openNewTask', prompt: 'Add a cart' } },
      { pcViz: 1, type: 'action', id: 5, action: { action: 'answerTask', taskId: 't2' } },
    ]);

    bridge.fromApp({ type: 'result', id: 3, ok: true, value: { taskId: 't9' } });
    bridge.fromApp({ type: 'result', id: 2, ok: false, error: 'Not allowed to act on agents.' });
    bridge.fromApp({ type: 'result', id: 1, ok: true });
    await expect(started).resolves.toEqual({ taskId: 't9' });
    await expect(sent).rejects.toThrow('Not allowed to act on agents.');
    await expect(opened).resolves.toBeUndefined();
  });

  it('tells the app where the page drew the task it asks to answer, as a plain box', () => {
    const bridge = runBridge();
    const box = { left: 10, top: 20, width: 30, height: 40 };
    const house = {
      getBoundingClientRect: () => ({ ...box, x: 10, y: 20, right: 40, bottom: 60 }),
    };
    void bridge.api.answerTask('t1', { near: house });
    void bridge.api.answerTask('t1', { near: { ...box, label: 'dropped' } });
    // A box that is not one is left out: the question still opens, in its corner.
    void bridge.api.answerTask('t1', { near: { left: 10, top: 'x', width: 30, height: 40 } });
    void bridge.api.answerTask('t1', {});
    const near = bridge.sent.slice(1).map((message) => (message.action as { near?: unknown }).near);
    expect(near).toEqual([box, box, undefined, undefined]);
    expect(bridge.sent.slice(3).map((message) => 'near' in (message.action as object))).toEqual([
      false,
      false,
    ]);
  });

  it('rejects, as every action does, when where the page drew the task cannot be read', async () => {
    const bridge = runBridge();
    const gone = {
      getBoundingClientRect: () => {
        throw new Error('The house was pulled down');
      },
    };
    let asked: Promise<unknown> | undefined;
    expect(() => {
      asked = bridge.api.answerTask('t1', { near: gone });
    }).not.toThrow();
    await expect(asked).rejects.toThrow('The house was pulled down');
    expect(bridge.sent).toEqual([{ pcViz: 1, type: 'ready' }]);
  });

  it('styles the cards with the sheet that came with the page, ahead of the page’s own', () => {
    const bridge = runBridge();
    bridge.head.children.push({ textContent: 'page styles' });
    bridge.fromApp({ type: 'load', html: '<p>map</p>', css: '.pc-card {}' });
    bridge.api.ui.card({ title: 'Fix login' });
    expect(bridge.head.children.map((child) => child.textContent)).toEqual([
      '.pc-card {}',
      'page styles',
    ]);
  });

  it('gives a page the sheet without a card, and takes the app’s new theme in place', () => {
    const bridge = runBridge();
    const sheets = () => bridge.head.children.map((child) => child.textContent);
    bridge.fromApp({ type: 'load', html: '<p>map</p>', css: '.pc-button {}' });
    expect(sheets()).toEqual(['.pc-button {}']);
    bridge.fromApp({ type: 'style', css: '.pc-button { color: red; }' });
    bridge.fromApp({ type: 'style', css: 42 });
    expect(sheets()).toEqual(['.pc-button { color: red; }']);
  });

  it('listens to the app only, not to a message from any other window', () => {
    const bridge = runBridge();
    bridge.fromApp({ type: 'load', html: '<p>planted</p>' }, { postMessage: () => undefined });
    expect(bridge.written).toEqual([]);
  });
});

describe('embedded frame navigation', () => {
  it('lets a frame load the visualization page', () => {
    expect(blocks(false, 'pc-viz://frame/')).toBe(false);
    expect(blocks(false, 'about:blank')).toBe(false);
  });

  it('lets a frame load a viewed HTML page and the pages beside it', () => {
    expect(blocks(false, 'pc-page://0f3c2a9e-1b2c-4d5e-8f90-a1b2c3d4e5f6/report.html')).toBe(false);
  });

  it('stops a frame from leaving for a website, a file or a page of its own making', () => {
    expect(blocks(false, 'https://example.com/?leak=1')).toBe(true);
    expect(blocks(false, 'file:///etc/passwd')).toBe(true);
    expect(blocks(false, 'data:text/html,<script>1</script>')).toBe(true);
    expect(blocks(false, 'blob:null/1b2c')).toBe(true);
  });

  it('leaves the main frame to the window’s own navigation guard', () => {
    expect(blocks(true, 'https://example.com/')).toBe(false);
  });
});
