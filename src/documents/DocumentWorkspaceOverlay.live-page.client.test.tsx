import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setStore } from '../store/core';
import { DocumentWorkspacePanel } from './DocumentWorkspacePanel';
import { closeDocumentWorkspace, openDocumentWorkspace, refreshDocumentSnapshot } from './store';
import { IPC } from '../../electron/ipc/channels';
import * as ipc from '../lib/ipc';
import { focusAnnotation } from './workspace-ui';

vi.mock('../lib/platform', () => ({
  isMac: false,
  windowChromeTopInset: 34,
  mod: 'Ctrl',
  alt: 'Alt',
}));

const SCRIPTED =
  '<!doctype html><html><body><p>Static text.</p><div id="app"></div>' +
  '<script>app.textContent = "Built";</script></body></html>';
const STATIC = '<!doctype html><html><body><p>Static text.</p></body></html>';

let content = SCRIPTED;
let dispose: (() => void) | undefined;

beforeEach(() => {
  // happy-dom loads no frame from an address; an empty inline page gives each frame a window.
  const getAttribute = HTMLIFrameElement.prototype.getAttribute;
  vi.spyOn(HTMLIFrameElement.prototype, 'getAttribute').mockImplementation(function (
    this: HTMLIFrameElement,
    name: string,
  ) {
    return name === 'srcdoc' ? '' : getAttribute.call(this, name);
  });
  vi.spyOn(ipc, 'invoke').mockImplementation(async (channel) => {
    if (channel === IPC.ReadDocument) return { content, missing: false };
    if (channel === IPC.OpenHtmlPage) return 'pc-page://token/page.html';
    return [];
  });
});

afterEach(() => {
  closeDocumentWorkspace();
  focusAnnotation(null);
  dispose?.();
  document.body.replaceChildren();
  setStore({ projects: [], activeDocumentProjectId: null, documentWorkspacesEnabled: false });
  content = SCRIPTED;
  vi.restoreAllMocks();
});

async function openPage(documentPath = 'page.html'): Promise<HTMLElement> {
  setStore({
    projects: [
      {
        id: 'site',
        name: 'Site',
        path: '/projects/site',
        color: '',
        kind: 'document',
        documentPath,
      },
    ],
    activeDocumentProjectId: 'site',
    documentWorkspacesEnabled: true,
  });
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <DocumentWorkspacePanel />, host);
  await openDocumentWorkspace('site');
  return host;
}

const livePage = (host: HTMLElement) => host.querySelector<HTMLElement>('.docws-live-page');
const opened = () =>
  vi.mocked(ipc.invoke).mock.calls.filter(([channel]) => channel === IPC.OpenHtmlPage);

it('reads a page its scripts build as the real page, and edits its text', async () => {
  const host = await openPage();
  await vi.waitFor(() => expect(livePage(host)?.querySelector('iframe')).not.toBeNull());
  expect(opened().at(-1)?.[1]).toEqual({ filePath: '/projects/site/page.html' });
  expect(livePage(host)?.classList.contains('is-hidden')).toBe(false);
  expect(host.querySelector('.docws-scroll')?.classList.contains('is-hidden')).toBe(true);
  const loads = opened().length;

  host.querySelector<HTMLButtonElement>('[aria-label="Edit"]')?.click();
  expect(livePage(host)?.classList.contains('is-hidden')).toBe(true);
  // Unloaded while editing, so the page's scripts pause.
  expect(livePage(host)?.querySelector('iframe')).toBeNull();
  expect(host.querySelector('.docws-scroll')?.classList.contains('is-hidden')).toBe(false);
  await vi.waitFor(() =>
    expect(host.querySelector('[data-page]')?.textContent).toContain('Static text.'),
  );

  // Edits made meanwhile load nothing until reading resumes, then load once.
  content = SCRIPTED.replace('Static text.', 'Changed text.');
  await refreshDocumentSnapshot();
  await vi.waitFor(() =>
    expect(host.querySelector('[data-page]')?.textContent).toContain('Changed text.'),
  );
  expect(opened()).toHaveLength(loads);
  host.querySelector<HTMLButtonElement>('[aria-label="Edit"]')?.click();
  expect(livePage(host)?.classList.contains('is-hidden')).toBe(false);
  await vi.waitFor(() => expect(livePage(host)?.querySelector('iframe')).not.toBeNull());
  expect(opened()).toHaveLength(loads + 1);
});

it('reloads the page when its file changes', async () => {
  const host = await openPage();
  await vi.waitFor(() => expect(livePage(host)?.querySelector('iframe')).not.toBeNull());
  const loads = opened().length;
  content = SCRIPTED.replace('Static text.', 'Changed text.');
  await refreshDocumentSnapshot();
  await vi.waitFor(() => expect(opened()).toHaveLength(loads + 1));
});

it('keeps reading a page without scripts inline, where text can be selected', async () => {
  content = STATIC;
  const host = await openPage();
  await vi.waitFor(() => expect(host.querySelector('[data-page]')).not.toBeNull());
  expect(livePage(host)).toBeNull();
  expect(host.querySelector('.docws-scroll')?.classList.contains('is-hidden')).toBe(false);
});

it('keeps a scripted page inline when the page server would not serve its file', async () => {
  const host = await openPage('page.md');
  await vi.waitFor(() => expect(host.querySelector('[data-page]')).not.toBeNull());
  expect(livePage(host)).toBeNull();
  expect(opened()).toHaveLength(0);
});

it('switches to Edit when a comment is picked, since only the text layer shows passages', async () => {
  const host = await openPage();
  await vi.waitFor(() => expect(livePage(host)?.querySelector('iframe')).not.toBeNull());
  focusAnnotation('note-1');
  await vi.waitFor(() =>
    expect(host.querySelector('[aria-label="Edit"]')?.getAttribute('aria-pressed')).toBe('true'),
  );
  expect(livePage(host)?.classList.contains('is-hidden')).toBe(true);
});
