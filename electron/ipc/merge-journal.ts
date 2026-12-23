import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { atomicWriteFileSync } from '../mcp/atomic.js';
import { errMessage, warn as logWarn } from '../log.js';

/** A git command that may be halfway, and what tells afterwards how far it came. */
export interface GitProgress {
  kind: 'merge' | 'rebase';
  cwd: string;
  /** The branch it moves, as a full ref. */
  ref: string;
  /** That branch's commit before. */
  head: string;
  /** The commit it merges in, or rebases onto. */
  other: string;
  /** Only prepares the merge, which has not landed when this has. */
  prepares: boolean;
  /** The commit with the uncommitted changes git had set aside for it, while it is undone. */
  autostash?: string;
}

/**
 * A merge, or an update of a task's branch from its base, that has not put
 * everything back yet: what it set aside, and where that is.
 */
export interface UnfinishedMerge {
  id: string;
  kind: 'merge' | 'update';
  /** The checkout it works in. */
  root: string;
  /** The task's branch. */
  branch: string;
  /** The branch the task merges into, or is updated from. */
  base: string;
  startedAt: string;
  /** What `git checkout` takes to return to what was checked out. */
  returnTo?: string[];
  /** Message of the stash that holds the checkout's uncommitted changes. */
  stash?: string;
  /** The board's bytes in base64, and the text its edits were made to. */
  board?: { bytes: string; base: string };
  progress?: GitProgress;
}

const JOURNAL_VERSION = 1;

/**
 * Journal of unfinished merges. A merge is written down before it touches
 * anything, so that a crash loses nothing: `openMergeJournal` returns what the
 * last run left, and merge-checkout.ts puts it back. In memory only until it is
 * opened.
 */
let journalPath: string | null = null;
const unfinished = new Map<string, UnfinishedMerge>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function hasStrings(value: Record<string, unknown>, keys: string[]): boolean {
  return keys.every((key) => typeof value[key] === 'string');
}

function isUnfinishedMerge(value: unknown): value is UnfinishedMerge {
  if (!isRecord(value)) return false;
  const { kind, returnTo, stash, board, progress } = value;
  return (
    hasStrings(value, ['id', 'root', 'branch', 'base', 'startedAt']) &&
    (kind === 'merge' || kind === 'update') &&
    (returnTo === undefined ||
      (Array.isArray(returnTo) && returnTo.every((arg) => typeof arg === 'string'))) &&
    (stash === undefined || typeof stash === 'string') &&
    (board === undefined || (isRecord(board) && hasStrings(board, ['bytes', 'base']))) &&
    (progress === undefined ||
      (isRecord(progress) &&
        hasStrings(progress, ['cwd', 'ref', 'head', 'other']) &&
        typeof progress.prepares === 'boolean' &&
        (progress.autostash === undefined || typeof progress.autostash === 'string') &&
        (progress.kind === 'merge' || progress.kind === 'rebase')))
  );
}

function parseJournal(text: string): UnfinishedMerge[] {
  const parsed: unknown = JSON.parse(text);
  const merges = isRecord(parsed) ? parsed.merges : undefined;
  if (!Array.isArray(merges) || !merges.every(isUnfinishedMerge))
    throw new Error('it does not list merges');
  return merges;
}

/** Opens the journal at startup and returns the merges the last run did not finish. */
export function openMergeJournal(file: string): UnfinishedMerge[] {
  journalPath = file;
  unfinished.clear();
  try {
    for (const merge of parseJournal(fs.readFileSync(file, 'utf8')))
      unfinished.set(merge.id, merge);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    // It may hold the only copy of a board, so the next merge must not write over it.
    const keptAs = `${file}.unreadable`;
    logWarn('git', 'unreadable merge journal', { keptAs, err: errMessage(err) });
    try {
      fs.renameSync(file, keptAs);
    } catch (renameErr) {
      logWarn('git', 'could not keep the merge journal', { err: errMessage(renameErr) });
    }
  }
  return [...unfinished.values()];
}

function writeJournal(): void {
  if (!journalPath) return;
  // Works on a full disk too, where a merge left in the file would be put back again.
  if (unfinished.size === 0) return fs.rmSync(journalPath, { force: true });
  fs.mkdirSync(path.dirname(journalPath), { recursive: true });
  const data = { version: JOURNAL_VERSION, merges: [...unfinished.values()] };
  atomicWriteFileSync(journalPath, JSON.stringify(data, null, 2) + '\n');
}

/** A merge that has not touched anything yet, and so is not in the journal either. */
export function newMerge(
  fields: Pick<UnfinishedMerge, 'kind' | 'root' | 'branch' | 'base'>,
): UnfinishedMerge {
  return { id: randomUUID(), ...fields, startedAt: new Date().toISOString() };
}

/**
 * Writes down what a merge is about to do. Throws when that fails, and the
 * changes are then not noted: what a crash would lose must not begin.
 */
export function noteMerge(
  merge: UnfinishedMerge,
  changes: Pick<UnfinishedMerge, 'returnTo' | 'stash' | 'board' | 'progress'>,
): void {
  const { returnTo, stash, board, progress } = merge;
  Object.assign(merge, changes);
  unfinished.set(merge.id, merge);
  try {
    writeJournal();
  } catch (err) {
    Object.assign(merge, { returnTo, stash, board, progress });
    throw new Error(`Parallel Code could not save what a crash would lose: ${errMessage(err)}`);
  }
}

/**
 * Takes a merge that has put everything back out of the journal, or notes that
 * only its board is left to put back.
 */
export function settleMerge(merge: UnfinishedMerge, boardLeft = false): void {
  if (!unfinished.has(merge.id)) return;
  delete merge.returnTo;
  delete merge.stash;
  delete merge.progress;
  if (!boardLeft) unfinished.delete(merge.id);
  try {
    writeJournal();
  } catch (err) {
    // Putting back again what is back already changes nothing.
    logWarn('git', 'could not write the merge journal', { err: errMessage(err) });
  }
}

export function isUnfinished(merge: UnfinishedMerge): boolean {
  return unfinished.has(merge.id);
}

/** Merges that could not put back everything they set aside in `folder` yet. */
export function unfinishedMergesIn(folder: string): UnfinishedMerge[] {
  const target = path.resolve(folder);
  return [...unfinished.values()].filter(({ root, progress }) =>
    [root, progress?.cwd].some((dir) => dir !== undefined && path.resolve(dir) === target),
  );
}
