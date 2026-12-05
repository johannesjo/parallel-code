import { afterEach, describe, expect, it, vi } from 'vitest';
import { connectVizFrame, type VizFrameHost } from './frame-host';
import type { VizSnapshot } from './types';

const snapshot: VizSnapshot = { version: 1, projects: [], tasks: [] };
let host: VizFrameHost | undefined;

function setup(onAction = vi.fn(async (): Promise<unknown> => undefined)) {
  const frameWindow = { postMessage: vi.fn() };
  const onClose = vi.fn();
  const onFlood = vi.fn();
  host = connectVizFrame({
    frame: { contentWindow: frameWindow as unknown as Window },
    html: '<p>map</p>',
    css: '.pc-card {}',
    onAction,
    onClose,
    onFlood,
  });
  const receive = (data: unknown, source: unknown = frameWindow) => {
    const event = new MessageEvent('message', { data });
    Object.defineProperty(event, 'source', { value: source });
    window.dispatchEvent(event);
  };
  const sent = () => frameWindow.postMessage.mock.calls.map(([message]) => message as unknown);
  return { host, receive, sent, onAction, onClose, onFlood };
}

afterEach(() => host?.dispose());

describe('visualization frame host', () => {
  it('writes the page into the frame once it is ready, then the data it was waiting for', () => {
    const { host, receive, sent } = setup();
    host.sendData(snapshot);
    expect(sent()).toEqual([]);

    receive({ pcViz: 1, type: 'ready' });
    expect(sent()).toEqual([
      { pcViz: 1, type: 'load', html: '<p>map</p>', css: '.pc-card {}' },
      { pcViz: 1, type: 'data', data: snapshot },
    ]);

    // A second "ready" must not hand the page over again.
    receive({ pcViz: 1, type: 'ready' });
    expect(sent()).toHaveLength(2);
  });

  it('sends a changed theme to the page, or with the page when it is not loaded yet', () => {
    const { host, receive, sent } = setup();
    host.sendCss('.pc-card { color: red; }');
    expect(sent()).toEqual([]);
    receive({ pcViz: 1, type: 'ready' });
    host.sendCss('.pc-card { color: red; }');
    host.sendCss('.pc-card { color: blue; }');
    expect(sent()).toEqual([
      { pcViz: 1, type: 'load', html: '<p>map</p>', css: '.pc-card { color: red; }' },
      // The same sheet twice is sent once.
      { pcViz: 1, type: 'style', css: '.pc-card { color: blue; }' },
    ]);
  });

  it('answers an action with its result, or with the reason it was refused', async () => {
    const onAction = vi
      .fn<() => Promise<unknown>>()
      .mockResolvedValueOnce({ taskId: 't9' })
      .mockRejectedValueOnce(new Error('Task not found.'));
    const { receive, sent } = setup(onAction);
    receive({ pcViz: 1, type: 'action', id: 1, action: { action: 'openTask', taskId: 't1' } });
    receive({ pcViz: 1, type: 'action', id: 2, action: { action: 'stopAgent', taskId: 't1' } });
    await vi.waitFor(() => expect(sent()).toHaveLength(2));
    expect(onAction).toHaveBeenCalledWith({ action: 'openTask', taskId: 't1' });
    expect(sent()).toEqual([
      { pcViz: 1, type: 'result', id: 1, ok: true, value: { taskId: 't9' } },
      { pcViz: 1, type: 'result', id: 2, ok: false, error: 'Task not found.' },
    ]);
  });

  it('closes when the page passes on an Escape press', () => {
    const { receive, onClose } = setup();
    receive({ pcViz: 1, type: 'close' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('ignores messages from any other window, and malformed ones from the frame', () => {
    const { receive, sent, onAction, onClose } = setup();
    const action = { action: 'stopAgent', taskId: 't1' };
    receive({ pcViz: 1, type: 'action', id: 1, action }, window);
    receive({ pcViz: 1, type: 'close' }, {});
    receive({ pcViz: 1, type: 'action', id: 1, action: { action: 'deleteEverything' } });
    expect(onAction).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(sent()).toEqual([]);
  });

  it('reads nothing while the frame has no window to speak from', () => {
    const onClose = vi.fn();
    host = connectVizFrame({
      frame: { contentWindow: null },
      html: '<p>map</p>',
      css: '',
      onAction: vi.fn(async () => undefined),
      onClose,
      onFlood: vi.fn(),
    });
    const event = new MessageEvent('message', { data: { pcViz: 1, type: 'close' } });
    Object.defineProperty(event, 'source', { value: null });
    window.dispatchEvent(event);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('takes 200 messages in a second, then reports the flood and reads nothing more', () => {
    const { receive, onAction, onFlood } = setup();
    const open = { pcViz: 1, type: 'action', id: 1, action: { action: 'openTask', taskId: 't1' } };
    for (let count = 0; count < 200; count++) receive(open);
    expect(onFlood).not.toHaveBeenCalled();

    receive(open);
    receive(open);
    expect(onFlood).toHaveBeenCalledTimes(1);
    expect(onAction).toHaveBeenCalledTimes(200);
  });

  it('counts what it cannot read towards a flood, but not what other windows send', () => {
    const { receive, onFlood } = setup();
    for (let count = 0; count < 300; count++) receive('noise', window);
    expect(onFlood).not.toHaveBeenCalled();
    for (let count = 0; count < 201; count++) receive('noise');
    expect(onFlood).toHaveBeenCalledTimes(1);
  });

  it('stops listening once disposed', () => {
    const { host, receive, onClose } = setup();
    host.dispose();
    receive({ pcViz: 1, type: 'close' });
    expect(onClose).not.toHaveBeenCalled();
  });
});
