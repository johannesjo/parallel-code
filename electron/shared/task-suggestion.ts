/**
 * Separate tasks an agent suggests through the `suggest_task` MCP tool. Nothing
 * starts on its own: the creating task shows a preview card with the title, a
 * short summary and the full prompt, and the user starts, edits or dismisses it.
 * Shared by the MCP server, the remote route and the renderer, which each check
 * requests again. Project chat's proposals, its create_task calls held for the
 * user to start, are suggestions too, marked by their request id. So are the
 * tasks it was to start while as many as it may keep open already were: those
 * wait in line and do start on their own. A suggestion also does once the user sets
 * it to start when its task is done.
 */

import { isChatModelId, restoreModelChoice, type CliModelChoice } from './ask-code-models.js';
import type { TaskProposalResult, WaitingTaskProposal } from './delegation-types.js';

export const TASK_SUGGESTION_LIMITS = {
  title: 80,
  tldr: 400,
  /** The opening prompt of the new task, in UTF-8 bytes. */
  promptBytes: 32_000,
  reason: 300,
  /** Unanswered suggestions per task; more would bury the terminal. */
  pending: 8,
  /** Tasks in line per Project chat: room for a long list of ideas, not for an agent in a loop. */
  queued: 50,
  /** Answered suggestions kept so a late withdraw call learns what the user did. */
  answered: 20,
  /** A full-length prompt as JSON, with room for escaping. */
  payloadBytes: 128 * 1024,
} as const;

const ID = /^suggestion_[a-z0-9]{8}$/;
/** IDs as the main process checks them, such as create_task's requestId. */
const SAFE_ID = /^[a-zA-Z0-9_-]{1,128}$/;
/** A proposal's summary on its card: the opening of its prompt. */
const PROPOSAL_SUMMARY = 240;
/** As the main process checks create_task's card. */
const CARD_TITLE_MAX = 200;
/**
 * Control, bidi, zero-width and other invisible characters, including the tag
 * characters a model reads but a screen does not show (as `task-screens-answer.ts`
 * refuses in commands). The card, and the Memory page for an entry, is the user's
 * only look at text before an agent reads it, so nothing may hide or reorder text
 * in it, or break out of the bracketed paste that sends it. Tabs and line breaks
 * stay allowed; so do variation selectors, which emoji need.
 */
export const UNSAFE_TEXT =
  // eslint-disable-next-line no-control-regex -- matching controls is the point
  /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u00ad\u061c\u115f\u1160\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2069\u3164\ufeff\uffa0\u{e0000}-\u{e007f}]/u;

export interface TaskSuggestionInput {
  title: string;
  tldr: string;
  prompt: string;
}

/**
 * `withdrawn` is the agent taking it back; `dismissed` and `started` are the
 * user's answers, which are final.
 */
export type TaskSuggestionStatus = 'pending' | 'started' | 'dismissed' | 'withdrawn';

export interface TaskSuggestion extends TaskSuggestionInput {
  id: string;
  createdAt: number;
  status: TaskSuggestionStatus;
  /** When it left `pending`. */
  answeredAt?: number;
  /** The task the user started from it. */
  startedTaskId?: string;
  /** A proposal's create_task request id, so a repeated request finds this card. */
  requestId?: string;
  /** When it joined the line for a free place, where it starts by itself; else it waits for the user. */
  queuedAt?: number;
  /** The user's choice to have it start by itself once the suggesting task is merged or closed. */
  startWhenDone?: true;
  /** The KANBAN.md card a proposal's task starts from, by title. */
  card?: string;
  /** Another project a proposal's task starts in; absent for its creator's own project. */
  projectId?: string;
  /** The model and level its task starts with: what create_task asked for, or the user's pick since. */
  modelChoice?: CliModelChoice;
}

export type TaskSuggestionRequest =
  | ({ action: 'suggest' } & TaskSuggestionInput)
  | { action: 'withdraw'; suggestionId: string; reason?: string };

export type TaskSuggestionResult =
  | { action: 'suggest'; suggestionId: string; status: 'pending' }
  | {
      action: 'withdraw';
      suggestionId: string;
      withdrawn: boolean;
      status: TaskSuggestionStatus;
      message: string;
    };

export function isTaskSuggestionId(value: unknown): value is string {
  return typeof value === 'string' && ID.test(value);
}

/** One visible line of an agent's input; throws with a message that names the field. */
export function line(value: unknown, name: string, max: number): string {
  if (typeof value !== 'string') throw new Error(`${name} must be a string.`);
  if (UNSAFE_TEXT.test(value))
    throw new Error(`${name} must not contain control, bidi or other hidden characters.`);
  const result = value.replace(/\s+/g, ' ').trim();
  if (!result) throw new Error(`${name} must not be empty.`);
  if (result.length > max) throw new Error(`${name} must be at most ${max} characters.`);
  return result;
}

/** A prompt an agent wrote for another session; throws with a message it can act on. */
export function prompt(value: unknown): string {
  if (typeof value !== 'string') throw new Error('prompt must be a string.');
  if (UNSAFE_TEXT.test(value))
    throw new Error('prompt must not contain control, bidi or other hidden characters.');
  const result = value.trim();
  if (!result) throw new Error('prompt must not be empty.');
  if (new TextEncoder().encode(result).length > TASK_SUGGESTION_LIMITS.promptBytes)
    throw new Error(`prompt must be at most ${TASK_SUGGESTION_LIMITS.promptBytes} bytes.`);
  return result;
}

/** Reads the fields of a new suggestion; throws with a message the agent can act on. */
export function parseTaskSuggestionInput(value: unknown): TaskSuggestionInput {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('A task suggestion must be an object {title, tldr, prompt}.');
  const record = value as Record<string, unknown>;
  return {
    title: line(record.title, 'title', TASK_SUGGESTION_LIMITS.title),
    tldr: line(record.tldr, 'tldr', TASK_SUGGESTION_LIMITS.tldr),
    prompt: prompt(record.prompt),
  };
}

function proposalSummary(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= PROPOSAL_SUMMARY) return flat;
  const cut = flat.slice(0, PROPOSAL_SUMMARY - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > PROPOSAL_SUMMARY / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/**
 * A proposal's card from create_task's name and prompt, with the prompt's opening
 * as its summary; throws with a message that names create_task's own fields.
 */
export function parseTaskProposalInput(value: {
  name: unknown;
  prompt: unknown;
  card?: unknown;
}): TaskSuggestionInput & { card?: string } {
  const body = prompt(value.prompt);
  return {
    title: line(value.name, 'name', TASK_SUGGESTION_LIMITS.title),
    tldr: proposalSummary(body),
    prompt: body,
    ...(value.card !== undefined && { card: line(value.card, 'card', CARD_TITLE_MAX) }),
  };
}

/** A saved proposal's card title, or undefined when it is not one. */
function restoredCard(value: unknown): string | undefined {
  try {
    return value === undefined ? undefined : line(value, 'card', CARD_TITLE_MAX);
  } catch {
    return undefined;
  }
}

function restoredModel(value: unknown): CliModelChoice | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { provider } = value as Record<string, unknown>;
  if (provider !== 'claude' && provider !== 'codex') return undefined;
  const choice = restoreModelChoice(provider, value);
  return choice && { provider, ...choice };
}

export function isTaskProposalRequestId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_ID.test(value);
}

/** The renderer's answer to a proposal, checked again by the main process. */
export function parseTaskProposalResult(value: unknown): TaskProposalResult {
  const raw =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const { status, proposalId, taskId, model, effort, replacedPrompt } = raw;
  if (!isTaskSuggestionId(proposalId)) throw new Error('The app returned no proposal.');
  if (status === 'dismissed') return { status, proposalId };
  if (status === 'awaiting_approval' || status === 'queued')
    return {
      status,
      proposalId,
      ...(isChatModelId(model) && { model }),
      ...(isChatModelId(effort) && { effort }),
      ...(typeof replacedPrompt === 'string' && { replacedPrompt }),
    };
  if (status === 'started')
    return {
      status,
      proposalId,
      ...(typeof taskId === 'string' && SAFE_ID.test(taskId) && { taskId }),
    };
  throw new Error('The app returned no proposal.');
}

/** The renderer's list of tasks that have not started; malformed entries are dropped. */
export function parseWaitingTaskProposals(value: unknown): WaitingTaskProposal[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw: unknown) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
    const { proposalId, name, state, project, startError } = raw as Record<string, unknown>;
    const named =
      typeof project === 'string' && project.length > 0 && project.length <= CARD_TITLE_MAX;
    const failed =
      typeof startError === 'string' &&
      startError.length > 0 &&
      startError.length <= TASK_SUGGESTION_LIMITS.reason;
    return isTaskSuggestionId(proposalId) &&
      typeof name === 'string' &&
      name.length > 0 &&
      name.length <= TASK_SUGGESTION_LIMITS.title
      ? [
          {
            proposalId,
            name,
            state: state === 'queued' ? ('queued' as const) : ('awaiting_approval' as const),
            ...(named && { project }),
            ...(failed && { startError }),
          },
        ]
      : [];
  });
}

export function parseTaskSuggestionRequest(value: unknown): TaskSuggestionRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Expected an object.');
  const record = value as Record<string, unknown>;
  if (record.action === 'suggest')
    return { action: 'suggest', ...parseTaskSuggestionInput(record) };
  if (record.action === 'withdraw') {
    if (!isTaskSuggestionId(record.suggestionId))
      throw new Error('suggestionId must be an id returned by suggest_task.');
    const reason =
      record.reason === undefined
        ? undefined
        : line(record.reason, 'reason', TASK_SUGGESTION_LIMITS.reason);
    return {
      action: 'withdraw',
      suggestionId: record.suggestionId,
      ...(reason && { reason }),
    };
  }
  throw new Error("action must be 'suggest' or 'withdraw'.");
}

const STATUSES: readonly TaskSuggestionStatus[] = ['pending', 'started', 'dismissed', 'withdrawn'];

/** Restores persisted suggestions; malformed entries are dropped rather than shown. */
export function restoreTaskSuggestions(value: unknown): TaskSuggestion[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const result: TaskSuggestion[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const record = raw as Record<string, unknown>;
    const { id, createdAt, status, answeredAt, startedTaskId, requestId, projectId, queuedAt } =
      record;
    const card = restoredCard(record.card);
    const modelChoice = restoredModel(record.modelChoice);
    if (!isTaskSuggestionId(id) || typeof createdAt !== 'number' || !Number.isFinite(createdAt))
      continue;
    if (!STATUSES.includes(status as TaskSuggestionStatus)) continue;
    // Without its project the card would start in Project chat's own: drop it instead.
    if (projectId !== undefined && !(typeof projectId === 'string' && SAFE_ID.test(projectId)))
      continue;
    try {
      result.push({
        id,
        createdAt,
        status: status as TaskSuggestionStatus,
        // Answered entries keep only their title; see pruneTaskSuggestions.
        ...(status === 'pending'
          ? parseTaskSuggestionInput(record)
          : {
              title: line(record.title, 'title', TASK_SUGGESTION_LIMITS.title),
              tldr: '',
              prompt: '',
            }),
        ...(typeof answeredAt === 'number' && Number.isFinite(answeredAt) && { answeredAt }),
        ...(typeof startedTaskId === 'string' && startedTaskId && { startedTaskId }),
        ...(isTaskProposalRequestId(requestId) && { requestId }),
        // Only Project chat's tasks line up; the rest never start by themselves.
        ...(status === 'pending' &&
          isTaskProposalRequestId(requestId) &&
          typeof queuedAt === 'number' &&
          Number.isFinite(queuedAt) && { queuedAt }),
        ...(status === 'pending' && record.startWhenDone === true && { startWhenDone: true }),
        ...(card && { card }),
        ...(typeof projectId === 'string' && { projectId }),
        ...(modelChoice && { modelChoice }),
      });
    } catch {
      // Not worth keeping: the agent can suggest it again.
    }
  }
  return result.length ? result : undefined;
}

/**
 * Keeps every pending suggestion and only the newest answered ones. An answered
 * entry only has to tell a late withdraw what the user did and recognise a
 * dismissed repeat, so it drops its summary and prompt instead of saving them.
 */
export function pruneTaskSuggestions(list: readonly TaskSuggestion[]): TaskSuggestion[] {
  const answered = list
    .filter((s) => s.status !== 'pending')
    .sort((a, b) => (b.answeredAt ?? b.createdAt) - (a.answeredAt ?? a.createdAt))
    .slice(0, TASK_SUGGESTION_LIMITS.answered);
  const keep = new Set(answered.map((s) => s.id));
  return list
    .filter((s) => s.status === 'pending' || keep.has(s.id))
    .map((s) => (s.status === 'pending' ? s : { ...s, tldr: '', prompt: '' }));
}

/** A suggestion whose task closed unanswered lives on as a board idea with this text. */
export function taskSuggestionIdeaText(suggestion: TaskSuggestionInput): string {
  return `${suggestion.title}\n\n${suggestion.prompt}`;
}
