import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), editAsDocument: vi.fn() }));
vi.mock('../lib/ipc', () => ({ invoke: mocks.invoke }));
vi.mock('../documents/store', () => ({ editAsDocument: mocks.editAsDocument }));

import { IPC } from '../../electron/ipc/channels';
import { setStore } from '../store/core';
import { closeHtmlPage, viewHtmlPage, viewedHtmlPage } from '../store/html-page';
import { HtmlPageViewer } from './HtmlPageViewer';

const PAGE_URL = 'pc-page://0f3c2a9e-1b2c-4d5e-8f90-a1b2c3d4e5f6/recap.html';
let dispose: (() => void) | undefined;

beforeEach(() => {
  // happy-dom loads no frame from an address, leaves it without a window and logs an
  // error for each. Reading an empty inline page instead gives every frame a window.
  const getAttribute = HTMLIFrameElement.prototype.getAttribute;
  vi.spyOn(HTMLIFrameElement.prototype, 'getAttribute').mockImplementation(function (
    this: HTMLIFrameElement,
    name: string,
  ) {
    return name === 'srcdoc' ? '' : getAttribute.call(this, name);
  });
  mocks.invoke.mockImplementation(async (channel: string) =>
    channel === IPC.OpenHtmlPage ? PAGE_URL : '',
  );
  dispose = render(() => <HtmlPageViewer />, document.body);
});
afterEach(() => {
  closeHtmlPage();
  setStore({ tasks: {}, activeTaskId: null });
  dispose?.();
  document.body.innerHTML = '';
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

const frame = () => document.querySelector<HTMLIFrameElement>('iframe.html-page-frame');
const shownFrame = () =>
  vi.waitFor(() => {
    const shown = frame();
    if (!shown) throw new Error('no frame yet');
    return shown;
  });
const button = (title: string) =>
  document.querySelector<HTMLButtonElement>(`button[aria-label="${title}"]`);
/** A message the page in `from` posts to the app. */
function post(from: Window | null, data: unknown): void {
  const event = new MessageEvent('message', { data });
  Object.defineProperty(event, 'source', { value: from });
  window.dispatchEvent(event);
}

it('shows the page sandboxed at the address main granted its folder', async () => {
  viewHtmlPage('/work/app/recap.html');
  const shown = await shownFrame();
  expect(mocks.invoke).toHaveBeenCalledWith(IPC.OpenHtmlPage, {
    filePath: '/work/app/recap.html',
  });
  expect(shown.getAttribute('src')).toBe(PAGE_URL);
  // Scripts run, but no popups, downloads or navigation of the app's window.
  expect(shown.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin allow-forms');
  expect(document.querySelector('.html-page-title')?.textContent).toBe('recap.html');
});

it('closes on Escape from inside the page, and ignores what other windows post', async () => {
  viewHtmlPage('/work/app/recap.html');
  const shown = await shownFrame();
  expect(shown.contentWindow).not.toBeNull();
  post(window, { pcPage: 'close' });
  expect(viewedHtmlPage()).toBe('/work/app/recap.html');
  post(shown.contentWindow, { pcPage: 'close' });
  expect(viewedHtmlPage()).toBeNull();
  expect(frame()).toBeNull();
});

it('leaves the title bar in reach', async () => {
  viewHtmlPage('/work/app/recap.html');
  const overlay = (await shownFrame()).closest<HTMLElement>('.dialog-overlay');
  expect(overlay?.style.top).toBe('var(--full-window-top, 0px)');
});

it('says when the page tried to load from the internet, without moving the header', async () => {
  viewHtmlPage('/work/app/recap.html');
  const shown = await shownFrame();
  const note = document.querySelector<HTMLElement>('.html-page-note');
  expect(note?.style.visibility).toBe('hidden');
  post(shown.contentWindow, { pcPage: 'blocked' });
  expect(note?.style.visibility).toBe('visible');
});

it('ignores a page that floods the app until the flood stops', async () => {
  let now = 1_000_000;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
  viewHtmlPage('/work/app/recap.html');
  const shown = await shownFrame();
  for (let i = 0; i < 60; i++) post(shown.contentWindow, { pcPage: 'noise' });
  post(shown.contentWindow, { pcPage: 'close' });
  expect(viewedHtmlPage()).toBe('/work/app/recap.html');
  // A second later Escape from the page is heard again.
  now += 1001;
  post(shown.contentWindow, { pcPage: 'close' });
  expect(viewedHtmlPage()).toBeNull();
  clock.mockRestore();
});

it('keeps Open in browser at hand', async () => {
  viewHtmlPage('/work/app/recap.html');
  await shownFrame();
  button('Open in browser')?.click();
  expect(mocks.invoke).toHaveBeenCalledWith(IPC.OpenPath, { filePath: '/work/app/recap.html' });
});

it('opens the page as a document, with document workspaces on', async () => {
  viewHtmlPage('/work/app/recap.html');
  await shownFrame();
  const edit = () =>
    [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Edit');
  expect(edit()).toBeUndefined();
  setStore({ documentWorkspacesEnabled: true });
  edit()?.click();
  expect(mocks.editAsDocument).toHaveBeenCalledWith('/work/app/recap.html', undefined);
  expect(viewedHtmlPage()).toBeNull();
  setStore({ documentWorkspacesEnabled: false });
});

it('says why a page could not be shown', async () => {
  mocks.invoke.mockRejectedValue(
    new Error(
      "Error invoking remote method 'open_html_page': Error: Only HTML files can be viewed",
    ),
  );
  viewHtmlPage('/work/app/recap.html');
  await vi.waitFor(() =>
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      'Could not show recap.html: Only HTML files can be viewed',
    ),
  );
  expect(frame()).toBeNull();
});

it('waits, unseen, while another task is active, and closes with its own', async () => {
  setStore({ tasks: { a: { id: 'a' }, b: { id: 'b' } }, activeTaskId: 'a' } as never);
  viewHtmlPage('/work/app/recap.html', 'a');
  const overlay = (await shownFrame()).closest<HTMLElement>('.dialog-overlay');
  setStore('activeTaskId', 'b');
  expect(viewedHtmlPage()).toBe('/work/app/recap.html');
  expect(overlay?.hidden).toBe(true);
  setStore('activeTaskId', 'a');
  expect(overlay?.hidden).toBe(false);

  setStore('activeTaskId', 'b');
  setStore('tasks', { a: undefined } as never);
  expect(viewedHtmlPage()).toBeNull();
});

it('shows a page opened from a card, whichever task is active', async () => {
  setStore({ tasks: { a: { id: 'a' }, b: { id: 'b' } }, activeTaskId: 'b' } as never);
  viewHtmlPage('/work/app/recap.html', 'a');
  const overlay = (await shownFrame()).closest<HTMLElement>('.dialog-overlay');
  expect(overlay?.hidden).toBe(false);
});
