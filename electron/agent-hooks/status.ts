/**
 * Agent-hook status contract shared by the main-process hook server and the
 * renderer store. Pure: no Node or Electron imports, so `src/` may import it.
 *
 * Only three wire states exist on purpose. "Idle" is never reported by a
 * hook — an agent is idle because it said `done`, or because its evidence
 * went stale. That keeps the hook layer free of the idle-vs-waiting guesswork
 * the terminal heuristics have to do.
 */

import { isPlanSteps, parseTodoWriteInput, type PlanStep } from '../shared/agent-plan.js';
import { parsePromptMenu } from '../shared/prompt-menu.js';

export type AgentHookStatusState = 'working' | 'waiting' | 'done';

/** What a `waiting` agent needs: a yes/no on a permission-style dialog, or
 *  answers to a structured question. The renderer uses this to tell an
 *  approval keystroke from a partial answer. */
export type AgentHookPrompt = 'permission' | 'question';

export interface AgentHookStatusUpdate {
  state: AgentHookStatusState;
  /** The originating hook event, e.g. `Stop` or `PreToolUse`. */
  event: string;
  prompt?: AgentHookPrompt;
  /** Tool in flight (`working`) or the tool a prompt is about (`waiting`). */
  toolName?: string;
  /** Claude's id for that tool call; lets a result be matched to the prompt it ends. */
  toolUseId?: string;
  /** The sub-agent that sent the event (Claude's `agent_id`); absent for the lead.
   *  Keeps one agent's tool activity from ending another agent's dialog. */
  subagentId?: string;
  /** Short human summary — a command, a file path, or the question asked. */
  detail?: string;
  /** Claude's final text for the turn; only present on turn boundaries. */
  lastAssistantMessage?: string;
  /** The lead's whole to-do list after a TodoWrite; event-only, never reduced into status. */
  todos?: PlanStep[];
  /** The shell command a failed tool call ran; event-only, like `todos`. */
  failedCommand?: string;
  /** A background sub-agent, workflow, shell command, or MCP tool call is still running, so the lead may sit at
   *  its prompt while `working`: Esc there interrupts nothing. */
  background?: boolean;
}

/** Posted by the main process to the renderer for every accepted hook event. */
export interface AgentHookEventPayload extends AgentHookStatusUpdate {
  agentId: string;
  taskId: string;
  /** Present on every production event; optional for legacy in-process callers. */
  launchId?: string;
  /** Ordered cache observation sequence, absent on the raw scheduling stream. */
  sequence?: number;
  /** Epoch ms when the main process received the event. */
  at: number;
}

const DETAIL_MAX_CHARS = 200;
const LAST_MESSAGE_MAX_CHARS = 2000;
/** Of a clipped final message, the opening kept; the rest of the room goes to its ending. */
const LAST_MESSAGE_HEAD_CHARS = 1200;
const ELIDED = ' … ';

/** Notification types that mean Claude is blocked on the human. */
const WAITING_NOTIFICATION_TYPES = new Set([
  'permission_prompt',
  // In a normal session this is the session's own dialog (auto mode, teammate
  // setup); only Claude's agent view sends it about another session.
  'agent_needs_input',
  'elicitation_dialog',
  'elicitation_url_dialog',
]);

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * The prompt that a `UserPromptSubmit` payload says the agent was sent, pasted text included.
 * shortcut: also reported when another hook of the user blocks the prompt, as no payload says so —
 * wait for the turn's first event if that ever matters.
 */
export function submittedPrompt(payload: unknown): string | undefined {
  const body = asRecord(payload);
  return body?.hook_event_name === 'UserPromptSubmit' ? asString(body.prompt) : undefined;
}

function clip(text: string | undefined, max: number): string | undefined {
  if (!text) return undefined;
  const single = text.replace(/\s+/g, ' ').trim();
  if (single.length === 0) return undefined;
  return single.length > max ? `${single.slice(0, max - 1)}…` : single;
}

/**
 * Like `clip`, but keeps the message's ending as well as its opening: a reply often
 * ends with the question it asks the user, and readers check for that question.
 */
function clipEnds(text: string | undefined): string | undefined {
  // Collapse whitespace first: the limit applies to the text as stored.
  const single = clip(text, Number.MAX_SAFE_INTEGER);
  if (!single || single.length <= LAST_MESSAGE_MAX_CHARS) return single;
  const tail = LAST_MESSAGE_MAX_CHARS - LAST_MESSAGE_HEAD_CHARS - ELIDED.length;
  return `${single.slice(0, LAST_MESSAGE_HEAD_CHARS).trimEnd()}${ELIDED}${single.slice(-tail).trimStart()}`;
}

/** Vendors spell the ask-the-user tool differently; compare without punctuation. */
const HOOK_STATES: ReadonlySet<string> = new Set<AgentHookStatusState>([
  'working',
  'waiting',
  'done',
]);

/** Shape check at the renderer's IPC boundary; the wire is trusted but not typed. */
export function isAgentHookEventPayload(value: unknown): value is AgentHookEventPayload {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.agentId === 'string' &&
    typeof v.taskId === 'string' &&
    typeof v.event === 'string' &&
    typeof v.at === 'number' &&
    typeof v.state === 'string' &&
    HOOK_STATES.has(v.state) &&
    Number.isFinite(v.at) &&
    (v.prompt === undefined || v.prompt === 'permission' || v.prompt === 'question') &&
    (v.background === undefined || typeof v.background === 'boolean') &&
    (v.todos === undefined || isPlanSteps(v.todos)) &&
    [
      'toolName',
      'toolUseId',
      'subagentId',
      'detail',
      'lastAssistantMessage',
      'failedCommand',
    ].every((key) => v[key] === undefined || typeof v[key] === 'string')
  );
}

/** ExitPlanMode blocks on "proceed with this plan?" exactly like a permission dialog. */
export function isPlanApprovalTool(toolName: string | undefined): boolean {
  return toolName?.replace(/[^a-z0-9]/gi, '').toLowerCase() === 'exitplanmode';
}

export function isAskUserQuestionTool(toolName: string | undefined): boolean {
  const normalized = toolName?.replace(/[^a-z0-9]/gi, '').toLowerCase();
  return normalized === 'askuserquestion' || normalized === 'requestuserinput';
}

/** The one field of a tool input a human recognises at a glance. */
function summarizeToolInput(toolInput: unknown): string | undefined {
  const input = asRecord(toolInput);
  if (!input) return undefined;
  for (const key of ['command', 'file_path', 'path', 'url', 'pattern', 'description', 'prompt']) {
    const value = asString(input[key]);
    if (value) return clip(value, DETAIL_MAX_CHARS);
  }
  return undefined;
}

const PLAN_MAX_STEPS = 30;
const PLAN_STEP_MAX_CHARS = 200;

/** What task context needs from a tool result: the lead's plan, or the
 *  command that just failed. Sub-agent events carry `agent_id`; their to-do
 *  lists and failures belong to them, not to the lead's plan. */
function toolResultContext(
  body: Record<string, unknown>,
  event: string,
  toolName: string | undefined,
): Pick<AgentHookStatusUpdate, 'todos' | 'failedCommand'> {
  if (body.agent_id !== undefined) return {};
  if (event === 'PostToolUseFailure' && toolName === 'Bash') {
    const failedCommand = clip(asString(asRecord(body.tool_input)?.command), DETAIL_MAX_CHARS);
    return failedCommand ? { failedCommand } : {};
  }
  if (event !== 'PostToolUse' || toolName !== 'TodoWrite') return {};
  const todos = parseTodoWriteInput(body.tool_input)
    ?.map((todo) => ({ ...todo, step: clip(todo.step, PLAN_STEP_MAX_CHARS) ?? '' }))
    .filter((todo) => todo.step)
    .slice(0, PLAN_MAX_STEPS);
  return todos ? { todos } : {};
}

/** Background shell commands still running as the turn ends. The subagent
 *  gate holds the lead `working` for most of them; servers never end, so for
 *  those the card only names them. */
function summarizeBackgroundShells(tasks: unknown): string | undefined {
  if (!Array.isArray(tasks)) return undefined;
  return describeShells(
    tasks.filter(
      (task) => asRecord(task)?.type === 'shell' && asRecord(task)?.status === 'running',
    ),
  );
}

/** The card's line for running background shells or MCP tool calls, e.g.
 *  `background: Run tests +1`. */
export function describeShells(shells: readonly unknown[]): string | undefined {
  if (shells.length === 0) return undefined;
  const first = asRecord(shells[0]);
  const name =
    asString(first?.description) ?? asString(first?.command) ?? asString(first?.tool) ?? 'command';
  const more = shells.length > 1 ? ` +${shells.length - 1}` : '';
  return clip(`background: ${name}${more}`, DETAIL_MAX_CHARS);
}

/** First question text of an AskUserQuestion input, if any. */
function summarizeQuestions(toolInput: unknown): string | undefined {
  const input = asRecord(toolInput);
  const questions = input?.questions;
  if (!Array.isArray(questions)) return undefined;
  const first = asRecord(questions[0]);
  return clip(asString(first?.question), DETAIL_MAX_CHARS);
}

/** The wait a question or plan-approval tool means, whichever of its
 *  PreToolUse and PermissionRequest reports it; undefined for other tools. */
function mapToolWait(
  event: string,
  body: Record<string, unknown>,
  toolName: string | undefined,
): AgentHookStatusUpdate | undefined {
  const toolUseId = asString(body.tool_use_id);
  if (isAskUserQuestionTool(toolName)) {
    const detail = summarizeQuestions(body.tool_input);
    return { state: 'waiting', event, toolName, toolUseId, detail, prompt: 'question' };
  }
  if (isPlanApprovalTool(toolName)) {
    const detail = 'Plan ready for approval';
    return { state: 'waiting', event, toolName, toolUseId, detail, prompt: 'permission' };
  }
  return undefined;
}

function mapPreToolUse(
  body: Record<string, unknown>,
  toolName: string | undefined,
): AgentHookStatusUpdate {
  const event = 'PreToolUse';
  return (
    mapToolWait(event, body, toolName) ?? {
      state: 'working',
      event,
      toolName,
      toolUseId: asString(body.tool_use_id),
      detail: summarizeToolInput(body.tool_input),
    }
  );
}

function mapNotification(body: Record<string, unknown>): AgentHookStatusUpdate | null {
  const event = 'Notification';
  const type = asString(body.notification_type);
  if (type === 'idle_prompt') return { state: 'done', event };
  if (!type || !WAITING_NOTIFICATION_TYPES.has(type)) return null;
  const detail = clip(asString(body.message), DETAIL_MAX_CHARS);
  if (type === 'permission_prompt')
    return { state: 'waiting', event, detail, prompt: 'permission' };
  return { state: 'waiting', event, detail };
}

/**
 * Map a raw Claude Code hook payload (the JSON Claude writes to the hook's
 * stdin) to a status update, or null when the event says nothing about
 * working/waiting/done.
 */
export function mapClaudeHookPayload(payload: unknown): AgentHookStatusUpdate | null {
  const body = asRecord(payload);
  const event = asString(body?.hook_event_name);
  if (!body || !event) return null;
  const update = mapClaudeEvent(body, event);
  const subagentId = asString(body.agent_id);
  return update && subagentId ? { ...update, subagentId } : update;
}

function mapClaudeEvent(
  body: Record<string, unknown>,
  event: string,
): AgentHookStatusUpdate | null {
  const toolName = asString(body.tool_name);
  const toolUseId = asString(body.tool_use_id);

  switch (event) {
    case 'SessionStart':
      // Compaction restarts the session mid-turn; the agent is still working.
      return body.source === 'compact' ? null : { state: 'done', event };
    case 'UserPromptSubmit':
      return { state: 'working', event };
    case 'PreToolUse':
      return mapPreToolUse(body, toolName);
    case 'PostToolUse':
    case 'PostToolUseFailure':
      // Esc kills the running tool and ends the turn without a `Stop`. This report
      // is the only sign, and it lands so fast it cancels the guess made from the key.
      if (body.is_interrupt === true && body.agent_id === undefined)
        return { state: 'done', event: 'Interrupt', detail: 'Interrupted' };
      return { state: 'working', event, toolUseId, ...toolResultContext(body, event, toolName) };
    case 'PermissionRequest': {
      // Claude asks this for AskUserQuestion too; that must stay a question, not an approval.
      const wait = mapToolWait(event, body, toolName);
      if (wait) return wait;
      const detail = summarizeToolInput(body.tool_input);
      return { state: 'waiting', event, toolName, toolUseId, detail, prompt: 'permission' };
    }
    case 'Notification':
      return mapNotification(body);
    case 'Stop':
    case 'StopFailure': {
      const detail =
        event === 'StopFailure'
          ? clip(
              [asString(body.error), asString(body.error_details)].filter(Boolean).join(': '),
              DETAIL_MAX_CHARS,
            )
          : summarizeBackgroundShells(body.background_tasks);
      return {
        state: 'done',
        event,
        ...(event === 'StopFailure' || detail ? { detail } : {}),
        lastAssistantMessage: clipEnds(asString(body.last_assistant_message)),
      };
    }
    default:
      return null;
  }
}

export const AGENT_HOOK_STALE_MS = 30 * 60_000;

export interface ActivityEvidence {
  agentId: string;
  /** Unknown for restored/chat processes that have no live PTY identity. */
  launchId?: string;
  source: 'hook' | 'terminal' | 'process';
  activity: 'working' | 'waiting' | 'ready' | 'turn_finished' | 'unknown';
  event: string;
  observedAt?: number;
  since?: number;
  prompt?: AgentHookPrompt;
  detail?: string;
  freshness: 'current' | 'stale' | 'unknown';
}

export interface ReducedAgentHookStatus extends AgentHookStatusUpdate {
  since: number;
  updatedAt: number;
}

const ENTER_KEYS = new Set(['\r', '\n', '\r\n', '\x1b[13u', '\x1b[13;1u']);
// Codex also accepts a letter for yes or to remember the approval for this tool.
const CODEX_PERMISSION_KEYS: ReadonlyMap<string, string> = new Map([
  ['Bash', 'yp'],
  ['apply_patch', 'ya'],
]);
// eslint-disable-next-line no-control-regex -- left mouse button released at a terminal cell
const LEFT_CLICK_RELEASE = /^\x1b\[<0;\d+;(\d+)m$/;
const CURSOR_OPTION_LINE = /^\s*[❯›]\s*\d+\.\s/;

/** A permission key is conclusive on its own or needs the menu drawn when it was pressed.
 * A program reporting its dialog over OSC also reports when the dialog closes. */
export function terminalPermissionAnswer(
  status: AgentHookStatusUpdate,
  data: string,
  codex: boolean,
): boolean | ((screen: string) => boolean) {
  if (
    status.state !== 'waiting' ||
    status.prompt !== 'permission' ||
    status.event === 'ProgramStatus'
  )
    return false;
  if (ENTER_KEYS.has(data)) return true;
  if (/^[1-9]$/.test(data))
    return (screen) =>
      parsePromptMenu(screen)?.options.some((option) => option.key === data && !option.typed) ===
      true;
  if (
    codex &&
    data.length === 1 &&
    (CODEX_PERMISSION_KEYS.get(status.toolName ?? '') ?? 'y').includes(data)
  )
    return true;
  const row = LEFT_CLICK_RELEASE.exec(data)?.[1];
  return row === undefined
    ? false
    : (screen) => CURSOR_OPTION_LINE.test(screen.split('\n')[Number(row) - 1] ?? '');
}

const TOOL_ACTIVITY: ReadonlySet<string> = new Set([
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
]);

/** Tool activity that must not dismiss a standing human prompt: another
 *  agent's (lead or sub-agent), or a parallel sibling's result. */
function isUnrelatedToolActivity(
  previous: AgentHookStatusUpdate,
  event: AgentHookStatusUpdate,
): boolean {
  if (previous.state !== 'waiting' || event.state !== 'working' || !TOOL_ACTIVITY.has(event.event))
    return false;
  // A wait tied to neither a call nor a sub-agent (a bare notification, or a
  // request no open call matched) has no known owner, so any agent may end it.
  const owned = previous.toolUseId !== undefined || previous.subagentId !== undefined;
  if (owned && event.subagentId !== previous.subagentId) return true;
  return (
    event.event !== 'PreToolUse' &&
    previous.toolUseId !== undefined &&
    event.toolUseId !== undefined &&
    previous.toolUseId !== event.toolUseId
  );
}

/** Other agents' tool activity and parallel sibling results do not dismiss a tool's human prompt. */
export function transitionAgentHookStatus(
  previous: ReducedAgentHookStatus | undefined,
  event: AgentHookStatusUpdate & { at: number },
): ReducedAgentHookStatus {
  if (previous && isUnrelatedToolActivity(previous, event)) return previous;
  // Claude's idle reminder re-reports a finished turn. After a failed turn it
  // says nothing new, and the failure must stay visible until a new turn starts.
  if (previous?.event === 'StopFailure' && event.state === 'done' && event.event === 'Notification')
    return previous;
  const sameState = previous?.state === event.state;
  const finished = (name: string) => name === 'Stop' || name === 'StopFailure';
  const sameActivity =
    sameState && (event.state !== 'done' || finished(previous.event) === finished(event.event));
  // A wait that names no call of its own is about the dialog already open if it
  // comes from the same agent, or is a notification, which may name no agent.
  // A request without `agent_id` is the lead's, so it never inherits a sub-agent's dialog.
  const sameCall =
    sameState &&
    event.state === 'waiting' &&
    event.toolUseId === undefined &&
    (event.subagentId === previous.subagentId ||
      (event.subagentId === undefined && event.event === 'Notification'));
  // Claude's permission notification is generic. It must not turn an open
  // question into an approval, which Enter or a digit would then answer.
  const keepsQuestion =
    sameCall && event.event === 'Notification' && previous.prompt === 'question';
  return {
    state: event.state,
    event: event.event,
    since: sameActivity ? previous.since : event.at,
    updatedAt: event.at,
    toolName: event.toolName,
    toolUseId: sameCall ? previous.toolUseId : event.toolUseId,
    subagentId: sameCall ? previous.subagentId : event.subagentId,
    prompt: keepsQuestion
      ? previous.prompt
      : (event.prompt ?? (sameState && event.state === 'waiting' ? previous.prompt : undefined)),
    detail: keepsQuestion
      ? previous.detail
      : (event.detail ?? (sameState && event.state === 'done' ? previous.detail : undefined)),
    lastAssistantMessage:
      event.lastAssistantMessage ??
      (sameState && event.state === 'done' ? previous.lastAssistantMessage : undefined),
    ...(event.background ? { background: true } : {}),
  };
}

export function activityEvidenceFromHook(
  agentId: string,
  launchId: string | undefined,
  status: ReducedAgentHookStatus,
  now = Date.now(),
  source: 'hook' | 'terminal' = 'hook',
): ActivityEvidence {
  const finished = status.event === 'Stop' || status.event === 'StopFailure';
  return {
    agentId,
    launchId,
    source,
    activity: status.state === 'done' ? (finished ? 'turn_finished' : 'ready') : status.state,
    event: status.event,
    observedAt: status.updatedAt,
    since: status.since,
    prompt: status.prompt,
    detail: status.detail,
    // A waiting agent is silent until answered, so only `working` goes stale.
    freshness:
      status.state === 'working' && now - status.updatedAt >= AGENT_HOOK_STALE_MS
        ? 'stale'
        : 'current',
  };
}

export type AgentActivityObservation =
  | {
      kind: 'launch' | 'retired' | 'invalidated';
      agentId: string;
      taskId: string;
      launchId: string;
      sequence: number;
      at: number;
      reportsPrompts?: boolean;
    }
  | (AgentHookEventPayload & {
      kind: 'hook' | 'terminal';
      launchId: string;
      sequence: number;
      since: number;
      /** This launch has hooks that report the text of each prompt it is sent. */
      reportsPrompts?: boolean;
    });

export interface AgentActivitySnapshot {
  sequence: number;
  observations: AgentActivityObservation[];
}

export function isAgentActivityObservation(value: unknown): value is AgentActivityObservation {
  const v = asRecord(value);
  if (
    !v ||
    typeof v.agentId !== 'string' ||
    typeof v.taskId !== 'string' ||
    typeof v.launchId !== 'string' ||
    !v.launchId ||
    typeof v.at !== 'number' ||
    !Number.isFinite(v.at) ||
    typeof v.sequence !== 'number' ||
    !Number.isSafeInteger(v.sequence) ||
    v.sequence < 0
  )
    return false;
  if (v.kind === 'hook' || v.kind === 'terminal')
    return isAgentHookEventPayload(v) && typeof v.since === 'number' && Number.isFinite(v.since);
  return v.kind === 'launch' || v.kind === 'retired' || v.kind === 'invalidated';
}

export function isAgentActivitySnapshot(value: unknown): value is AgentActivitySnapshot {
  const v = asRecord(value);
  const watermark = v?.sequence;
  return (
    !!v &&
    typeof watermark === 'number' &&
    Number.isSafeInteger(watermark) &&
    watermark >= 0 &&
    Array.isArray(v.observations) &&
    v.observations.every(
      (observation: unknown) =>
        isAgentActivityObservation(observation) && observation.sequence <= watermark,
    )
  );
}
