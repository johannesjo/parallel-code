import fs from 'fs';
import path from 'path';

import { atomicWriteFileSync } from '../mcp/atomic.js';
import { validatePath } from './validate.js';

/** The board lives at the project root as plain Markdown, so it can be read,
 *  edited and committed like any other file. */
export const KANBAN_FILE = 'KANBAN.md';

/** Far more than any board needs; keeps a stray huge file out of the renderer. */
export const KANBAN_MAX_BYTES = 1024 * 1024;

/** What is at `target`: nothing, a regular file, or anything else (a symlink, a folder). */
function entryAt(target: string): 'missing' | 'file' | 'other' {
  try {
    return fs.lstatSync(target).isFile() ? 'file' : 'other';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
    throw error;
  }
}

/** The board's path inside the project's real root. Validates before touching the disk. */
function boardPath(projectRoot: unknown): string {
  validatePath(projectRoot, 'projectRoot');
  const root = fs.realpathSync.native(projectRoot as string);
  if (!fs.statSync(root).isDirectory()) throw new Error('projectRoot must be a folder');
  return path.join(root, KANBAN_FILE);
}

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/**
 * Opens the board through one descriptor that refuses symlinks and does not
 * block on a FIFO, checking its type on that same descriptor, so nothing
 * swapped in between a check and the read is ever read. Windows has no flag
 * that refuses a link, so the descriptor must also be the very file lstat
 * found. Null when absent.
 */
function openBoardFile(target: string): { fd: number; size: number } | null {
  let entry: fs.Stats;
  let fd: number;
  try {
    entry = fs.lstatSync(target);
    if (!entry.isFile()) throw new Error(`${KANBAN_FILE} is not a regular file`);
    fd = fs.openSync(
      target,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
    );
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return null;
    if (code === 'ELOOP') throw new Error(`${KANBAN_FILE} is not a regular file`);
    throw error;
  }
  const stat = fs.fstatSync(fd);
  if (stat.isFile() && stat.dev === entry.dev && stat.ino === entry.ino)
    return { fd, size: stat.size };
  fs.closeSync(fd);
  throw new Error(`${KANBAN_FILE} is not a regular file`);
}

/** Text that is not valid UTF-8 is refused: saving it back would replace bytes. */
function boardText(bytes: Buffer): string {
  if (bytes.length > KANBAN_MAX_BYTES) throw new Error(`${KANBAN_FILE} is too large (max 1 MB)`);
  try {
    return utf8.decode(bytes);
  } catch {
    throw new Error(`${KANBAN_FILE} is not valid UTF-8; fix the file's encoding to use the board`);
  }
}

/** The board's text, checking its size as it is read: null when absent. */
function readBoardFile(target: string): string | null {
  const board = openBoardFile(target);
  if (!board) return null;
  try {
    if (board.size > KANBAN_MAX_BYTES) throw new Error(`${KANBAN_FILE} is too large (max 1 MB)`);
    const buffer = Buffer.alloc(KANBAN_MAX_BYTES + 1);
    let length = 0;
    for (;;) {
      const read = fs.readSync(board.fd, buffer, length, buffer.length - length, null);
      if (read === 0) break;
      length += read;
      if (length > KANBAN_MAX_BYTES) break;
    }
    return boardText(buffer.subarray(0, length));
  } finally {
    fs.closeSync(board.fd);
  }
}

/** The board's bytes whatever its size or encoding, for a merge to set aside; null when absent. */
export function readBoardBytes(target: string): Buffer | null {
  const board = openBoardFile(target);
  if (!board) return null;
  try {
    return fs.readFileSync(board.fd);
  } finally {
    fs.closeSync(board.fd);
  }
}

/** A board taken over from its file. */
interface HeldBoard {
  /** Null while the project has none. */
  bytes: Buffer | null;
  /** Keeps an edit where a crash does not lose it. Refuses the edit when it throws. */
  keep: (bytes: Buffer) => void;
}

/**
 * Boards whose file belongs to git for now, by path: while a merge works in
 * the checkout, the file holds whatever git puts there. Until the merge puts
 * the board back, the app reads and edits it here, so that the plan does not
 * change under the user and no edit is lost.
 */
const heldBoards = new Map<string, HeldBoard>();

/** Takes the board in `root` over from its file, or `bytes` in its place. */
export function holdBoard(
  root: string,
  keep: (bytes: Buffer) => void,
  bytes?: Buffer,
): Buffer | null {
  const target = boardPath(root);
  const board = bytes ?? readBoardBytes(target);
  heldBoards.set(target, { bytes: board, keep });
  return board;
}

/** Hands the board in `root` back to its file, which has to hold it by now. */
export function releaseBoard(root: string): void {
  heldBoards.delete(boardPath(root));
}

/** The board's Markdown, or null when the project has no board yet. */
export function readKanbanBoard(projectRoot: unknown): string | null {
  const target = boardPath(projectRoot);
  const held = heldBoards.get(target);
  return held ? held.bytes && boardText(held.bytes) : readBoardFile(target);
}

/**
 * Writes the board. `expected` is the text the caller last read: null creates
 * the file and refuses to replace one; a string replaces the file only while it
 * still holds exactly that text, so an edit made in another editor (or by an
 * agent) since the last read is never overwritten. A symlink is never followed.
 */
export function writeKanbanBoard(projectRoot: unknown, content: unknown, expected: unknown): void {
  if (typeof content !== 'string') throw new Error('content must be a string');
  if (expected !== null && typeof expected !== 'string') {
    throw new Error('expected must be a string or null');
  }
  if (Buffer.byteLength(content, 'utf8') > KANBAN_MAX_BYTES) {
    throw new Error(`The board is too large to save (max 1 MB)`);
  }
  const target = boardPath(projectRoot);
  const held = heldBoards.get(target);
  if (held) {
    if ((held.bytes && boardText(held.bytes)) !== expected)
      throw new Error(`${KANBAN_FILE} changed on disk; reload the board`);
    const bytes = Buffer.from(content, 'utf8');
    held.keep(bytes);
    held.bytes = bytes;
    return;
  }
  const entry = entryAt(target);
  if (entry === 'other') throw new Error(`${KANBAN_FILE} is not a regular file`);
  if (expected === null) {
    if (entry === 'file') throw new Error(`${KANBAN_FILE} changed on disk; reload the board`);
  } else if (entry === 'missing' || readBoardFile(target) !== expected) {
    throw new Error(`${KANBAN_FILE} changed on disk; reload the board`);
  }
  atomicWriteFileSync(target, content);
}
