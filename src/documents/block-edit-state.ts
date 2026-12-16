import { createSignal } from 'solid-js';
import type { BlockEditTarget } from './BlockEditor';
import type { DocumentBlock } from './markdown-blocks';

interface BlockEdit {
  target: BlockEditTarget;
  /** The edit in progress, or undefined while the block is untouched. */
  draft?: string;
}

// Outside the document pane, which History unmounts, and one per document, so
// an edit left in one never stands in the way of another: each waits there,
// as the old block dialog did, until it is saved or discarded.
const [edits, setEdits] = createSignal<ReadonlyMap<string, BlockEdit>>(new Map());
const keyOf = (root: string, path: string) => JSON.stringify([root, path]);

// A draft is also backed up, as the full-document editor's is, so quitting does
// not lose it. The backup keeps the source the edit started from: saving checks
// the file against it, so a change made elsewhere meanwhile is refused, not
// overwritten.
const BACKUP_PREFIX = 'document-block-draft:';
// Missing outside a window, as in the project store's Node tests: nothing to back up to.
const hasStorage = () => typeof localStorage !== 'undefined';

function backUp(key: string, edit: BlockEdit | null): void {
  if (!hasStorage()) return;
  try {
    if (edit?.draft === undefined) localStorage.removeItem(BACKUP_PREFIX + key);
    else
      localStorage.setItem(
        BACKUP_PREFIX + key,
        JSON.stringify({ source: edit.target.source, block: edit.target.block, draft: edit.draft }),
      );
  } catch (err) {
    console.warn('[documents] could not back up a block draft:', err);
  }
}

function isBlock(value: unknown): value is DocumentBlock {
  if (!value || typeof value !== 'object') return false;
  const b = value as Record<string, unknown>;
  const optionalNumber = (v: unknown) => v === undefined || typeof v === 'number';
  return (
    ['index', 'startLine', 'endLine'].every((k) => typeof b[k] === 'number') &&
    ['type', 'raw', 'html'].every((k) => typeof b[k] === 'string') &&
    optionalNumber(b.startOffset) &&
    optionalNumber(b.endOffset)
  );
}

function readBackup(key: string): { source: string; block: DocumentBlock; draft: string } | null {
  if (!hasStorage()) return null;
  try {
    const value: unknown = JSON.parse(localStorage.getItem(BACKUP_PREFIX + key) ?? 'null');
    if (!value || typeof value !== 'object') return null;
    const { source, block, draft } = value as Record<string, unknown>;
    if (typeof source !== 'string' || typeof draft !== 'string' || !isBlock(block)) return null;
    return { source, block, draft };
  } catch (err) {
    console.warn('[documents] could not read a block draft backup:', err);
    return null;
  }
}

/** The block being edited in a document, if any. */
export function blockEditIn(root: string, path: string): BlockEdit | null {
  return edits().get(keyOf(root, path)) ?? null;
}

function update(root: string, path: string, edit: BlockEdit | null): void {
  const key = keyOf(root, path);
  const next = new Map(edits());
  if (edit) next.set(key, edit);
  else next.delete(key);
  setEdits(next);
  backUp(key, edit);
}

/** Starts editing a block in its document, untouched. */
export function startBlockEdit(target: BlockEditTarget): void {
  update(target.projectRoot, target.documentPath, { target });
}

/** Ends the edit of a document's block, dropping its draft. */
export function endBlockEdit(target: BlockEditTarget): void {
  update(target.projectRoot, target.documentPath, null);
}

/** Keeps what has been typed, or forgets it once it matches the block again. */
export function setBlockEditDraft(target: BlockEditTarget, draft: string | undefined): void {
  if (blockEditIn(target.projectRoot, target.documentPath)?.target === target)
    update(target.projectRoot, target.documentPath, { target, draft });
}

/** Brings back a draft left in a document before the app last closed. */
export function restoreBlockEdit(root: string, path: string): void {
  const key = keyOf(root, path);
  if (edits().has(key)) return;
  const backup = readBackup(key);
  if (!backup) return;
  const target = {
    projectRoot: root,
    documentPath: path,
    source: backup.source,
    block: backup.block,
  };
  setEdits(new Map(edits()).set(key, { target, draft: backup.draft }));
}

/** Backup keys of the documents `matches` picks, by project root. */
function backupKeys(matches: (root: string) => boolean): string[] {
  const keys: string[] = [];
  if (!hasStorage()) return keys;
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key?.startsWith(BACKUP_PREFIX)) continue;
    try {
      const [root] = JSON.parse(key.slice(BACKUP_PREFIX.length)) as unknown[];
      if (typeof root === 'string' && matches(root)) keys.push(key);
    } catch {
      keys.push(key); // not one this module wrote; nothing can restore it
    }
  }
  return keys;
}

/** Forgets the edits in a project's documents, once the project is removed. */
export function forgetBlockEdits(root: string): void {
  const next = new Map(edits());
  for (const [key, edit] of next) if (edit.target.projectRoot === root) next.delete(key);
  if (next.size !== edits().size) setEdits(next);
  for (const key of backupKeys((r) => r === root)) localStorage.removeItem(key);
}

/** Forgets every edit and its backup; for tests. */
export function clearBlockEdits(): void {
  setEdits(new Map());
  for (const key of backupKeys(() => true)) localStorage.removeItem(key);
}
