/**
 * Quick edit: a document that lives somewhere the workspace must not commit —
 * a code repository, a task worktree, a docs folder inside a repo — worked on
 * without a document project of its own. The workspace runs unchanged against
 * a private copy: a repository under the app's data folder holding just that
 * file, kept in step with the original in both directions while the app runs.
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { git } from './git.js';
import { isDocumentWatched } from './runs.js';
import { isDocument, prepareDocumentProject, starterContent } from './setup.js';
import { atomicWriteFileSync } from '../mcp/atomic.js';
import type { QuickEditTarget } from './types.js';
import { errMessage, warn } from '../log.js';

const QUICK_EDIT_DIR = 'quick-edits';
/**
 * Polling, not `fs.watch`: git checkouts and editors replace the file, which a
 * watch on it loses. Not `fs.watchFile` either: its first stat is taken
 * asynchronously, so a write landing before it is never reported. Comparing the
 * bytes each tick costs three reads of one document. That adds up over every
 * document opened in a session, so one that no view shows polls only while it
 * has something to sync (see `pauseClosedQuickEdits`).
 */
const SYNC_POLL_MS = 700;

interface SyncFiles {
  source: string;
  copy: string;
}

interface Sync extends SyncFiles {
  /** Null while the sync is paused. */
  timer: ReturnType<typeof setInterval> | null;
  /** No view shows the document, so the sync may pause. */
  closed: boolean;
  /** What wakes a paused sync; empty while a view shows the document. */
  watches: fs.FSWatcher[];
  /** A failure repeats every poll until fixed, so it is reported once until a sync works. */
  failing: boolean;
}

const syncs = new Map<string, Sync>();

/** What a running sync has to tell the user, such as where a clash was kept. */
export interface QuickEditWarning {
  sourcePath: string;
  message: string | null;
  synced: boolean;
}

let tellUser: (warning: QuickEditWarning) => void = () => {};

/** Where warnings found between opens go; opening returns its own. */
export function onQuickEditWarning(listener: (warning: QuickEditWarning) => void): void {
  tellUser = listener;
}

/** Where quick-edit copies live; any root handed back from the renderer must sit in here. */
export function quickEditBase(dataDir: string): string {
  return path.join(dataDir, QUICK_EDIT_DIR);
}

/** One copy per original file, so reopening it finds its runs and history again. */
function copyRoot(dataDir: string, realSource: string): string {
  const hash = crypto.createHash('sha256').update(realSource).digest('hex').slice(0, 16);
  return path.join(quickEditBase(dataDir), hash);
}

/** Bytes, not text: a document that is not UTF-8 must come back unchanged. */
function readIfPresent(file: string): Buffer | null {
  try {
    return fs.readFileSync(file);
  } catch (err) {
    // A git checkout replaces the file in two steps; the next poll sees it again.
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/** What both sides held after the last sync; beside the copy's repository, so never committed. */
export function syncedRecord(root: string): string {
  return `${root}.synced`;
}

/** Saves the copy's side of a clash where the user can find it, and says so. */
function keepConflict(root: string, files: SyncFiles, copied: Buffer): string {
  // A new file per clash, so a second one never overwrites what the first set aside.
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const kept = `${root}.conflict-${stamp}${path.extname(files.copy)}`;
  atomicWriteFileSync(kept, copied);
  return `Quick edit changed on both sides; kept the original and saved the copy's version to ${kept}`;
}

/**
 * Brings the original and the copy level. The side that still matches the last
 * synced bytes is the one that did not change, so the other side wins; that also
 * covers edits made while the app was closed or between two polls. Equal sides
 * are what stops the two directions echoing. Returns a warning, if any.
 */
// shortcut: when both sides changed the original wins and the copy's version is
// set aside in a file — a three-way text merge if users lose work to that.
function reconcile(root: string, files: SyncFiles, atOpen: boolean): string | null {
  const original = readIfPresent(files.source);
  // A moved or deleted original is not brought back from the copy. Thrown, so
  // the sync reports it once, as a failure, until the file is back.
  if (original === null)
    throw new Error(
      `${files.source} was moved or deleted, so edits here no longer reach it. Put it back or reopen it from its new place.`,
    );
  const copied = readIfPresent(files.copy);
  // Between polls a missing copy is a checkout replacing it; only opening restores it.
  if (copied === null && !atOpen) return null;
  const synced = readIfPresent(syncedRecord(root));
  let settled = original;
  let warning: string | null = null;
  if (copied === null) atomicWriteFileSync(files.copy, original);
  else if (copied.equals(original)) {
    // Already level.
  } else if (synced?.equals(original)) {
    // In place, unlike the app's own files: a rename would cut hard links to the
    // user's file and drop a temp file into their repository.
    fs.writeFileSync(files.source, copied);
    settled = copied;
  } else {
    if (synced !== null && !synced.equals(copied)) warning = keepConflict(root, files, copied);
    atomicWriteFileSync(files.copy, original);
  }
  if (!synced?.equals(settled)) atomicWriteFileSync(syncedRecord(root), settled);
  return warning;
}

/** Tells the user once per failing spell; the poll stays quiet until a sync works again. */
function reportSyncFailure(sync: Sync, err: unknown): void {
  if (sync.failing) return;
  sync.failing = true;
  const message = `Quick edit sync failed: ${errMessage(err)}`;
  warn('documents', message, { source: sync.source });
  tellUser({ sourcePath: sync.source, message, synced: false });
}

/** False when the sync failed, so the copy may hold edits the original lacks. */
function reconcileSafely(root: string, sync: Sync): boolean {
  let message: string | null;
  const wasFailing = sync.failing;
  try {
    message = reconcile(root, sync, false);
    sync.failing = false;
  } catch (err) {
    reportSyncFailure(sync, err);
    return false;
  }
  if (message !== null) warn('documents', message, { source: sync.source });
  // A single recovery event clears the disconnected banner, even without a new warning.
  if (message !== null || wasFailing) tellUser({ sourcePath: sync.source, message, synced: true });
  return true;
}

/** Whether the copy holds an edit the original may lack. */
function hasUnsyncedEdit(root: string, sync: Sync): boolean {
  try {
    const copied = readIfPresent(sync.copy);
    return copied !== null && !readIfPresent(syncedRecord(root))?.equals(copied);
  } catch {
    // Unreadable is not proof that nothing is waiting, and the sync itself reports it.
    return true;
  }
}

function startPolling(root: string, sync: Sync): void {
  if (sync.timer) return;
  sync.timer = setInterval(() => poll(root, sync), SYNC_POLL_MS);
  // Syncing never keeps the app (or a test run) alive on its own.
  sync.timer.unref();
}

function stopPolling(sync: Sync): void {
  if (sync.timer) clearInterval(sync.timer);
  sync.timer = null;
}

function stopWatching(sync: Sync): void {
  for (const watch of sync.watches) watch.close();
  sync.watches = [];
}

/** Ends a pause. A closed document's next poll sets up new watches, as a replaced folder needs. */
function wake(root: string, sync: Sync): void {
  stopWatching(sync);
  startPolling(root, sync);
}

/**
 * Watches the file's folder, because a watch on the file is lost when it is
 * replaced. Any name wakes the sync: systems spell names differently, and a
 * folder moved away reports only its own.
 */
function wakeOnChange(root: string, sync: Sync, file: string): fs.FSWatcher {
  const watch = fs.watch(path.dirname(file), { persistent: false }, () => wake(root, sync));
  // Such as a folder deleted on Windows.
  watch.on('error', () => wake(root, sync));
  return watch;
}

/** Sets up what wakes a paused sync, or nothing when that fails, which keeps it polling. */
function watchWhileClosed(root: string, sync: Sync): void {
  // The original's folder may be gone, such as with its task. Should it come
  // back, reopening the document brings the copy level.
  const files = fs.existsSync(path.dirname(sync.source)) ? [sync.copy, sync.source] : [sync.copy];
  try {
    for (const file of files) sync.watches.push(wakeOnChange(root, sync, file));
  } catch {
    // Such as the system's limit on watches. Not reported, as every poll tries again.
    stopWatching(sync);
  }
}

function poll(root: string, sync: Sync): void {
  // Only watches from an earlier poll count: macOS starts one a moment after the
  // call, and a save often lands right behind the close.
  const watching = sync.watches.length > 0;
  if (sync.closed && !watching) watchWhileClosed(root, sync);
  const level = reconcileSafely(root, sync);
  // An original that is gone would fail for ever; any other failure may pass.
  const settled = level || (!fs.existsSync(sync.source) && !hasUnsyncedEdit(root, sync));
  if (watching && settled) stopPolling(sync);
}

function startSync(root: string, files: SyncFiles): void {
  if (syncs.has(root)) return;
  const sync: Sync = { ...files, timer: null, closed: false, watches: [], failing: false };
  syncs.set(root, sync);
  startPolling(root, sync);
}

/**
 * Saves the last edits of quick edits that no view shows any more; their polling
 * stops at the next poll that finds nothing left to save. Each stays registered:
 * a write to either file, such as a save that lands late or an agent's edit,
 * starts it again until both sides are level.
 */
export function pauseClosedQuickEdits(): void {
  for (const [root, sync] of syncs) {
    if (sync.closed || isDocumentWatched(root)) continue;
    sync.closed = true;
    // From now, so that the poll that may stop it is a full period away.
    stopPolling(sync);
    startPolling(root, sync);
    poll(root, sync);
  }
}

/** A view shows the document again, so it polls until that view closes. */
export function resumeQuickEditSync(root: string): void {
  const sync = syncs.get(root);
  if (!sync) return;
  sync.closed = false;
  wake(root, sync);
}

/** Before handing an agent the original path, finish any pending copy and
 * refuse a missing or disconnected file. Never start a sync from renderer input. */
export function syncQuickEditForAgent(root: string, sourcePath: string): string | null {
  const sync = syncs.get(root);
  if (!sync || sync.source !== sourcePath || !fs.existsSync(sync.copy))
    throw new Error('Reopen the original file to reconnect this quick edit.');
  try {
    return reconcile(root, sync, false);
  } catch (error) {
    reportSyncFailure(sync, error);
    throw error;
  }
}

/** Writes the last changes across. False when that failed; true too when no sync was running. */
export function flushQuickEdit(root: string): boolean {
  const sync = syncs.get(root);
  return !sync || reconcileSafely(root, sync);
}

/**
 * Stops keeping one quick edit in step; the last changes are written across
 * first. False when that last sync failed; true too when none was running.
 */
export function stopQuickEditSync(root: string): boolean {
  const sync = syncs.get(root);
  if (!sync) return true;
  stopPolling(sync);
  stopWatching(sync);
  syncs.delete(root);
  return reconcileSafely(root, sync);
}

export function stopAllQuickEditSyncs(): void {
  for (const root of [...syncs.keys()]) stopQuickEditSync(root);
}

function validateSource(sourcePath: unknown, create: boolean): string {
  if (typeof sourcePath !== 'string' || !path.isAbsolute(sourcePath))
    throw new Error('The document path has to be absolute.');
  if (!isDocument(sourcePath)) throw new Error('Only Markdown and HTML files open as documents.');
  if (!fs.existsSync(sourcePath)) {
    if (!create) throw new Error(`${sourcePath} does not exist.`);
    if (!fs.existsSync(path.dirname(sourcePath)))
      throw new Error(`The folder ${path.dirname(sourcePath)} does not exist.`);
    // `wx`: a dangling link under a document name is not followed to create its target.
    fs.writeFileSync(sourcePath, starterContent(path.basename(sourcePath)), { flag: 'wx' });
  }
  // The name checked above may be a link; what gets read and written is its target.
  const real = fs.realpathSync(sourcePath);
  if (!isDocument(real)) throw new Error('Only Markdown and HTML files open as documents.');
  if (!fs.statSync(real).isFile()) throw new Error(`${sourcePath} is not a file.`);
  return real;
}

/**
 * Opens `sourcePath` for quick editing: brings its private copy up to date
 * with the original, sets the copy's repository up the first time, and keeps
 * the two in step from then on. `create` writes a starter file first when the
 * original does not exist yet.
 */
// shortcut: agents see only the copied document, not the code beside the
// original — grant read access to its folder (claude `--add-dir`) if they need context.
export async function openQuickEdit(
  dataDir: string,
  sourcePath: unknown,
  create = false,
): Promise<QuickEditTarget> {
  const source = validateSource(sourcePath, create);
  const projectRoot = copyRoot(dataDir, source);
  const documentPath = path.basename(source);
  const copy = path.join(projectRoot, documentPath);
  fs.mkdirSync(projectRoot, { recursive: true });
  const created = !fs.existsSync(path.join(projectRoot, '.git'));
  // Its own repository before setup looks: a data folder inside a dotfiles
  // repository would otherwise read as a folder nested in someone else's repo.
  if (created) await git(projectRoot, ['init', '-q', '-b', 'main']);
  const warning = reconcile(projectRoot, { source, copy }, true);
  if (warning) warn('documents', warning, { source });
  await prepareDocumentProject(projectRoot, documentPath);
  startSync(projectRoot, { source, copy });
  return {
    projectRoot,
    documentPath,
    sourcePath: source,
    created,
    ...(warning ? { warning } : {}),
  };
}
