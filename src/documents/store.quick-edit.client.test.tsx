import { afterEach, expect, it, vi } from 'vitest';
import { setStore, store } from '../store/core';
import { IPC } from '../../electron/ipc/channels';
import { showNotification } from '../store/notification';
import {
  closeDocumentWorkspace,
  documentFocusEscapes,
  documentStore,
  editAsDocument,
  initDocumentListeners,
  leaveDocumentFocus,
  openDocumentWorkspace,
  openQuickEdit,
  prepareDocumentForAgent,
  markDocumentPromptUsed,
  refreshDocumentSnapshot,
  retryQuickEditSync,
  setDocumentComposerDraft,
  switchOutOfDocumentFocus,
  toggleDocumentFocus,
  switchToFocus,
} from './store';
import { registerMarkdownEditor, takeEditOnOpen } from './markdown-editing';
import { setActiveTask } from '../store/navigation';
import {
  setTilesEnabled,
  switchOutOfFocus,
  toggleBoardView,
  toggleTaskFocusMode,
} from '../store/ui';
import { viewedHtmlPage } from '../store/html-page';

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
  setStore({ tilesEnabled: true, focusMode: false, boardView: false });
  vi.clearAllMocks();
});

function backend(warning?: string) {
  invoke.mockImplementation(async (channel: string) => {
    if (channel === IPC.OpenQuickEdit)
      return {
        projectRoot: '/data/quick-edits/abc',
        documentPath: 'spec.md',
        sourcePath: '/work/app/docs/spec.md',
        created: true,
        ...(warning ? { warning } : {}),
      };
    if (channel === IPC.SyncQuickEditForAgent) return null;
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

it('saves before synchronizing the original and refuses to send on failure', async () => {
  backend();
  setStore({ documentWorkspacesEnabled: true });
  await openQuickEdit('/work/app/docs/spec.md', { transient: true });
  const project = store.projects[0];
  const save = vi.fn(async () => true);
  const unregister = registerMarkdownEditor(save);
  try {
    await prepareDocumentForAgent(project, 'spec.md');
    const sync = invoke.mock.calls.findIndex(([channel]) => channel === IPC.SyncQuickEditForAgent);
    expect(save.mock.invocationCallOrder[0]).toBeLessThan(invoke.mock.invocationCallOrder[sync]);
    expect(invoke.mock.calls[sync][1]).toEqual({
      projectRoot: project.path,
      sourcePath: project.quickEditSource,
    });
    save.mockResolvedValueOnce(false);
    await expect(prepareDocumentForAgent(project, 'spec.md')).rejects.toThrow(/Save your/);
    invoke.mockRejectedValueOnce(new Error('File moved'));
    await expect(prepareDocumentForAgent(project, 'spec.md')).rejects.toThrow(/Could not sync/);
    expect(documentStore.quickEditError).toContain('File moved');
    invoke.mockResolvedValueOnce('Copy saved at /data/x.conflict.md');
    await expect(prepareDocumentForAgent(project, 'spec.md')).rejects.toThrow(
      '/data/x.conflict.md',
    );
    expect(documentStore.quickEditError).toBeNull();
  } finally {
    unregister();
  }
});

it('retains a transient quick edit after an instruction to its task', async () => {
  backend();
  setStore({ documentWorkspacesEnabled: true, focusMode: false, boardView: false });
  editAsDocument('/work/app/docs/spec.md');
  await documentLoaded();
  const project = store.projects[0];
  expect(project.quickEditTransient).toBe(true);
  markDocumentPromptUsed(project);
  leaveDocumentFocus();
  expect(store.activeDocumentProjectId).toBe(project.id);
  expect(project.quickEditTransient).toBeUndefined();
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
  expect(showNotification).toHaveBeenCalledWith(expect.stringContaining('x.conflict.md'), {
    tone: 'error',
  });
});

it('reports conflicts and shows a disconnection until the active file reconnects', async () => {
  backend();
  setStore({ documentWorkspacesEnabled: true });
  const sourcePath = '/work/app/docs/spec.md';
  await openQuickEdit(sourcePath);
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
  const warn = handlers.get(IPC.QuickEditWarning);
  warn?.({ sourcePath, message: 'File moved', synced: false });
  expect(documentStore.quickEditError).toBe('File moved');
  warn?.({ sourcePath: '/s.md', message: 'kept at /x.conflict.md', synced: true });
  expect(documentStore.quickEditError).toBe('File moved');
  expect(showNotification).toHaveBeenCalledTimes(1);
  await retryQuickEditSync();
  expect(documentStore.quickEditError).toBeNull();
  warn?.({ sourcePath, message: 'File moved', synced: false });
  warn?.({ sourcePath, message: null, synced: true });
  expect(documentStore.quickEditError).toBeNull();
  dispose();
  vi.unstubAllGlobals();
  expect(showNotification).toHaveBeenCalledWith('kept at /x.conflict.md', { tone: 'error' });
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

it('returns to the board at once, without a view transition', async () => {
  backend();
  setStore({
    documentWorkspacesEnabled: true,
    focusMode: false,
    boardView: true,
    boardPeek: false,
  });
  editAsDocument('/work/app/docs/spec.md');
  await vi.waitFor(() => expect(store.focusMode).toBe(true));
  await editDocument();
  // A view transition would restyle and snapshot the whole board first, a long frame.
  const start = vi.fn();
  Object.defineProperty(document, 'startViewTransition', { value: start, configurable: true });
  try {
    switchOutOfDocumentFocus();
    expect(store.boardView).toBe(true);
    expect(store.focusMode).toBe(false);
    expect(start).not.toHaveBeenCalled();
  } finally {
    Reflect.deleteProperty(document, 'startViewTransition');
    setStore({ boardView: false });
  }
});

it('shrinks back into its tile under a view transition when it covered tiles', async () => {
  backend();
  setStore({ documentWorkspacesEnabled: true, focusMode: false, boardView: false });
  editAsDocument('/work/app/docs/spec.md');
  await vi.waitFor(() => expect(store.focusMode).toBe(true));
  await editDocument();
  const start = vi.fn((options: { update: () => void; types: string[] }) => {
    options.update();
    return { ready: Promise.resolve(), skipTransition: vi.fn() };
  });
  Object.defineProperty(document, 'startViewTransition', { value: start, configurable: true });
  try {
    switchOutOfDocumentFocus();
    expect(start).toHaveBeenCalledTimes(1);
    expect(start.mock.calls[0]?.[0].types).toEqual(['focus-exit']);
    expect(store.focusMode).toBe(false);
    expect(store.boardView).toBe(false);
  } finally {
    Reflect.deleteProperty(document, 'startViewTransition');
  }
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

it('keeps a used document on Escape when tiles are off and it covered no board', async () => {
  backend();
  setStore({ documentWorkspacesEnabled: true, boardView: false });
  setTilesEnabled(false);
  editAsDocument('/work/app/docs/spec.md');
  await documentLoaded();
  // Only read so far: Escape closes it.
  expect(documentFocusEscapes()).toBe(true);
  await editDocument();
  expect(documentFocusEscapes()).toBe(false);
});

it('lets Escape return a used document to the board it covered with tiles off', async () => {
  backend();
  setTilesEnabled(false);
  setStore({ documentWorkspacesEnabled: true, boardView: true, boardPeek: false });
  editAsDocument('/work/app/docs/spec.md');
  await vi.waitFor(() => expect(store.boardView).toBe(false));
  await editDocument();
  expect(documentFocusEscapes()).toBe(true);
  leaveDocumentFocus();
  expect(store.boardView).toBe(true);
});

it('leaves for the board when tiles were turned off over a document opened from them', async () => {
  backend();
  setStore({ documentWorkspacesEnabled: true, focusMode: false, boardView: false });
  editAsDocument('/work/app/docs/spec.md');
  await vi.waitFor(() => expect(store.focusMode).toBe(true));
  await editDocument();
  setTilesEnabled(false);
  expect(documentFocusEscapes()).toBe(false);
  // The Full page switch still leaves, in one step.
  switchOutOfDocumentFocus();
  expect(store.boardView).toBe(true);
});

it('returns to the board after switching from a document opened there to a task', async () => {
  backend();
  setStore({
    documentWorkspacesEnabled: true,
    focusMode: false,
    boardView: true,
    boardPeek: false,
    tasks: { t1: { id: 't1', agentIds: [], shellAgentIds: [] } as never },
  });
  editAsDocument('/work/app/docs/spec.md');
  await vi.waitFor(() => expect(store.focusMode).toBe(true));
  setActiveTask('t1');
  switchOutOfFocus();
  expect(store.boardView).toBe(true);
  expect(store.focusMode).toBe(false);
  setStore({ boardView: false, tasks: {}, activeTaskId: null });
});

it('returns to the board on leaving a document opened over a task focused from there', async () => {
  backend();
  setStore({
    documentWorkspacesEnabled: true,
    focusMode: false,
    boardView: true,
    boardPeek: false,
    tasks: { t1: { id: 't1', agentIds: [], shellAgentIds: [] } as never },
    activeTaskId: 't1',
  });
  toggleTaskFocusMode('t1');
  editAsDocument('/work/app/docs/spec.md');
  await vi.waitFor(() => expect(store.activeDocumentProjectId).not.toBeNull());
  await editDocument();
  leaveDocumentFocus();
  expect(store.boardView).toBe(true);
  expect(store.focusMode).toBe(false);
  setStore({ boardView: false, tasks: {}, activeTaskId: null });
});

it('returns to the board on Escape from an unread document focused beside it', async () => {
  backend();
  setStore({ documentWorkspacesEnabled: true, focusMode: false, boardView: false });
  await openQuickEdit('/work/app/docs/spec.md');
  const id = store.activeDocumentProjectId ?? '';
  closeDocumentWorkspace();
  setStore({ boardView: true, boardPeek: true });
  await openDocumentWorkspace(id, { fullPage: false });
  switchToFocus();
  expect(store.focusMode).toBe(true);
  expect(store.boardView).toBe(false);
  leaveDocumentFocus();
  expect(store.boardView).toBe(true);
  expect(store.focusMode).toBe(false);
  setStore({ boardView: false, boardPeek: false });
});

it('returns to the board although the document was first opened from tiles', async () => {
  backend();
  setStore({ documentWorkspacesEnabled: true, focusMode: false, boardView: false });
  editAsDocument('/work/app/docs/spec.md');
  await vi.waitFor(() => expect(store.focusMode).toBe(true));
  await editDocument();
  switchOutOfFocus();
  expect(store.boardView).toBe(false);
  setStore({ boardView: true, boardPeek: true });
  switchToFocus();
  leaveDocumentFocus();
  expect(store.boardView).toBe(true);
  expect(store.focusMode).toBe(false);
  setStore({ boardView: false, boardPeek: false });
});

it('forgets the board once a document opened there closed and the board was dismissed', async () => {
  backend();
  setStore({
    documentWorkspacesEnabled: true,
    focusMode: true,
    boardView: true,
    boardPeek: false,
    tasks: { t1: { id: 't1', agentIds: [], shellAgentIds: [] } as never },
    activeTaskId: 't1',
  });
  editAsDocument('/work/app/docs/spec.md');
  await documentLoaded();
  leaveDocumentFocus();
  expect(store.boardView).toBe(true);
  toggleBoardView();
  expect(store.focusMode).toBe(true);
  switchOutOfFocus();
  expect(store.boardView).toBe(false);
  expect(store.focusMode).toBe(false);
  setStore({ tasks: {}, activeTaskId: null });
});

it('returns to the board from a document reopened over a task focused there', async () => {
  backend();
  setStore({
    documentWorkspacesEnabled: true,
    focusMode: false,
    boardView: false,
    tasks: { t1: { id: 't1', agentIds: [], shellAgentIds: [] } as never },
  });
  editAsDocument('/work/app/docs/spec.md');
  await vi.waitFor(() => expect(store.focusMode).toBe(true));
  await editDocument();
  const id = store.activeDocumentProjectId ?? '';
  setActiveTask('t1');
  switchOutOfFocus();
  setStore({ boardView: true, boardPeek: true });
  toggleTaskFocusMode('t1');
  await openDocumentWorkspace(id);
  switchOutOfDocumentFocus();
  expect(store.boardView).toBe(true);
  setStore({ boardView: false, boardPeek: false, tasks: {}, activeTaskId: null });
});

it('returns to tiles from a document reopened over a task focused there', async () => {
  backend();
  setStore({
    documentWorkspacesEnabled: true,
    focusMode: false,
    boardView: true,
    boardPeek: false,
    tasks: { t1: { id: 't1', agentIds: [], shellAgentIds: [] } as never },
  });
  editAsDocument('/work/app/docs/spec.md');
  await vi.waitFor(() => expect(store.focusMode).toBe(true));
  await editDocument();
  const id = store.activeDocumentProjectId ?? '';
  switchOutOfFocus();
  expect(store.boardView).toBe(true);
  toggleBoardView();
  setActiveTask('t1');
  toggleTaskFocusMode('t1');
  await openDocumentWorkspace(id);
  switchOutOfDocumentFocus();
  expect(store.boardView).toBe(false);
  expect(store.focusMode).toBe(false);
  setStore({ tasks: {}, activeTaskId: null });
});

it('returns to the plan a document was focused beside', async () => {
  backend();
  setStore({ documentWorkspacesEnabled: true, focusMode: false, boardView: false });
  await openQuickEdit('/work/app/docs/spec.md');
  const id = store.activeDocumentProjectId ?? '';
  closeDocumentWorkspace();
  setStore({ boardView: true, boardPeek: true, kanbanProjectId: id, taskProjectFilter: id });
  await openDocumentWorkspace(id, { fullPage: false });
  switchToFocus();
  await editDocument();
  switchOutOfDocumentFocus();
  expect(store.boardView).toBe(true);
  expect(store.kanbanProjectId).toBe(id);
  setStore({ boardView: false, boardPeek: false, kanbanProjectId: null, taskProjectFilter: null });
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

it('closes a document left unchanged even with the Markdown editor mounted', async () => {
  backend();
  setStore({ documentWorkspacesEnabled: true, focusMode: false, boardView: false });
  editAsDocument('/work/app/docs/spec.md');
  await documentLoaded();
  const unregister = registerMarkdownEditor(
    async () => true,
    () => false,
  );
  leaveDocumentFocus();
  unregister();
  expect(store.activeDocumentProjectId).toBeNull();
});

it('keeps a document open while its editor is dirty, before autosave has run', async () => {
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

it('opens an HTML page its script builds as a document too, where it reads as itself', async () => {
  backend();
  setStore({ documentWorkspacesEnabled: true });
  editAsDocument('/work/app/recap.html');
  await vi.waitFor(() => expect(store.activeDocumentProjectId).not.toBeNull());
  expect(invoke).toHaveBeenCalledWith(IPC.OpenQuickEdit, {
    sourcePath: '/work/app/recap.html',
    create: false,
  });
  expect(viewedHtmlPage()).toBeNull();
});

it('opens a static HTML page as a document', async () => {
  backend();
  setStore({ documentWorkspacesEnabled: true });
  editAsDocument('/work/app/page.html');
  await vi.waitFor(() => expect(store.activeDocumentProjectId).not.toBeNull());
  expect(viewedHtmlPage()).toBeNull();
});

it('remembers the task a file was opened from, and the latest one wins', async () => {
  backend();
  setStore({ documentWorkspacesEnabled: true });
  await openQuickEdit('/work/app/docs/spec.md', { taskId: 'first' });
  expect(store.projects.find((p) => p.quickEditSource)?.documentTaskId).toBe('first');
  closeDocumentWorkspace();

  await openQuickEdit('/work/app/docs/spec.md', { taskId: 'second' });
  expect(store.projects.filter((p) => p.quickEditSource)).toHaveLength(1);
  expect(store.projects.find((p) => p.quickEditSource)?.documentTaskId).toBe('second');
  closeDocumentWorkspace();

  await openQuickEdit('/work/app/docs/spec.md');
  expect(store.projects.find((p) => p.quickEditSource)?.documentTaskId).toBe('second');
});

it("opens a file an older version's document project lists there, without a copy", async () => {
  backend();
  setStore({
    documentWorkspacesEnabled: true,
    projects: [
      {
        id: 'notes',
        name: 'notes',
        path: '/home/me/notes',
        color: '',
        kind: 'document',
        documentPath: 'notes.md',
        documentRecentPaths: ['plan/q3.md'],
      },
    ],
  });
  await openQuickEdit('/home/me/notes/plan/q3.md', { taskId: 'work' });
  expect(invoke).not.toHaveBeenCalledWith(IPC.OpenQuickEdit, expect.anything());
  expect(store.projects.map((p) => p.id)).toEqual(['notes']);
  expect(store.activeDocumentProjectId).toBe('notes');
  expect(documentStore.documentPath).toBe('plan/q3.md');
  expect(store.projects[0].documentTaskId).toBe('work');
});
