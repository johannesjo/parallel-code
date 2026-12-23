import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { createRoot } from 'solid-js';
import { render } from 'solid-js/web';
import { setStore } from '../store/core';
import { IPC } from '../../electron/ipc/channels';
import { createMarkdownViewer } from './MarkdownViewerDialog';

const { invoke, editAsDocument } = vi.hoisted(() => ({
  invoke: vi.fn(async () => '# Notes\n'),
  editAsDocument: vi.fn(),
}));
vi.mock('../lib/ipc', () => ({ invoke }));
vi.mock('../documents/store', () => ({ editAsDocument }));

afterEach(() => {
  setStore({ documentWorkspacesEnabled: false });
  vi.clearAllMocks();
});

function show(path: string): void {
  createRoot((dispose) => {
    createMarkdownViewer().show(path);
    dispose();
  });
}

it('opens a Markdown or HTML file in the document viewer when document workspaces are on', () => {
  setStore({ documentWorkspacesEnabled: true });
  show('/work/app/docs/notes.md');
  show('/work/app/page.html');
  expect(editAsDocument.mock.calls).toEqual([
    ['/work/app/docs/notes.md', undefined],
    ['/work/app/page.html', undefined],
  ]);
  expect(invoke).not.toHaveBeenCalled();
});

it('keeps the read-only pop-up when document workspaces are off', () => {
  show('/work/app/docs/notes.md');
  expect(editAsDocument).not.toHaveBeenCalled();
  expect(invoke).toHaveBeenCalledWith(IPC.ReadFileText, { filePath: '/work/app/docs/notes.md' });
});

it('fills the window below the title bar when it opens', async () => {
  const dispose = render(() => {
    const viewer = createMarkdownViewer();
    viewer.show('/work/app/docs/notes.md');
    return viewer.view();
  }, document.body);
  onTestFinished(dispose);
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull());
  const panel = document.querySelector<HTMLElement>('[role="dialog"]');
  expect(panel?.closest<HTMLElement>('.dialog-overlay')?.style.top).toBe(
    'var(--full-window-top, 0px)',
  );
  expect(panel?.style.width).toBe('100%');
  expect(panel?.style.height).toBe('100%');
  expect(panel?.style.maxHeight).toBe('none');
  expect(panel?.style.maxWidth).toBe('none');
});
