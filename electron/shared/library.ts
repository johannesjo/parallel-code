// The Library keeps one snapshot of every task that leaves a project: its
// prompts, plan, tour, completion report and loose ends. Renderer-safe: types,
// limits, validation and search, with no Node imports.

/** `nothing`: a scheduled run closed because it changed nothing; see "Close if nothing changed". */
export type LibraryOutcome = 'merged' | 'closed' | 'nothing';

/** How the Library names an outcome. */
export function outcomeLabel(outcome: LibraryOutcome): string {
  if (outcome === 'merged') return 'Merged';
  return outcome === 'nothing' ? 'Nothing to report' : 'Closed';
}

/** What the renderer sends when a task leaves; the main process validates it. */
export interface LibrarySnapshotInput {
  taskId: string;
  name: string;
  outcome: LibraryOutcome;
  branch?: string;
  baseBranch?: string;
  prUrl?: string;
  /** The agent's display name. */
  agent?: string;
  /** When the first prompt was sent, in ms. */
  startedAt?: number;
  closedAt: number;
  /** Every prompt sent to the task, oldest first. */
  prompts: string[];
  /** The latest confidence rating's scores. */
  confidence?: { label: string; score: number }[];
  plan?: { fileName?: string; content: string };
  /** The agent tour as published; its shape is checked where it is shown. */
  tour?: Record<string, unknown>;
  report?: { summary: string; unresolvedIssues?: string[] };
  looseEnds?: string[];
  /** The agent's last lines of output, kept for a run that had nothing to report. */
  lastOutput?: string[];
}

export interface LibraryItem extends LibrarySnapshotInput {
  id: string;
  recordedAt: number;
}

/** One line of the Library list: enough to show and search it without reading the item. */
export interface LibraryIndexEntry {
  id: string;
  taskId: string;
  name: string;
  outcome: LibraryOutcome;
  branch?: string;
  prUrl?: string;
  agent?: string;
  startedAt?: number;
  closedAt: number;
  /** Prompts, cut short, for search and the list. */
  prompts: string[];
  /** The completion report's summary, cut short. */
  summary?: string;
  has: { plan: boolean; tour: boolean; report: boolean; looseEnds: number };
}

export const LIBRARY_LIMITS = {
  /** A whole snapshot, as JSON. */
  itemBytes: 1024 * 1024,
  nameChars: 300,
  refChars: 300,
  urlChars: 2048,
  prompts: 200,
  promptChars: 20_000,
  confidenceScores: 12,
  planChars: 256 * 1024,
  reportChars: 16 * 1024,
  listItems: 50,
  itemChars: 2000,
  outputLines: 40,
  outputLineChars: 500,
  /** Prompts and summary kept in the index, cut to this many characters. */
  indexPrompts: 20,
  indexPromptChars: 500,
  indexSummaryChars: 1000,
} as const;

const ITEM_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Item ids are UUIDs the main process made; anything else is refused before a path join. */
export function validateLibraryItemId(value: unknown): string {
  if (typeof value !== 'string' || !ITEM_ID.test(value)) {
    throw new Error('itemId must be a library item id');
  }
  return value;
}

function record(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${field} must be an object`);
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string') throw new Error(`${field} must be a string`);
  if (value.length > max) throw new Error(`${field} is longer than ${max} characters`);
  return value;
}

function optionalText(value: unknown, field: string, max: number): string | undefined {
  return value === undefined ? undefined : text(value, field, max);
}

function time(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`${field} must be a time in ms`);
  }
  return value;
}

function textList(value: unknown, field: string, maxItems: number, maxChars: number): string[] {
  if (!Array.isArray(value)) throw new Error(`${field} must be an array`);
  if (value.length > maxItems) throw new Error(`${field} has more than ${maxItems} entries`);
  return value.map((item, i) => text(item, `${field}[${i}]`, maxChars));
}

/** Validates a snapshot from the renderer, keeping only known fields. Throws on anything else. */
export function parseLibrarySnapshot(value: unknown): LibrarySnapshotInput {
  const input = record(value, 'snapshot');
  const L = LIBRARY_LIMITS;
  const outcome = input.outcome;
  if (outcome !== 'merged' && outcome !== 'closed' && outcome !== 'nothing') {
    throw new Error('outcome must be "merged", "closed" or "nothing"');
  }
  const snapshot: LibrarySnapshotInput = {
    taskId: text(input.taskId, 'taskId', L.refChars),
    name: text(input.name, 'name', L.nameChars),
    outcome,
    closedAt: time(input.closedAt, 'closedAt'),
    prompts: textList(input.prompts, 'prompts', L.prompts, L.promptChars),
  };
  const branch = optionalText(input.branch, 'branch', L.refChars);
  if (branch !== undefined) snapshot.branch = branch;
  const baseBranch = optionalText(input.baseBranch, 'baseBranch', L.refChars);
  if (baseBranch !== undefined) snapshot.baseBranch = baseBranch;
  const prUrl = optionalText(input.prUrl, 'prUrl', L.urlChars);
  if (prUrl !== undefined) {
    if (!/^https?:\/\//.test(prUrl)) throw new Error('prUrl must be an http(s) URL');
    snapshot.prUrl = prUrl;
  }
  const agent = optionalText(input.agent, 'agent', L.nameChars);
  if (agent !== undefined) snapshot.agent = agent;
  if (input.startedAt !== undefined) snapshot.startedAt = time(input.startedAt, 'startedAt');
  if (input.confidence !== undefined) {
    if (!Array.isArray(input.confidence)) throw new Error('confidence must be an array');
    if (input.confidence.length > L.confidenceScores) {
      throw new Error(`confidence has more than ${L.confidenceScores} scores`);
    }
    snapshot.confidence = input.confidence.map((raw, i) => {
      const score = record(raw, `confidence[${i}]`);
      if (typeof score.score !== 'number' || !Number.isFinite(score.score)) {
        throw new Error(`confidence[${i}].score must be a number`);
      }
      return {
        label: text(score.label, `confidence[${i}].label`, L.nameChars),
        score: score.score,
      };
    });
  }
  if (input.plan !== undefined) {
    const plan = record(input.plan, 'plan');
    snapshot.plan = { content: text(plan.content, 'plan.content', L.planChars) };
    const fileName = optionalText(plan.fileName, 'plan.fileName', L.nameChars);
    if (fileName !== undefined) snapshot.plan.fileName = fileName;
  }
  if (input.tour !== undefined) {
    const tour = record(input.tour, 'tour');
    text(tour.subject, 'tour.subject', L.reportChars);
    snapshot.tour = tour;
  }
  if (input.report !== undefined) {
    const report = record(input.report, 'report');
    snapshot.report = { summary: text(report.summary, 'report.summary', L.reportChars) };
    if (report.unresolvedIssues !== undefined) {
      snapshot.report.unresolvedIssues = textList(
        report.unresolvedIssues,
        'report.unresolvedIssues',
        L.listItems,
        L.itemChars,
      );
    }
  }
  if (input.looseEnds !== undefined) {
    snapshot.looseEnds = textList(input.looseEnds, 'looseEnds', L.listItems, L.itemChars);
  }
  if (input.lastOutput !== undefined) {
    snapshot.lastOutput = textList(
      input.lastOutput,
      'lastOutput',
      L.outputLines,
      L.outputLineChars,
    );
  }
  if (new TextEncoder().encode(JSON.stringify(snapshot)).length > L.itemBytes) {
    throw new Error(`snapshot is larger than ${L.itemBytes} bytes`);
  }
  return snapshot;
}

function cut(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

export function libraryIndexEntry(item: LibraryItem): LibraryIndexEntry {
  const L = LIBRARY_LIMITS;
  const entry: LibraryIndexEntry = {
    id: item.id,
    taskId: item.taskId,
    name: item.name,
    outcome: item.outcome,
    closedAt: item.closedAt,
    prompts: item.prompts.slice(0, L.indexPrompts).map((p) => cut(p, L.indexPromptChars)),
    has: {
      plan: !!item.plan,
      tour: !!item.tour,
      report: !!item.report,
      looseEnds: item.looseEnds?.length ?? 0,
    },
  };
  if (item.branch) entry.branch = item.branch;
  if (item.prUrl) entry.prUrl = item.prUrl;
  if (item.agent) entry.agent = item.agent;
  if (item.startedAt !== undefined) entry.startedAt = item.startedAt;
  if (item.report) entry.summary = cut(item.report.summary, L.indexSummaryChars);
  return entry;
}

/**
 * Entries whose name, branch, prompts or summary contain every word of the
 * query, case ignored. An empty query keeps every entry.
 */
export function searchLibrary(
  entries: readonly LibraryIndexEntry[],
  query: string,
): LibraryIndexEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...entries];
  return entries.filter((entry) => {
    const haystack = [entry.name, entry.branch ?? '', entry.summary ?? '', ...entry.prompts]
      .join('\n')
      .toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}

/** What an agent may ask of the Library: `library_search` and `library_read`. */
export const LIBRARY_AGENT_LIMITS = {
  queryChars: 200,
  defaultResults: 10,
  maxResults: 25,
  /** A request body, as JSON. */
  payloadBytes: 4 * 1024,
} as const;

export type LibraryAgentRequest =
  | { action: 'search'; query: string; limit: number }
  | { action: 'read'; id: string };

function inputRecord(value: unknown, tool: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(`${tool} takes an object.`);
  return value as Record<string, unknown>;
}

/** Validates `library_search`'s input; `limit` defaults to `LIBRARY_AGENT_LIMITS.defaultResults`. */
export function parseLibrarySearchInput(value: unknown): { query: string; limit: number } {
  const input = inputRecord(value, 'library_search');
  const L = LIBRARY_AGENT_LIMITS;
  const query = text(input.query, 'query', L.queryChars);
  const limit = input.limit ?? L.defaultResults;
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > L.maxResults)
    throw new Error(`limit must be a whole number from 1 to ${L.maxResults}`);
  return { query, limit };
}

/** Validates `library_read`'s input: the id is checked before it reaches any path. */
export function parseLibraryReadInput(value: unknown): { id: string } {
  const { id } = inputRecord(value, 'library_read');
  if (typeof id !== 'string' || !ITEM_ID.test(id))
    throw new Error('id must be a Library entry id from library_search');
  return { id };
}

/** The body of an agent's Library request, as the main process checks it again. */
export function parseLibraryAgentRequest(value: unknown): LibraryAgentRequest {
  const { action } = inputRecord(value, 'A Library request');
  if (action === 'search') return { action, ...parseLibrarySearchInput(value) };
  if (action === 'read') return { action, ...parseLibraryReadInput(value) };
  throw new Error('action must be "search" or "read"');
}

const CUT_MARK = ' … (cut short for the Library)';

/** `value` within `max` characters, marked where it was cut; never splits a surrogate pair. */
function cutMarked(value: string, max: number): string {
  if (value.length <= max) return value;
  let end = Math.max(0, max - CUT_MARK.length);
  const last = value.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;
  return value.slice(0, end) + CUT_MARK;
}

function cutList(values: readonly string[], maxItems: number, maxChars: number): string[] {
  return values.slice(0, maxItems).map((value) => cutMarked(value, maxChars));
}

function snapshotBytes(snapshot: LibrarySnapshotInput): number {
  return new TextEncoder().encode(JSON.stringify(snapshot)).length;
}

/**
 * Shortens a snapshot to the Library's limits, so one long prompt, such as a
 * pasted log, costs the task its full text rather than its whole entry. Long
 * prompt lists keep their first and latest prompts. When the whole is still
 * too large, prompts are cut harder, then the plan, then the tour is dropped.
 */
export function fitLibrarySnapshot(input: LibrarySnapshotInput): LibrarySnapshotInput {
  const L = LIBRARY_LIMITS;
  const half = Math.floor(L.prompts / 2);
  const prompts =
    input.prompts.length > L.prompts
      ? [...input.prompts.slice(0, half), ...input.prompts.slice(-half)]
      : input.prompts;
  const snapshot: LibrarySnapshotInput = {
    ...input,
    name: cutMarked(input.name, L.nameChars),
    prompts: prompts.map((p) => cutMarked(p, L.promptChars)),
  };
  if (input.agent !== undefined) snapshot.agent = cutMarked(input.agent, L.nameChars);
  if (input.branch !== undefined) snapshot.branch = cutMarked(input.branch, L.refChars);
  if (input.baseBranch !== undefined) snapshot.baseBranch = cutMarked(input.baseBranch, L.refChars);
  // A cut link leads nowhere: one too long to keep is left out.
  if (input.prUrl !== undefined && input.prUrl.length > L.urlChars) delete snapshot.prUrl;
  if (input.confidence) {
    snapshot.confidence = input.confidence
      .slice(0, L.confidenceScores)
      .map((s) => ({ ...s, label: cutMarked(s.label, L.nameChars) }));
  }
  if (input.plan) {
    snapshot.plan = { ...input.plan, content: cutMarked(input.plan.content, L.planChars) };
    if (input.plan.fileName !== undefined)
      snapshot.plan.fileName = cutMarked(input.plan.fileName, L.nameChars);
  }
  if (input.report) {
    snapshot.report = { summary: cutMarked(input.report.summary, L.reportChars) };
    if (input.report.unresolvedIssues)
      snapshot.report.unresolvedIssues = cutList(
        input.report.unresolvedIssues,
        L.listItems,
        L.itemChars,
      );
  }
  if (input.looseEnds) snapshot.looseEnds = cutList(input.looseEnds, L.listItems, L.itemChars);
  if (input.lastOutput)
    snapshot.lastOutput = cutList(
      input.lastOutput.slice(-L.outputLines),
      L.outputLines,
      L.outputLineChars,
    );
  for (let promptChars: number = L.promptChars; snapshotBytes(snapshot) > L.itemBytes; ) {
    if (promptChars > 500) {
      promptChars = Math.floor(promptChars / 2);
      snapshot.prompts = prompts.map((p) => cutMarked(p, promptChars));
    } else if (snapshot.tour) {
      delete snapshot.tour;
    } else if (snapshot.plan && snapshot.plan.content.length > 1000) {
      snapshot.plan.content = cutMarked(snapshot.plan.content, snapshot.plan.content.length / 2);
    } else {
      break;
    }
  }
  return snapshot;
}
