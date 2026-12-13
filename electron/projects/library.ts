// The Library's files: `library/items/<id>.json` holds each snapshot, and
// `library/index.json` lists them for the Library page. Items are written
// before the index, and every write reconciles the two, so a crash between
// them loses nothing: an item the index misses is added back, and an entry
// whose item is gone is dropped.

import { randomUUID } from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import {
  libraryIndexEntry,
  parseLibrarySnapshot,
  validateLibraryItemId,
  type LibraryIndexEntry,
  type LibraryItem,
} from '../shared/library.js';
import {
  projectDataDir,
  queueProjectWork,
  readJsonFile,
  writeJsonFile,
  writeProjectMeta,
} from './storage.js';

interface LibraryPaths {
  dir: string;
  index: string;
  items: string;
}

function libraryPaths(root: string, projectId: string): LibraryPaths {
  const dir = projectDataDir(root, projectId);
  const library = path.join(dir, 'library');
  return { dir, index: path.join(library, 'index.json'), items: path.join(library, 'items') };
}

function itemFile(paths: LibraryPaths, itemId: string): string {
  return path.join(paths.items, `${validateLibraryItemId(itemId)}.json`);
}

function isIndexEntry(value: unknown): value is LibraryIndexEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.id === 'string' &&
    typeof entry.name === 'string' &&
    typeof entry.closedAt === 'number' &&
    Array.isArray(entry.prompts)
  );
}

async function readItem(file: string): Promise<LibraryItem | null> {
  const raw = await readJsonFile(file);
  if (!raw || typeof raw !== 'object') return null;
  const { id, recordedAt, ...rest } = raw as Record<string, unknown>;
  try {
    validateLibraryItemId(id);
    if (typeof recordedAt !== 'number') return null;
    return { ...parseLibrarySnapshot(rest), id: id as string, recordedAt };
  } catch {
    return null;
  }
}

/** Ids of the item files on disk. */
async function itemIdsOnDisk(paths: LibraryPaths): Promise<Set<string>> {
  let names: string[];
  try {
    names = await fs.readdir(paths.items);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return new Set();
    throw err;
  }
  const ids = new Set<string>();
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const id = name.slice(0, -'.json'.length);
    try {
      ids.add(validateLibraryItemId(id));
    } catch {
      /* not an item file */
    }
  }
  return ids;
}

/** The index, reconciled with the item files: newest first. Runs inside the queue. */
async function loadIndex(paths: LibraryPaths): Promise<LibraryIndexEntry[]> {
  const raw = await readJsonFile(paths.index);
  const listed = Array.isArray(raw) ? raw.filter(isIndexEntry) : [];
  const onDisk = await itemIdsOnDisk(paths);
  const entries = listed.filter((entry) => onDisk.has(entry.id));
  const known = new Set(entries.map((entry) => entry.id));
  for (const id of onDisk) {
    if (known.has(id)) continue;
    const item = await readItem(itemFile(paths, id));
    if (item) entries.push(libraryIndexEntry(item));
  }
  return entries.sort((a, b) => b.closedAt - a.closedAt);
}

/**
 * Validates and stores a snapshot; returns its index entry. `projectPath`, when
 * given, is recorded so a project re-added from that folder gets its Library back.
 */
export function recordLibrarySnapshot(
  root: string,
  projectId: string,
  input: unknown,
  projectPath?: string,
): Promise<LibraryIndexEntry> {
  const snapshot = parseLibrarySnapshot(input);
  const paths = libraryPaths(root, projectId);
  return queueProjectWork(paths.dir, async () => {
    if (projectPath) await writeProjectMeta(paths.dir, projectPath);
    const item: LibraryItem = { ...snapshot, id: randomUUID(), recordedAt: Date.now() };
    await writeJsonFile(itemFile(paths, item.id), item);
    const entries = await loadIndex(paths);
    await writeJsonFile(paths.index, entries);
    return libraryIndexEntry(item);
  });
}

export function listLibrary(root: string, projectId: string): Promise<LibraryIndexEntry[]> {
  const paths = libraryPaths(root, projectId);
  return queueProjectWork(paths.dir, () => loadIndex(paths));
}

export function readLibraryItem(
  root: string,
  projectId: string,
  itemId: unknown,
): Promise<LibraryItem | null> {
  const paths = libraryPaths(root, projectId);
  const file = itemFile(paths, validateLibraryItemId(itemId));
  return queueProjectWork(paths.dir, () => readItem(file));
}

export function deleteLibraryItem(root: string, projectId: string, itemId: unknown): Promise<void> {
  const paths = libraryPaths(root, projectId);
  const file = itemFile(paths, validateLibraryItemId(itemId));
  return queueProjectWork(paths.dir, async () => {
    await fs.rm(file, { force: true });
    await writeJsonFile(paths.index, await loadIndex(paths));
  });
}
