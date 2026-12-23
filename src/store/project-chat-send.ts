// What the app sends to Project chat on its own: task reports, scheduled
// prompts and the user's messages from a paired phone. Each waits in the project's outbox, saved with the project, until
// Project chat can take it: its pane is mounted (a session nothing renders
// cannot be read for readiness), its agent runs and looks idle, and nothing of
// the user's or of another automatic sender waits at its input. One item goes
// out per turn, oldest first: sending marks the agent busy, so the next waits
// for that turn to end.

import { batch, createSignal } from 'solid-js';
import type { AgentChatState } from '../../electron/shared/agent-chat-types';
import { kanbanAgentTaskId } from '../../electron/shared/project-page-agents';
import type { RemoteProjectChatSendResult } from '../../electron/remote/protocol';
import { taskAgentOpensSessionPicker } from '../lib/agent-args';
import { errMessage, warn } from '../lib/log';
import {
  addToOutbox,
  mergeReports,
  outboxItemText,
  PROJECT_CHAT_OUTBOX_LIMITS,
  type ProjectChatOutboxItem,
  type TaskReport,
  type TaskReportsOptions,
} from '../lib/project-chat-outbox';
import { projectSetupText } from '../lib/project-setup';
import { projectChatSettingOn } from '../lib/project-chat';
import { isAgentChat, leadChatState } from './agent-chat';
import { isAgentSuspended } from './agent-suspend';
import { setStore, store } from './core';
import { composerInputBlocker } from './delegation';
import { projectChatDecision } from './project-chat-decision';
import { AgentInputBusyError, sendPrompt } from './tasks';
import { getAgentOutputTail, isAgentIdle, isAgentSettled } from './taskStatus';

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** An outbox item before it is queued; `sendToProjectChat` adds the rest. */
export type NewProjectChatItem = DistributiveOmit<ProjectChatOutboxItem, 'id' | 'createdAt'>;

/** How long a project waits after a failed send before trying again. */
export const PROJECT_CHAT_RETRY_MS = 10_000;
const FLUSH_INTERVAL_MS = 1_000;

const [rendered, setRendered] = createSignal<ReadonlyMap<string, number>>(new Map());

/**
 * The mounted pane keeps the session and its composer state up to date.
 * The returned function releases it on unmount.
 */
export function markProjectChatRendered(projectId: string): () => void {
  setRendered((counts) => new Map(counts).set(projectId, (counts.get(projectId) ?? 0) + 1));
  let released = false;
  return () => {
    if (released) return;
    released = true;
    setRendered((counts) => {
      const next = new Map(counts);
      const count = (next.get(projectId) ?? 1) - 1;
      if (count > 0) next.set(projectId, count);
      else next.delete(projectId);
      return next;
    });
  };
}

export function projectChatRendered(projectId: string): boolean {
  return (rendered().get(projectId) ?? 0) > 0;
}

// Projects whose Project chat writes a handover note before a fresh start: what
// is sent meanwhile would end that turn's reply, or go to a session about to end.
const held = new Set<string>();

/** Keeps automatic messages from Project chat until the returned function is called. */
export function holdProjectChatOutbox(projectId: string): () => void {
  held.add(projectId);
  return () => held.delete(projectId);
}

// Per project: the chat error the user wrote past from a phone. An error holds what
// the app sends on its own until the user sends a message by hand. From a phone that
// message goes through the outbox too, so the error must not hold it there.
const writtenPast = new Map<string, string>();

/** Tells an error from the same words after a later turn. */
function chatErrorId(state: AgentChatState): string | undefined {
  return state.error && `${state.startedAt} ${state.error}`;
}

/** Why Project chat cannot take an automatic message now, or null when it can. */
export function projectChatBlocker(projectId: string, now = Date.now()): string | null {
  if (!projectChatRendered(projectId)) return 'Project chat is not open';
  if (held.has(projectId)) return 'Project chat is writing a handover note';
  const task = store.tasks[kanbanAgentTaskId(projectId)];
  const agentId = task?.agentIds[0];
  const agent = agentId ? store.agents[agentId] : undefined;
  if (!task || !agentId || agent?.status !== 'running') return 'Project chat is not running';
  if (isAgentSuspended(agent)) return 'Project chat is suspended';
  if (task.delegationPaused) return 'Project chat is paused';
  if (isAgentChat(task, agentId)) {
    // A native chat never produces PTY output, even on resume.
    const state = agent.chatState;
    if (!state || state.status === 'starting') return 'Project chat is starting';
    if (state.status === 'closed') return 'Project chat is disconnected';
    if (state.requests.length) return 'Project chat is waiting for an answer';
    if (state.error && writtenPast.get(projectId) !== chatErrorId(state))
      return 'Project chat needs attention after an error';
  } else {
    // A terminal resume without a known session can open a picker.
    if (
      agent.def &&
      taskAgentOpensSessionPicker(
        agent.def,
        task,
        agent.resumed,
        agent.id,
        task.agentSessionIds?.[agentId],
      )
    )
      return 'Project chat shows a session picker';
    if (!getAgentOutputTail(agentId).trim()) return 'Project chat is starting';
  }
  if (!isAgentIdle(agentId)) return 'Project chat is working';
  if (!isAgentSettled(agentId)) return 'Project chat is waiting for an answer';
  return composerInputBlocker(task, true, now);
}

// Per project: the item a send is writing now, and when a failed send may retry.
const delivering = new Map<string, string>();
const retryAt = new Map<string, number>();
// Per project: the item being written that went out as it arrived, so it never waited.
const straightOut = new Map<string, string>();

function projectIndex(projectId: string): number {
  return store.projects.findIndex((p) => p.id === projectId);
}

/** How Project chat may act on reports, read from the project's settings when the text is made. */
export function taskReportsOptions(projectId: string): TaskReportsOptions {
  const settings = store.projects.find((p) => p.id === projectId)?.projectChat;
  return { answerQuestions: projectChatSettingOn(settings, 'answerTaskQuestions') };
}

/** An item's message, made when it is sent: settings and schedules may change while it waits. */
function itemText(projectId: string, item: ProjectChatOutboxItem): string {
  if (item.kind !== 'setup') return outboxItemText(item, taskReportsOptions(projectId));
  return projectSetupText(store.projects.find((p) => p.id === projectId)?.schedules ?? []);
}

export function projectChatOutbox(projectId: string): readonly ProjectChatOutboxItem[] {
  return store.projects.find((p) => p.id === projectId)?.projectChatOutbox ?? [];
}

function setOutbox(projectId: string, items: ProjectChatOutboxItem[]): void {
  const index = projectIndex(projectId);
  if (index < 0) return;
  // Set from the project: at its own path the array would be merged item by item.
  setStore('projects', index, { projectChatOutbox: items.length ? items : undefined });
}

/** Takes an item out of the outbox, sent or discarded by the user. */
export function discardFromOutbox(projectId: string, itemId: string): void {
  const items = projectChatOutbox(projectId);
  if (items.some((item) => item.id === itemId))
    setOutbox(
      projectId,
      items.filter((item) => item.id !== itemId),
    );
}

/**
 * Takes the report batches out of the outbox, merged, for a fresh session's
 * brief; scheduled prompts stay for the new session. Not while one is being sent.
 */
export function takeOutboxReports(projectId: string): TaskReport[] {
  if (delivering.has(projectId)) return [];
  const items = projectChatOutbox(projectId);
  let reports: TaskReport[] = [];
  for (const item of items)
    if (item.kind === 'reports') reports = mergeReports(reports, item.reports);
  if (reports.length)
    setOutbox(
      projectId,
      items.filter((item) => item.kind !== 'reports'),
    );
  return reports;
}

/** Whether an outbox item is being written to Project chat now. */
export function projectChatDelivering(projectId: string): boolean {
  return delivering.has(projectId);
}

/** What waits for Project chat or for the user: outbox items and a staged report batch. */
export function projectChatWaitingCount(projectId: string): number {
  const project = store.projects.find((p) => p.id === projectId);
  return (project?.projectChatOutbox?.length ?? 0) + (project?.projectChatReports ? 1 : 0);
}

// Reports or a project setup would start a turn and clear a flagged decision
// before the user answered it; the user's own words (from the phone or scheduled)
// may be that answer, so they go out, together with anything queued ahead of them.
/** Whether the outbox waits for the user to answer a decision Project chat flagged. */
export function outboxWaitsForDecision(projectId: string): boolean {
  return (
    !!projectChatDecision(kanbanAgentTaskId(projectId)) &&
    projectChatOutbox(projectId).every((item) => item.kind === 'reports' || item.kind === 'setup')
  );
}

function flushProject(projectId: string): void {
  const now = Date.now();
  if (delivering.has(projectId) || (retryAt.get(projectId) ?? 0) > now) return;
  const item = projectChatOutbox(projectId)[0];
  if (!item || projectChatBlocker(projectId, now) || outboxWaitsForDecision(projectId)) return;
  const taskId = kanbanAgentTaskId(projectId);
  const agentId = store.tasks[taskId]?.agentIds[0];
  if (!agentId) return;
  const generation = store.agents[agentId]?.generation;
  delivering.set(projectId, item.id);
  // Reports and a setup are the app's own text; a scheduled prompt is the user's, sent as typed.
  sendPrompt(taskId, agentId, itemText(projectId, item), {
    appPrompt: item.kind === 'reports' || item.kind === 'setup',
    canSend: () =>
      projectChatOutbox(projectId)[0]?.id === item.id &&
      store.tasks[taskId]?.agentIds[0] === agentId &&
      store.agents[agentId]?.generation === generation &&
      !projectChatBlocker(projectId) &&
      !outboxWaitsForDecision(projectId),
  })
    .then(() => {
      retryAt.delete(projectId);
      discardFromOutbox(projectId, item.id);
    })
    .catch((err: unknown) => {
      if (err instanceof AgentInputBusyError) return; // Check again on the next tick.
      retryAt.set(projectId, Date.now() + PROJECT_CHAT_RETRY_MS);
      warn('project-chat', 'Could not send to Project chat', {
        projectId,
        kind: item.kind,
        error: errMessage(err),
      });
    })
    .finally(() => {
      delivering.delete(projectId);
      straightOut.delete(projectId);
    });
}

/** Why nothing more can join a project's outbox: it holds as much as it keeps. */
export const PROJECT_CHAT_OUTBOX_FULL = `${PROJECT_CHAT_OUTBOX_LIMITS.items} messages already wait for Project chat.`;

/** Whether a new item would find the project's outbox full; a report batch may still join one. */
export function projectChatOutboxFull(projectId: string): boolean {
  return projectChatOutbox(projectId).length >= PROJECT_CHAT_OUTBOX_LIMITS.items;
}

/**
 * Queues an item for Project chat and sends it at once when Project chat can
 * take it and nothing older waits. 'sending' when it is being written now,
 * 'waiting' when it waits in the outbox, 'full' when the outbox has no room
 * and nothing was queued.
 */
export function sendToProjectChat(
  projectId: string,
  item: NewProjectChatItem,
): 'sending' | 'waiting' | 'full' | null {
  if (projectIndex(projectId) < 0) return null;
  const queued = {
    ...item,
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
  } as ProjectChatOutboxItem;
  const outbox = addToOutbox(projectChatOutbox(projectId), queued, delivering.get(projectId));
  if (!outbox) return 'full';
  // One update, so phones never see an item that goes straight out as waiting.
  batch(() => {
    setOutbox(projectId, outbox);
    flushProject(projectId);
    if (delivering.get(projectId) === queued.id) straightOut.set(projectId, queued.id);
  });
  // Being written now only when it is all that is left: anything else in the
  // outbox is older (or the batch it joined) and goes first.
  const sending = delivering.get(projectId);
  const rest = projectChatOutbox(projectId).filter((entry) => entry.id !== sending);
  return sending !== undefined && rest.length === 0 ? 'sending' : 'waiting';
}

// The desktop's reasons, as a phone away from the desktop reads them.
const PHONE_REASONS: Record<string, string> = {
  'Project chat is not open':
    'Project chat is not open on your computer. Turn on Keep Project chat running there to reach it from your phone.',
  'Your draft in the task prompt is unsent':
    'A draft waits unsent in Project chat’s prompt box on your computer.',
  'Unsent input in the task terminal': 'Unsent input waits in Project chat’s terminal.',
  'Waiting for you to stop typing': 'You typed in Project chat on your computer a moment ago.',
  'A prefilled prompt is unsent': 'A prefilled prompt waits unsent in Project chat’s prompt box.',
  'Waiting for the task prompt to send first': 'Another message waits to go to Project chat first.',
  'Project chat needs attention after an error':
    'Project chat stopped on an error. Send it a message to go on.',
};

/** Why the outbox waits, as a phone puts it; undefined when it is about to send. */
function phoneWaitReason(projectId: string): string | undefined {
  const blocker = projectChatBlocker(projectId);
  if (blocker) return PHONE_REASONS[blocker] ?? `${blocker}.`;
  return outboxWaitsForDecision(projectId) ? 'Project chat is waiting for an answer.' : undefined;
}

/** What waits in the outbox and why, for the phones that list Project chat. */
export function projectChatWaitForPhones(projectId: string): {
  waiting?: number;
  waitReason?: string;
} {
  const writing = straightOut.get(projectId);
  const waiting = projectChatOutbox(projectId).filter((item) => item.id !== writing).length;
  if (!waiting) return {};
  const waitReason = phoneWaitReason(projectId);
  return { waiting, ...(waitReason && { waitReason }) };
}

const OLDER_FIRST = 'Older messages go to Project chat first.';

/**
 * Hands the user's message from a paired phone to Project chat, by the same
 * rules as everything else the app sends it, and says why it waits if it does.
 * With `onlyNow` it throws that reason instead of keeping the message.
 */
export function sendToProjectChatFromPhone(
  projectId: string,
  text: string,
  { onlyNow = false }: { onlyNow?: boolean } = {},
): RemoteProjectChatSendResult {
  const task = store.tasks[kanbanAgentTaskId(projectId)];
  const state = task && leadChatState(task);
  const error = state && chatErrorId(state);
  // Even when the message is refused below: what waits ahead of it must get through.
  if (error) writtenPast.set(projectId, error);
  if (onlyNow && (projectChatOutbox(projectId).length || projectChatBlocker(projectId)))
    throw new Error(`Not sent. ${phoneWaitReason(projectId) ?? OLDER_FIRST}`);
  const outcome = sendToProjectChat(projectId, { kind: 'phone', text });
  if (!outcome) throw new Error('Project not found');
  if (outcome === 'full')
    throw new Error(
      `${PROJECT_CHAT_OUTBOX_LIMITS.items} messages already wait for Project chat on your computer. Send this once some have gone.`,
    );
  if (outcome === 'sending') return { status: 'sending' };
  return { status: 'waiting', reason: phoneWaitReason(projectId) ?? OLDER_FIRST };
}

/** Sends what waits whenever Project chat can take it. Returns the stop function. */
export function startProjectChatOutbox(): () => void {
  const timer = setInterval(() => {
    for (const project of store.projects)
      if (project.projectChatOutbox?.length) flushProject(project.id);
  }, FLUSH_INTERVAL_MS);
  return () => clearInterval(timer);
}

/** Test seam: forgets in-flight sends and retry waits. */
export function resetProjectChatSendState(): void {
  delivering.clear();
  retryAt.clear();
  straightOut.clear();
  writtenPast.clear();
  held.clear();
  setRendered(new Map());
}
