import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { atomicWriteFileSync } from '../mcp/atomic.js';
import { errMessage, warn as logWarn } from '../log.js';
import { realOrResolved } from './sandboxed-worktrees.js';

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
  /** The first line of the message of the commit that a squash makes. */
  subject?: string;
  /** The commit with the changes that git or the app has set aside for it, while it is undone. */
  autostash?: string;
  /** Files that git may come to, but did not track before. It has not written those. */
  untracked?: string[];
  /** Files that git tracks, but that were gone. */
  missing?: string[];
}

/**
 * Files in a checkout that git did not track but that were as in the commit `tree`, so that it took
 * them over as they were when it went there. It may delete them on the way back.
 */
export interface AlikeFiles {
  cwd: string;
  tree: string;
  files: string[];
}

/** Files in a checkout that git is to leave alone for as long as a merge takes; see hidden-edits.ts. */
export interface SkippedFiles {
  cwd: string;
  files: string[];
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
  /** Its repository's git dir, which is there when only a worktree has been removed. */
  repo: string;
  /** The task's branch. */
  branch: string;
  /** The branch the task merges into, or is updated from. */
  base: string;
  startedAt: string;
  /** What `git checkout` takes to return to what was checked out. */
  returnTo?: string[];
  /**
   * Git is switching the checkout between `base` and that, so it may hold files of both. This is
   * when it last did (see `lastSwitch`), which tells whether it still is in the middle of it.
   */
  switching?: number;
  /** Message of the stash that holds the checkout's uncommitted changes. */
  stash?: string;
  /** Its commit, as long as it is not put back: a stash anyone may take off the list. */
  stashId?: string;
  /** The board's bytes in base64, and the text its edits were made to. */
  board?: { bytes: string; base: string };
  skipped?: SkippedFiles[];
  alike?: AlikeFiles[];
  progress?: GitProgress;
  /** What the user has yet to hear of: the stashes with what someone did meanwhile. */
  saved?: string[];
  /** It is over, but its board could not be written, or git not be told to look at files again. */
  ended?: boolean;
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

const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

/** Whether each of `keys` is a `type` where `value` has it. */
function mayHave(
  value: Record<string, unknown>,
  type: 'string' | 'number' | 'boolean',
  keys: string[],
) {
  return keys.every((key) => value[key] === undefined || typeof value[key] === type);
}

function isProgress(value: unknown): value is GitProgress {
  return (
    isRecord(value) &&
    (value.kind === 'merge' || value.kind === 'rebase') &&
    hasStrings(value, ['cwd', 'ref', 'head', 'other']) &&
    typeof value.prepares === 'boolean' &&
    mayHave(value, 'string', ['subject', 'autostash']) &&
    [value.untracked, value.missing].every((files) => files === undefined || isStringList(files))
  );
}

const isSkippedFiles = (value: unknown): value is SkippedFiles =>
  isRecord(value) && hasStrings(value, ['cwd']) && isStringList(value.files);

const isAlikeFiles = (value: unknown): value is AlikeFiles =>
  isRecord(value) && hasStrings(value, ['cwd', 'tree']) && isStringList(value.files);

const isListOf = (value: unknown, isOne: (item: unknown) => boolean): boolean =>
  value === undefined || (Array.isArray(value) && value.every(isOne));

function isUnfinishedMerge(value: unknown): value is UnfinishedMerge {
  if (!isRecord(value)) return false;
  const { kind, returnTo, board, skipped, alike, progress, saved } = value;
  return (
    hasStrings(value, ['id', 'root', 'repo', 'branch', 'base', 'startedAt']) &&
    (kind === 'merge' || kind === 'update') &&
    (returnTo === undefined || isStringList(returnTo)) &&
    (saved === undefined || isStringList(saved)) &&
    mayHave(value, 'string', ['stash', 'stashId']) &&
    mayHave(value, 'number', ['switching']) &&
    mayHave(value, 'boolean', ['ended']) &&
    (board === undefined || (isRecord(board) && hasStrings(board, ['bytes', 'base']))) &&
    isListOf(skipped, isSkippedFiles) &&
    isListOf(alike, isAlikeFiles) &&
    (progress === undefined || isProgress(progress))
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
  fields: Pick<UnfinishedMerge, 'kind' | 'root' | 'repo' | 'branch' | 'base'>,
): UnfinishedMerge {
  return { id: randomUUID(), ...fields, startedAt: new Date().toISOString() };
}

/** What a merge moves out of place, and where it is at. */
type Notes = Pick<
  UnfinishedMerge,
  | 'returnTo'
  | 'switching'
  | 'stash'
  | 'stashId'
  | 'board'
  | 'skipped'
  | 'alike'
  | 'progress'
  | 'saved'
>;

/**
 * Writes down what a merge is about to do. Throws when that fails, and the
 * changes are then not noted: what a crash would lose must not begin.
 */
export function noteMerge(merge: UnfinishedMerge, changes: Notes): void {
  const { returnTo, switching, stash, stashId, board, skipped, alike, progress, saved } = merge;
  const before = { returnTo, switching, stash, stashId, board, skipped, alike, progress, saved };
  Object.assign(merge, changes);
  unfinished.set(merge.id, merge);
  try {
    writeJournal();
  } catch (err) {
    Object.assign(merge, before);
    throw new Error(`Parallel Code could not save what a crash would lose: ${errMessage(err)}`);
  }
}

/** Notes where a merge is at: failing that, only a crash right now would come out worse. */
export function tryToNote(merge: UnfinishedMerge, changes: Notes): void {
  try {
    noteMerge(merge, changes);
  } catch (err) {
    logWarn('git', 'could not write the merge journal', { err: errMessage(err) });
  }
}

let quitting = false;

/** While the app quits, nobody hears what a merge has to say, so the next start says it. */
export function tellAtNextStart(isQuitting: boolean): void {
  quitting = isQuitting;
}

/**
 * Takes a merge that has put everything back out of the journal, or notes that
 * no more is left to put back than its board, or the files that git still skips.
 */
export function settleMerge(merge: UnfinishedMerge, boardLeft = false): void {
  if (!unfinished.has(merge.id)) return;
  delete merge.returnTo;
  delete merge.switching;
  delete merge.stash;
  delete merge.stashId;
  delete merge.alike;
  delete merge.progress;
  if (!boardLeft) delete merge.board;
  if (!quitting || !merge.saved?.length) delete merge.saved;
  if (merge.board || merge.skipped || merge.saved) merge.ended = true;
  else unfinished.delete(merge.id);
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

/** Whether nothing is left of a merge but files that git still skips. */
export const onlySkips = ({ ended, board }: UnfinishedMerge): boolean => !!ended && !board;

/** The checkouts that a merge has not put everything back in. */
function checkoutsOf(merge: UnfinishedMerge): string[] {
  const { root, progress, skipped = [] } = merge;
  return [
    // Those files may be in the task's worktree, which is no reason to keep others from merging.
    ...(onlySkips(merge) ? [] : [root]),
    ...(progress ? [progress.cwd] : []),
    ...skipped.map(({ cwd }) => cwd),
  ];
}

/** Merges that could not put back everything they set aside or changed in `folder` yet. */
export function unfinishedMergesIn(folder: string): UnfinishedMerge[] {
  const target = realOrResolved(folder);
  return [...unfinished.values()].filter((merge) =>
    checkoutsOf(merge).some((dir) => realOrResolved(dir) === target),
  );
}
