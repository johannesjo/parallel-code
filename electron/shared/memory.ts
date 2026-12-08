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
  /** Active entries' text in total, in UTF-8 bytes. */
  activeBytes: 8 * 1024,
  pendingPerTask: 5,
  pendingPerProject: 30,
  /** A full proposal as JSON, with room for escaping. */
  payloadBytes: 16 * 1024,
} as const;

export const MEMORY_KINDS = ['decision', 'constraint', 'fact'] as const;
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

/**
 * The block appended to a new task's first prompt, after the request, as the
 * canvas guidance is. Accepted entries are the user's own words, so they are
 * framed as the user's notes, not as untrusted text, and they never override
 * the request.
 */
export function memoryPromptBlock(entries: readonly Pick<MemoryEntry, 'kind' | 'text'>[]): string {
  if (!entries.length) return '';
  const lines = entries.map((entry) => `- (${entry.kind}) ${entry.text}`);
  return [
    'Project notes the user accepted earlier. They record decisions, constraints and facts from earlier tasks; the request above takes precedence where they differ.',
    ...lines,
  ].join('\n');
}
