import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setStore } from '../store/core';
import { DocumentWorkspacePanel } from './DocumentWorkspacePanel';
import {
  addDocumentAnnotation,
  closeDocumentWorkspace,
  documentStore,
  openDocumentWorkspace,
  refreshDocumentSnapshot,
  setDocumentComposerDraft,
  setDocumentSelection,
} from './store';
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
  vi.spyOn(ipc, 'invoke').mockImplementation(async (channel, args) => {
    if (channel === IPC.SaveDocumentAnnotation) return args?.annotation;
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

async function openPage(
  documentPath = 'page.html',
  quickEditSource?: string,
): Promise<HTMLElement> {
  setStore({
    projects: [
      {
        id: 'site',
        name: 'Site',
        path: '/projects/site',
        color: '',
        kind: 'document',
        documentPath,
        quickEditSource,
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
function moreItem(host: HTMLElement, label: string) {
  host.querySelector<HTMLButtonElement>('.docws-header [aria-label="More"]')?.click();
  const item = [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
  if (!item) throw new Error(`Missing ${label}`);
  item.click();
}
const opened = () =>
  vi.mocked(ipc.invoke).mock.calls.filter(([channel]) => channel === IPC.OpenHtmlPage);

it('reads a page its scripts build as the real page, and pauses it while the source shows', async () => {
  const host = await openPage();
  await vi.waitFor(() => expect(livePage(host)?.querySelector('iframe')).not.toBeNull());
  expect(opened().at(-1)?.[1]).toEqual({ filePath: '/projects/site/page.html' });
  expect(livePage(host)?.classList.contains('is-hidden')).toBe(false);
  expect(host.querySelector('.docws-scroll')?.classList.contains('is-hidden')).toBe(true);
  const loads = opened().length;

  expect(host.querySelector('[aria-label="Edit"]')).toBeNull();
  moreItem(host, 'View source');
  expect(livePage(host)?.classList.contains('is-hidden')).toBe(true);
  // Unloaded while the source shows, so the page's scripts pause.
  expect(livePage(host)?.querySelector('iframe')).toBeNull();
  await vi.waitFor(() =>
    expect(host.querySelector('.docws-source')?.textContent).toContain('Static text.'),
  );

  // Edits made meanwhile load nothing until the page returns, then load once.
  content = SCRIPTED.replace('Static text.', 'Changed text.');
  await refreshDocumentSnapshot();
  await vi.waitFor(() =>
    expect(host.querySelector('.docws-source')?.textContent).toContain('Changed text.'),
  );
  expect(opened()).toHaveLength(loads);
  moreItem(host, 'View page');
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

it('keeps the live page when a comment is picked, since the page shows no marks', async () => {
  const host = await openPage();
  await vi.waitFor(() => expect(livePage(host)?.querySelector('iframe')).not.toBeNull());
  focusAnnotation('note-1');
  expect(livePage(host)?.classList.contains('is-hidden')).toBe(false);
  expect(livePage(host)?.querySelector('iframe')).not.toBeNull();
});

/** The page reports text selected in it, or the block the pointer rests on (`hover`). */
function pageSays(host: HTMLElement, text: string, report: 'selection' | 'hover' = 'selection') {
  const frame = livePage(host)?.querySelector('iframe');
  if (!frame) throw new Error('No frame');
  window.dispatchEvent(
    new MessageEvent('message', {
      source: frame.contentWindow,
      data: {
        pcPage: report,
        text,
        before: '',
        after: '',
        rect: { left: 5, top: 5, width: 50, height: 10 },
      },
    }),
  );
}
const action = (kind: string) =>
  document.querySelector<HTMLButtonElement>(
    `.docws-block-actions.is-open .docws-block-action[data-kind="${kind}"]`,
  );

it('offers Comment and Ask for text selected in the live page, and picks its block', async () => {
  const host = await openPage();
  await vi.waitFor(() => expect(livePage(host)?.querySelector('iframe')).not.toBeNull());
  expect(action('note')).toBeNull();
  pageSays(host, 'Static text.');
  await vi.waitFor(() => expect(action('note')).not.toBeNull());
  expect(action('ask')).not.toBeNull();
  action('note')?.click();
  expect(documentStore.selection?.startBlock).toBe(0);
  expect(documentStore.selection?.quote).toBe('<p>Static text.</p>');
  expect(documentStore.composerDraft?.mode).toBe('note');
  // The page's own marks are not drawn; a cleared selection takes the actions away.
  setDocumentSelection(null);
  pageSays(host, '');
  await vi.waitFor(() => expect(action('note')).toBeNull());
});

it('offers Comment and Ask on the block under the pointer in the live page, for that block', async () => {
  const host = await openPage();
  await vi.waitFor(() => expect(livePage(host)?.querySelector('iframe')).not.toBeNull());
  pageSays(host, 'Static text.', 'hover');
  await vi.waitFor(() => expect(action('note')).not.toBeNull());
  action('note')?.click();
  expect(documentStore.selection?.startBlock).toBe(0);
  expect(documentStore.selection?.quote).toBe('<p>Static text.</p>');
  expect(documentStore.composerDraft?.mode).toBe('note');
});

it('asks about the hovered block, and lets the bar go once the pointer leaves the blocks', async () => {
  const host = await openPage();
  await vi.waitFor(() => expect(livePage(host)?.querySelector('iframe')).not.toBeNull());
  pageSays(host, 'Static text.', 'hover');
  await vi.waitFor(() => expect(action('ask')).not.toBeNull());
  action('ask')?.click();
  expect(documentStore.selection?.quote).toBe('<p>Static text.</p>');
  expect(documentStore.composerDraft?.mode).toBe('question');
  // The question box has the block; the bar goes as it does for a comment,
  // and comes back on the next block once the box is closed.
  await vi.waitFor(() => expect(action('ask')).toBeNull());
  setDocumentComposerDraft(null);
  pageSays(host, 'Static text.', 'hover');
  await vi.waitFor(() => expect(action('ask')).not.toBeNull());
  pageSays(host, '', 'hover');
  await vi.waitFor(() => expect(action('ask')).toBeNull());
});

it('does not bring the bar back on its old block once an action chosen on it is done', async () => {
  const host = await openPage();
  await vi.waitFor(() => expect(livePage(host)?.querySelector('iframe')).not.toBeNull());
  pageSays(host, 'Static text.', 'hover');
  await vi.waitFor(() => expect(action('ask')).not.toBeNull());
  // The pointer crosses onto the bar, which is outside the page: the page reports no block.
  const bar = document.querySelector('.docws-block-actions.is-open');
  expect(bar).not.toBeNull();
  bar?.dispatchEvent(new MouseEvent('mouseenter'));
  pageSays(host, '', 'hover');
  action('ask')?.click();
  // The bar hides under the box, so no mouseleave reaches it.
  setDocumentComposerDraft(null);
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(action('ask')).toBeNull();
});

it('offers no bar on hovered text the page draws by script, which no block holds', async () => {
  const host = await openPage();
  await vi.waitFor(() => expect(livePage(host)?.querySelector('iframe')).not.toBeNull());
  pageSays(host, 'Built', 'hover');
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(action('note')).toBeNull();
  // A selection of that text is still offered, unplaced.
  pageSays(host, 'Built');
  await vi.waitFor(() => expect(action('note')).not.toBeNull());
});

it("keeps the hidden read view's actions out of reach once Ask has the passage", async () => {
  const host = await openPage();
  await vi.waitFor(() => expect(livePage(host)?.querySelector('iframe')).not.toBeNull());
  pageSays(host, 'Static text.');
  await vi.waitFor(() => expect(action('ask')).not.toBeNull());
  action('ask')?.click();
  expect(documentStore.selection?.startBlock).toBe(0);
  expect(document.querySelector('[aria-label="Ask about this passage"]')).not.toBeNull();
  // The read view behind the page holds the passage now; a toolbar of its own
  // would float at the window's corner, beside text no one sees. The question
  // box has the passage, so no bar is left to reach.
  const reachable = [...document.querySelectorAll('.docws-block-actions')].filter(
    (bar) => !bar.hasAttribute('inert'),
  );
  expect(reachable).toHaveLength(0);
});

it('keeps text the page draws by script as an unplaced selection', async () => {
  const host = await openPage();
  await vi.waitFor(() => expect(livePage(host)?.querySelector('iframe')).not.toBeNull());
  pageSays(host, 'Built');
  await vi.waitFor(() => expect(action('note')).not.toBeNull());
  action('note')?.click();
  expect(documentStore.selection?.quote).toBe('Built');
  expect(documentStore.selection?.startBlock).toBe(-1);
});

it('ignores a selection message that does not come from the page frame', async () => {
  const host = await openPage();
  await vi.waitFor(() => expect(livePage(host)?.querySelector('iframe')).not.toBeNull());
  window.dispatchEvent(
    new MessageEvent('message', { source: window, data: { pcPage: 'selection', text: 'Static' } }),
  );
  expect(action('note')).toBeNull();
});

it('scopes Compare to the live passage and requires a new scope if the file changes', async () => {
  const host = await openPage();
  await vi.waitFor(() => expect(livePage(host)?.querySelector('iframe')).not.toBeNull());
  pageSays(host, 'Static text.');
  moreItem(host, "Compare agents' proposals…");
  expect(host.querySelector('.docws-composer-quote')?.textContent).toBe('Static text.');
  content = SCRIPTED.replace('Static text.', 'New text.');
  await refreshDocumentSnapshot();
  expect(host.querySelector('.docws-composer [role="alert"]')?.textContent).toContain(
    'selection was cleared',
  );
  expect(host.querySelector('.docws-composer-title')?.textContent).not.toContain('whole document');
});

it('requires explicit whole-document scope for script-only text', async () => {
  const host = await openPage();
  await vi.waitFor(() => expect(livePage(host)?.querySelector('iframe')).not.toBeNull());
  pageSays(host, 'Built');
  moreItem(host, "Compare agents' proposals…");
  expect(host.querySelector('.docws-composer-quote')?.textContent).toBe('Built');
  expect(host.querySelector('.docws-composer [role="alert"]')?.textContent).toContain(
    'could not be located',
  );
  const whole = [...host.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === 'Use whole document',
  );
  whole?.click();
  expect(host.querySelector('.docws-composer-title')?.textContent).toBe('Rewrite whole document');
  expect(documentStore.selection).toBeNull();
});

it('shows a placed comment in the visible source without passing its text to scripts', async () => {
  const host = await openPage();
  await vi.waitFor(() => expect(livePage(host)?.querySelector('iframe')).not.toBeNull());
  await addDocumentAnnotation('note', 'Consider revising', {
    path: 'page.html',
    quote: '<p>Static text.</p>',
    startLine: 1,
    endLine: 1,
    prefix: '',
    suffix: '',
    baseSha: null,
  });
  host.querySelector<HTMLButtonElement>('[data-rail-toggle="comments"]')?.click();
  const entry = host.querySelector<HTMLButtonElement>('.docws-note-entry');
  expect(entry?.textContent).toContain('Show in source');
  entry?.click();
  expect(host.querySelector('.docws-source mark')?.textContent).toBe('<p>Static text.</p>');
  moreItem(host, 'View page');
  await vi.waitFor(() => expect(livePage(host)?.querySelector('iframe')).not.toBeNull());
});

const openedOutside = () =>
  vi.mocked(ipc.invoke).mock.calls.filter(([channel]) => channel === IPC.OpenPath);

it('opens a page in the browser from the More menu', async () => {
  content = STATIC;
  const host = await openPage();
  moreItem(host, 'Open in browser');
  expect(openedOutside()).toEqual([[IPC.OpenPath, { filePath: '/projects/site/page.html' }]]);
});

it("opens a quick edit's original in the browser, not its private copy", async () => {
  const host = await openPage('page.html', '/home/me/repo/page.html');
  moreItem(host, 'Open in browser');
  expect(openedOutside()).toEqual([[IPC.OpenPath, { filePath: '/home/me/repo/page.html' }]]);
});

it('opens an .html file without a page preamble in the browser', async () => {
  content = '<p>Static text.</p>';
  const host = await openPage();
  moreItem(host, 'Open in browser');
  expect(openedOutside()).toEqual([[IPC.OpenPath, { filePath: '/projects/site/page.html' }]]);
});

it('offers no browser for a Markdown file, even one holding a whole page', async () => {
  content = STATIC;
  const host = await openPage('notes.md');
  expect(() => moreItem(host, 'Open in browser')).toThrow('Missing Open in browser');
});
