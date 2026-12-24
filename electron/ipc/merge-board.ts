// The project's Kanban board around a merge. The app edits KANBAN.md in place
// as tasks move, so its uncommitted edits are taken out of the merge's way, and
// put back onto whatever the merge left in the file. Meanwhile the app reads
// and edits the board without its file (see `holdBoard`), and the merge journal
// keeps it, so that neither a crash nor an edit made during the merge loses any.

import fs from 'fs';
import os from 'os';
import path from 'path';
import { atomicWriteFileSync } from '../mcp/atomic.js';
import { errMessage, warn as logWarn } from '../log.js';
import { exec, gitErrorText, MAX_BUFFER, NO_HOOKS, runGit } from './git-exec.js';
import { duplicatesCards, mergeAppBoardEdits } from './kanban-board-merge.js';
import { holdBoard, KANBAN_FILE, readBoardBytes, releaseBoard } from './kanban.js';
import { noteMerge, type UnfinishedMerge } from './merge-journal.js';

/**
 * Unstaged edits to the project's Kanban board, which the app makes as tasks
 * move: ` M KANBAN.md` or `?? KANBAN.md`. Staged or conflicted states, and a
 * deleted board or one turned into a link, are not the app's doing and are
 * left to block a merge like any other change. So is a board that is not a
 * regular file, though its status line reads the same: see `boardIsFile`.
 */
export function isUnstagedKanbanLine(line: string): boolean {
  return (line.startsWith(' M ') || line.startsWith('?? ')) && line.slice(3) === KANBAN_FILE;
}

/**
 * Whether the board is a regular file, as the app only ever writes it. A link
 * (an agent may plant one pointing anywhere on the host), a FIFO or anything
 * else is left in place and blocks a merge like any other change, so the merge
 * never reads through it or writes the board over it.
 */
export async function boardIsFile(root: string): Promise<boolean> {
  return fs.promises.lstat(path.join(root, KANBAN_FILE)).then(
    (stat) => stat.isFile(),
    () => false,
  );
}

/**
 * The board as committed at HEAD, with the checkout's line-ending filters
 * applied so it compares with the working copy (CRLF on many Windows
 * checkouts); empty when HEAD has none (untracked or absent).
 */
async function committedBoard(root: string): Promise<string> {
  const opts = { cwd: root, maxBuffer: MAX_BUFFER };
  const { stdout: entry } = await exec(
    'git',
    ['ls-tree', '--name-only', 'HEAD', '--', KANBAN_FILE],
    opts,
  );
  if (!entry.trim()) return '';
  const { stdout } = await runGit(['cat-file', '--filters', `HEAD:${KANBAN_FILE}`], opts);
  return stdout;
}

/**
 * Lets the app read and edit the board without its file, until `putBoardBack`.
 * Its edits go to the merge's record in the journal.
 */
export function takeBoard(merge: UnfinishedMerge): void {
  let start = '';
  const keep = (edited: Buffer) =>
    noteMerge(merge, {
      board: { bytes: edited.toString('base64'), base: merge.board?.base ?? start },
    });
  try {
    const kept = merge.board && Buffer.from(merge.board.bytes, 'base64');
    start = holdBoard(merge.root, keep, kept)?.toString('utf8') ?? '';
  } catch (err) {
    // No regular file, or its folder is gone: the app cannot edit it there either.
    logWarn('git', 'the board stays in its file', { root: merge.root, err: errMessage(err) });
  }
}

/**
 * Takes the board's uncommitted edits, given `git status` lines `porcelain`, out
 * of its file. That returns to its committed state (or is removed when
 * untracked), so the merge, its checkout and any recovery run on a clean tree
 * and can never touch them.
 */
export async function setBoardAside(
  merge: UnfinishedMerge,
  porcelain: string,
  signal?: AbortSignal,
): Promise<void> {
  const { root } = merge;
  const target = path.join(root, KANBAN_FILE);
  const line = porcelain.split('\n').find(isUnstagedKanbanLine);
  // Not a regular file: not the app's edit, so it stays where it is.
  if (!line || !(await boardIsFile(root))) return;
  const base = await committedBoard(root);
  const file = readBoardBytes(target);
  if (!file) return;
  // The app has edited the board since it took it over, and someone else its file.
  if (merge.board && merge.board.base !== file.toString('utf8'))
    throw new Error(`${KANBAN_FILE} changed while the merge was starting. Try again.`);
  noteMerge(merge, { board: { bytes: merge.board?.bytes ?? file.toString('base64'), base } });
  takeBoard(merge);
  if (line.startsWith('??')) await fs.promises.unlink(target);
  // Without hooks: git reports a failed post-checkout hook as a failed checkout.
  else await runGit([...NO_HOOKS, 'checkout', '--', KANBAN_FILE], { cwd: root, signal });
}

interface BoardSides {
  /** The board with the edits that were set aside. */
  local: Buffer;
  /** What those edits were made to. */
  base: string;
  /** What the file holds now. */
  current: string;
}

/** Three-way merge of the board's lines with `git merge-file`. Null when the edits overlap. */
async function mergeBoardLines(root: string, sides: BoardSides): Promise<string | null> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'kanban-merge-'));
  const files = [path.join(dir, 'local'), path.join(dir, 'base'), path.join(dir, 'current')];
  try {
    await fs.promises.writeFile(files[0], sides.local);
    await fs.promises.writeFile(files[1], sides.base);
    await fs.promises.writeFile(files[2], sides.current);
    const { stdout } = await exec('git', ['merge-file', '-p', ...files], {
      cwd: root,
      maxBuffer: MAX_BUFFER,
    });
    return stdout;
  } catch (err) {
    // merge-file exits with the number of conflicts (1-127); anything else is a real failure.
    const code = (err as { code?: unknown }).code;
    if (typeof code === 'number' && code > 0 && code < 128) return null;
    throw err;
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
}

/**
 * `current` with the edits that were set aside, so that board changes the task
 * committed are not reverted in the working copy (#337): merged line by line,
 * or, where the lines overlap (the task edited the card the app moved) or would
 * show a card twice (both moved it), by replaying the app's own card edits.
 * Null when neither works.
 */
async function withBoardEdits(root: string, sides: BoardSides): Promise<string | Buffer | null> {
  const { local, base, current } = sides;
  if (current === base) return local;
  try {
    const text = local.toString('utf8');
    const lines = await mergeBoardLines(root, sides);
    if (lines !== null && !duplicatesCards({ local: text, merged: current, result: lines }))
      return lines;
    return mergeAppBoardEdits({ base, local: text, merged: current });
  } catch (err) {
    logWarn('git', 'could not combine board edits', { root, err: gitErrorText(err) });
    return null;
  }
}

const KANBAN_CLASH_WARNING =
  `${KANBAN_FILE} keeps your local edits: the board changes the task committed ` +
  `could not be combined with them and are only in the commit.`;

/** The board to put back, and what to tell the user when another version of it is not in there. */
async function boardToPutBack(
  merge: UnfinishedMerge,
  local: Buffer,
  base: string,
): Promise<{ text: string | Buffer; note?: string }> {
  const { root } = merge;
  const committed = await committedBoard(root);
  let current = committed;
  try {
    current = readBoardBytes(path.join(root, KANBAN_FILE))?.toString('utf8') ?? committed;
  } catch (err) {
    // Such as a link the merge brought in, which the board then replaces.
    logWarn('git', 'could not read the board after a merge', { root, err: errMessage(err) });
  }
  const combined = await withBoardEdits(root, { local, base, current });
  if (combined !== null) return { text: combined };
  if (current === committed) return { text: local, note: KANBAN_CLASH_WARNING };
  // The app may have stopped right behind this step: then the file holds its result.
  const done = (await withBoardEdits(root, { local, base, current: committed })) ?? local;
  if (done.toString('utf8') === current) return { text: current };
  const other = `KANBAN ${merge.startedAt.replace(/[:.]/g, '-')}.md`;
  atomicWriteFileSync(path.join(root, other), current);
  return {
    text: local,
    note: `${KANBAN_FILE} keeps the edits you made in the app. It was also changed outside the app during the merge; that version is in ${other}.`,
  };
}

/**
 * Puts the board's edits back onto what its file holds now, and hands the board
 * back to the file. Resolves to what to tell the user, if anything. When it
 * rejects, the app keeps the board as it is.
 */
export async function putBoardBack(merge: UnfinishedMerge): Promise<string | undefined> {
  let note: string | undefined;
  while (merge.board) {
    const { bytes, base } = merge.board;
    const result = await boardToPutBack(merge, Buffer.from(bytes, 'base64'), base);
    if (merge.board.bytes !== bytes) continue; // Edited in the app meanwhile.
    atomicWriteFileSync(path.join(merge.root, KANBAN_FILE), result.text);
    note = result.note;
    break;
  }
  releaseBoard(merge.root);
  return note;
}
