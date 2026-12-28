/**
 * Document workspace state: the rendered canonical document, the runs made
 * against it, and the comparison/history views. Kept apart from the task
 * store because none of it is a task: proposals live in Git, not in panels.
 */
import { setActiveTask } from '../store/navigation';
import { documentAgentTaskId, isDocumentAgentTaskId } from './task-id';
import { untrack } from 'solid-js';
import { createStore, produce } from 'solid-js/store';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { errMessage } from '../lib/log';
import type { AgentDef } from '../ipc/types';
import type {
  AnchorExcerpt,
  DocumentAnchor,
  DocumentAnnotation,
  DocumentAnnotationEvent,
  DocumentAnnotationKind,
  DocumentCandidateRecord,
  DocumentCandidateSpec,
  DocumentRunEvent,
  DocumentRunRecord,
  DocumentScope,
  DocumentSnapshot,
  QuickEditTarget,
} from './types';
import {
  DEFAULT_DOCUMENT_MAIN_AGENT,
  MAX_DOCUMENT_CANDIDATES,
  documentAgentSupport,
} from '../../electron/documents/shared';
import { store, setStore } from '../store/core';
import {
  addQuickEditProject,
  getProject,
  keepQuickEdit,
  markDocumentOpened,
  updateProject,
} from '../store/projects';
import { showNotification } from '../store/notification';
import { saveState } from '../store/persistence';
import type { DocumentModelChoice, Project } from '../store/types';
import {
  afterSavingMarkdown,
  editOnOpen,
  flushMarkdownEditor,
  markdownEditorDirty,
  pendingMarkdownWrite,
  readMarkdownDraft,
} from './markdown-editing';
import { pushRecentPath } from './path-tree';
import { relocateAnchor } from './annotation-anchor';
import { blockRangeText, nearestHeading, type DocumentBlock } from './markdown-blocks';
import { renderDocument } from './render-document';
import { folderProjectListing } from './document-list';
import {
  boardToReturnTo,
  closeProjectPages,
  documentFocused,
  setBoardBeforeFocus,
  type CoveredBoard,
} from '../store/project-pages';
import { workspaceUi } from './workspace-ui';
import {
  leaveFocusMode,
  restorePlan,
  setWorkspaceView,
  switchWorkspaceView,
  toggleFocusMode,
  toggleTaskFocusMode,
  focusCoversView,
  viewAfterFocus,
  workspaceView,
  workspaceViewTransitionTypes,
  type WorkspaceView,
} from '../store/ui';
import { withViewTransition, withoutViewTransition } from '../lib/viewTransition';

export type DocumentView = 'document' | 'history';

/** A block-aligned selection in the rendered document. */
export interface DocumentSelection {
  startBlock: number;
  endBlock: number;
  startLine: number;
  endLine: number;
  quote: string;
  heading?: string;
  wholeDocument: boolean;
  /** The words picked in the editor inside these blocks; a comment marks only them. */
  excerpt?: AnchorExcerpt;
}

/**
 * Where a picked passage stands in the blocks of the document's next version:
 * moved by edits around it, or followed through rewording the way a comment
 * is, or null once its text is gone. A whole-document selection, or text a
 * page's script drew (startBlock -1, see isUnplacedSelection), has no lines to
 * follow and comes back as it is.
 */
export function relocateSelection(
  selection: DocumentSelection,
  blocks: readonly DocumentBlock[],
): DocumentSelection | null {
  // Kept here, beside the type: page-selection-blocks imports this module.
  if (selection.wholeDocument || selection.startBlock < 0) return selection;
  const found = relocateAnchor(
    {
      path: '',
      baseSha: null,
      startLine: selection.startLine,
      endLine: selection.endLine,
      quote: selection.quote,
      prefix: '',
      suffix: '',
      heading: selection.heading,
    },
    blocks,
  );
  if (!found) return null;
  const { startBlock, endBlock } = found;
  return {
    startBlock,
    endBlock,
    startLine: blocks[startBlock].startLine,
    endLine: blocks[endBlock].endLine,
    quote: blockRangeText(blocks, startBlock, endBlock),
    heading: nearestHeading(blocks, startBlock),
    wholeDocument: false,
    // Its offset may be off now; the marks look for the words nearest it.
    ...(selection.excerpt && { excerpt: selection.excerpt }),
  };
}

/** What the composer does with the passage. */
export type ComposerMode = 'proposals' | 'note' | 'question';

/** What the composer opens with: a block's hover action. */
export interface ComposerDraft {
  /** Stable across remounts and edits, also the ID of an automatically saved note. */
  id?: string;
  text: string;
  noteSaveStatus?: 'saving' | 'error';
  /** A cleared proposal selection must not silently become a whole-document rewrite. */
  passageRequired?: boolean;
  /** Opens the composer on this mode. */
  mode?: ComposerMode;
}

interface DocumentWorkspaceState {
  projectId: string | null;
  /** Repo-relative path of the document on screen; the project's document
   *  until a link or the file tree opens another. */
  documentPath: string | null;
  /** Documents left behind by links and file picks, oldest first; Back walks it. */
  documentTrail: string[];
  annotations: DocumentAnnotation[];
  /** Bubbles deleted while the undo offer is up, newest last; Undo restores them one by one. */
  recentlyDeleted: DocumentAnnotation[];
  composerDraft: ComposerDraft | null;
  commentMessage: string;
  promptUsed: boolean;
  quickEditError: string | null;
  snapshot: DocumentSnapshot | null;
  loading: boolean;
  error: string | null;
  runs: Record<string, DocumentRunRecord>;
  runOrder: string[];
  /** Streamed log lines per candidate id, bounded. */
  logs: Record<string, string[]>;
  view: DocumentView;
  compareRunId: string | null;
  compareCandidateId: string | null;
  /** Run whose single proposal is under review inline, in the document itself. */
  reviewRunId: string | null;
  selection: DocumentSelection | null;
  dispatching: boolean;
}

const MAX_LOG_LINES = 400;
/** Deeper than anyone follows links; keeps a long session from growing the trail forever. */
const MAX_TRAIL = 20;

const [docStore, setDocStore] = createStore<DocumentWorkspaceState>({
  projectId: null,
  documentPath: null,
  documentTrail: [],
  annotations: [],
  recentlyDeleted: [],
  composerDraft: null,
  commentMessage: '',
  promptUsed: false,
  quickEditError: null,
  snapshot: null,
  loading: false,
  error: null,
  runs: {},
  runOrder: [],
  logs: {},
  view: 'document',
  compareRunId: null,
  compareCandidateId: null,
  reviewRunId: null,
  selection: null,
  dispatching: false,
});

export { docStore as documentStore };

/**
 * Root of the open workspace's project, kept from when it opened: removing the
 * project from the app drops it from the store, yet its edits still need saving.
 */
let openProjectRoot: string | null = null;

function activeProject(): Project | undefined {
  return docStore.projectId ? getProject(docStore.projectId) : undefined;
}

/** The document on screen, or null when no workspace is open. */
export function activeDocumentPath(): string | null {
  return docStore.documentPath;
}

function requireProject(): { project: Project; documentPath: string } {
  const project = activeProject();
  const documentPath = docStore.documentPath;
  if (!project || !documentPath) throw new Error('No document project is open.');
  return { project, documentPath };
}

/** One watcher per document on screen; a stale event from the last document
 *  carries the old key and is dropped. */
function watcherKey(projectId: string, documentPath: string): string {
  return `doc:${projectId}:${documentPath}`;
}

function currentWatcherKey(): string | null {
  return docStore.projectId && docStore.documentPath
    ? watcherKey(docStore.projectId, docStore.documentPath)
    : null;
}

/** True while the workspace still shows the project a request was made for. */
function stillOpen(projectId: string): boolean {
  return docStore.projectId === projectId;
}

export async function refreshDocumentSnapshot(): Promise<void> {
  const project = activeProject();
  const documentPath = docStore.documentPath;
  if (!project || !documentPath) return;
  try {
    const snapshot = await invoke<DocumentSnapshot>(IPC.ReadDocument, {
      projectRoot: project.path,
      documentPath,
    });
    if (stillOpen(project.id) && docStore.documentPath === documentPath) {
      setDocStore({ snapshot, error: null });
      if (!snapshot.missing && project.documentOpenPath !== documentPath)
        updateProject(project.id, {
          documentOpenPath: documentPath,
          documentRecentPaths: pushRecentPath(project.documentRecentPaths ?? [], documentPath),
        });
    }
  } catch (err) {
    if (stillOpen(project.id) && docStore.documentPath === documentPath)
      setDocStore('error', errMessage(err));
  }
}

function sortRunIds(runs: Record<string, DocumentRunRecord>): string[] {
  return Object.values(runs)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((r) => r.id);
}

export async function loadDocumentRuns(): Promise<void> {
  const project = activeProject();
  if (!project) return;
  try {
    const runs = await invoke<DocumentRunRecord[]>(IPC.ListDocumentRuns, {
      projectRoot: project.path,
    });
    const byId: Record<string, DocumentRunRecord> = {};
    for (const run of runs) byId[run.id] = run;
    if (!stillOpen(project.id)) return;
    setDocStore(
      produce((s) => {
        s.runs = byId;
        s.runOrder = sortRunIds(byId);
      }),
    );
  } catch (err) {
    if (stillOpen(project.id)) setDocStore('error', errMessage(err));
  }
}

function stopCurrentWatcher(): void {
  const key = currentWatcherKey();
  if (key) void invoke(IPC.StopDocumentWatcher, { key }).catch(() => undefined);
}

/** Watches the document on screen; replaces whatever was watched before. */
function startWatcher(projectId: string, projectRoot: string, documentPath: string): void {
  void invoke(IPC.StartDocumentWatcher, {
    key: watcherKey(projectId, documentPath),
    projectRoot,
    documentPath,
  }).catch((err) => {
    untrack(() => {
      if (stillOpen(projectId)) setDocStore('error', errMessage(err));
    });
  });
}

/**
 * Brings a quick edit's copy up to date with its original and keeps them in
 * step. Asked on every open: the backend may have stopped the sync, and a
 * running one makes this cheap. A missing original still opens the copy, so
 * nothing written there is lost.
 */
async function syncQuickEdit(project: Project): Promise<string | null> {
  const sourcePath = project.quickEditSource;
  if (!sourcePath) return null;
  try {
    notifyConflict(await invoke<QuickEditTarget>(IPC.OpenQuickEdit, { sourcePath }));
    return null;
  } catch (err) {
    return errMessage(err);
  }
}

/** Retry after the original is restored, including a failed open with no running sync. */
export async function retryQuickEditSync(): Promise<void> {
  const project = activeProject();
  if (!project?.quickEditSource || !(await flushMarkdownEditor()) || !stillOpen(project.id)) return;
  const error = await syncQuickEdit(project);
  if (stillOpen(project.id)) setDocStore('quickEditError', error);
}

/** Both sides changed while nothing synced; the copy's version is in a file the user has to be told about. */
function notifyConflict(target: QuickEditTarget): void {
  if (target.warning) showNotification(target.warning, { tone: 'error' });
}

interface QuickEditOpen {
  /** Write a starter file first when the original does not exist yet. */
  create?: boolean;
  /** Asked once the copy is ready; false adds and opens nothing. */
  stillWanted?: () => boolean;
  /**
   * Opened just to read or tweak: not listed under Documents and cleaned up on
   * leaving. Only applies to a copy this open created, so earlier history is never at stake.
   */
  transient?: boolean;
  /** The view the open started from, when the caller awaited before calling. */
  from?: WorkspaceViewState;
  /** The task the file was opened from; its terminal becomes the document's. */
  taskId?: string;
}

/** Opens `sourcePath` as a quick edit, reusing the project it already has. */
export async function openQuickEdit(
  sourcePath: string,
  options: QuickEditOpen = {},
): Promise<void> {
  const { create = false, stillWanted = () => true, transient = false } = options;
  // Read before the first await: the view may change while the copy is prepared.
  const from = options.from ?? currentView();
  // A file an older version's document project lists opens there, with its history.
  const held = create ? undefined : folderProjectListing(sourcePath);
  if (held) {
    if (options.taskId) updateProject(held.project.id, { documentTaskId: options.taskId });
    return openDocumentWorkspace(held.project.id, { from, documentPath: held.documentPath });
  }
  // In line with leaving: a copy being deleted is gone before this asks for
  // it, and cleanup queued after this sees the copy as claimed.
  const step = leaving.then(async () => {
    const target = await invoke<QuickEditTarget>(IPC.OpenQuickEdit, { sourcePath, create });
    claimedCopies.set(target.projectRoot, (claimedCopies.get(target.projectRoot) ?? 0) + 1);
    return target;
  });
  leaving = step.then(
    () => undefined,
    () => undefined,
  );
  const target = await step;
  try {
    notifyConflict(target);
    if (!stillWanted()) return;
    if (create) editOnOpen(target.projectRoot, target.documentPath);
    const existing = store.projects.find(
      (p) => p.quickEditSource === target.sourcePath && p.path === target.projectRoot,
    );
    // Adding the file as a project on purpose keeps it, even if it was only opened before.
    if (existing?.quickEditTransient && !transient) keepQuickEdit(existing.id);
    const projectId = existing?.id ?? addQuickEditProject(target, transient && target.created);
    // The task a document is opened from always wins over the earlier choice.
    if (options.taskId) updateProject(projectId, { documentTaskId: options.taskId });
    await openDocumentWorkspace(projectId, { from, synced: true });
  } finally {
    const left = (claimedCopies.get(target.projectRoot) ?? 1) - 1;
    if (left > 0) claimedCopies.set(target.projectRoot, left);
    else claimedCopies.delete(target.projectRoot);
  }
}

/** Copies an open has fetched but not yet shown; cleanup must leave them be. */
const claimedCopies = new Map<string, number>();

/** Whether an open in progress is about to show the copy at `projectRoot`. */
export function quickEditClaimed(projectRoot: string): boolean {
  return claimedCopies.has(projectRoot);
}

/**
 * Opens a path a task printed or lists as a quick edit, full page, saying so if
 * that fails. A page its scripts build reads as itself there too, scripts running.
 */
export function editAsDocument(filePath: string, taskId?: string): void {
  openQuickEdit(filePath, { transient: true, taskId }).catch((err: unknown) =>
    showNotification(`Could not open ${filePath} as a document: ${errMessage(err)}`, {
      tone: 'error',
    }),
  );
}

type WorkspaceViewState = {
  focus: boolean;
  board: boolean;
  /** A document already filled the window. */
  document: boolean;
  /** The task the board showed in its side panel, shown there again on return. */
  besideBoard: string | null;
  /** Where leaving focus mode goes once it shows a task instead of the document. */
  coveredBoard: CoveredBoard | null;
};

function currentView(): WorkspaceViewState {
  const besideBoard = store.boardView && store.boardPeek ? store.activeTaskId : null;
  return {
    focus: store.focusMode,
    board: store.boardView,
    document: documentFocused(),
    besideBoard,
    coveredBoard: boardToReturnTo(),
  };
}

/** The view a document covered, restored when it closes, as a dialog would be. */
let viewBeforeDocument: WorkspaceViewState | null = null;

/** Runs as the workspace shows `projectId`, before its content loads, so it never shows as a tile first. */
function showFullPage(projectId: string, before: WorkspaceViewState | null): void {
  // Focus mode shows an open new-task draft instead; the document stays a tile
  // rather than closing a draft the user is writing. (Going back to an open document
  // from the board has already set the draft aside.)
  if (!before || store.showNewTaskPanel) return;
  const taskId = documentAgentTaskId(projectId);
  if (!before.focus || before.board) viewBeforeDocument = before;
  // Focus mode showed a task: a record from an earlier visit no longer holds.
  else if (!before.document) viewBeforeDocument = null;
  // toggleTaskFocusMode would leave focus mode when it is already on.
  if (store.focusMode && !store.boardView) setActiveTask(taskId);
  else toggleTaskFocusMode(taskId);
  // Opening the document already closed the board, so entering focus mode could not see it.
  setBoardBeforeFocus(before.coveredBoard);
}

/** Back to the view the document covered, if it is still what focus mode shows. */
function restoreViewBeforeDocument(documentShown: boolean): void {
  const previous = viewBeforeDocument;
  viewBeforeDocument = null;
  if (!previous || !documentShown || workspaceView() !== 'focus') return;
  toggleFocusMode(previous.focus);
  if (!previous.board) return;
  setWorkspaceView('board');
  if (previous.coveredBoard) restorePlan(previous.coveredBoard);
  // Focus mode kept on beneath this board was not opened from it.
  setBoardBeforeFocus(null);
  const besideBoard = previous.besideBoard;
  // The board's side panel shows a task, a standalone terminal, or this document while it stays open.
  // A closed document's agent task can outlive it, so only the open one counts.
  const shown = isDocumentAgentTaskId(besideBoard)
    ? !!docStore.projectId && besideBoard === documentAgentTaskId(docStore.projectId)
    : !!besideBoard && !!(store.tasks[besideBoard] || store.terminals[besideBoard]);
  if (besideBoard && shown) {
    setActiveTask(besideBoard);
  }
}

/** What the open project held once loaded; null until then. */
let workAtOpen: string | null = null;

/** Edits, versions, proposals, comments and agent prompts: what using the document changes. */
function workSignature(): string {
  return JSON.stringify([
    docStore.snapshot?.headSha,
    docStore.snapshot?.content,
    docStore.runOrder.length,
    docStore.annotations.map((a) => [a.id, a.updatedAt]),
    docStore.promptUsed,
  ]);
}

/** Whether anything changed since the document opened; unknown while it loads, so it counts as used and stays. */
function usedSinceOpen(): boolean {
  // Markdown is always editable. Only unsaved typing counts as work.
  if (
    workAtOpen === null ||
    docStore.composerDraft ||
    docStore.commentMessage ||
    docStore.annotations.some((a) => annotationEdit(a.id).draft !== undefined) ||
    markdownEditorDirty()
  )
    return true;
  return workSignature() !== workAtOpen;
}

/** The view the document covered; tiles turned off meanwhile are no view to return to. */
function coveredView(): WorkspaceViewState | null {
  return viewBeforeDocument?.board || store.tilesEnabled ? viewBeforeDocument : null;
}

/** Whether Escape has anywhere to go: a document only read closes, a used one needs a view it covered. */
export function documentFocusEscapes(): boolean {
  return !!coveredView() || focusCoversView() || !usedSinceOpen();
}

/** Where leaving document focus goes, for the view transition that animates it. */
export function viewAfterDocumentFocus(): WorkspaceView {
  // An unused document closes, and focus mode then stays on if it covered nothing else.
  const covered = coveredView();
  if (!covered) return usedSinceOpen() ? viewAfterFocus() : 'focus';
  return covered.board ? 'board' : 'tiles';
}

/**
 * Escape's last step in a full-page document: back to the view it covered, as
 * closing a dialog would be. A document that was used stays open where it was;
 * one only read closes, so it does not linger as a tile or beside the board.
 */
export function leaveDocumentFocus(): void {
  // A second Escape queued behind the first's view transition finds the document gone.
  if (!documentFocused()) return;
  // Closing saves like leaving does, so a misjudged edit is closed, never lost.
  if (!usedSinceOpen()) return closeDocumentWorkspace();
  if (coveredView()) restoreViewBeforeDocument(true);
  else leaveFocusMode();
}

/**
 * Leaves document focus as Escape, the dimmed frame or the Full page switch do.
 * Back to the board it switches at once: a view transition would restyle and
 * snapshot the whole board first, a long frame. To tiles or focus the document
 * still shrinks back into its tile.
 */
export function switchOutOfDocumentFocus(): void {
  const next = viewAfterDocumentFocus();
  if (next === 'board') withoutViewTransition(leaveDocumentFocus);
  else withViewTransition(leaveDocumentFocus, workspaceViewTransitionTypes(next));
}

/**
 * The toolbar's focus button. Expanding records the view it covers, as opening
 * full page does, so leaving returns to the board the document sat beside.
 */
export function toggleDocumentFocus(taskId: string): void {
  if (documentFocused()) return leaveDocumentFocus();
  const before = currentView();
  if (!before.focus || before.board) viewBeforeDocument = before;
  toggleTaskFocusMode(taskId);
}

/**
 * Shows focus mode, as the workspace toggle and its shortcut do. A document
 * records the view it covers, as its own focus button does, so Escape finds it.
 */
export function switchToFocus(): void {
  const id = store.activeTaskId;
  if (!id || !isDocumentAgentTaskId(id) || workspaceView() === 'focus')
    return switchWorkspaceView('focus');
  const enter = () => toggleDocumentFocus(id);
  if (store.boardView) withoutViewTransition(enter);
  else withViewTransition(enter, workspaceViewTransitionTypes('focus'));
}

interface WorkspaceOpen {
  /** False keeps the document a tile, as the board's side panel needs. */
  fullPage?: boolean;
  /** The view the open started from, when the caller awaited before calling. */
  from?: WorkspaceViewState;
  /** The quick edit's copy was just brought up to date, so opening need not sync it again. */
  synced?: boolean;
  /** The file to show instead of the one open last. */
  documentPath?: string;
}

/**
 * Shows the document project, full page by default because a tile beside tasks is too
 * narrow to read in. Closing it returns to the view it covered.
 */
export async function openDocumentWorkspace(
  projectId: string,
  options: WorkspaceOpen = {},
): Promise<void> {
  // Read before the first await: opening closes the board.
  const before = options.fullPage === false ? null : (options.from ?? currentView());
  const project = getProject(projectId);
  if (!project?.documentPath || !store.documentWorkspacesEnabled) return;
  markDocumentOpened(projectId);
  // Only quick edits wait: an await here would hold back the loading state of every open.
  // An open one is already syncing, so switching back to it does not wait either.
  const quickEditError =
    project.quickEditSource && !options.synced && docStore.projectId !== projectId
      ? await syncQuickEdit(project)
      : null;
  closeProjectPages();
  if (docStore.projectId === projectId) {
    setActiveTask(documentAgentTaskId(projectId));
    showFullPage(projectId, before);
    if (options.documentPath) await openDocumentFile(options.documentPath);
    return;
  }
  // Replacing an open project leaves its document like closing it does.
  if (docStore.projectId) commitEditsOnLeave();
  unsentPrompts.clear();
  stopCurrentWatcher();
  openProjectRoot = project.path;
  const documentPath =
    options.documentPath ||
    (typeof project.documentOpenPath === 'string' && project.documentOpenPath
      ? project.documentOpenPath
      : project.documentPath);
  setDocStore({
    projectId,
    documentPath,
    quickEditError,
    promptUsed: false,
    documentTrail: [],
    snapshot: null,
    loading: true,
    error: null,
    runs: {},
    runOrder: [],
    logs: {},
    view: 'document',
    compareRunId: null,
    compareCandidateId: null,
    reviewRunId: null,
    ...takeReturnedPrompt(project.id, documentPath),
    annotations: [],
    recentlyDeleted: [],
    composerDraft: recoveredNoteDraft(project.path, documentPath),
  });
  setStore('activeDocumentProjectId', projectId);
  showFullPage(projectId, before);
  // Start watching before the first await so a quick close can stop it.
  startWatcher(projectId, project.path, documentPath);
  workAtOpen = null;
  await Promise.all([refreshDocumentSnapshot(), loadDocumentRuns(), loadDocumentAnnotations()]);
  if (!stillOpen(projectId)) return;
  setDocStore('loading', false);
  workAtOpen = workSignature();
}

/**
 * Shows another file of the open project: the target of an internal link or a
 * pick in the file tree. The document left goes on the trail for Back.
 */
export async function openDocumentFile(documentPath: string): Promise<void> {
  const from = docStore.documentPath;
  if (!from || from === documentPath) return;
  await showDocument(documentPath, [...docStore.documentTrail, from].slice(-MAX_TRAIL));
}

/** The document Back returns to, or null at the start of the trail. */
export function previousDocumentPath(): string | null {
  const trail = docStore.documentTrail;
  return trail.length > 0 ? trail[trail.length - 1] : null;
}

/** Returns to the document left last; nothing happens at the start of the trail. */
export async function goBackDocument(): Promise<void> {
  const previous = previousDocumentPath();
  if (previous === null) return;
  await showDocument(previous, docStore.documentTrail.slice(0, -1));
}

/**
 * Switches the workspace to a file of the open project. The selection belongs
 * to the old document and goes; runs and annotations are per project and stay.
 */
async function showDocument(documentPath: string, documentTrail: string[]): Promise<void> {
  const project = activeProject();
  if (!project) return;
  commitEditsOnLeave();
  keepUnsentPrompt();
  stopCurrentWatcher();
  setDocStore({
    documentPath,
    documentTrail,
    view: 'document',
    ...takeReturnedPrompt(project.id, documentPath),
    reviewRunId: null,
    composerDraft: recoveredNoteDraft(project.path, documentPath),
    snapshot: null,
    error: null,
  });
  startWatcher(project.id, project.path, documentPath);
  await refreshDocumentSnapshot();
}

/**
 * Versions happen on their own: leaving a document records its uncommitted
 * tracked edits. Silent on success and never blocks the caller; the editor is
 * flushed synchronously first because leaving unmounts it.
 */
function commitEditsOnLeave(): void {
  const projectId = docStore.projectId;
  const projectRoot = activeProject()?.path ?? openProjectRoot;
  if (!projectId || !projectRoot || !docStore.documentPath) return;
  const flushed = flushMarkdownEditor();
  const previous = leaving;
  leaving = (async () => {
    await previous;
    try {
      if (!(await flushed)) {
        // Listed under Documents, so the file holding the kept draft can be found again.
        if (getProject(projectId)?.quickEditTransient) keepQuickEdit(projectId);
        showNotification('Could not save your edits; your draft is kept.', { tone: 'error' });
        return;
      }
      // A no-op when nothing is dirty, so there is no check that could go
      // stale while the next document loads.
      await invoke(IPC.CommitDocumentEdits, { projectRoot });
      if (stillOpen(projectId)) void refreshDocumentSnapshot();
      // Only once the edits are saved: cleanup may delete the copy they were saved in.
      await documentLeftHandler?.(projectId);
    } catch (err) {
      showNotification(errMessage(err), { tone: 'error' });
    }
  })();
}

/** The latest leave's save and cleanup; never rejects. */
let leaving: Promise<void> = Promise.resolve();
let documentLeftHandler: ((projectId: string) => Promise<void>) | null = null;

/**
 * Queues `task` behind any leave in progress; opening a quick edit waits for
 * it, so a copy being deleted cannot be reopened halfway.
 */
export function afterLeaving(task: () => Promise<void>): void {
  const previous = leaving;
  leaving = previous
    .then(task)
    .catch((err: unknown) => showNotification(errMessage(err), { tone: 'error' }));
}

/**
 * Runs after leaving a document has saved its edits. A setter, not an import,
 * because the cleanup needs the agent module, which imports this one.
 */
export function setDocumentLeftHandler(
  handler: ((projectId: string) => Promise<void>) | null,
): void {
  documentLeftHandler = handler;
}

export function closeDocumentWorkspace(): void {
  const shownId = docStore.projectId;
  const documentShown = !!shownId && store.activeTaskId === documentAgentTaskId(shownId);
  commitEditsOnLeave();
  unsentPrompts.clear();
  stopCurrentWatcher();
  workAtOpen = null;
  setDocStore({
    projectId: null,
    documentPath: null,
    commentMessage: '',
    quickEditError: null,
    documentTrail: [],
    selection: null,
    view: 'document',
    compareRunId: null,
    compareCandidateId: null,
    reviewRunId: null,
    composerDraft: null,
  });
  setStore('activeDocumentProjectId', null);
  restoreViewBeforeDocument(documentShown);
}

// Like Markdown drafts, notes survive navigation and failed writes. The memory
// copy also preserves them for this session when browser storage is unavailable.
const noteDraftBackups = new Map<string, ComposerDraft>();
const noteDraftKey = (root: string, path: string) =>
  `document-note-draft:${JSON.stringify([root, path])}`;

function recoveredNoteDraft(root: string, path: string): ComposerDraft | null {
  const key = noteDraftKey(root, path);
  let draft = noteDraftBackups.get(key);
  if (!draft) {
    try {
      const value: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
      if (
        value &&
        typeof value === 'object' &&
        'id' in value &&
        typeof value.id === 'string' &&
        'text' in value &&
        typeof value.text === 'string'
      )
        draft = { id: value.id, text: value.text, mode: 'note' };
    } catch {
      /* The in-memory draft remains available without browser storage. */
    }
  }
  return draft
    ? {
        ...draft,
        noteSaveStatus: draft.id && pendingNoteSaves.has(draft.id) ? 'saving' : undefined,
      }
    : null;
}

function backupNoteDraft(root: string, path: string, draft: ComposerDraft | null): void {
  const key = noteDraftKey(root, path);
  if (draft) noteDraftBackups.set(key, { id: draft.id, text: draft.text, mode: 'note' });
  else noteDraftBackups.delete(key);
  try {
    if (draft) localStorage.setItem(key, JSON.stringify({ id: draft.id, text: draft.text }));
    else localStorage.removeItem(key);
  } catch {
    /* Preserve the in-memory backup for this session. */
  }
}

interface FailedNote {
  draft: ComposerDraft;
  selection: DocumentSelection | null;
}
// Comments whose save failed while another was being written. Each comes back,
// oldest first, in place of a next empty comment.
// shortcut: kept for the session only — persist like noteDraftBackups if a
// restart between the failure and the next comment matters.
const failedNotes = new Map<string, FailedNote[]>();

function takeFailedNote(root: string, path: string): FailedNote | undefined {
  return failedNotes.get(noteDraftKey(root, path))?.shift();
}

export function setDocumentComposerDraft(draft: ComposerDraft | null): void {
  const project = activeProject();
  const path = docStore.documentPath;
  const opensEmpty =
    !!project && !!path && draft?.mode === 'note' && !draft.text && !docStore.composerDraft;
  // A comment still saving has just been put away; it is not a draft to resume.
  const backup = opensEmpty && project && path ? recoveredNoteDraft(project.path, path) : null;
  if (backup && backup.noteSaveStatus !== 'saving') draft = backup;
  else if (opensEmpty && project && path) {
    const failed = takeFailedNote(project.path, path);
    if (failed) {
      draft = { ...failed.draft, noteSaveStatus: 'error' };
      // Back on the passage it was written about, so Retry saves it there.
      if (failed.selection) setDocStore('selection', failed.selection);
    }
  }
  // A save status belongs to the comment; another mode starts without one.
  if (draft)
    draft = {
      ...draft,
      id: draft.id ?? crypto.randomUUID(),
      noteSaveStatus: draft.mode === 'note' ? draft.noteSaveStatus : undefined,
    };
  if (project && path && draft?.mode === 'note')
    backupNoteDraft(project.path, path, draft.text.trim() ? draft : null);
  // An unsaved comment, or one whose save failed, switched to the proposals composer
  // takes its text along; its backup would otherwise return later as a
  // comment on another passage.
  const previous = docStore.composerDraft;
  if (
    project &&
    path &&
    draft &&
    draft.mode !== 'note' &&
    previous?.mode === 'note' &&
    previous.noteSaveStatus !== 'saving'
  )
    backupNoteDraft(project.path, path, null);
  // The store merges an object into the previous draft, so keys a new draft
  // leaves out are set explicitly to clear the old ones.
  setDocStore(
    'composerDraft',
    draft
      ? { ...draft, noteSaveStatus: draft.noteSaveStatus, passageRequired: draft.passageRequired }
      : null,
  );
}

const pendingNoteSaves = new Map<string, Promise<boolean>>();

/**
 * A comment put away while saving has failed. The empty comment that took its
 * place gives way to it, back on its passage and with Retry. A comment already
 * being written keeps its own text, and the failed one waits for the next.
 */
function keepFailedNote(
  project: { id: string; path: string },
  path: string,
  failed: { draft: ComposerDraft; selection: DocumentSelection | null },
) {
  const open = docStore.composerDraft;
  const here = stillOpen(project.id) && docStore.documentPath === path;
  if (here && open?.mode === 'note' && !open.text.trim()) {
    setDocStore({
      composerDraft: {
        ...open,
        id: failed.draft.id,
        text: failed.draft.text,
        noteSaveStatus: 'error',
      },
      selection: failed.selection,
    });
    backupNoteDraft(project.path, path, failed.draft);
  } else if (recoveredNoteDraft(project.path, path)?.id !== failed.draft.id) {
    // Its own backup, still in place, already brings it back.
    const key = noteDraftKey(project.path, path);
    failedNotes.set(key, [...(failedNotes.get(key) ?? []), failed]);
  }
}

/** Save on leaving a note. Shared by composer instances so remounting cannot duplicate it. */
export function saveDocumentNoteDraft(anchor: DocumentAnchor): Promise<boolean> {
  const draft = docStore.composerDraft;
  if (!draft?.id || draft.mode !== 'note' || !draft.text.trim()) return Promise.resolve(false);
  const pending = pendingNoteSaves.get(draft.id);
  if (pending) return pending;
  const { project, documentPath } = requireProject();
  const id = draft.id;
  const text = draft.text;
  const selection = docStore.selection;
  const isCurrent = () =>
    stillOpen(project.id) &&
    docStore.documentPath === documentPath &&
    docStore.composerDraft?.id === id;
  setDocStore('composerDraft', 'noteSaveStatus', 'saving');
  const save = (async () => {
    try {
      const now = new Date().toISOString();
      const saved = await invoke<DocumentAnnotation>(IPC.SaveDocumentAnnotation, {
        projectRoot: project.path,
        annotation: {
          id,
          kind: 'note',
          anchor,
          text: text.trim(),
          createdAt: now,
          updatedAt: now,
          resolved: false,
        },
      });
      if (stillOpen(project.id)) putAnnotation(saved);
      const backup = recoveredNoteDraft(project.path, documentPath);
      if (backup?.id === id && backup.text === text)
        backupNoteDraft(project.path, documentPath, null);
      if (isCurrent()) {
        if (docStore.composerDraft?.mode === 'note' && docStore.composerDraft.text === text)
          setDocStore({ composerDraft: null, selection: null });
        else setDocStore('composerDraft', 'noteSaveStatus', undefined);
      }
      return true;
    } catch (err) {
      if (isCurrent()) setDocStore('composerDraft', 'noteSaveStatus', 'error');
      else keepFailedNote(project, documentPath, { draft: { id, text, mode: 'note' }, selection });
      showNotification(errMessage(err), { tone: 'error' });
      return false;
    } finally {
      pendingNoteSaves.delete(id);
    }
  })();
  pendingNoteSaves.set(id, save);
  return save;
}

export function setDocumentView(view: DocumentView): void {
  afterSavingMarkdown(() => setDocStore('view', view));
}

export function setDocumentSelection(selection: DocumentSelection | null): void {
  // Assign at the root so Solid replaces the passage rather than mutating a pending Ask's selection.
  setDocStore({ selection });
}

/** Comment notes taken back from the agent, per document, oldest first. */
const returnedPrompts = new Map<string, string[]>();
/** The comment note typed but not sent, per document, while the workspace stays open. */
const unsentPrompts = new Map<string, string>();

/** Leaving a document keeps its comment note; its selection goes. */
function keepUnsentPrompt(): void {
  const key = currentWatcherKey();
  if (!key) return;
  if (docStore.commentMessage) unsentPrompts.set(key, docStore.commentMessage);
  else unsentPrompts.delete(key);
}

/**
 * The fields a document opens with: its next withdrawn note, over what was left
 * unsent there. Unsent text a withdrawn note displaces waits behind the others.
 */
function takeReturnedPrompt(
  id: string,
  path: string,
): Pick<DocumentWorkspaceState, 'commentMessage' | 'selection'> {
  const key = watcherKey(id, path);
  const unsent = unsentPrompts.get(key);
  unsentPrompts.delete(key);
  const waiting = returnedPrompts.get(key) ?? [];
  const withdrawn = waiting.shift();
  if (unsent && withdrawn !== undefined && withdrawn !== unsent) waiting.push(unsent);
  if (waiting.length === 0) returnedPrompts.delete(key);
  else {
    returnedPrompts.set(key, waiting);
    showNotification(`Another draft will return when you reopen ${path}.`);
  }
  return { commentMessage: withdrawn ?? unsent ?? '', selection: null };
}

/** A note sent after the reader left its document must not come back there as unsent. */
export function forgetSentPrompt(id: string, path: string, text: string): void {
  const key = watcherKey(id, path);
  if (unsentPrompts.get(key) === text) unsentPrompts.delete(key);
}

export function setCommentMessage(text: string): void {
  setDocStore('commentMessage', text);
}

/** A queued note may come back after switching files. */
export function returnDocumentPrompt(id: string, path: string, commentMessage: string): void {
  if (stillOpen(id) && docStore.documentPath === path && !docStore.commentMessage) {
    setDocStore('commentMessage', commentMessage);
    return;
  }
  const key = watcherKey(id, path);
  const waiting = returnedPrompts.get(key) ?? [];
  waiting.push(commentMessage);
  returnedPrompts.set(key, waiting);
  showNotification(`Your withdrawn draft will return when you reopen ${path}.`);
}

/** Count only instructions this document sent or queued, never unrelated task activity. */
export function markDocumentPromptUsed(project: Project): void {
  if (stillOpen(project.id)) setDocStore('promptUsed', true);
  if (project.quickEditTransient) keepQuickEdit(project.id);
}

/** Runs just before delivery, including delivery from the queue after navigation. */
export async function prepareDocumentForAgent(project: Project, path: string): Promise<void> {
  const { id, path: projectRoot, quickEditSource } = project;
  const here = () => stillOpen(id) && docStore.documentPath === path;
  const ready = here()
    ? await flushMarkdownEditor()
    : await pendingMarkdownWrite(projectRoot, path);
  if (ready === false || (!here() && readMarkdownDraft(projectRoot, path)))
    throw new Error('Save your document edits before sending to the agent.');
  if (getProject(id)?.path !== projectRoot)
    throw new Error('Reopen the document before sending to the agent.');
  if (quickEditSource) {
    let warning: string | null;
    try {
      warning = await invoke<string | null>(IPC.SyncQuickEditForAgent, {
        projectRoot,
        sourcePath: quickEditSource,
      });
      if (here()) setDocStore('quickEditError', null);
    } catch (err) {
      if (here()) setDocStore('quickEditError', errMessage(err));
      throw new Error(`Could not sync this copy. ${errMessage(err)}`);
    }
    // Both sides changed. The warning includes the only path to the saved copy.
    if (warning) throw new Error(warning);
  } else if (!(await invoke<boolean>(IPC.CheckPathExists, { path: `${projectRoot}/${path}` }))) {
    throw new Error(`${path} is missing. Restore the file before sending to the agent.`);
  }
}

/**
 * Starts a review. One proposal is reviewed in the document itself; several
 * need the compare view, a modal over whatever tab is up. So does one that
 * changed text outside the selected passage: only the compare view lets the
 * reader leave those changes out.
 */
export function openDocumentCompare(runId: string, candidateId?: string): void {
  const run = reviewableRuns().find((r) => r.id === runId);
  const proposals = run?.candidates.filter((c) => c.commitSha) ?? [];
  const snapshot = docStore.snapshot;
  // The inline view diffs against the run's base; only a clean, current base
  // makes that what the reader sees as their document.
  const inline =
    run?.documentPath === docStore.documentPath &&
    !!snapshot &&
    !snapshot.dirty &&
    snapshot.headSha === run.baseSha &&
    proposals.length === 1 &&
    !proposals[0].outOfScopeHunks &&
    (!candidateId || candidateId === proposals[0].id);
  if (inline) {
    afterSavingMarkdown(() =>
      setDocStore({
        reviewRunId: runId,
        compareRunId: null,
        compareCandidateId: null,
        view: 'document',
      }),
    );
  } else openDocumentCompareModal(runId, candidateId);
}

/** The compare view itself, whatever the number of proposals. */
export function openDocumentCompareModal(runId: string, candidateId?: string): void {
  afterSavingMarkdown(() =>
    setDocStore({
      compareRunId: runId,
      compareCandidateId: candidateId ?? null,
      reviewRunId: null,
    }),
  );
}

export function closeDocumentCompare(): void {
  setDocStore({ compareRunId: null, compareCandidateId: null });
}

/** The run and proposal under inline review, while that review is open. */
export function inlineReview():
  | { run: DocumentRunRecord; candidate: DocumentCandidateRecord }
  | undefined {
  const run = reviewableRuns().find((r) => r.id === docStore.reviewRunId);
  const proposals = run?.candidates.filter((c) => c.commitSha) ?? [];
  if (!run || run.documentPath !== docStore.documentPath || proposals.length !== 1) return;
  return { run, candidate: proposals[0] };
}

/** Leaves the inline review without deciding; false when none was open. */
export function closeDocumentReview(): boolean {
  const open = inlineReview() !== undefined;
  if (docStore.reviewRunId) setDocStore('reviewRunId', null);
  return open;
}

/** Runs with at least one proposal to look at. */
export function reviewableRuns(): DocumentRunRecord[] {
  return docStore.runOrder
    .map((id) => docStore.runs[id])
    .filter(
      (r) =>
        (r.status === 'finished' || r.status === 'stale') && r.candidates.some((c) => c.commitSha),
    );
}

/** A run on screen already has its decision controls in the review itself. */
export function displayedReviewRunId(): string | null {
  // inlineReview(), not reviewRunId: a stale id must not hide a run's Review prompts.
  return (
    docStore.compareRunId ??
    (docStore.view === 'document' ? (inlineReview()?.run.id ?? null) : null)
  );
}

export function runsAwaitingReview(): DocumentRunRecord[] {
  return reviewableRuns().filter((run) => run.id !== displayedReviewRunId());
}

export function candidateLogKey(runId: string, candidateId: string): string {
  return `${runId}/${candidateId}`;
}

/** Agent that owns the main session; falls back to the first resumable one installed. */
export function documentMainAgentId(project: Project | undefined): string {
  if (project?.documentMainAgentId) return project.documentMainAgentId;
  const installed = store.availableAgents.filter((a) => a.available !== false);
  const preferred = installed.find((a) => a.id === DEFAULT_DOCUMENT_MAIN_AGENT);
  if (preferred) return preferred.id;
  return (
    installed.find((a) => documentAgentSupport(a.id).resume)?.id ?? DEFAULT_DOCUMENT_MAIN_AGENT
  );
}

export function setDocumentMainAgent(agentId: string): void {
  const project = activeProject();
  if (project) updateProject(project.id, { documentMainAgentId: agentId });
}

export interface DispatchSelection {
  agent: AgentDef;
  count: number;
  /** Model and reasoning level per candidate of this agent, in order; the
   *  CLI's defaults where a slot is missing or empty. */
  choices?: readonly DocumentModelChoice[];
}

/** "opus · high": how a candidate's model and reasoning level read in the UI. */
export function modelLabel(choice: DocumentModelChoice): string {
  return [choice.model, choice.effort].filter(Boolean).join(' · ');
}

/** The remembered choices for an agent's candidates, first slot first. */
export function documentModelChoices(
  project: Project | undefined,
  agentId: string,
): DocumentModelChoice[] {
  const stored: unknown = project?.documentModels?.[agentId];
  // State saved while the choice was per agent holds one object here.
  return Array.isArray(stored) ? stored : [];
}

/** `list` with slot `index` set to `choice`: dense, and without trailing empty slots. */
export function withModelChoice(
  list: readonly DocumentModelChoice[],
  index: number,
  choice: DocumentModelChoice,
): DocumentModelChoice[] {
  const next = Array.from({ length: Math.max(list.length, index + 1) }, (_, i) => list[i] ?? {});
  next[index] = choice;
  while (next.length > 0 && !next[next.length - 1].model && !next[next.length - 1].effort) {
    next.pop();
  }
  return next;
}

/** Remember the composer's choice for one candidate slot, so the next run starts from it. */
export function setDocumentModelChoice(
  agentId: string,
  index: number,
  choice: DocumentModelChoice,
): void {
  const project = activeProject();
  if (!project) return;
  const list = withModelChoice(documentModelChoices(project, agentId), index, choice);
  const rest = Object.fromEntries(
    Object.entries(project.documentModels ?? {}).filter(([id]) => id !== agentId),
  );
  updateProject(project.id, {
    documentModels: list.length > 0 ? { ...rest, [agentId]: list } : rest,
  });
}

function buildScope(selection: DocumentSelection, documentPath: string): DocumentScope {
  return {
    path: documentPath,
    wholeDocument: selection.wholeDocument,
    startLine: selection.startLine,
    endLine: selection.endLine,
    quote: selection.quote,
    heading: selection.heading,
  };
}

function candidateLabel(index: number): string {
  return String.fromCharCode('A'.charCodeAt(0) + index);
}

/** Turns the composer's choices into candidate specs: one main, the rest alternates. */
export function buildCandidateSpecs(
  project: Project,
  picks: readonly DispatchSelection[],
  envFiles: Record<string, string>,
): DocumentCandidateSpec[] {
  const mainAgentId = documentMainAgentId(project);
  const specs: DocumentCandidateSpec[] = [];
  let index = 0;
  for (const pick of picks) {
    const support = documentAgentSupport(pick.agent.id);
    if (!support.headless) continue;
    for (let i = 0; i < pick.count; i++) {
      if (specs.length >= MAX_DOCUMENT_CANDIDATES) break;
      const isMain = pick.agent.id === mainAgentId && i === 0 && support.resume;
      const session = isMain ? project.documentSessions?.[pick.agent.id] : undefined;
      const choice = pick.choices?.[i];
      specs.push({
        id: `c${index + 1}`,
        label: candidateLabel(index),
        agentId: pick.agent.id,
        agentName: pick.agent.name,
        command: pick.agent.command,
        isMain,
        model: choice?.model,
        effort: choice?.effort,
        sessionId: session?.sessionId,
        sessionLastSha: session?.lastSha,
        envFile: envFiles[pick.agent.id],
      });
      index++;
    }
  }
  return specs;
}

/** Starts a run; null when the user opened another document before it could start. */
export async function dispatchDocumentRun(
  instruction: string,
  picks: readonly DispatchSelection[],
  selection: DocumentSelection,
): Promise<DocumentRunRecord | null> {
  const { project, documentPath } = requireProject();
  const candidates = buildCandidateSpecs(project, picks, store.agentEnvFiles);
  if (candidates.length === 0) throw new Error('Pick at least one agent with a headless mode.');
  setDocStore('dispatching', true);
  try {
    if (!(await flushMarkdownEditor()))
      throw new Error('Could not save your edits, so no proposal was started.');
    // Edits saved just now, or not yet rendered, may have moved the passage.
    const { blocks } = await renderDocument(docStore.snapshot?.content ?? '');
    if (!stillOpen(project.id) || docStore.documentPath !== documentPath) return null;
    const passage = relocateSelection(selection, blocks);
    if (!passage) {
      setDocumentSelection(null);
      throw new Error('The passage is no longer in the document. Select it again.');
    }
    const run = await invoke<DocumentRunRecord>(IPC.DispatchDocumentRun, {
      projectRoot: project.path,
      documentPath,
      instruction,
      scope: buildScope(passage, documentPath),
      candidates,
    });
    upsertRun(run);
    setDocStore({ selection: null, composerDraft: null });
    void refreshDocumentSnapshot();
    return run;
  } finally {
    setDocStore('dispatching', false);
  }
}

function upsertRun(run: DocumentRunRecord): void {
  setDocStore(
    produce((s) => {
      s.runs[run.id] = run;
      s.runOrder = sortRunIds(s.runs);
    }),
  );
}

/** Remember the main session so the next dispatch resumes it. The event names
 *  the project root because the run may finish after its workspace was closed
 *  or another project was opened. */
function recordMainSession(
  projectRoot: string,
  run: DocumentRunRecord,
  candidate: DocumentCandidateRecord,
): void {
  if (!candidate.isMain || !candidate.sessionId) return;
  const project = store.projects.find((p) => p.path === projectRoot && p.kind === 'document');
  if (!project) return;
  updateProject(project.id, {
    documentSessions: {
      ...(project.documentSessions ?? {}),
      [candidate.agentId]: { sessionId: candidate.sessionId, lastSha: run.baseSha },
    },
  });
}

export function applyDocumentRunEvent(event: DocumentRunEvent): void {
  const forOpenProject = activeProject()?.path === event.projectRoot;
  switch (event.type) {
    case 'log':
      if (!forOpenProject) return;
      setDocStore(
        produce((s) => {
          const key = candidateLogKey(event.runId, event.candidateId);
          const lines = s.logs[key] ?? [];
          lines.push(event.text);
          if (lines.length > MAX_LOG_LINES) lines.splice(0, lines.length - MAX_LOG_LINES);
          s.logs[key] = lines;
        }),
      );
      return;
    case 'candidate': {
      const run = docStore.runs[event.runId];
      if (run) recordMainSession(event.projectRoot, run, event.candidate);
      if (!forOpenProject || !run) return;
      setDocStore(
        produce((s) => {
          const target = s.runs[event.runId];
          const idx = target.candidates.findIndex((c) => c.id === event.candidate.id);
          if (idx >= 0) target.candidates[idx] = event.candidate;
          else target.candidates.push(event.candidate);
        }),
      );
      return;
    }
    case 'run': {
      if (event.run.status === 'finished') {
        for (const c of event.run.candidates) recordMainSession(event.projectRoot, event.run, c);
      }
      if (!forOpenProject) return;
      upsertRun(event.run);
      if (event.run.status === 'finished') {
        setDocStore(
          produce((s) => {
            s.logs = Object.fromEntries(
              Object.entries(s.logs).filter(([key]) => !key.startsWith(`${event.run.id}/`)),
            );
          }),
        );
        const proposals = event.run.candidates.filter((c) => c.commitSha).length;
        const project = activeProject();
        const readingRuns =
          project &&
          !docStore.compareRunId &&
          store.activeTaskId === documentAgentTaskId(project.id) &&
          project.documentPanelCollapsed === false &&
          workspaceUi.railTab === 'history';
        if (!proposals) notifyNoProposals(event.run);
        else if (!readingRuns && displayedReviewRunId() !== event.run.id)
          showNotification(`${proposals} proposal${proposals === 1 ? '' : 's'} ready to compare`);
      }
      return;
    }
  }
}

/** A run without proposals: the agents' reason when every one failed; it stays listed until dismissed. */
function notifyNoProposals(run: DocumentRunRecord): void {
  const failed = run.candidates.filter((c) => c.status === 'failed' || c.status === 'interrupted');
  if (!failed.length || failed.length < run.candidates.length) {
    showNotification('Run finished without changes');
    return;
  }
  const reason = failed.find((c) => c.error)?.error;
  showNotification(reason ? `Run failed: ${reason}` : 'Run failed', { tone: 'error' });
}

/** `partial` carries the composed document when the reader declined some changes. */
export async function acceptDocumentCandidate(
  runId: string,
  candidateId: string,
  partial?: { content: string; accepted: number; total: number },
): Promise<void> {
  const { project } = requireProject();
  if (!(await flushMarkdownEditor()) || !stillOpen(project.id)) return;
  try {
    await invoke<{ sha: string }>(IPC.AcceptDocumentCandidate, {
      projectRoot: project.path,
      runId,
      candidateId,
      partial,
    });
    showNotification(
      partial ? `Accepted ${partial.accepted} of ${partial.total} changes` : 'Proposal accepted',
    );
    setDocStore({ compareRunId: null, compareCandidateId: null, reviewRunId: null });
  } catch (err) {
    showNotification(errMessage(err), { tone: 'error' });
  }
  await Promise.all([loadDocumentRuns(), refreshDocumentSnapshot()]);
}

/**
 * One throwaway candidate for a run that starts from proposals rather than
 * the canonical document: the warm main session must not be moved onto
 * unaccepted content, so it is never resumed here.
 */
function oneShotSpecs(
  project: Project,
  agent: AgentDef,
  choice: DocumentModelChoice,
): DocumentCandidateSpec[] {
  return buildCandidateSpecs(
    project,
    [{ agent, count: 1, choices: [choice] }],
    store.agentEnvFiles,
  ).map((spec) => ({ ...spec, isMain: false, sessionId: undefined, sessionLastSha: undefined }));
}

export async function refineDocumentCandidate(
  run: DocumentRunRecord,
  candidate: DocumentCandidateRecord,
  instruction: string,
): Promise<void> {
  const { project } = requireProject();
  const agent = store.availableAgents.find(
    (a) => a.id === candidate.agentId && a.available !== false,
  );
  if (!agent) throw new Error('Install or enable this candidate’s agent to refine it.');
  const revision = await invoke<DocumentRunRecord>(IPC.DispatchDocumentRun, {
    projectRoot: project.path,
    documentPath: run.documentPath,
    instruction,
    scope: { wholeDocument: true },
    candidates: oneShotSpecs(project, agent, { model: candidate.model, effort: candidate.effort }),
    refinement: { runId: run.id, candidateId: candidate.id },
  });
  if (stillOpen(project.id)) upsertRun(revision);
  showNotification('Refinement started. The new proposal will appear in Runs.');
}

export interface MergeRequest {
  run: DocumentRunRecord;
  candidateIds: readonly string[];
  /** Guidance for the merging agent, on top of the built-in merge instructions. */
  instruction: string;
  agent: AgentDef;
  choice: DocumentModelChoice;
}

/** Asks one agent to fold several proposals of `run` into a single new proposal. */
export async function mergeDocumentCandidates(request: MergeRequest): Promise<void> {
  const { project } = requireProject();
  const { run, candidateIds, instruction, agent, choice } = request;
  const merged = await invoke<DocumentRunRecord>(IPC.DispatchDocumentRun, {
    projectRoot: project.path,
    documentPath: run.documentPath,
    instruction,
    scope: { wholeDocument: true },
    candidates: oneShotSpecs(project, agent, choice),
    merge: { runId: run.id, candidateIds: [...candidateIds] },
  });
  if (stillOpen(project.id)) upsertRun(merged);
  showNotification('Merge started. The merged proposal will appear in Runs.');
}

export async function rejectDocumentRun(runId: string): Promise<void> {
  const { project } = requireProject();
  try {
    const run = await invoke<DocumentRunRecord>(IPC.RejectDocumentRun, {
      projectRoot: project.path,
      runId,
    });
    upsertRun(run);
    if (docStore.compareRunId === runId)
      setDocStore({ compareRunId: null, compareCandidateId: null });
    if (docStore.reviewRunId === runId) setDocStore('reviewRunId', null);
  } catch (err) {
    showNotification(errMessage(err), { tone: 'error' });
  }
  void refreshDocumentSnapshot();
}

export async function cancelDocumentRun(runId: string): Promise<void> {
  await invoke(IPC.CancelDocumentRun, { runId }).catch((err) =>
    showNotification(errMessage(err), { tone: 'error' }),
  );
}

export async function setDocumentCandidateNote(
  runId: string,
  candidateId: string,
  note: string,
): Promise<void> {
  const { project } = requireProject();
  try {
    const run = await invoke<DocumentRunRecord>(IPC.SetDocumentCandidateNote, {
      projectRoot: project.path,
      runId,
      candidateId,
      note,
    });
    upsertRun(run);
  } catch (err) {
    showNotification(errMessage(err), { tone: 'error' });
  }
}

export async function revertDocumentCommit(sha: string): Promise<boolean> {
  const { project } = requireProject();
  if (!(await flushMarkdownEditor()) || !stillOpen(project.id)) return false;
  try {
    await invoke(IPC.RevertDocumentCommit, { projectRoot: project.path, sha });
    showNotification('Change undone and saved as a new version');
    void refreshDocumentSnapshot();
    return true;
  } catch (err) {
    showNotification(errMessage(err), { tone: 'error' });
    return false;
  }
}

/** Drops the uncommitted edits to tracked files; the document goes back to HEAD. */
export async function discardDocumentEdits(): Promise<boolean> {
  const { project } = requireProject();
  if (!(await flushMarkdownEditor()) || !stillOpen(project.id)) return false;
  try {
    await invoke(IPC.DiscardDocumentEdits, { projectRoot: project.path });
    showNotification('Restored the last saved version');
    void refreshDocumentSnapshot();
    return true;
  } catch (err) {
    showNotification(errMessage(err), { tone: 'error' });
    return false;
  }
}

/** Saves tracked content edits immediately instead of waiting for the next run. */
export async function commitDocumentEdits(): Promise<boolean> {
  const { project } = requireProject();
  if (!(await flushMarkdownEditor()) || !stillOpen(project.id)) return false;
  try {
    // A version saved on purpose is work worth keeping. On disk before the
    // version exists, so a crash cannot leave it in a copy marked disposable.
    if (project.quickEditTransient) {
      keepQuickEdit(project.id);
      await saveState();
    }
    await invoke(IPC.CommitDocumentEdits, { projectRoot: project.path });
    showNotification('Version saved');
    void refreshDocumentSnapshot();
    return true;
  } catch (err) {
    showNotification(errMessage(err), { tone: 'error' });
    return false;
  }
}

// --- Annotations ----------------------------------------------------------

export async function loadDocumentAnnotations(): Promise<void> {
  const project = activeProject();
  if (!project) return;
  try {
    const annotations = await invoke<DocumentAnnotation[]>(IPC.ListDocumentAnnotations, {
      projectRoot: project.path,
    });
    if (stillOpen(project.id)) setDocStore('annotations', annotations);
  } catch (err) {
    if (stillOpen(project.id)) setDocStore('error', errMessage(err));
  }
}

function putAnnotation(annotation: DocumentAnnotation): void {
  setDocStore(
    produce((s) => {
      const idx = s.annotations.findIndex((a) => a.id === annotation.id);
      if (idx >= 0) s.annotations[idx] = annotation;
      else s.annotations.push(annotation);
    }),
  );
}

async function persistAnnotation(annotation: DocumentAnnotation): Promise<DocumentAnnotation> {
  const { project } = requireProject();
  const saved = await invoke<DocumentAnnotation>(IPC.SaveDocumentAnnotation, {
    projectRoot: project.path,
    annotation,
  });
  if (stillOpen(project.id)) putAnnotation(saved);
  return saved;
}

/**
 * Creates a comment or a question on the anchored passage. A question given an
 * agent is answered at once, by a separate read-only run of that agent.
 */
export async function addDocumentAnnotation(
  kind: DocumentAnnotationKind,
  text: string,
  anchor: DocumentAnchor,
  askWith?: AgentDef,
): Promise<DocumentAnnotation | null> {
  const now = new Date().toISOString();
  try {
    const saved = await persistAnnotation({
      id: crypto.randomUUID(),
      kind,
      anchor,
      text,
      createdAt: now,
      updatedAt: now,
      resolved: false,
    });
    if (kind === 'question' && askWith) await askDocumentAnnotation(saved.id, askWith);
    return saved;
  } catch (err) {
    showNotification(errMessage(err), { tone: 'error' });
    return null;
  }
}

/**
 * Has the agent answer the question once, headless and read-only, beside its
 * passage; the document's task and its terminal are not involved. The answer
 * arrives as an annotation event.
 */
export async function askDocumentAnnotation(annotationId: string, agent: AgentDef): Promise<void> {
  const { project } = requireProject();
  const current = docStore.annotations.find((a) => a.id === annotationId);
  const before = { answerStatus: current?.answerStatus, answerError: current?.answerError };
  // Shown as being answered at once, not first as an open comment while the agent starts.
  if (current) putAnnotation({ ...current, answerStatus: 'pending', answerError: undefined });
  try {
    const pending = await invoke<DocumentAnnotation>(IPC.AskDocumentAnnotation, {
      projectRoot: project.path,
      // The question is about its passage's document, whichever is on screen now.
      documentPath: current?.anchor.path ?? docStore.documentPath,
      annotationId,
      agentId: agent.id,
      agentName: agent.name,
      command: agent.command,
      envFile: store.agentEnvFiles[agent.id],
    });
    if (stillOpen(project.id)) putAnnotation(pending);
  } catch (err) {
    // Nothing is answering it after all, so it reads as it did before the ask.
    const now = docStore.annotations.find((a) => a.id === annotationId);
    if (now?.answerStatus === 'pending' && stillOpen(project.id))
      putAnnotation({ ...now, ...before });
    showNotification(errMessage(err), { tone: 'error' });
  }
}

// Drafts outlive a panel switch. An older delivery must never remove an active editor,
// and once removal is on its way to disk we cannot start a new edit of that revision.
const [annotationEdits, setAnnotationEdits] = createStore<
  Record<string, string | null | undefined>
>({});
export function annotationEdit(id: string, root = openProjectRoot) {
  const key = `${root}\0${id}`;
  return {
    get draft() {
      return annotationEdits[key] ?? undefined;
    },
    get removing() {
      return annotationEdits[key] === null;
    },
    set(value: string | null | undefined) {
      setAnnotationEdits(key, value);
    },
  };
}

export async function updateDocumentAnnotationText(id: string, text: string): Promise<boolean> {
  const current = docStore.annotations.find((a) => a.id === id);
  if (!current) return false;
  if (current.text === text) return true;
  try {
    await persistAnnotation({ ...current, text });
    return true;
  } catch (err) {
    showNotification(errMessage(err), { tone: 'error' });
    return false;
  }
}

/** One click removes a bubble; Undo brings back the recent ones, newest first. */
export async function deleteDocumentAnnotation(id: string): Promise<void> {
  const { project } = requireProject();
  const current = docStore.annotations.find((a) => a.id === id);
  if (!current) return;
  setDocStore(
    produce((s) => {
      s.annotations = s.annotations.filter((a) => a.id !== id);
      s.recentlyDeleted = [...s.recentlyDeleted, current];
    }),
  );
  try {
    await invoke(IPC.DeleteDocumentAnnotation, { projectRoot: project.path, id });
  } catch (err) {
    showNotification(errMessage(err), { tone: 'error' });
    putAnnotation(current);
    setDocStore('recentlyDeleted', (list) => list.filter((a) => a.id !== id));
  }
}

/**
 * Takes comments that went to the agent off the list. Unlike a delete there is
 * no undo offer: the request itself is the record. Written to the project they
 * came from, which may no longer be the open one, so it never fails after the
 * hand-over; a comment the file could not drop stays in the list.
 */
export async function removeSentAnnotations(
  projectRoot: string,
  sent: readonly Pick<DocumentAnnotation, 'id' | 'updatedAt' | 'text'>[],
): Promise<void> {
  const isOpen = () => activeProject()?.path === projectRoot;
  for (const { id, updatedAt, text } of sent) {
    const unchanged = (a: DocumentAnnotation) =>
      a.id === id && a.updatedAt === updatedAt && a.text === text;
    const edit = annotationEdit(id, projectRoot);
    if (edit.draft !== undefined || edit.removing) continue;
    if (isOpen() && docStore.annotations.some((a) => a.id === id && !unchanged(a))) continue;
    edit.set(null);
    try {
      const deleted = await invoke<boolean>(IPC.DeleteDocumentAnnotation, {
        projectRoot,
        id,
        sent: { updatedAt, text },
      });
      if (deleted && isOpen())
        setDocStore('annotations', (list) => list.filter((a) => !unchanged(a)));
    } catch (err) {
      showNotification(errMessage(err), { tone: 'error' });
    } finally {
      edit.set(undefined);
    }
  }
}

export async function undoDeleteDocumentAnnotation(): Promise<void> {
  const last = docStore.recentlyDeleted.at(-1);
  if (!last) return;
  setDocStore('recentlyDeleted', (list) => list.slice(0, -1));
  try {
    await persistAnnotation(last);
  } catch (err) {
    showNotification(errMessage(err), { tone: 'error' });
  }
}

export function dismissUndo(): void {
  setDocStore('recentlyDeleted', []);
}

function isAnnotationEvent(v: unknown): v is DocumentAnnotationEvent {
  if (!v || typeof v !== 'object') return false;
  const e = v as { projectRoot?: unknown; annotation?: unknown };
  return typeof e.projectRoot === 'string' && !!e.annotation && typeof e.annotation === 'object';
}

interface DocumentChangedPayload {
  key: string;
  snapshot: DocumentSnapshot;
}

function isRunEvent(v: unknown): v is DocumentRunEvent {
  if (!v || typeof v !== 'object') return false;
  const e = v as { type?: unknown; projectRoot?: unknown };
  return typeof e.type === 'string' && typeof e.projectRoot === 'string';
}

/** Subscribes to main-process pushes; call once at startup. Returns a disposer. */
export function initDocumentListeners(): () => void {
  const offRun = window.electron.ipcRenderer.on(IPC.DocumentRunEvent, (payload: unknown) => {
    if (isRunEvent(payload)) untrack(() => applyDocumentRunEvent(payload));
  });
  const offAnnotation = window.electron.ipcRenderer.on(
    IPC.DocumentAnnotationEvent,
    (payload: unknown) => {
      if (!isAnnotationEvent(payload)) return;
      untrack(() => {
        if (activeProject()?.path === payload.projectRoot) putAnnotation(payload.annotation);
      });
    },
  );
  const offChanged = window.electron.ipcRenderer.on(IPC.DocumentChanged, (payload: unknown) => {
    const p = payload as DocumentChangedPayload | undefined;
    if (!p) return;
    untrack(() => {
      if (p.key !== currentWatcherKey()) return;
      // Read what is being replaced first: `setStore` merges into the node the
      // old snapshot is a proxy over, so afterwards it reads the new values.
      const previous = docStore.snapshot;
      const hadSnapshot = !!previous;
      const previousContent = previous?.content;
      const previousHeadSha = previous?.headSha;
      setDocStore('snapshot', p.snapshot);
      // The passage under a selection may be gone after an external edit, and a
      // commit or pull may have brought annotations along. A proposal's passage
      // is followed instead: the panel locates it again in the new version.
      if (
        hadSnapshot &&
        previousContent !== p.snapshot.content &&
        docStore.composerDraft?.mode !== 'proposals'
      )
        setDocStore('selection', null);
      if (hadSnapshot && previousHeadSha !== p.snapshot.headSha) void loadDocumentAnnotations();
    });
  });
  const offWarning = window.electron.ipcRenderer.on(IPC.QuickEditWarning, (payload: unknown) => {
    const warning = payload as
      | { sourcePath?: unknown; message?: unknown; synced?: unknown }
      | undefined;
    if (!warning || (typeof warning.message !== 'string' && warning.message !== null)) return;
    if (
      typeof warning.sourcePath === 'string' &&
      untrack(() => activeProject()?.quickEditSource) === warning.sourcePath
    ) {
      setDocStore('quickEditError', warning.synced ? null : warning.message);
      if (!warning.synced) return;
    }
    if (warning.message) showNotification(warning.message, { tone: 'error' });
  });
  return () => {
    offRun();
    offAnnotation();
    offChanged();
    offWarning();
  };
}
