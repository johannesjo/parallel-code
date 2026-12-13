import { afterEach, expect, it, vi } from 'vitest';
import { setStore, store } from '../store/core';
import { IPC } from '../../electron/ipc/channels';
import { showNotification } from '../store/notification';
import {
  closeDocumentWorkspace,
  documentStore,
  editAsDocument,
  editPageAsDocument,
  initDocumentListeners,
  leaveDocumentFocus,
  openDocumentWorkspace,
  openQuickEdit,
  refreshDocumentSnapshot,
  setDocumentComposerDraft,
  toggleDocumentFocus,
  takeEditingOnOpen,
} from './store';
import { registerMarkdownEditor, takeEditOnOpen } from './markdown-editing';
import { closeHtmlPage, viewedHtmlPage } from '../store/html-page';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('../lib/ipc', () => ({
  invoke,
  Channel: class {
    dispose() {}
  },
}));
vi.mock('../store/notification', () => ({ showNotification: vi.fn() }));

afterEach(async () => {
  closeDocumentWorkspace();
  await new Promise((resolve) => setTimeout(resolve, 0));
  setStore({ projects: [], activeDocumentProjectId: null, documentWorkspacesEnabled: false });
  vi.clearAllMocks();
});

function backend(warning?: string) {
  invoke.mockImplementation(async (channel: string) => {
    if (channel === IPC.OpenQuickEdit)
      return {
        projectRoot: '/data/quick-edits/abc',
        documentPath: 'spec.md',
        sourcePath: '/work/app/docs/spec.md',
        ...(warning ? { warning } : {}),
      };
    if (channel === IPC.ReadDocument)
      return { content: '# Spec\n', headSha: 'h', branch: 'main', dirty: false, missing: false };
    return [];
  });
}

/** Waits until the document opened last shows its content. */
async function documentLoaded() {
  await vi.waitFor(() => {
    expect(store.activeDocumentProjectId).not.toBeNull();
    expect(documentStore.loading).toBe(false);
  });
}

/** Changes the document once it has loaded, as typing in it would: the working tree turns dirty. */
async function editDocument() {
  await documentLoaded();
  const base = invoke.getMockImplementation();
  invoke.mockImplementation(async (channel: string, args?: unknown) =>
    channel === IPC.ReadDocument
      ? { content: '# Spec v2\n', headSha: 'h', branch: 'main', dirty: true, missing: false }
      : base?.(channel, args),
  );
  await refreshDocumentSnapshot();
}

it('reopens the quick edit it already has instead of adding another', async () => {
  backend();
  setStore({ documentWorkspacesEnabled: true });
  await openQuickEdit('/work/app/docs/spec.md');
  closeDocumentWorkspace();
  await openQuickEdit('/work/app/docs/spec.md');
  expect(store.projects.filter((p) => p.quickEditSource)).toHaveLength(1);
});

it('prepares the copy once per open', async () => {
  backend();
  setStore({ documentWorkspacesEnabled: true });
  await openQuickEdit('/work/app/docs/spec.md');
  const prepared = invoke.mock.calls.filter(([channel]) => channel === IPC.OpenQuickEdit);
  expect(prepared).toHaveLength(1);
});

it('opens nothing when the quick edit is no longer wanted once it is ready', async () => {
  backend();
  setStore({ documentWorkspacesEnabled: true });
  await openQuickEdit('/work/app/docs/spec.md', { stillWanted: () => false });
  expect(store.projects).toHaveLength(0);
  expect(store.activeDocumentProjectId).toBeNull();
});

it('tells the user when opening set a clashing copy aside', async () => {
  backend('Quick edit changed on both sides; saved the copy to /data/x.conflict.md');
  setStore({ documentWorkspacesEnabled: true });
  await openQuickEdit('/work/app/docs/spec.md');
  expect(showNotification).toHaveBeenCalledWith(expect.stringContaining('x.conflict.md'));
});

it('tells the user about a clash the running sync found', () => {
  const handlers = new Map<string, (payload: unknown) => void>();
  vi.stubGlobal('electron', {
    ipcRenderer: {
      on: (channel: string, handler: (payload: unknown) => void) => {
        handlers.set(channel, handler);
        return () => handlers.delete(channel);
      },
    },
  });
  const dispose = initDocumentListeners();
  handlers.get(IPC.QuickEditWarning)?.({ sourcePath: '/s.md', message: 'kept at /x.conflict.md' });
  dispose();
  vi.unstubAllGlobals();
  expect(showNotification).toHaveBeenCalledWith('kept at /x.conflict.md');
});

it('opens a quick edit it created ready for typing, and an existing file for reading', async () => {
  backend();
  setStore({ documentWorkspacesEnabled: true });
  await openQuickEdit('/work/app/docs/spec.md');
  expect(takeEditOnOpen('/data/quick-edits/abc', 'spec.md')).toBe(false);
  closeDocumentWorkspace();
  await openQuickEdit('/work/app/docs/spec.md', { create: true });
  expect(takeEditOnOpen('/data/quick-edits/abc', 'spec.md')).toBe(true);
});

it('opens a linked document full page and returns to tiles when it closes', async () => {
  backend();
  setStore({ documentWorkspacesEnabled: true, focusMode: false, boardView: false });
  editAsDocument('/work/app/docs/spec.md');
  await vi.waitFor(() => expect(store.focusMode).toBe(true));
  expect(store.activeTaskId).toBe(`doc-agent-${store.activeDocumentProjectId ?? ''}`);
  closeDocumentWorkspace();
  expect(store.focusMode).toBe(false);
});

it('stays in focus mode when a link opens from there, and on closing', async () => {
  backend();
  setStore({ documentWorkspacesEnabled: true, focusMode: true, boardView: false });
  editAsDocument('/work/app/docs/spec.md');
  await vi.waitFor(() =>
    expect(store.activeTaskId).toBe(`doc-agent-${store.activeDocumentProjectId ?? ''}`),
  );
  expect(store.focusMode).toBe(true);
  closeDocumentWorkspace();
  expect(store.focusMode).toBe(true);
  setStore({ focusMode: false });
});

it('returns to the board when a link opened from it closes', async () => {
  backend();
  setStore({ documentWorkspacesEnabled: true, focusMode: false, boardView: true });
  editAsDocument('/work/app/docs/spec.md');
  await vi.waitFor(() => expect(store.focusMode).toBe(true));
  expect(store.boardView).toBe(false);
  closeDocumentWorkspace();
  expect(store.boardView).toBe(true);
  expect(store.focusMode).toBe(false);
  setStore({ boardView: false });
});

it('keeps an open new-task draft on screen, leaving the document as a tile', async () => {
  backend();
  setStore({ documentWorkspacesEnabled: true, focusMode: false, showNewTaskPanel: true });
  editAsDocument('/work/app/docs/spec.md');
  await vi.waitFor(() => expect(store.activeDocumentProjectId).not.toBeNull());
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(store.focusMode).toBe(false);
  expect(store.showNewTaskPanel).toBe(true);
  setStore({ showNewTaskPanel: false });
});

it('goes full page as the document shows, before its content loads', async () => {
  backend();
  let loaded: (value: unknown) => void = () => {};
  const base = invoke.getMockImplementation();
  invoke.mockImplementation(async (channel: string, args?: unknown) =>
    channel === IPC.ReadDocument
      ? new Promise((resolve) => (loaded = resolve))
      : base?.(channel, args),
  );
  setStore({ documentWorkspacesEnabled: true, focusMode: false, boardView: false });
  editAsDocument('/work/app/docs/spec.md');
  await vi.waitFor(() => expect(store.activeDocumentProjectId).not.toBeNull());
  expect(store.focusMode).toBe(true);
  loaded({ content: '# Spec\n', headSha: 'h', branch: 'main', dirty: false, missing: false });
  closeDocumentWorkspace();
  expect(store.focusMode).toBe(false);
});

it('stays in focus mode on another task the user moved to before closing', async () => {
  backend();
  setStore({ documentWorkspacesEnabled: true, focusMode: false, boardView: false });
  editAsDocument('/work/app/docs/spec.md');
  await vi.waitFor(() => expect(store.focusMode).toBe(true));
  setStore({ activeTaskId: 'other-task' });
  closeDocumentWorkspace();
  expect(store.focusMode).toBe(true);
  setStore({ focusMode: false, activeTaskId: null });
});

it('opens a document project full page, and as a tile only when asked', async () => {
  backend();
  setStore({ documentWorkspacesEnabled: true, focusMode: false, boardView: false });
  await openQuickEdit('/work/app/docs/spec.md');
  const id = store.activeDocumentProjectId ?? '';
  expect(store.focusMode).toBe(true);
  closeDocumentWorkspace();
  expect(store.focusMode).toBe(false);
  await openDocumentWorkspace(id, { fullPage: false });
  expect(store.activeTaskId).toBe(`doc-agent-${id}`);
  expect(store.focusMode).toBe(false);
});

it('opens a listed document project full page from the board and returns there', async () => {
  backend();
  setStore({ documentWorkspacesEnabled: true, focusMode: false, boardView: false });
  await openQuickEdit('/work/app/docs/spec.md');
  const id = store.activeDocumentProjectId ?? '';
  closeDocumentWorkspace();
  setStore({ boardView: true });
  await openDocumentWorkspace(id);
  expect(store.focusMode).toBe(true);
  expect(store.boardView).toBe(false);
  closeDocumentWorkspace();
  expect(store.boardView).toBe(true);
  expect(store.focusMode).toBe(false);
  setStore({ boardView: false });
});

it('returns to the task beside the board on leaving a document opened from there', async () => {
  backend();
  setStore({
    documentWorkspacesEnabled: true,
    focusMode: false,
    boardView: true,
    boardPeek: true,
    tasks: { t1: { id: 't1', agentIds: [], shellAgentIds: [] } as never },
    activeTaskId: 't1',
  });
  editAsDocument('/work/app/docs/spec.md');
  await vi.waitFor(() => expect(store.focusMode).toBe(true));
  expect(store.boardView).toBe(false);
  await editDocument();
  leaveDocumentFocus();
  // A second Escape, queued behind the first, changes nothing more.
  leaveDocumentFocus();
  expect(store.boardView).toBe(true);
  expect(store.boardPeek).toBe(true);
  expect(store.activeTaskId).toBe('t1');
  // Leaving focus is not closing: the document stays open behind the board.
  expect(store.activeDocumentProjectId).not.toBeNull();
  setStore({ boardView: false, boardPeek: false, tasks: {}, activeTaskId: null });
});

it('returns to the board from a document expanded out of its side panel', async () => {
  backend();
  setStore({ documentWorkspacesEnabled: true, focusMode: false, boardView: false });
  await openQuickEdit('/work/app/docs/spec.md');
  const id = store.activeDocumentProjectId ?? '';
  closeDocumentWorkspace();
  setStore({ boardView: true, boardPeek: true });
  await openDocumentWorkspace(id, { fullPage: false });
  toggleDocumentFocus(`doc-agent-${id}`);
  expect(store.focusMode).toBe(true);
  expect(store.boardView).toBe(false);
  await editDocument();
  // The focus button again: back to the board, the document still beside it.
  toggleDocumentFocus(`doc-agent-${id}`);
  expect(store.boardView).toBe(true);
  expect(store.boardPeek).toBe(true);
  expect(store.activeTaskId).toBe(`doc-agent-${id}`);
  // Expanded again, Minimize also returns to the board.
  toggleDocumentFocus(`doc-agent-${id}`);
  closeDocumentWorkspace();
  expect(store.boardView).toBe(true);
  expect(store.focusMode).toBe(false);
  setStore({ boardView: false, boardPeek: false });
});

it('leaves document focus for tiles when the document did not cover another view', async () => {
  backend();
  setStore({ documentWorkspacesEnabled: true, focusMode: true, boardView: false });
  editAsDocument('/work/app/docs/spec.md');
  await vi.waitFor(() =>
    expect(store.activeTaskId).toBe(`doc-agent-${store.activeDocumentProjectId ?? ''}`),
  );
  await editDocument();
  leaveDocumentFocus();
  expect(store.focusMode).toBe(false);
  expect(store.boardView).toBe(false);
});

it('closes a document left unchanged instead of keeping it beside the board', async () => {
  backend();
  setStore({
    documentWorkspacesEnabled: true,
    focusMode: false,
    boardView: true,
    boardPeek: false,
  });
  editAsDocument('/work/app/docs/spec.md');
  await documentLoaded();
  leaveDocumentFocus();
  expect(store.activeDocumentProjectId).toBeNull();
  expect(store.boardView).toBe(true);
  expect(store.boardPeek).toBe(false);
  setStore({ boardView: false });
});

it('closes a document left unchanged instead of keeping it as a tile', async () => {
  backend();
  setStore({ documentWorkspacesEnabled: true, focusMode: false, boardView: false });
  editAsDocument('/work/app/docs/spec.md');
  await documentLoaded();
  leaveDocumentFocus();
  expect(store.activeDocumentProjectId).toBeNull();
  expect(store.focusMode).toBe(false);
});

it('keeps a document with an unsent draft open on leaving full page', async () => {
  backend();
  setStore({ documentWorkspacesEnabled: true, focusMode: false, boardView: false });
  editAsDocument('/work/app/docs/spec.md');
  await documentLoaded();
  setDocumentComposerDraft({ text: 'Tighten the intro' });
  leaveDocumentFocus();
  expect(store.activeDocumentProjectId).not.toBeNull();
  expect(store.focusMode).toBe(false);
});

it('keeps a document open while its editor is open, before autosave has run', async () => {
  backend();
  setStore({ documentWorkspacesEnabled: true, focusMode: false, boardView: false });
  editAsDocument('/work/app/docs/spec.md');
  await documentLoaded();
  const unregister = registerMarkdownEditor(async () => true);
  leaveDocumentFocus();
  unregister();
  expect(store.activeDocumentProjectId).not.toBeNull();
  expect(store.focusMode).toBe(false);
});

it('closes an unused document expanded from beside the board, without an empty side panel', async () => {
  backend();
  setStore({ documentWorkspacesEnabled: true, focusMode: false, boardView: false });
  await openQuickEdit('/work/app/docs/spec.md');
  const id = store.activeDocumentProjectId ?? '';
  closeDocumentWorkspace();
  setStore({ boardView: true, boardPeek: true });
  await openDocumentWorkspace(id, { fullPage: false });
  setStore('tasks', `doc-agent-${id}`, { id: `doc-agent-${id}` } as never);
  toggleDocumentFocus(`doc-agent-${id}`);
  toggleDocumentFocus(`doc-agent-${id}`);
  expect(store.activeDocumentProjectId).toBeNull();
  expect(store.boardView).toBe(true);
  expect(store.boardPeek).toBe(false);
  setStore({ boardView: false, tasks: {} });
});

it('opens an HTML page its script builds in the page viewer, since the document view runs no scripts', async () => {
  backend();
  const base = invoke.getMockImplementation();
  invoke.mockImplementation(async (channel: string, args?: unknown) =>
    channel === IPC.HtmlNeedsScripts ? true : base?.(channel, args),
  );
  setStore({ documentWorkspacesEnabled: true });
  editAsDocument('/work/app/recap.html');
  await vi.waitFor(() => expect(viewedHtmlPage()).toBe('/work/app/recap.html'));
  expect(invoke).not.toHaveBeenCalledWith(IPC.OpenQuickEdit, expect.anything());
  expect(invoke).not.toHaveBeenCalledWith(IPC.OpenPath, expect.anything());
  expect(store.activeDocumentProjectId).toBeNull();
  closeHtmlPage();
});

it('opens a scripted page as a document, ready to edit, when its reader asks to', async () => {
  backend();
  const base = invoke.getMockImplementation();
  invoke.mockImplementation(async (channel: string, args?: unknown) =>
    channel === IPC.HtmlNeedsScripts ? true : base?.(channel, args),
  );
  setStore({ documentWorkspacesEnabled: true });
  editPageAsDocument('/work/app/docs/spec.md');
  await vi.waitFor(() => expect(store.activeDocumentProjectId).not.toBeNull());
  expect(viewedHtmlPage()).toBeNull();
  expect(takeEditingOnOpen('/data/quick-edits/abc', 'spec.md')).toBe(true);
  // Once only: the next open reads again.
  expect(takeEditingOnOpen('/data/quick-edits/abc', 'spec.md')).toBe(false);
  // A later plain open drops a request no pane has taken yet.
  await openQuickEdit('/work/app/docs/spec.md', { transient: true, editing: true });
  await openQuickEdit('/work/app/docs/spec.md');
  expect(takeEditingOnOpen('/data/quick-edits/abc', 'spec.md')).toBe(false);
});

it('opens a static HTML page as a document', async () => {
  backend();
  const base = invoke.getMockImplementation();
  invoke.mockImplementation(async (channel: string, args?: unknown) =>
    channel === IPC.HtmlNeedsScripts ? false : base?.(channel, args),
  );
  setStore({ documentWorkspacesEnabled: true });
  editAsDocument('/work/app/page.html');
  await vi.waitFor(() => expect(store.activeDocumentProjectId).not.toBeNull());
  expect(viewedHtmlPage()).toBeNull();
});
