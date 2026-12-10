import { afterEach, expect, it, vi } from 'vitest';
import { createRoot } from 'solid-js';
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
  expect(editAsDocument.mock.calls).toEqual([['/work/app/docs/notes.md'], ['/work/app/page.html']]);
  expect(invoke).not.toHaveBeenCalled();
});

it('keeps the read-only pop-up when document workspaces are off', () => {
  show('/work/app/docs/notes.md');
  expect(editAsDocument).not.toHaveBeenCalled();
  expect(invoke).toHaveBeenCalledWith(IPC.ReadFileText, { filePath: '/work/app/docs/notes.md' });
});
