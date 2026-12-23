/**
 * HTTP client for Super Productivity's Local REST API
 * (https://github.com/super-productivity/super-productivity — docs/wiki/3.01-API.md).
 *
 * Runs in the main process only: the token must never reach the renderer, and
 * the API rejects any request that carries a browser Origin header. Responses
 * come from another app, so every field is narrowed before it is returned.
 */
import type {
  SpConnectionState,
  SpFailureReason,
  SpProject,
  SpResult,
  SpTaskDetail,
  SpTaskSummary,
  SpTrackingState,
} from '../shared/super-productivity.js';
import type { SpBlockTask, SpTag } from '../shared/super-productivity-blocks.js';
import {
  appendSpNote,
  isValidSpId,
  shouldLeaveSpToday,
  shouldPlanSpForToday,
  spTodayStr,
  toLocalDayStr,
  SP_MAX_BATCH_IDS,
} from '../shared/super-productivity.js';

export const SP_API_BASE_URL = 'http://127.0.0.1:3876';
const READ_TIMEOUT_MS = 5_000;
/** Longer than Super Productivity's own 15 s budget: a write that timed out
 *  here could still land there, and a retried create would duplicate it. */
const WRITE_TIMEOUT_MS = 20_000;
const BATCH_CONCURRENCY = 5;

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface SpClientDeps {
  getToken: () => string | null;
  fetchImpl?: FetchLike;
  baseUrl?: string;
  readTimeoutMs?: number;
  writeTimeoutMs?: number;
  now?: () => Date;
}

type RawResult = SpResult<unknown>;
type SpFailure = Extract<SpResult<never>, { ok: false }>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toTaskSummary(value: unknown): SpTaskSummary | null {
  if (!isRecord(value) || !isValidSpId(value.id) || typeof value.title !== 'string') {
    return null;
  }
  return {
    id: value.id,
    title: value.title,
    isDone: value.isDone === true,
    projectId: isValidSpId(value.projectId) ? value.projectId : null,
    parentId: isValidSpId(value.parentId) ? value.parentId : null,
  };
}

/** `/status` reports a device that tracks via SuperSync; older builds omit it. */
function toOtherDevice(status: unknown): string | null {
  if (!isRecord(status) || !isRecord(status.trackingOnOtherDevice)) return null;
  const label = status.trackingOnOtherDevice.deviceLabel;
  // A nameless device is still another device: never take its tracking over.
  return typeof label === 'string' && label.trim() ? label.trim() : 'another device';
}

function toIds(value: unknown): string[] {
  return Array.isArray(value) ? value.filter(isValidSpId) : [];
}

function hasIssue(task: Record<string, unknown>): boolean {
  return typeof task.issueId === 'string' && task.issueId !== '';
}

function toBlockTask(value: unknown): SpBlockTask | null {
  const summary = toTaskSummary(value);
  if (!summary || !isRecord(value)) return null;
  return { ...summary, tagIds: toIds(value.tagIds), hasIssue: hasIssue(value) };
}

function toTaskDetail(value: unknown): SpTaskDetail | null {
  const summary = toTaskSummary(value);
  if (!summary || !isRecord(value)) return null;
  const issueUrl =
    typeof value.issueUrl === 'string' && /^https?:\/\//i.test(value.issueUrl)
      ? value.issueUrl
      : undefined;
  const tagIds = toIds(value.tagIds);
  return {
    ...summary,
    notes: typeof value.notes === 'string' ? value.notes : '',
    ...(issueUrl ? { issueUrl } : {}),
    ...(tagIds.length > 0 ? { tagIds } : {}),
    ...(toIds(value.subTaskIds).length > 0 ? { hasSubTasks: true } : {}),
    ...(hasIssue(value) ? { hasIssue: true } : {}),
  };
}

function toProject(value: unknown): SpProject | null {
  if (!isRecord(value) || !isValidSpId(value.id) || typeof value.title !== 'string') {
    return null;
  }
  if (value.isArchived === true) return null;
  return { id: value.id, title: value.title };
}

function failure(reason: SpFailureReason, message?: string): SpFailure {
  return message ? { ok: false, reason, message } : { ok: false, reason };
}

/** Failures that mean the app can't be talked to at all, as opposed to one request failing. */
const CONNECTION_FAILURES: ReadonlySet<SpFailureReason> = new Set<SpFailureReason>([
  'not_configured',
  'unreachable',
  'disabled',
  'unauthorized',
  'not_ready',
]);

function reasonForStatus(status: number, code: string | undefined): SpFailureReason {
  if (status === 401) return 'unauthorized';
  // Only a missing *entity* (TASK_NOT_FOUND, PARENT_NOT_FOUND, …) counts as
  // gone; an unknown route (NOT_FOUND) or a non-JSON 404 is some other app or
  // version, and must not make callers drop their links.
  if (status === 404) {
    if (code === 'NOT_FOUND') return 'unsupported';
    return code?.endsWith('_NOT_FOUND') ? 'not_found' : 'error';
  }
  if (status === 400) return 'invalid_request';
  if (status === 503) return code === 'APP_NOT_READY' ? 'not_ready' : 'disabled';
  return 'error';
}

export function createSpClient(deps: SpClientDeps) {
  const fetchImpl: FetchLike = deps.fetchImpl ?? ((input, init) => fetch(input, init));
  const baseUrl = deps.baseUrl ?? SP_API_BASE_URL;
  const readTimeoutMs = deps.readTimeoutMs ?? READ_TIMEOUT_MS;
  const writeTimeoutMs = deps.writeTimeoutMs ?? WRITE_TIMEOUT_MS;
  const now = deps.now ?? (() => new Date());

  async function request(method: string, path: string, body?: unknown): Promise<RawResult> {
    const token = deps.getToken();
    if (!token) return failure('not_configured');
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      method === 'GET' ? readTimeoutMs : writeTimeoutMs,
    );
    let res: Response;
    let parsed: unknown;
    try {
      try {
        res = await fetchImpl(`${baseUrl}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: controller.signal,
        });
      } catch {
        // Refused connection (app not running) or timeout. The error text can
        // echo the request, so it is not passed on.
        return failure('unreachable');
      }
      try {
        // Still under the timeout: a body that never finishes must not hang.
        parsed = await res.json();
      } catch {
        if (controller.signal.aborted) return failure('unreachable');
        return failure(res.ok ? 'error' : reasonForStatus(res.status, undefined));
      }
    } finally {
      clearTimeout(timer);
    }
    if (res.ok && isRecord(parsed) && parsed.ok === true) {
      return { ok: true, value: parsed.data };
    }
    const error = isRecord(parsed) && isRecord(parsed.error) ? parsed.error : undefined;
    const code = typeof error?.code === 'string' ? error.code : undefined;
    const message = typeof error?.message === 'string' ? error.message.slice(0, 300) : undefined;
    return failure(reasonForStatus(res.status, code), message);
  }

  /** Set the task's `dueDay` to what `decide` returns for it and Super
   *  Productivity's day (undefined: leave it). Resolves to whether it changed. */
  async function changeDueDay(
    taskId: string,
    decide: (task: Record<string, unknown>, todayStr: string) => string | null | undefined,
  ): Promise<SpResult<boolean>> {
    const path = `/tasks/${encodeURIComponent(taskId)}`;
    const [status, current] = await Promise.all([request('GET', '/status'), request('GET', path)]);
    if (!current.ok) return current;
    if (!isRecord(current.value)) return failure('error', 'Unexpected task shape');
    const dueDay = decide(current.value, spTodayStr(status.ok ? status.value : null, now()));
    if (dueDay === undefined) return { ok: true, value: false };
    const res = await request('PATCH', path, { dueDay });
    return res.ok ? { ok: true, value: true } : res;
  }

  /** `includeIssueUrl` is opt-in there: some providers fetch the issue to build it. */
  async function getTask(
    taskId: string,
    opts: { includeIssueUrl?: boolean } = {},
  ): Promise<SpResult<SpTaskDetail>> {
    const query = opts.includeIssueUrl ? '?include=issueUrl' : '';
    const res = await request('GET', `/tasks/${encodeURIComponent(taskId)}${query}`);
    if (!res.ok) return res;
    const task = toTaskDetail(res.value);
    return task ? { ok: true, value: task } : failure('error', 'Unexpected task shape');
  }

  async function listTasks(query: Record<string, string>): Promise<SpResult<unknown[]>> {
    const res = await request('GET', `/tasks?${new URLSearchParams(query).toString()}`);
    if (!res.ok) return res;
    return Array.isArray(res.value)
      ? { ok: true, value: res.value }
      : failure('error', 'Unexpected task list');
  }

  /** Add a tag the task doesn't have yet, keeping the ones it has. */
  async function addTag(taskId: string, tagId: string): Promise<SpResult<null>> {
    const path = `/tasks/${encodeURIComponent(taskId)}`;
    const current = await request('GET', path);
    if (!current.ok) return current;
    const tagIds = toIds(isRecord(current.value) ? current.value.tagIds : undefined);
    if (tagIds.includes(tagId)) return { ok: true, value: null };
    const res = await request('PATCH', path, { tagIds: [...tagIds, tagId] });
    return res.ok ? { ok: true, value: null } : res;
  }

  return {
    async getConnectionState(): Promise<SpConnectionState> {
      const res = await request('GET', '/status');
      if (res.ok) return 'connected';
      switch (res.reason) {
        case 'not_configured':
        case 'unreachable':
        case 'disabled':
        case 'unauthorized':
        case 'not_ready':
          return res.reason;
        default:
          return 'unreachable';
      }
    },

    async listProjects(): Promise<SpResult<SpProject[]>> {
      const res = await request('GET', '/projects');
      if (!res.ok) return res;
      if (!Array.isArray(res.value)) return failure('error', 'Unexpected project list');
      const projects = res.value.map(toProject).filter((p): p is SpProject => p !== null);
      return { ok: true, value: projects };
    },

    async listTags(): Promise<SpResult<SpTag[]>> {
      const res = await request('GET', '/tags');
      if (!res.ok) return res;
      if (!Array.isArray(res.value)) return failure('error', 'Unexpected tag list');
      const tags = res.value.flatMap((tag): SpTag[] =>
        // `TODAY` is Super Productivity's own list, not a tag to pick.
        isRecord(tag) && isValidSpId(tag.id) && typeof tag.title === 'string' && tag.id !== 'TODAY'
          ? [{ id: tag.id, title: tag.title }]
          : [],
      );
      return { ok: true, value: tags };
    },

    async createTag(title: string): Promise<SpResult<SpTag>> {
      const res = await request('POST', '/tags', { title });
      if (!res.ok) return res;
      const tag = isRecord(res.value) ? res.value : {};
      return isValidSpId(tag.id) && typeof tag.title === 'string'
        ? { ok: true, value: { id: tag.id, title: tag.title } }
        : failure('error', 'Unexpected tag shape');
    },

    /** The project's open top-level tasks on Super Productivity's Today. */
    async listToday(projectId: string): Promise<SpResult<SpBlockTask[]>> {
      const res = await listTasks({ tagId: 'TODAY', projectId });
      if (!res.ok) return res;
      const tasks = res.value.map(toBlockTask);
      return {
        ok: true,
        value: tasks.filter((t): t is SpBlockTask => t !== null && t.parentId === null),
      };
    },

    /**
     * The project's Unplanned task, ready to take a subtask: the open one,
     * else the one finished today (reopened), else a new one. Found by its
     * tag, so a second computer shares it, or without a tag by the id
     * Parallel Code remembered.
     *
     * The remembered task may date from grouping by project. It is still named
     * `projectGroupTitle` then, which hides what it is now, so it gets `title`.
     * Any other name is the user's own and stays.
     */
    async openUnplanned(input: {
      title: string;
      projectGroupTitle?: string;
      projectId?: string;
      tagId?: string;
      knownId?: string;
    }): Promise<SpResult<string>> {
      const { title, projectGroupTitle, projectId, tagId, knownId } = input;
      const candidates: Record<string, unknown>[] = [];
      if (tagId) {
        const tagged = await listTasks({
          tagId,
          includeDone: 'true',
          ...(projectId ? { projectId } : {}),
        });
        if (!tagged.ok) return tagged;
        // Without a project, another project's task could match; only the known one counts.
        candidates.push(
          ...tagged.value
            .filter(isRecord)
            .filter((t) => projectId !== undefined || t.id === knownId),
        );
      }
      if (knownId && !candidates.some((t) => t.id === knownId)) {
        const known = await request('GET', `/tasks/${encodeURIComponent(knownId)}`);
        if (known.ok && isRecord(known.value)) candidates.push(known.value);
        else if (!known.ok && known.reason !== 'not_found') return known;
      }
      const usable = candidates.filter(
        (t) => isValidSpId(t.id) && !t.parentId && (!projectId || t.projectId === projectId),
      );
      const open = usable.find((t) => t.isDone !== true);
      let chosen = open;
      if (!open && usable.length > 0) {
        const status = await request('GET', '/status');
        const today = spTodayStr(status.ok ? status.value : null, now());
        chosen = usable.find(
          (t) => typeof t.doneOn === 'number' && toLocalDayStr(new Date(t.doneOn)) === today,
        );
      }
      if (chosen) {
        const tagIds = toIds(chosen.tagIds);
        const isProjectGroup = chosen.id === knownId && chosen.title === projectGroupTitle;
        const changes = {
          ...(isProjectGroup ? { title, isIgnoreShortSyntax: true } : {}),
          ...(chosen.isDone === true ? { isDone: false } : {}),
          ...(tagId && !tagIds.includes(tagId) ? { tagIds: [...tagIds, tagId] } : {}),
        };
        if (Object.keys(changes).length > 0) {
          const res = await request(
            'PATCH',
            `/tasks/${encodeURIComponent(String(chosen.id))}`,
            changes,
          );
          if (!res.ok) return res;
        }
        return { ok: true, value: String(chosen.id) };
      }
      const created = await request('POST', '/tasks', {
        title,
        isIgnoreShortSyntax: true,
        ...(projectId ? { projectId } : {}),
        // Always sent: a new task otherwise gets the tag that is open over there.
        tagIds: tagId ? [tagId] : [],
      });
      if (!created.ok) return created;
      const task = toTaskSummary(created.value);
      return task ? { ok: true, value: task.id } : failure('error', 'Unexpected task shape');
    },

    /** Mark a task done once it has subtasks and all of them are done. Resolves to whether it was. */
    async finishIfEmpty(taskId: string): Promise<SpResult<boolean>> {
      const path = `/tasks/${encodeURIComponent(taskId)}`;
      const current = await request('GET', path);
      if (!current.ok) return current;
      if (!isRecord(current.value)) return failure('error', 'Unexpected task shape');
      const { isDone, projectId, subTaskIds } = current.value;
      if (isDone === true || toIds(subTaskIds).length === 0) return { ok: true, value: false };
      const open = await listTasks(isValidSpId(projectId) ? { projectId } : {});
      if (!open.ok) return open;
      if (open.value.some((t) => isRecord(t) && t.parentId === taskId)) {
        return { ok: true, value: false };
      }
      const res = await request('PATCH', path, { isDone: true });
      return res.ok ? { ok: true, value: true } : res;
    },

    addTag,

    async getTracking(): Promise<SpResult<SpTrackingState>> {
      const [current, focus, status] = await Promise.all([
        request('GET', '/task-control/current'),
        request('GET', '/focus'),
        request('GET', '/status'),
      ]);
      if (!current.ok) return current;
      // Every supported build answers /status, so a failure is unknown, not
      // "no other device": guessing would take over a phone's tracking.
      if (!status.ok) return status;
      const currentTask = current.value === null ? null : toTaskSummary(current.value);
      // Unreadable is not "nothing tracked": that would take tracking over.
      if (current.value !== null && !currentTask) return failure('error', 'Unexpected task shape');
      const timer =
        focus.ok && isRecord(focus.value) && isRecord(focus.value.timer)
          ? focus.value.timer
          : undefined;
      return {
        ok: true,
        value: {
          current: currentTask,
          // A paused break is still a break; 'done' means it is over.
          isBreak:
            timer?.purpose === 'break' && (timer.status === 'running' || timer.status === 'paused'),
          otherDevice: toOtherDevice(status.value),
        },
      };
    },

    async startTracking(taskId: string): Promise<SpResult<null>> {
      const res = await request('POST', '/task-control/current', { taskId });
      return res.ok ? { ok: true, value: null } : res;
    },

    async createTask(input: {
      title: string;
      projectId?: string;
      parentId?: string;
    }): Promise<SpResult<SpTaskSummary>> {
      // Literal titles: Super Productivity would otherwise parse `#tag`,
      // `30m`, `@date` and URLs out of them, and the title sync would then
      // copy the shortened title back. Older versions ignore the flag.
      const body: Record<string, string | boolean> = {
        title: input.title,
        isIgnoreShortSyntax: true,
      };
      if (input.parentId) body.parentId = input.parentId;
      else if (input.projectId) body.projectId = input.projectId;
      const res = await request('POST', '/tasks', body);
      if (!res.ok) return res;
      const task = toTaskSummary(res.value);
      return task ? { ok: true, value: task } : failure('error', 'Unexpected task shape');
    },

    getTask,

    /** Missing tasks (deleted or archived in Super Productivity), and ones that
     *  fail to load, are left out; a connection failure ends the batch. */
    async getTasks(taskIds: readonly string[]): Promise<SpResult<SpTaskSummary[]>> {
      const found: SpTaskSummary[] = [];
      const queue = [...new Set(taskIds)].slice(0, SP_MAX_BATCH_IDS);
      // A holder, not a `let`: the workers assign it from inside closures.
      const failed: { first: SpFailure | null } = { first: null };
      const worker = async (): Promise<void> => {
        for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
          const res = await getTask(id);
          if (res.ok) {
            // Summaries only: notes stay in Super Productivity.
            const { id: taskId, title, isDone, projectId, parentId } = res.value;
            found.push({ id: taskId, title, isDone, projectId, parentId });
          } else if (CONNECTION_FAILURES.has(res.reason)) {
            failed.first ??= res;
            queue.length = 0; // the app is down or the token is wrong: stop asking
          }
        }
      };
      await Promise.all(Array.from({ length: BATCH_CONCURRENCY }, worker));
      if (failed.first && found.length === 0) return failed.first;
      return { ok: true, value: found };
    },

    async renameTask(taskId: string, title: string): Promise<SpResult<null>> {
      const res = await request('PATCH', `/tasks/${encodeURIComponent(taskId)}`, {
        title,
        isIgnoreShortSyntax: true,
      });
      return res.ok ? { ok: true, value: null } : res;
    },

    /**
     * Take the task off Today when shouldLeaveSpToday says so. Resolves to
     * whether it was taken off; a task planned otherwise is left alone.
     */
    async removeFromToday(taskId: string): Promise<SpResult<boolean>> {
      return changeDueDay(taskId, (task, today) =>
        shouldLeaveSpToday(task, today) ? null : undefined,
      );
    },

    /** Plan the task for today when shouldPlanSpForToday says so. Resolves to whether it was planned now. */
    async planForToday(
      taskId: string,
      opts: { onlyIfUnplanned?: boolean; unlessLater?: boolean } = {},
    ): Promise<SpResult<boolean>> {
      return changeDueDay(taskId, (task, today) =>
        shouldPlanSpForToday(task, today, opts.onlyIfUnplanned, opts.unlessLater)
          ? today
          : undefined,
      );
    },

    /** Mark done and, given a note, append it to the task's notes. */
    async completeTask(taskId: string, note?: string): Promise<SpResult<null>> {
      if (note === undefined) {
        const res = await request('PATCH', `/tasks/${encodeURIComponent(taskId)}`, {
          isDone: true,
        });
        return res.ok ? { ok: true, value: null } : res;
      }
      const current = await getTask(taskId);
      if (!current.ok) return current;
      const res = await request('PATCH', `/tasks/${encodeURIComponent(taskId)}`, {
        isDone: true,
        notes: appendSpNote(current.value.notes, note),
      });
      return res.ok ? { ok: true, value: null } : res;
    },
  };
}
