/**
 * Project memory: short decisions, constraints and facts that outlive the task
 * that found them. Agents propose entries; only the user makes them active.
 * Active entries are added to each new task's first prompt. Shared by the MCP
 * server, the main process and the renderer, which each check input again.
 */
import { UNSAFE_TEXT } from './task-suggestion.js';

export const MEMORY_LIMITS = {
  text: 500,
  summary: 100,
  citations: 5,
  citationPath: 300,
  supersedes: 5,
  /** Active entries' text in total, in UTF-8 bytes: what the memory may hold. */
  activeBytes: 64 * 1024,
  /** Entry text a first prompt carries in full; past it, see `memoryPromptBlock`. */
  promptBytes: 8 * 1024,
  /** The one-line index of the entries a first prompt does not carry in full. */
  indexBytes: 8 * 1024,
  /** Entries `memory_read` returns by id in one call. */
  readIds: 50,
  pendingPerTask: 5,
  pendingPerProject: 30,
  /** A full proposal as JSON, with room for escaping. */
  payloadBytes: 16 * 1024,
} as const;

export const MEMORY_KINDS = ['decision', 'constraint', 'fact', 'goal', 'open-decision'] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];
export type MemoryStatus = 'proposed' | 'active' | 'superseded' | 'archived';
export type MemorySource = { kind: 'user' } | { kind: 'agent'; taskId: string; taskName: string };

export interface MemoryEntry {
  id: string;
  text: string;
  /** One line: the Memory page's list and phase 2's index. */
  summary: string;
  kind: MemoryKind;
  status: MemoryStatus;
  source: MemorySource;
  createdAt: string;
  acceptedAt?: string;
  /** Repository-relative files the entry is about. */
  citations?: string[];
  /** Head of the base branch when the entry was accepted or last confirmed. */
  acceptedAtCommit?: string;
  /** Entries this one replaces once accepted. */
  supersedes?: string[];
  supersededBy?: string;
}

export interface MemoryProposalInput {
  text: string;
  kind: MemoryKind;
  summary?: string;
  citations?: string[];
  supersedes?: string[];
}

/**
 * How an active entry's citations compare with the base branch:
 * `current` unchanged (or nothing cited), `changed` a cited file changed since
 * acceptance, `removed` a cited file left the base, `unmerged` a cited file has
 * not reached it, `unknown` git could not tell. Removed and unmerged entries
 * are withheld from agents; the others are served.
 */
export type MemoryStaleness =
  | { state: 'current' }
  | { state: 'changed'; files: string[] }
  | { state: 'removed'; files: string[] }
  | { state: 'unmerged'; files: string[] }
  | { state: 'unknown'; reason: string };

export function isServed(staleness: MemoryStaleness | undefined): boolean {
  return staleness?.state !== 'removed' && staleness?.state !== 'unmerged';
}

/** An entry as `memory_read` gives it to an agent. */
export interface AgentMemoryEntry {
  id: string;
  kind: string;
  summary: string;
  text: string;
  citations?: string[];
  note?: string;
}

/** What the Memory page reads: every entry, and the staleness of the active ones. */
export interface MemoryView {
  entries: MemoryEntry[];
  staleness: Record<string, MemoryStaleness>;
  /** The base branch the staleness was judged against. */
  base?: string;
}

const ENTRY_ID = /^mem_[a-f0-9]{16}$/;

export function isMemoryEntryId(value: unknown): value is string {
  return typeof value === 'string' && ENTRY_ID.test(value);
}

export function validateMemoryEntryId(value: unknown, name = 'id'): string {
  if (!isMemoryEntryId(value)) throw new Error(`${name} must be a memory entry id.`);
  return value;
}

// The peer-message envelope's markers, as delegation rejects them: an entry is
// pasted into prompts, so it must not fake one.
const PEER_MARKER = /(?:begin|end)[\s_-]*peer[\s_-]*message/i;

function cleanText(value: unknown, name: string, max: number): string {
  if (typeof value !== 'string') throw new Error(`${name} must be a string.`);
  if (UNSAFE_TEXT.test(value))
    throw new Error(`${name} must not contain control, bidi or other hidden characters.`);
  if (PEER_MARKER.test(value)) throw new Error(`${name} must not contain peer-message markers.`);
  // One paragraph: each entry is one bullet in a prompt.
  const text = value.replace(/\s+/g, ' ').trim();
  if (!text) throw new Error(`${name} must not be empty.`);
  if (text.length > max) throw new Error(`${name} must be at most ${max} characters.`);
  return text;
}

/**
 * An agent's text the app quotes into a prompt of its own, such as a task name
 * in a report: never refused, but stripped of what `cleanText` refuses (hidden
 * characters, peer-message markers), made one line and cut to `max`.
 */
export function quotableText(value: string, max: number): string {
  return cutQuotable(withoutHidden(value).replace(/\s+/g, ' ').trim(), max);
}

/** `quotableText` for multi-line text such as a plan: line breaks are kept. */
export function quotableBlock(value: string, max: number): string {
  return cutQuotable(withoutHidden(value).trim(), max);
}

function withoutHidden(value: string): string {
  return value
    .replace(new RegExp(UNSAFE_TEXT.source, 'gu'), '')
    .replace(new RegExp(PEER_MARKER.source, 'gi'), '[marker removed]');
}

function cutQuotable(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

export function parseMemoryText(value: unknown): string {
  return cleanText(value, 'text', MEMORY_LIMITS.text);
}

export function parseMemorySummary(value: unknown): string {
  return cleanText(value, 'summary', MEMORY_LIMITS.summary);
}

export function parseMemoryKind(value: unknown): MemoryKind {
  if (typeof value !== 'string' || !(MEMORY_KINDS as readonly string[]).includes(value))
    throw new Error(`kind must be one of ${MEMORY_KINDS.join(', ')}.`);
  return value as MemoryKind;
}

/**
 * A repository-relative path with forward slashes. Absolute paths, drive
 * letters, `..` and empty segments are refused rather than resolved.
 */
export function normalizeCitation(value: unknown): string {
  if (typeof value !== 'string') throw new Error('citations must be strings.');
  if (UNSAFE_TEXT.test(value))
    throw new Error('citations must not contain control, bidi or other hidden characters.');
  const path = value.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  if (!path) throw new Error('citations must not be empty.');
  if (path.length > MEMORY_LIMITS.citationPath)
    throw new Error(`citations must be at most ${MEMORY_LIMITS.citationPath} characters.`);
  if (path.startsWith('/') || /^[A-Za-z]:/.test(path) || path.startsWith('-'))
    throw new Error(`citation "${path}" must be a repository-relative path.`);
  const segments = path.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..'))
    throw new Error(`citation "${path}" must not contain empty, "." or ".." segments.`);
  return path;
}

export function parseCitations(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error('citations must be an array.');
  if (value.length > MEMORY_LIMITS.citations)
    throw new Error(`citations must have at most ${MEMORY_LIMITS.citations} paths.`);
  const paths = [...new Set(value.map(normalizeCitation))];
  return paths.length ? paths : undefined;
}

export function parseSupersedes(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error('supersedes must be an array.');
  if (value.length > MEMORY_LIMITS.supersedes)
    throw new Error(`supersedes must name at most ${MEMORY_LIMITS.supersedes} entries.`);
  const ids = [...new Set(value.map((id) => validateMemoryEntryId(id, 'supersedes')))];
  return ids.length ? ids : undefined;
}

/** Validates a proposal from an agent or the user; unknown fields are dropped. */
export function parseMemoryProposal(input: unknown): MemoryProposalInput {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('A memory proposal must be an object.');
  const raw = input as Record<string, unknown>;
  const summary = raw.summary === undefined ? undefined : parseMemorySummary(raw.summary);
  const citations = parseCitations(raw.citations);
  const supersedes = parseSupersedes(raw.supersedes);
  return {
    text: parseMemoryText(raw.text),
    kind: parseMemoryKind(raw.kind),
    ...(summary && { summary }),
    ...(citations && { citations }),
    ...(supersedes && { supersedes }),
  };
}

/** The text's first sentence, cut at a word boundary to fit a summary. */
export function defaultMemorySummary(text: string): string {
  const sentence = /^(.+?[.!?])(?:\s|$)/.exec(text)?.[1] ?? text;
  if (sentence.length <= MEMORY_LIMITS.summary) return sentence;
  const cut = sentence.slice(0, MEMORY_LIMITS.summary - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > 40 ? cut.slice(0, space) : cut).replace(/[\s,;:]+$/, '')}…`;
}

export function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** Total text of the active entries, against `MEMORY_LIMITS.activeBytes`. */
export function activeMemoryBytes(entries: readonly MemoryEntry[]): number {
  return entries
    .filter((entry) => entry.status === 'active')
    .reduce((sum, entry) => sum + utf8Bytes(entry.text), 0);
}

/** What a first prompt's memory block reads of an entry. */
export type PromptMemoryEntry = Pick<
  MemoryEntry,
  'id' | 'kind' | 'text' | 'summary' | 'createdAt' | 'acceptedAt'
>;

const PROMPT_INTRO =
  'Project notes the user accepted earlier. Where they differ, the request above takes precedence. Goals give context. Open decisions are unresolved and grant no permission to act.';

const fullLine = (entry: PromptMemoryEntry) => `- (${entry.kind}) ${entry.text}`;
const indexLine = (entry: PromptMemoryEntry) => `- (${entry.kind}) ${entry.summary} [${entry.id}]`;

/** Most recently accepted or confirmed first; ties keep their order. */
function newestFirst(entries: readonly PromptMemoryEntry[]): PromptMemoryEntry[] {
  const time = (entry: PromptMemoryEntry) => Date.parse(entry.acceptedAt ?? entry.createdAt) || 0;
  return [...entries].sort((a, b) => time(b) - time(a));
}

/** The entries, in order, whose text fits in `budget` bytes; one that does not is skipped. */
function packText(entries: readonly PromptMemoryEntry[], budget: number): PromptMemoryEntry[] {
  let used = 0;
  return entries.filter((entry) => {
    const bytes = utf8Bytes(entry.text);
    if (used + bytes > budget) return false;
    used += bytes;
    return true;
  });
}

/** The leading entries whose index lines fit in `budget` bytes: the newest, in order. */
function leadingIndex(entries: readonly PromptMemoryEntry[], budget: number): PromptMemoryEntry[] {
  let used = 0;
  const listed: PromptMemoryEntry[] = [];
  for (const entry of entries) {
    used += utf8Bytes(indexLine(entry)) + 1;
    if (used > budget) break;
    listed.push(entry);
  }
  return listed;
}

const notes = (n: number) => `${n} ${n === 1 ? 'note' : 'notes'}`;

/**
 * The block appended to a new task's first prompt, after the request, as the
 * canvas guidance is. Accepted entries are the user's own words, so they are
 * framed as the user's notes, not as untrusted text, and they never override
 * the request.
 *
 * Within `MEMORY_LIMITS.promptBytes` every entry goes in full. Past it, an agent
 * with the app's tools (`tools`) gets the project brief first and a line
 * per other entry, which `memory_read` expands by id; one without them gets the
 * brief and then the other entries, newest first, as far as they fit.
 */
export function memoryPromptBlock(
  entries: readonly PromptMemoryEntry[],
  options: { tools: boolean },
): string {
  if (!entries.length) return '';
  const total = entries.reduce((sum, entry) => sum + utf8Bytes(entry.text), 0);
  if (total <= MEMORY_LIMITS.promptBytes)
    return [PROMPT_INTRO, ...entries.map(fullLine)].join('\n');
  const brief = [
    ...newestFirst(entries.filter((entry) => entry.kind === 'constraint')),
    ...newestFirst(
      entries.filter((entry) => entry.kind === 'goal' || entry.kind === 'open-decision'),
    ),
  ];
  if (!options.tools) {
    const others = newestFirst(
      entries.filter((entry) => entry.kind === 'decision' || entry.kind === 'fact'),
    );
    const full = packText([...brief, ...others], MEMORY_LIMITS.promptBytes);
    const left = entries.length - full.length;
    return [
      PROMPT_INTRO,
      ...full.map(fullLine),
      ...(left ? [`(${notes(left)} more left out to keep this short.)`] : []),
    ].join('\n');
  }
  const full = packText(brief, MEMORY_LIMITS.promptBytes);
  const inFull = new Set(full.map((entry) => entry.id));
  const rest = newestFirst(entries.filter((entry) => !inFull.has(entry.id)));
  const listed = leadingIndex(rest, MEMORY_LIMITS.indexBytes);
  const unlisted = rest.length - listed.length;
  return [
    PROMPT_INTRO,
    ...full.map(fullLine),
    'More notes, one line each, newest first. When one bears on your work, read its full text with memory_read, passing its id in ids:',
    ...listed.map(indexLine),
    ...(unlisted
      ? [`- …and ${notes(unlisted)} older; memory_read without ids returns every note.`]
      : []),
  ].join('\n');
}

/** Validates `memory_read`'s input: optional ids of entries to return in full. */
export function parseMemoryReadInput(input: unknown): { ids?: string[] } {
  if (input === undefined || input === null) return {};
  if (typeof input !== 'object' || Array.isArray(input))
    throw new Error('memory_read takes an object.');
  const raw = (input as Record<string, unknown>).ids;
  if (raw === undefined) return {};
  if (!Array.isArray(raw)) throw new Error('ids must be an array.');
  if (raw.length > MEMORY_LIMITS.readIds)
    throw new Error(`ids must name at most ${MEMORY_LIMITS.readIds} entries.`);
  return { ids: [...new Set(raw.map((id) => validateMemoryEntryId(id, 'ids')))] };
}

/**
 * Narrows what `memory_read` returns to the entries asked for by id. Only the
 * task's own served entries are looked in, so an id from another project, or
 * of an entry that is withheld, proposed or archived, reads as not found.
 */
export function selectMemoryEntries<T extends { id: string }>(
  entries: readonly T[],
  ids: readonly string[] | undefined,
): { entries: T[]; notFound?: string[] } {
  if (!ids) return { entries: [...entries] };
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const found = ids.flatMap((id) => byId.get(id) ?? []);
  const notFound = ids.filter((id) => !byId.has(id));
  return { entries: found, ...(notFound.length > 0 && { notFound }) };
}

/** A note the user wrote in a prompt: "remember that …" or "remember: …". */
export interface RememberedNote {
  text: string;
  kind: 'constraint' | 'fact';
}

const REMEMBER = /^\s*remember(?:\s+that\b[ \t]*:?|[ \t]*:)[ \t]*([^\r\n]*)/i;
const RULE_WORDS = /\b(?:always|never|must|mustn't|do not|don't|only)\b/i;

/**
 * The note in a message that starts with "remember that" or "remember:": the
 * rest of its first line, a constraint when it states a rule, else a fact.
 * Null for any other message. The text is checked as any entry is when saved.
 */
export function parseRememberedNote(message: string): RememberedNote | null {
  const text = REMEMBER.exec(message)?.[1]?.trim();
  if (!text) return null;
  return { text, kind: RULE_WORDS.test(text) ? 'constraint' : 'fact' };
}
