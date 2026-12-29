import { randomUUID } from 'crypto';
import { chatLookupForSession } from '../chat/peer-sessions.js';
import type { AgentChat } from '../chat/types.js';
import type { ConsultRun } from '../ipc/ask-code.js';
import {
  CONSULT_LIMITS,
  type ConsultAgent,
  type ConsultCanceller,
  type ConsultView,
  consultNoticeText,
} from '../shared/consult.js';
import { stripAnsi } from '../shared/prompt-detect.js';
import { CLOSING_RUN_MESSAGE } from '../shared/verification-run.js';

/** Where a consult runs, as the renderer resolves it; it refuses when consults are off. */
export interface ConsultContext {
  cwd: string;
  projectId?: string;
  envFile?: string;
  /** Who answers instead of the agent asked for: Project chat's strategist. */
  provider?: ConsultAgent;
  /** Validated CLI model and level; the CLI's own defaults when unset. */
  model?: string;
  effort?: string;
}

export interface ConsultDeps {
  run: (run: ConsultRun, send: (msg: unknown) => void) => void;
  cancel: (requestId: string) => void;
  resolve: (taskId: string, agent: ConsultAgent) => Promise<ConsultContext>;
  /** Whether a coordinator is closing the task; the renderer learns of that only at the end. */
  isTaskClosing: (taskId: string) => boolean;
  changed: (taskId: string, consults: ConsultView[]) => void;
  newId?: () => string;
  now?: () => number;
}

export interface ConsultCaller {
  taskId: string;
  agentId: string;
  signal?: AbortSignal;
  /** After a wait the agent ID may belong to another session. */
  assertCurrent?: () => void;
}

export interface PendingNotice {
  agentId: string;
  text: string;
  /** A close stops the asking agent too; one the user restarts is still to be told. */
  outlivesSession: boolean;
  lookupChat?: () => AgentChat | undefined;
  readySince?: { since: number; seen: number };
}

interface ConsultRecord extends ConsultView {
  requestId: string;
  /** The agent the caller named; `agent` is who answers, which Project chat may change. */
  asked: ConsultAgent;
  errorText: string;
  lookupChat?: () => AgentChat | undefined;
  pending?: PendingNotice;
  waiters: Set<() => void>;
}

export class ConsultError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

/** What the asking agent reads as the reason. */
const CANCELLED: Record<ConsultCanceller, string> = {
  agent: 'Cancelled.',
  user: 'Cancelled by the user.',
  close: 'Cancelled because the task was being closed.',
};

const REQUEST_ID = /^[A-Za-z0-9_-]{1,128}$/;

function parseStart(input: Record<string, unknown>): {
  agent: ConsultAgent;
  question: string;
  requestId: string;
} {
  const { agent, question, requestId } = input;
  if (agent !== 'claude' && agent !== 'codex')
    throw new ConsultError("agent must be 'claude' or 'codex'.");
  if (typeof question !== 'string' || !question.trim())
    throw new ConsultError('question must be a non-empty string.');
  if (question.length > CONSULT_LIMITS.questionChars)
    throw new ConsultError(`question is longer than ${CONSULT_LIMITS.questionChars} characters.`);
  if (typeof requestId !== 'string' || !REQUEST_ID.test(requestId))
    throw new ConsultError('requestId must be 1-128 letters, digits, - or _.');
  return { agent, question, requestId };
}

/**
 * Consults one agent asks another: records, caps and the runs behind them. State comes
 * from the run alone (exit code, output, timeout), never from what an agent reports.
 * Records live in memory; an app restart forgets them, as it ends the runs.
 */
export class ConsultService {
  private readonly records = new Map<string, ConsultRecord>();

  constructor(private readonly deps: ConsultDeps) {}

  async start(
    caller: ConsultCaller,
    input: Record<string, unknown>,
  ): Promise<{ consultId: string; state: ConsultView['state'] }> {
    const { agent, question, requestId } = parseStart(input);
    const existing = [...this.records.values()].find(
      (r) => r.taskId === caller.taskId && r.requestId === requestId,
    );
    if (existing) {
      // A retried call reads the first call's consult instead of starting another.
      if (existing.asked !== agent || existing.question !== question)
        throw new ConsultError('This requestId was already used for a different consult.', 409);
      return { consultId: existing.id, state: existing.state };
    }
    if (this.deps.isTaskClosing(caller.taskId)) throw new ConsultError(CLOSING_RUN_MESSAGE, 409);
    this.assertCapacity(caller.taskId);
    const record: ConsultRecord = {
      id: this.deps.newId?.() ?? randomUUID(),
      taskId: caller.taskId,
      callerAgentId: caller.agentId,
      lookupChat: chatLookupForSession(caller.agentId),
      agent,
      asked: agent,
      question,
      requestId,
      state: 'running',
      startedAt: this.now(),
      notice: 'none',
      errorText: '',
      waiters: new Set(),
    };
    // Reserved before resolving, so a concurrent retry finds it and caps count it.
    this.records.set(record.id, record);
    try {
      const context = await this.deps.resolve(caller.taskId, agent);
      // The task may have closed while the renderer answered; nothing would cancel a run then.
      if (this.records.get(record.id) !== record)
        throw new ConsultError('This task was closed.', 410);
      if (record.state !== 'running') return { consultId: record.id, state: record.state };
      record.agent = context.provider ?? agent;
      this.deps.run(
        {
          requestId: record.id,
          taskId: caller.taskId,
          prompt: question,
          ...context,
          provider: record.agent,
        },
        (msg) => this.onMessage(record, msg),
      );
    } catch (error) {
      this.forget(record);
      throw error instanceof ConsultError
        ? error
        : new ConsultError(error instanceof Error ? error.message : String(error), 403);
    }
    this.prune(caller.taskId);
    this.emit(caller.taskId);
    return { consultId: record.id, state: record.state };
  }

  async result(
    { taskId, agentId, signal, assertCurrent }: ConsultCaller,
    consultId: unknown,
    waitMs: unknown = 0,
  ): Promise<Omit<ConsultView, 'taskId' | 'callerAgentId' | 'question'>> {
    const r = this.find(taskId, consultId);
    if (
      typeof waitMs !== 'number' ||
      !Number.isInteger(waitMs) ||
      waitMs < 0 ||
      waitMs > CONSULT_LIMITS.waitMs
    )
      throw new ConsultError(`waitMs must be an integer from 0 to ${CONSULT_LIMITS.waitMs}.`);
    signal?.throwIfAborted();
    const waited = waitMs > 0 && r.state === 'running';
    if (waited) {
      await new Promise<void>((resolve) => {
        const wake = () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', wake);
          r.waiters.delete(wake);
          resolve();
        };
        const timer = setTimeout(wake, waitMs);
        r.waiters.add(wake);
        signal?.addEventListener('abort', wake, { once: true });
      });
      // A disconnected reader must leave the notice for the caller's next turn.
      signal?.throwIfAborted();
      assertCurrent?.();
      if (this.records.get(r.id) !== r)
        throw new ConsultError('No such consult in this task.', 404);
    }
    // Closing also stops the caller. A wait ended by that close can resolve before the
    // socket disconnects. Keep the notice for a restarted agent if the task stays.
    const stopping = r.cancelledBy === 'close' && (waited || this.deps.isTaskClosing(taskId));
    if (r.callerAgentId === agentId && !stopping) this.setNotice(r.id, 'none');
    return {
      id: r.id,
      agent: r.agent,
      state: r.state,
      startedAt: r.startedAt,
      endedAt: r.endedAt,
      answer: r.answer,
      error: r.error,
      notice: r.notice,
    };
  }

  /** Tells the asking agent, unless it cancelled its own consult. */
  cancel(taskId: string, consultId: unknown, by: ConsultCanceller): ConsultView['state'] {
    const r = this.find(taskId, consultId);
    if (r.state !== 'running') return r.state;
    r.cancelledBy = by;
    this.finish(r, 'cancelled', CANCELLED[by]);
    if (by === 'agent') r.notice = 'none';
    this.deps.cancel(r.id);
    this.emit(taskId);
    return r.state;
  }

  /** A close begins, which deletes the folder the runs work in: stop them. The consults stay
   *  until `closeTask`, so that the agent of a task that is kept after all learns of it. */
  cancelForClose(taskId: string): void {
    for (const r of [...this.records.values()])
      if (r.taskId === taskId) this.cancel(taskId, r.id, 'close');
  }

  /** The task closed: stop its runs and forget its consults. */
  closeTask(taskId: string): void {
    for (const r of [...this.records.values()]) {
      if (r.taskId !== taskId) continue;
      if (r.state === 'running') this.deps.cancel(r.id);
      this.forget(r);
    }
    this.emit(taskId);
  }

  list(taskId: string): ConsultView[] {
    return [...this.records.values()]
      .filter((r) => r.taskId === taskId)
      .map(
        ({
          requestId: _requestId,
          errorText: _errorText,
          asked: _asked,
          lookupChat: _lookupChat,
          pending: _pending,
          waiters: _waiters,
          ...view
        }) => view,
      );
  }

  /** The notice line to type into the asking agent, or null when none is due. */
  pendingNotice(consultId: string): PendingNotice | null {
    const r = this.records.get(consultId);
    if (!r || r.notice !== 'pending') return null;
    // An agent that the close is stopping may still show its prompt, and would take the notice
    // with it.
    if (this.deps.isTaskClosing(r.taskId)) {
      r.pending = undefined;
      return null;
    }
    // The readiness streak belongs to the notice. Polling can stop at any
    // point when a task closes or this consult falls out of the history.
    r.pending ??= {
      agentId: r.callerAgentId,
      text: consultNoticeText(r),
      outlivesSession: r.cancelledBy === 'close',
      lookupChat: r.lookupChat,
    };
    return r.pending;
  }

  /** After paste, a read must not strand the notice in the prompt. Closing still stops Enter. */
  canSubmitNotice(consultId: string): boolean {
    const r = this.records.get(consultId);
    return !!r && !this.deps.isTaskClosing(r.taskId);
  }

  setNotice(consultId: string, notice: 'none' | 'delivered' | 'dropped' | 'failed'): void {
    const r = this.records.get(consultId);
    if (!r || r.notice !== 'pending') return;
    r.notice = notice;
    r.lookupChat = undefined;
    r.pending = undefined;
    this.emit(r.taskId);
  }

  private onMessage(r: ConsultRecord, msg: unknown): void {
    if (r.state !== 'running' || typeof msg !== 'object' || msg === null) return;
    const { type, text, exitCode } = msg as { type?: unknown; text?: unknown; exitCode?: unknown };
    if (type === 'chunk' && typeof text === 'string') {
      r.answer = ((r.answer ?? '') + text).slice(0, CONSULT_LIMITS.answerChars);
    } else if (type === 'error' && typeof text === 'string') {
      r.errorText = (r.errorText + text).slice(-CONSULT_LIMITS.errorChars);
    } else if (type === 'done') {
      const answered = exitCode === 0 && !!r.answer?.trim();
      if (answered) this.finish(r, 'answered');
      else this.finish(r, 'failed', this.failureReason(r, exitCode));
      this.emit(r.taskId);
    }
  }

  private failureReason(r: ConsultRecord, exitCode: unknown): string {
    const stderr = errorReason(r.errorText);
    if (stderr) return stderr;
    // Claude's print mode writes failures such as a bad login to stdout as one line, so with
    // nothing on stderr that line is the reason. Longer output is a cut-off answer, and
    // Codex's stdout is always its answer: both stay readable as output.
    const output = r.answer?.trim() ?? '';
    if (exitCode !== 0 && r.agent === 'claude' && output && !output.includes('\n')) {
      r.answer = undefined;
      return output.slice(0, CONSULT_LIMITS.reasonChars);
    }
    return exitCode === 0
      ? 'The agent returned no answer.'
      : `The agent exited with code ${String(exitCode)}.`;
  }

  private finish(r: ConsultRecord, state: 'answered' | 'failed' | 'cancelled', error?: string) {
    if (r.cancelledBy !== 'close') r.lookupChat = undefined;
    r.state = state;
    r.endedAt = this.now();
    r.error = error;
    if (state !== 'answered') r.answer = r.answer?.trim() ? r.answer : undefined;
    r.notice = 'pending';
    for (const wake of r.waiters) wake();
  }

  private forget(r: ConsultRecord): void {
    this.records.delete(r.id);
    for (const wake of r.waiters) wake();
  }

  private assertCapacity(taskId: string): void {
    const running = [...this.records.values()].filter((r) => r.state === 'running');
    if (running.filter((r) => r.taskId === taskId).length >= CONSULT_LIMITS.runningPerTask)
      throw new ConsultError(
        `This task already has ${CONSULT_LIMITS.runningPerTask} consults running. Wait for one to finish or cancel it.`,
        429,
      );
    if (running.length >= CONSULT_LIMITS.runningTotal)
      throw new ConsultError(
        `${CONSULT_LIMITS.runningTotal} consults are already running in Parallel Code. Try again later.`,
        429,
      );
  }

  private find(taskId: string, consultId: unknown): ConsultRecord {
    const r = typeof consultId === 'string' ? this.records.get(consultId) : undefined;
    // Another task's consult reads as missing, so ids cannot be probed across tasks.
    if (!r || r.taskId !== taskId) throw new ConsultError('No such consult in this task.', 404);
    return r;
  }

  /** Keeps the newest finished consults per task; running ones always stay. */
  private prune(taskId: string): void {
    const finished = [...this.records.values()].filter(
      (r) => r.taskId === taskId && r.state !== 'running',
    );
    for (const r of finished.slice(0, Math.max(0, finished.length - CONSULT_LIMITS.keptPerTask)))
      this.forget(r);
  }

  private emit(taskId: string): void {
    this.deps.changed(taskId, this.list(taskId));
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }
}

/** A line of the user's config that a CLI quotes below its error: `1 | model = = "x"`. */
const QUOTED_LINE = /^\s*(?:\d+\s*)?\|/;
/** A value from there that the error names: `invalid type: string "x", expected a map`. */
const NAMED_VALUE = /\b(invalid (?:type|value): string )"(?:[^"\\]|\\.)*"/g;

/**
 * CLIs end a failure with its reason; earlier lines are progress and warnings. A reason that
 * starts with "error" can go on for several lines, any other is the last line. Quoted config
 * is left out: it can hold a token, and the agent that asked is told the reason.
 */
function errorReason(text: string): string {
  // Forced colours put a code in front of "error".
  const lines = stripAnsi(text)
    .replace(NAMED_VALUE, '$1"…"')
    .split('\n')
    .filter((line) => line.trim() && !QUOTED_LINE.test(line));
  // -1 when no line starts with it, which leaves the last one.
  const start = lines.map((line) => /^error/i.test(line)).lastIndexOf(true);
  const reason = lines.slice(start).join(' ').replace(/\s+/g, ' ').trim();
  return reason.slice(0, CONSULT_LIMITS.reasonChars);
}
