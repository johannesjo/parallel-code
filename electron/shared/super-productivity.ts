/**
 * Renderer-safe types and pure rules for the Super Productivity integration.
 *
 * Super Productivity (a todo + time-tracking app) exposes a token-protected
 * REST API on 127.0.0.1. The main process owns the token and every request
 * (electron/super-productivity/); the renderer decides *when* to call it using
 * the rules below, which stay pure so they can be tested without either app.
 */

export interface SpTaskSummary {
  id: string;
  title: string;
  isDone: boolean;
  projectId: string | null;
  parentId: string | null;
}

export interface SpTaskDetail extends SpTaskSummary {
  notes: string;
  /** Link to the issue the task was imported from (GitHub, Jira, …), if any. */
  issueUrl?: string;
}

export interface SpProject {
  id: string;
  title: string;
}

export interface SpTrackingState {
  /** The task Super Productivity is tracking time on, or null. */
  current: SpTaskSummary | null;
  /** True while a focus-mode break is running. */
  isBreak: boolean;
  /** Label of another device that is live-tracking via SuperSync, or null.
   *  Older Super Productivity builds don't report it: always null there. */
  otherDevice: string | null;
}

export type SpConnectionState =
  | 'not_configured'
  | 'connected'
  | 'unreachable'
  | 'disabled'
  | 'unauthorized'
  | 'not_ready';

export type SpFailureReason =
  | Exclude<SpConnectionState, 'connected'>
  | 'not_found'
  | 'invalid_request'
  | 'error';

/** Longest title sent to Super Productivity; longer task names are shortened. */
export const SP_MAX_TITLE_LENGTH = 500;
/** Most task ids one refresh asks about (one GET each, a few at a time). */
export const SP_MAX_BATCH_IDS = 50;

/** How long focus must rest on a task before it counts — tabbing through
 *  tasks must not leave a trail of new Super Productivity tasks. Also the
 *  default minimum focus time. */
export const SP_FOCUS_SETTLE_MS = 1_500;
/** The minimum focus times one can pick: how long a task must have had focus,
 *  added up across visits, before it is added to Super Productivity. */
export const SP_MIN_FOCUS_CHOICES_MS: readonly number[] = [
  SP_FOCUS_SETTLE_MS,
  30_000,
  60_000,
  120_000,
  300_000,
  600_000,
];

/** The title Parallel Code sends for a task name — also what title sync compares. */
export function toSpTitle(name: string): string {
  const title = name.trim();
  if (title.length <= SP_MAX_TITLE_LENGTH) return title;
  let cut = title.slice(0, SP_MAX_TITLE_LENGTH - 1);
  // Don't leave half of a surrogate pair (an emoji, say) before the ellipsis.
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  return `${cut.trimEnd()}…`;
}

/** Longest notes sent to Super Productivity; longer notes are shortened. */
export const SP_MAX_NOTES_LENGTH = 100_000;

/** The notes Parallel Code sends to Super Productivity. */
export function toSpNotes(notes: string): string {
  if (notes.length <= SP_MAX_NOTES_LENGTH) return notes;
  let cut = notes.slice(0, SP_MAX_NOTES_LENGTH - 1);
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  return cut;
}

export type SpResult<T> =
  | { ok: true; value: T }
  | { ok: false; reason: SpFailureReason; message?: string };

// ---------------------------------------------------------------------------
// Focus → tracking

export type SpFocusDecision =
  | { kind: 'none' }
  | { kind: 'track' }
  | { kind: 'banner'; reason: SpBannerReason; trackingTitle?: string };

export type SpBannerReason = 'other_task' | 'other_device' | 'break' | 'done' | 'missing';

/**
 * What to do when the user settles on a Parallel Code task:
 * - already tracking it → nothing
 * - a focus-mode break is running → ask (banner) instead of starting
 * - another device (a phone, via SuperSync) is tracking → ask, because
 *   starting here stops tracking there
 * - Super Productivity tracks a task that isn't Parallel Code's → ask
 * - the linked task was completed in Super Productivity → ask, because
 *   starting a done task reopens it there
 * - the linked task is gone there (archived by "finish day", or deleted) →
 *   ask, rather than silently start a duplicate
 * - otherwise (nothing tracked, or another Parallel Code task) → track
 *
 * A task counts as Parallel Code's when it, or its parent, is linked:
 * starting a parent can make Super Productivity track one of its subtasks.
 */
export function decideSpFocusAction(input: {
  tracking: SpTrackingState;
  ownSpTaskId: string | null;
  ownSpTaskIsDone: boolean;
  /** Linked, but Super Productivity no longer has an active task with that id. */
  ownSpTaskMissing?: boolean;
  linkedSpTaskIds: ReadonlySet<string>;
}): SpFocusDecision {
  const { tracking, ownSpTaskId, ownSpTaskIsDone, linkedSpTaskIds } = input;
  const current = tracking.current;
  if (ownSpTaskId && current && (current.id === ownSpTaskId || current.parentId === ownSpTaskId)) {
    return { kind: 'none' };
  }
  if (tracking.isBreak) return { kind: 'banner', reason: 'break' };
  if (tracking.otherDevice) {
    return { kind: 'banner', reason: 'other_device', trackingTitle: tracking.otherDevice };
  }
  if (current && !isLinkedSpTask(current, linkedSpTaskIds)) {
    return { kind: 'banner', reason: 'other_task', trackingTitle: current.title };
  }
  if (input.ownSpTaskMissing) return { kind: 'banner', reason: 'missing' };
  if (ownSpTaskId && ownSpTaskIsDone) return { kind: 'banner', reason: 'done' };
  return { kind: 'track' };
}

function isLinkedSpTask(task: SpTaskSummary, linked: ReadonlySet<string>): boolean {
  return linked.has(task.id) || (task.parentId !== null && linked.has(task.parentId));
}

// ---------------------------------------------------------------------------
// Title sync

export type SpTitleSyncAction =
  | { kind: 'none' }
  /** Both sides agree on a new title; only the remembered base moves. */
  | { kind: 'rebase'; title: string }
  /** Super Productivity's title changed: copy it into Parallel Code. */
  | { kind: 'pull'; title: string }
  /** Parallel Code's title changed (or both did): send it to Super Productivity. */
  | { kind: 'push'; title: string };

/**
 * Three-way title merge against the last title both apps agreed on. Whichever
 * side moved away from it wins; when both moved, Parallel Code wins — its
 * renames are sent immediately, so that only happens when the other app was
 * unreachable at the time.
 */
export function resolveSpTitleSync(base: string, local: string, remote: string): SpTitleSyncAction {
  if (local === remote) return base === local ? { kind: 'none' } : { kind: 'rebase', title: local };
  if (local === base) return { kind: 'pull', title: remote };
  return { kind: 'push', title: local };
}

// ---------------------------------------------------------------------------
// Notes sync

export type SpNotesSyncAction =
  | { kind: 'none' }
  /** Both sides agree on notes; only the remembered base moves. */
  | { kind: 'rebase'; notes: string }
  /** Super Productivity's notes changed: copy them into Parallel Code. */
  | { kind: 'pull'; notes: string }
  /** Parallel Code's notes changed (or both did): send them to Super Productivity. */
  | { kind: 'push'; notes: string };

/**
 * Three-way notes merge against the last notes both apps agreed on.
 * If base is not set (e.g. freshly linked task):
 * - If local is empty and remote has notes, pull remote into local.
 * - Otherwise local wins (push to remote).
 * If base is set:
 * - Whichever side moved away from base wins; when both moved, Parallel Code wins.
 */
export function resolveSpNotesSync(
  base: string | undefined,
  local: string,
  remote: string,
): SpNotesSyncAction {
  const normLocal = toSpNotes(local);
  const normRemote = toSpNotes(remote);
  if (normLocal === normRemote) {
    return base === normLocal ? { kind: 'none' } : { kind: 'rebase', notes: normLocal };
  }
  if (base === undefined) {
    if (!normLocal.trim() && normRemote.trim()) return { kind: 'pull', notes: normRemote };
    return { kind: 'push', notes: normLocal };
  }
  if (normLocal === base) return { kind: 'pull', notes: normRemote };
  return { kind: 'push', notes: normLocal };
}

// ---------------------------------------------------------------------------
// Done notes

export function buildSpDoneNote(input: {
  kind: 'merged' | 'closed';
  branchName?: string;
  baseBranch?: string;
  linesAdded?: number;
  linesRemoved?: number;
  prUrl?: string;
}): string | undefined {
  // A close says nothing the done state doesn't already, so it leaves no
  // note unless there is a PR worth linking.
  if (input.kind === 'closed') return input.prUrl ? `PR: ${input.prUrl}` : undefined;
  const branch = input.branchName ? `\`${input.branchName}\`` : 'branch';
  const into = input.baseBranch ? ` into \`${input.baseBranch}\`` : '';
  let line = `Merged ${branch}${into} in Parallel Code`;
  if (typeof input.linesAdded === 'number' && typeof input.linesRemoved === 'number') {
    line += ` (+${input.linesAdded} −${input.linesRemoved})`;
  }
  line += '.';
  if (input.prUrl) line += ` PR: ${input.prUrl}`;
  return line;
}

export function appendSpNote(existing: string, line: string): string {
  const trimmed = existing.trimEnd();
  return trimmed ? `${trimmed}\n\n${line}` : line;
}

// ---------------------------------------------------------------------------
// Today

/** The local calendar day as YYYY-MM-DD, the format of Super Productivity's `dueDay`. */
export function toLocalDayStr(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Whether a task set aside in Parallel Code (minimized or snoozed) should be
 * taken off Super Productivity's Today: an open task planned for today or an
 * earlier day (overdue ones are listed there too). A task planned for a later
 * day, or for a time of day, was scheduled on purpose there and keeps it.
 */
export function shouldLeaveSpToday(
  task: { isDone?: unknown; dueDay?: unknown; dueWithTime?: unknown },
  todayStr: string,
): boolean {
  if (task.isDone === true || typeof task.dueWithTime === 'number') return false;
  return typeof task.dueDay === 'string' && task.dueDay !== '' && task.dueDay <= todayStr;
}

/**
 * Whether to plan a task for today: an open task not planned for today, and
 * not for a time of day. A project's group task goes first whatever its day,
 * because Super Productivity lists a tracked subtask in Today as a row of its
 * own unless its parent is there. A task put back after being set aside goes
 * only when nobody planned it otherwise meanwhile (`onlyIfUnplanned`).
 */
export function shouldPlanSpForToday(
  task: { isDone?: unknown; dueDay?: unknown; dueWithTime?: unknown },
  todayStr: string,
  onlyIfUnplanned = false,
): boolean {
  if (task.isDone === true || typeof task.dueWithTime === 'number') return false;
  if (onlyIfUnplanned) return typeof task.dueDay !== 'string' || task.dueDay === '';
  return task.dueDay !== todayStr;
}

/** `GET /status` reports Super Productivity's logical day (which follows its
 *  start-of-next-day setting); older versions don't. */
export function spTodayStr(status: unknown, now: Date): string {
  const reported =
    typeof status === 'object' && status !== null
      ? (status as Record<string, unknown>).todayStr
      : undefined;
  return typeof reported === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(reported)
    ? reported
    : toLocalDayStr(now);
}

/** Title of the task a project's tasks are grouped under. */
export function toSpGroupTitle(projectName: string): string {
  return toSpTitle(projectName.trim());
}

// ---------------------------------------------------------------------------
// parallelcode:// links

export const PARALLEL_CODE_PROTOCOL = 'parallelcode';

/** Super Productivity task and project ids are nanoids (or `INBOX_PROJECT`); allow headroom. */
const SP_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function isValidSpId(value: unknown): value is string {
  return typeof value === 'string' && SP_ID_PATTERN.test(value);
}

/**
 * The only link Parallel Code accepts: `parallelcode://new-task?spTaskId=<id>`.
 * It carries an opaque id and nothing else — the task's content is fetched
 * from Super Productivity, and the link only pre-fills the New Task panel —
 * so a web page that fires it can at most open a form for the user's own task.
 */
export function parseParallelCodeUrl(url: string): { action: 'new-task'; spTaskId: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== `${PARALLEL_CODE_PROTOCOL}:`) return null;
  if (parsed.username || parsed.password || parsed.port) return null;
  // The action is the host (`parallelcode://new-task`, optionally with a
  // trailing slash) or, without one, the whole path (`parallelcode:new-task`).
  const action = parsed.host
    ? parsed.pathname === '' || parsed.pathname === '/'
      ? parsed.host
      : ''
    : parsed.pathname;
  if (action.toLowerCase() !== 'new-task') return null;
  const spTaskId = parsed.searchParams.get('spTaskId');
  return isValidSpId(spTaskId) ? { action: 'new-task', spTaskId } : null;
}

/** The New Task prompt for a task sent from Super Productivity. */
export function buildPromptFromSpTask(
  task: Pick<SpTaskDetail, 'title' | 'notes' | 'issueUrl'>,
): string {
  const parts = [task.title.trim()];
  const notes = task.notes.trim();
  if (notes) parts.push(notes);
  if (task.issueUrl && !notes.includes(task.issueUrl)) parts.push(task.issueUrl);
  return parts.join('\n\n');
}
