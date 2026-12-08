// A project's memory: `memory.json` in its data folder, every entry in one
// file, changed only through the project's queue so concurrent proposals and
// reviews cannot lose one another.

import { randomBytes } from 'crypto';
import path from 'path';
import {
  MEMORY_LIMITS,
  activeMemoryBytes,
  defaultMemorySummary,
  isMemoryEntryId,
  parseCitations,
  parseMemoryKind,
  parseMemoryProposal,
  parseMemorySummary,
  parseMemoryText,
  parseSupersedes,
  validateMemoryEntryId,
  type MemoryEntry,
  type MemoryKind,
  type MemoryProposalInput,
  type MemoryStatus,
} from '../shared/memory.js';
import {
  projectDataDir,
  queueProjectWork,
  readJsonFile,
  setAsideJsonFile,
  writeJsonFile,
  writeProjectMeta,
} from './storage.js';

const STATUSES: readonly MemoryStatus[] = ['proposed', 'active', 'superseded', 'archived'];
const KINDS: readonly string[] = ['decision', 'constraint', 'fact'];

interface MemoryFile {
  version: 1;
  entries: unknown[];
}

/** What `load` read: the entries this version understands, and the rest, kept as they were. */
interface LoadedMemory {
  entries: MemoryEntry[];
  unknown: unknown[];
  /** Parsed but not a memory file this version knows; set aside before a write. */
  foreign?: boolean;
}

function memoryPaths(root: string, projectId: string): { dir: string; file: string } {
  const dir = projectDataDir(root, projectId);
  return { dir, file: path.join(dir, 'memory.json') };
}

function isEntry(value: unknown): value is MemoryEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  const source = entry.source as Record<string, unknown> | undefined;
  return (
    isMemoryEntryId(entry.id) &&
    typeof entry.text === 'string' &&
    typeof entry.summary === 'string' &&
    typeof entry.kind === 'string' &&
    KINDS.includes(entry.kind) &&
    typeof entry.status === 'string' &&
    STATUSES.includes(entry.status as MemoryStatus) &&
    typeof entry.createdAt === 'string' &&
    !!source &&
    (source.kind === 'user' ||
      (source.kind === 'agent' &&
        typeof source.taskId === 'string' &&
        typeof source.taskName === 'string'))
  );
}

/**
 * Entries on disk. One this version cannot read, such as one a newer version
 * wrote or one damaged by hand, is left out of every view and change but kept
 * in the file. Runs inside the queue.
 */
async function load(file: string): Promise<LoadedMemory> {
  const raw = (await readJsonFile(file)) as Partial<MemoryFile> | null;
  // Parsed but without an entry list: not a memory file this version knows. Read
  // as empty and left alone; only a change sets it aside, just before it writes.
  if (raw !== null && !Array.isArray(raw?.entries))
    return { entries: [], unknown: [], foreign: true };
  const all = raw?.entries ?? [];
  return { entries: all.filter(isEntry), unknown: all.filter((entry) => !isEntry(entry)) };
}

function save(file: string, entries: MemoryEntry[], unknown: unknown[]): Promise<void> {
  return writeJsonFile(file, {
    version: 1,
    entries: [...entries, ...unknown],
  } satisfies MemoryFile);
}

function newId(): string {
  return `mem_${randomBytes(8).toString('hex')}`;
}

function memoryError(message: string, status = 400): Error {
  return Object.assign(new Error(message), { status });
}

function find(entries: MemoryEntry[], id: string): MemoryEntry {
  const entry = entries.find((e) => e.id === id);
  if (!entry) throw memoryError('That memory entry no longer exists; read the memory again.', 404);
  return entry;
}

/** Supersedes must name active entries other than the new one. */
function checkSupersedes(entries: MemoryEntry[], ids: readonly string[] | undefined): void {
  for (const id of ids ?? []) {
    const target = entries.find((e) => e.id === id);
    if (!target || target.status !== 'active')
      throw memoryError(`supersedes names ${id}, which is not an active entry.`);
  }
}

function checkActiveCap(entries: MemoryEntry[]): void {
  if (activeMemoryBytes(entries) > MEMORY_LIMITS.activeBytes)
    throw memoryError(
      `Active memory would exceed ${MEMORY_LIMITS.activeBytes / 1024} KB. Archive an entry first.`,
      409,
    );
}

/** Marks what `entry` supersedes, then makes it active. */
function activate(entries: MemoryEntry[], entry: MemoryEntry, commit: string | undefined): void {
  checkSupersedes(
    entries.filter((e) => e.id !== entry.id),
    entry.supersedes,
  );
  for (const id of entry.supersedes ?? []) {
    const old = find(entries, id);
    old.status = 'superseded';
    old.supersededBy = entry.id;
  }
  entry.status = 'active';
  entry.acceptedAt = new Date().toISOString();
  if (commit) entry.acceptedAtCommit = commit;
  else delete entry.acceptedAtCommit;
  checkActiveCap(entries);
}

function withQueue<T>(
  root: string,
  projectId: string,
  projectPath: string | undefined,
  work: (entries: MemoryEntry[]) => T,
): Promise<T> {
  const { dir, file } = memoryPaths(root, projectId);
  return queueProjectWork(dir, async () => {
    const { entries, unknown, foreign } = await load(file);
    // Applied to a copy: a refused change leaves the file as it was.
    const draft = entries.map((entry) => structuredClone(entry));
    const result = work(draft);
    if (projectPath) await writeProjectMeta(dir, projectPath);
    // Kept beside the new file rather than replaced by it.
    if (foreign) await setAsideJsonFile(file);
    await save(file, draft, unknown);
    return result;
  });
}

export async function readMemory(root: string, projectId: string): Promise<MemoryEntry[]> {
  const { dir, file } = memoryPaths(root, projectId);
  return queueProjectWork(dir, async () => (await load(file)).entries);
}

export function countMemory(entries: readonly MemoryEntry[]): {
  proposed: number;
  active: number;
  total: number;
} {
  return {
    proposed: entries.filter((e) => e.status === 'proposed').length,
    active: entries.filter((e) => e.status === 'active').length,
    total: entries.length,
  };
}

function entryFrom(
  input: MemoryProposalInput,
  source: MemoryEntry['source'],
  status: MemoryStatus,
): MemoryEntry {
  return {
    id: newId(),
    text: input.text,
    summary: input.summary ?? defaultMemorySummary(input.text),
    kind: input.kind,
    status,
    source,
    createdAt: new Date().toISOString(),
    ...(input.citations && { citations: input.citations }),
    ...(input.supersedes && { supersedes: input.supersedes }),
  };
}

/** An agent's proposal; it waits for the user. Caps pending proposals per task and project. */
export async function proposeMemory(
  root: string,
  projectId: string,
  input: unknown,
  source: { taskId: string; taskName: string },
  projectPath?: string,
): Promise<MemoryEntry> {
  const proposal = parseMemoryProposal(input);
  return withQueue(root, projectId, projectPath, (entries) => {
    const pending = entries.filter((e) => e.status === 'proposed');
    if (
      pending.filter((e) => e.source.kind === 'agent' && e.source.taskId === source.taskId)
        .length >= MEMORY_LIMITS.pendingPerTask
    )
      throw memoryError(
        `This task already has ${MEMORY_LIMITS.pendingPerTask} proposals waiting for the user. Propose more once they are reviewed.`,
        429,
      );
    if (pending.length >= MEMORY_LIMITS.pendingPerProject)
      throw memoryError(
        `The project already has ${MEMORY_LIMITS.pendingPerProject} proposals waiting for the user. Propose more once they are reviewed.`,
        429,
      );
    checkSupersedes(entries, proposal.supersedes);
    const entry = entryFrom(proposal, { kind: 'agent', ...source }, 'proposed');
    entries.push(entry);
    return entry;
  });
}

export interface MemoryEdits {
  text?: string;
  summary?: string;
  kind?: MemoryKind;
  citations?: string[];
  /** Accepting only: which of the entries the proposal replaces it still replaces. */
  supersedes?: string[];
}

function parseEdits(input: unknown): MemoryEdits {
  if (input === undefined) return {};
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('edits must be an object.');
  const raw = input as Record<string, unknown>;
  const edits: MemoryEdits = {};
  if (raw.text !== undefined) edits.text = parseMemoryText(raw.text);
  if (raw.summary !== undefined) edits.summary = parseMemorySummary(raw.summary);
  if (raw.kind !== undefined) edits.kind = parseMemoryKind(raw.kind);
  if (raw.citations !== undefined) edits.citations = parseCitations(raw.citations) ?? [];
  if (raw.supersedes !== undefined) edits.supersedes = parseSupersedes(raw.supersedes) ?? [];
  return edits;
}

/**
 * New text without a new summary re-derives one that was derived from the old
 * text, so the list does not keep showing what the entry no longer says; a
 * summary somebody wrote survives a reworded text.
 */
function applyEdits(entry: MemoryEntry, edits: MemoryEdits): void {
  if (
    edits.text !== undefined &&
    edits.summary === undefined &&
    entry.summary === defaultMemorySummary(entry.text)
  )
    entry.summary = defaultMemorySummary(edits.text);
  if (edits.text !== undefined) entry.text = edits.text;
  if (edits.summary !== undefined) entry.summary = edits.summary;
  if (edits.kind !== undefined) entry.kind = edits.kind;
  if (edits.citations !== undefined) {
    if (edits.citations.length) entry.citations = edits.citations;
    else delete entry.citations;
  }
}

/**
 * The user accepts a proposal without some or all of the replacements it asked
 * for. They can only narrow the list: nothing is replaced that the proposal did
 * not name.
 */
function keepSupersedes(entry: MemoryEntry, keep: readonly string[]): void {
  const asked = entry.supersedes ?? [];
  const extra = keep.find((id) => !asked.includes(id));
  if (extra) throw memoryError(`The proposal does not replace ${extra}.`);
  if (keep.length) entry.supersedes = [...keep];
  else delete entry.supersedes;
}

/**
 * A user's review action. `commit` is the base head, recorded on whatever
 * becomes active. `add` with `ifNew` adds nothing when an active entry already
 * says the same; `remove` takes back an entry the user just added.
 */
export type MemoryChange =
  | { action: 'add'; entry: unknown; ifNew?: boolean }
  | { action: 'accept'; id: string; edits?: unknown }
  | { action: 'edit'; id: string; edits: unknown }
  | { action: 'dismiss'; id: string }
  | { action: 'archive'; id: string }
  | { action: 'restore'; id: string }
  | { action: 'reconfirm'; id: string }
  | { action: 'remove'; id: string };

export function parseMemoryChange(input: unknown): MemoryChange {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('change must be an object.');
  const raw = input as Record<string, unknown>;
  switch (raw.action) {
    case 'add':
      return { action: 'add', entry: raw.entry, ...(raw.ifNew === true && { ifNew: true }) };
    case 'accept':
      return { action: 'accept', id: validateMemoryEntryId(raw.id), edits: raw.edits };
    case 'edit':
      return { action: 'edit', id: validateMemoryEntryId(raw.id), edits: raw.edits };
    case 'dismiss':
    case 'archive':
    case 'restore':
    case 'reconfirm':
    case 'remove':
      return { action: raw.action, id: validateMemoryEntryId(raw.id) };
    default:
      throw new Error(
        'action must be add, accept, edit, dismiss, archive, restore, reconfirm or remove.',
      );
  }
}

/** The same note, ignoring case and spacing: what `ifNew` does not add twice. */
const sameText = (a: string, b: string) =>
  a.replace(/\s+/g, ' ').trim().toLowerCase() === b.replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * Applies a user's change; returns the entry it made or changed, or null for a
 * dismissal, a removal, or an `ifNew` add that found the note already active.
 */
export async function changeMemory(
  root: string,
  projectId: string,
  change: MemoryChange,
  commit: string | undefined,
  projectPath?: string,
): Promise<MemoryEntry | null> {
  // Validated before the queue, so bad input never touches the file.
  const added = change.action === 'add' ? parseMemoryProposal(change.entry) : undefined;
  const edits =
    change.action === 'accept' || change.action === 'edit' ? parseEdits(change.edits) : {};
  return withQueue(root, projectId, projectPath, (entries) => {
    if (added) {
      if (
        change.action === 'add' &&
        change.ifNew &&
        entries.some((e) => e.status === 'active' && sameText(e.text, added.text))
      )
        return null;
      const entry = entryFrom(added, { kind: 'user' }, 'proposed');
      entries.push(entry);
      activate(entries, entry, commit);
      return entry;
    }
    if (change.action === 'add') return null;
    const entry = find(entries, change.id);
    switch (change.action) {
      case 'accept':
        if (entry.status !== 'proposed') throw memoryError('Only a proposal can be accepted.', 409);
        if (edits.supersedes) keepSupersedes(entry, edits.supersedes);
        applyEdits(entry, edits);
        activate(entries, entry, commit);
        return entry;
      case 'edit':
        if (entry.status !== 'proposed' && entry.status !== 'active')
          throw memoryError('Only proposals and active entries can be edited.', 409);
        if (edits.supersedes)
          throw memoryError('What an entry replaces changes only on accepting.');
        applyEdits(entry, edits);
        checkActiveCap(entries);
        return entry;
      case 'dismiss': {
        if (entry.status !== 'proposed')
          throw memoryError('Only a proposal can be dismissed.', 409);
        entries.splice(entries.indexOf(entry), 1);
        return null;
      }
      case 'archive':
        if (entry.status !== 'active')
          throw memoryError('Only an active entry can be archived.', 409);
        entry.status = 'archived';
        return entry;
      case 'restore':
        // Active again from now: accepted at the current base head, within the cap.
        if (entry.status !== 'archived')
          throw memoryError('Only an archived entry can be restored.', 409);
        entry.status = 'active';
        entry.acceptedAt = new Date().toISOString();
        if (commit) entry.acceptedAtCommit = commit;
        else delete entry.acceptedAtCommit;
        checkActiveCap(entries);
        return entry;
      case 'remove':
        // Undo for a note the user just added: one that replaced nothing, so
        // removing it leaves no superseded entry pointing at it.
        if (entry.status !== 'active' || entry.source.kind !== 'user' || entry.supersedes?.length)
          throw memoryError(
            'Only an active entry you added that replaced nothing can be removed.',
            409,
          );
        entries.splice(entries.indexOf(entry), 1);
        return null;
      case 'reconfirm':
        if (entry.status !== 'active')
          throw memoryError('Only an active entry can be confirmed.', 409);
        if (commit) entry.acceptedAtCommit = commit;
        entry.acceptedAt = new Date().toISOString();
        return entry;
    }
  });
}
