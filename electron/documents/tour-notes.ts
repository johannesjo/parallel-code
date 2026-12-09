/**
 * What a document tour noted about its document, kept for the next tour of
 * the same text. It sits beside the comments in a file of its own: a reader's
 * ticks change far more often than a comment does, and the comments file is
 * committed along with the document. This one is git-excluded and stays on
 * the machine.
 */

import fs from 'fs';
import path from 'path';
import { appendGitInfoExcludeBlock } from '../ipc/git-exclude.js';
import { errMessage } from '../log.js';
import { atomicWriteFileSync } from '../mcp/atomic.js';
import { validateDocumentPath } from './runs.js';
import type { SavedTourNote, SavedTourNotes, TourNotesFile } from './types.js';

const TOUR_NOTES_REL_PATH = path.posix.join('.parallel', 'tour-notes.json');
const EXCLUDE_PATTERN = `/${TOUR_NOTES_REL_PATH}`;
/** Far more than one document's tours raise; a longer list is not theirs. */
const MAX_NOTES = 200;
/** Longest text of a note: a question is as long as the reader typed it. */
const MAX_TEXT_CHARS = 20_000;
const MAX_HASH_CHARS = 64;
const KINDS: readonly string[] = ['outdated', 'missing', 'elsewhere', 'unclear'];

type Cite = NonNullable<SavedTourNote['cite']>;

const isKind = (value: unknown): value is SavedTourNote['kind'] =>
  typeof value === 'string' && KINDS.includes(value);
const isText = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= MAX_TEXT_CHARS;
const isHash = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= MAX_HASH_CHARS;
const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;

function isCite(value: unknown): value is Cite {
  if (!value || typeof value !== 'object') return false;
  const { filePath, line, code } = value as Record<string, unknown>;
  return isText(filePath) && isCount(line) && line > 0 && isText(code);
}

function absentOr<T>(value: unknown, is: (value: unknown) => value is T): value is T | undefined {
  return value === undefined || is(value);
}

/** The note a stored or sent value holds, with nothing else riding along; undefined when it holds none. */
function validNote(value: unknown): SavedTourNote | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { kind, heading, question, claim, quote, cite, block, ticked } = value as Record<
    string,
    unknown
  >;
  if (!isKind(kind) || !isText(claim) || typeof ticked !== 'boolean') return undefined;
  if (!absentOr(heading, isText) || !absentOr(question, isText)) return undefined;
  if (!absentOr(quote, isText) || !absentOr(cite, isCite)) return undefined;
  if (!absentOr(block, isCount)) return undefined;
  return {
    kind,
    ...(heading !== undefined && { heading }),
    ...(question !== undefined && { question }),
    claim,
    ...(quote !== undefined && { quote }),
    ...(cite && { cite: { filePath: cite.filePath, line: cite.line, code: cite.code } }),
    ...(block !== undefined && { block }),
    ticked,
  };
}

function validateSaved(input: unknown): SavedTourNotes {
  const { textHash, notes } = (input && typeof input === 'object' ? input : {}) as Record<
    string,
    unknown
  >;
  if (!isHash(textHash)) throw new Error('textHash must be a short, non-empty string');
  if (!Array.isArray(notes)) throw new Error('notes must be a list');
  if (notes.length > MAX_NOTES) throw new Error('Too many notes for one document.');
  const valid = notes.map((entry: unknown, index) => {
    const note = validNote(entry);
    if (!note) throw new Error(`note ${index + 1} is not a tour note`);
    return note;
  });
  return { textHash, notes: valid };
}

function notesPath(projectRoot: string): string {
  return path.join(projectRoot, TOUR_NOTES_REL_PATH);
}

/** Keeps the notes out of the project's `git status`, as the run logs are. */
function excludeFromGit(projectRoot: string): void {
  appendGitInfoExcludeBlock(
    projectRoot,
    EXCLUDE_PATTERN,
    `# parallel-code: document tour notes\n${EXCLUDE_PATTERN}\n`,
    (err) => console.warn(`[documents] failed to git-exclude ${EXCLUDE_PATTERN}:`, err),
  );
}

function unreadableFile(reason: string): Error {
  return new Error(
    `Tour notes are not saved while ${TOUR_NOTES_REL_PATH} cannot be read (${reason}). Fix or remove that file.`,
  );
}

/**
 * Every document's entry as the file has it. A map: a document may be named
 * like a property of Object. Throws, as the comments do, rather than reading
 * as empty when the file is there but cannot be read: every save rewrites the
 * whole file, so an empty read would wipe the notes of every other document.
 */
function readDocuments(projectRoot: string): Map<string, unknown> {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(notesPath(projectRoot), 'utf-8'));
  } catch (err) {
    // No file yet is the usual case.
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return new Map();
    throw unreadableFile(errMessage(err));
  }
  const file = (raw && typeof raw === 'object' ? raw : {}) as Partial<TourNotesFile>;
  const { documents } = file;
  if (file.version !== 1 || !documents || typeof documents !== 'object' || Array.isArray(documents))
    throw unreadableFile('unknown format');
  return new Map(Object.entries(documents));
}

/** The notes saved for a document; null when it has none. */
export function readTourNotes(
  projectRoot: string,
  documentPathRaw: unknown,
): SavedTourNotes | null {
  const documentPath = validateDocumentPath(documentPathRaw);
  const entry = readDocuments(projectRoot).get(documentPath);
  if (!entry || typeof entry !== 'object') return null;
  const { textHash, notes } = entry as Record<string, unknown>;
  if (!isHash(textHash) || !Array.isArray(notes)) return null;
  // A damaged note (hand-edited, or from a later version) is skipped, not fatal.
  const valid = notes.flatMap((note: unknown) => validNote(note) ?? []);
  return valid.length > 0 ? { textHash, notes: valid } : null;
}

/**
 * Saves a document's notes in place of what it had; an empty list forgets the
 * document. Read, change and write happen in one go, so two saves cannot
 * interleave and no lock is needed.
 */
export function saveTourNotes(projectRoot: string, documentPathRaw: unknown, input: unknown): void {
  const documentPath = validateDocumentPath(documentPathRaw);
  const saved = validateSaved(input);
  const documents = readDocuments(projectRoot);
  if (saved.notes.length === 0 && !documents.has(documentPath)) return;
  if (saved.notes.length === 0) documents.delete(documentPath);
  else documents.set(documentPath, saved);
  const file = { version: 1, documents: Object.fromEntries(documents) };
  // Asking git takes a process: only when the file is new, not on every tick.
  if (!fs.existsSync(notesPath(projectRoot))) excludeFromGit(projectRoot);
  fs.mkdirSync(path.dirname(notesPath(projectRoot)), { recursive: true });
  atomicWriteFileSync(notesPath(projectRoot), JSON.stringify(file, null, 2) + '\n');
}
