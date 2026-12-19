import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PageSelection } from './page-selection';

const mocks = vi.hoisted(() => ({ invoke: vi.fn(async () => 'pc-page://token/page.html') }));
vi.mock('../lib/ipc', () => ({ invoke: mocks.invoke }));

import { SandboxedPage } from './SandboxedPage';

beforeEach(() => {
  // happy-dom loads no frame from an address; an empty inline page gives each frame a window.
  const getAttribute = HTMLIFrameElement.prototype.getAttribute;
  vi.spyOn(HTMLIFrameElement.prototype, 'getAttribute').mockImplementation(function (
    this: HTMLIFrameElement,
    name: string,
  ) {
    return name === 'srcdoc' ? '' : getAttribute.call(this, name);
  });
});

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

async function mount(): Promise<{
  heard: (PageSelection | null)[];
  hovers: (PageSelection | null)[];
  frame: HTMLIFrameElement;
}> {
  const heard: (PageSelection | null)[] = [];
  const hovers: (PageSelection | null)[] = [];
  render(
    () => (
      <SandboxedPage
        filePath="/work/page.html"
        onSelection={(s) => heard.push(s)}
        onHover={(h) => hovers.push(h)}
      />
    ),
    document.body,
  );
  await vi.waitFor(() => expect(document.querySelector('iframe')).not.toBeNull());
  const frame = document.querySelector('iframe');
  if (!frame) throw new Error('No frame');
  vi.spyOn(frame, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 50, 400, 300));
  return { heard, hovers, frame };
}

const say = (source: MessageEventSource | null, data: unknown) =>
  window.dispatchEvent(new MessageEvent('message', { data, source }));

it('hears a selection from the page own frame, placed in the window', async () => {
  const { heard, frame } = await mount();
  say(frame.contentWindow, {
    pcPage: 'selection',
    text: 'op log',
    before: 'The ',
    after: ' is',
    rect: { left: 10, top: 20, width: 30, height: 40 },
  });
  expect(heard).toEqual([
    {
      text: 'op log',
      before: 'The',
      after: 'is',
      rect: { left: 110, top: 70, width: 30, height: 40 },
    },
  ]);
  say(frame.contentWindow, { pcPage: 'selection', text: '' });
  expect(heard.at(-1)).toBeNull();
});

it('hears the block under the pointer from the page own frame, apart from the selection', async () => {
  const { heard, hovers, frame } = await mount();
  const rect = { left: 10, top: 20, width: 30, height: 40 };
  say(frame.contentWindow, { pcPage: 'hover', text: 'Revenue', before: '', after: '', rect });
  say(window, { pcPage: 'hover', text: 'spoofed', rect });
  say(frame.contentWindow, { pcPage: 'hover', text: '' });
  expect(hovers).toEqual([
    { text: 'Revenue', before: '', after: '', rect: { left: 110, top: 70, width: 30, height: 40 } },
    null,
  ]);
  expect(heard).toEqual([]);
});

it('ignores a selection message from any other source', async () => {
  const { heard } = await mount();
  say(window, { pcPage: 'selection', text: 'spoofed' });
  say(null, { pcPage: 'selection', text: 'spoofed' });
  expect(heard).toEqual([]);
});

it('caps what an oversized message carries', async () => {
  const { heard, frame } = await mount();
  say(frame.contentWindow, {
    pcPage: 'selection',
    text: 'x'.repeat(100_000),
    before: 'y'.repeat(9_999),
  });
  expect(heard[0]?.text).toHaveLength(2000);
  expect(heard[0]?.before).toHaveLength(200);
});

it('drops a flood of messages', async () => {
  const { heard, frame } = await mount();
  for (let i = 0; i < 500; i++) say(frame.contentWindow, { pcPage: 'selection', text: 'a' });
  expect(heard.length).toBeLessThan(100);
  expect(heard.length).toBeGreaterThan(0);
});
