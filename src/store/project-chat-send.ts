// What waits for Project chat, and when it goes: the user's own messages, typed in its
// chat or sent from a paired phone, and what the app sends on its own (task reports,
// scheduled prompts, a project setup). Each waits in the project's outbox, saved with the
// project, until Project chat can take it: its pane is mounted (a session nothing renders
// cannot be read for readiness) and its agent runs and looks idle. Sending marks the agent
// busy, so the next waits for that turn to end. The user's messages go first, all that can
// in one turn (`project-chat-own-messages.ts`). The app's follow, oldest first and one per
// turn, while nothing of the user's or of another automatic sender waits at its input.

import { batch, createEffect, createRoot, createSignal, untrack } from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import type { AgentChatState, ChatImage } from '../../electron/shared/agent-chat-types';
import { kanbanAgentTaskId } from '../../electron/shared/project-page-agents';
import type { RemoteProjectChatSendResult } from '../../electron/remote/protocol';
import { taskAgentOpensSessionPicker } from '../lib/agent-args';
import { invoke } from '../lib/ipc';
import { errMessage, warn } from '../lib/log';
import {
  addToOutbox,
  isOwnMessage,
  mergeReports,
  outboxItemText,
  ownCommand,
  ownImages,
  PROJECT_CHAT_OUTBOX_LIMITS,
  type OwnMessage,
  type ProjectChatOutboxItem,
  type TaskReport,
  type TaskReportsOptions,
} from '../lib/project-chat-outbox';
import {
  fitsTerminal,
  nextOwnMessages,
  ownMessagesContent,
} from '../lib/project-chat-own-messages';
import { projectSetupText } from '../lib/project-setup';
import { projectChatSettingOn } from '../lib/project-chat';
import { isAgentChat, leadChatState } from './agent-chat';
import { setStore, store } from './core';
import { composerInputBlocker } from './delegation';
import { rememberFromPrompt } from './memory';
import { saveState } from './persistence';
import { projectChatDecision } from './project-chat-decision';
import { AgentInputBusyError, sendPrompt } from './tasks';
import { getAgentOutputTail, isAgentIdle, isAgentSettled } from './taskStatus';

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** An outbox item before it is queued; `sendToProjectChat` adds the rest. */
export type NewProjectChatItem = DistributiveOmit<ProjectChatOutboxItem, 'id' | 'createdAt'>;

/** How long a project waits after a failed send before trying again. */
export const PROJECT_CHAT_RETRY_MS = 10_000;
const FLUSH_INTERVAL_MS = 1_000;
/** What Electron puts before the main process's own words. */
const REMOTE_ERROR_PREFIX = /^Error invoking remote method '[^']+': (?:Error: )?/;

/** One value per project, which the interface can follow. */
function perProject<T>() {
  const [values, setValues] = createSignal<ReadonlyMap<string, T>>(new Map());
  return {
    get: (projectId: string) => values().get(projectId),
    set: (projectId: string, value: T | undefined) => {
      setValues((current) => {
        const next = new Map(current);
        if (value === undefined) next.delete(projectId);
        else next.set(projectId, value);
        return next;
      });
    },
    clear: () => {
      setValues(new Map());
    },
  };
}

const rendered = perProject<number>();

/**
 * The mounted pane keeps the session and its composer state up to date.
 * The returned function releases it on unmount.
 */
export function markProjectChatRendered(projectId: string): () => void {
  const count = () => untrack(() => rendered.get(projectId)) ?? 0;
  rendered.set(projectId, count() + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    rendered.set(projectId, count() - 1 || undefined);
  };
}

export function projectChatRendered(projectId: string): boolean {
  return (rendered.get(projectId) ?? 0) > 0;
}

// Projects whose Project chat writes a handover note before a fresh start: what
// is sent meanwhile would end that turn's reply, or go to a session about to end.
const handingOver = new Set<string>();

/** Keeps automatic messages from Project chat until the returned function is called. */
export function holdProjectChatOutbox(projectId: string): () => void {
  handingOver.add(projectId);
  return () => handingOver.delete(projectId);
}

/** The chat's state while Project chat runs in the chat view; undefined in a terminal. */
function chatState(projectId: string): AgentChatState | undefined {
  const task = store.tasks[kanbanAgentTaskId(projectId)];
  return task && leadChatState(task);
}

// Per project: the chat error the user has sent something past. An error holds what waits
// until they do, since the next turn may only fail the same way.
const writtenPast = perProject<string>();
const AFTER_ERROR = 'Project chat needs attention after an error';

/** Tells an error from the same words after a later turn. */
function chatErrorId(state: AgentChatState): string | undefined {
  return state.error && `${state.startedAt} ${state.error}`;
}

/** Why Project chat's session can take no message at all now, or null. */
function sessionBlocker(projectId: string): string | null {
  if (!projectChatRendered(projectId)) return 'Project chat is not open';
  if (handingOver.has(projectId)) return 'Project chat is writing a handover note';
  const task = store.tasks[kanbanAgentTaskId(projectId)];
  const agentId = task?.agentIds[0];
  const agent = agentId ? store.agents[agentId] : undefined;
  if (!task || !agentId || agent?.status !== 'running') return 'Project chat is not running';
  if (isAgentChat(task, agentId)) {
    // A native chat never produces PTY output, even on resume.
    const state = agent.chatState;
    if (!state || state.status === 'starting') return 'Project chat is starting';
    if (state.status === 'closed') return 'Project chat is disconnected';
    if (state.requests.length) return 'Project chat is waiting for an answer';
    if (state.error && writtenPast.get(projectId) !== chatErrorId(state)) return AFTER_ERROR;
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
  return null;
}

/** Why Project chat cannot take an automatic message now, or null when it can. */
export function projectChatBlocker(projectId: string, now = Date.now()): string | null {
  const blocker = sessionBlocker(projectId);
  if (blocker) return blocker;
  const task = store.tasks[kanbanAgentTaskId(projectId)];
  const [agentId] = task.agentIds;
  if (task.delegationPaused) return 'Project chat is paused';
  if (!isAgentIdle(agentId)) return 'Project chat is working';
  if (!isAgentSettled(agentId)) return 'Project chat is waiting for an answer';
  return composerInputBlocker(task, true, now);
}

/**
 * Why the user's own messages wait, or null when they can go. The chat view takes them
 * whenever a message typed there could go: they pass its prompt box by, so a draft in it
 * stays as it is. In a terminal they are typed at the prompt, where the draft would be.
 */
function ownMessageBlocker(projectId: string): string | null {
  const chat = chatState(projectId);
  if (!chat) return projectChatBlocker(projectId);
  return sessionBlocker(projectId) ?? (chat.status === 'ready' ? null : 'Project chat is working');
}

/** A turn on its way to Project chat. */
interface Delivery {
  /** The outbox items it takes. */
  ids: readonly string[];
  /** The one among them that went out as it arrived, so it never waited. */
  straightOut?: string;
  /** The user's messages in it, for the chat to show until its log has them, and how many
   *  of the user's messages the log held before. */
  sending?: { text: string; images: ChatImage[]; after: number };
}

const deliveries = perProject<Delivery>();
/** After a send that failed or was put off: when a tick may try again, and why the user's
 *  messages did not go. */
const failures = perProject<{ retryAt: number; reason?: string }>();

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

/** Takes an item the user no longer wants sent out of the outbox. */
export function discardFromOutbox(projectId: string, itemId: string): void {
  const items = projectChatOutbox(projectId);
  if (!items.some((item) => item.id === itemId)) return;
  setOutbox(
    projectId,
    items.filter((item) => item.id !== itemId),
  );
  // At once: after a crash it would still be saved as waiting, and go.
  void saveState();
}

/**
 * Takes the report batches out of the outbox, merged, for a fresh session's
 * brief; scheduled prompts stay for the new session. Not while one is being sent.
 */
export function takeOutboxReports(projectId: string): TaskReport[] {
  if (projectChatDelivering(projectId)) return [];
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
  return deliveries.get(projectId) !== undefined;
}

/** What is in the outbox, but for a message that goes straight to Project chat. */
function waitingItems(projectId: string): readonly ProjectChatOutboxItem[] {
  const straightOut = deliveries.get(projectId)?.straightOut;
  return projectChatOutbox(projectId).filter((item) => item.id !== straightOut);
}

/** What waits for Project chat or for the user: outbox items and a staged report batch. */
export function projectChatWaitingCount(projectId: string): number {
  const project = store.projects.find((p) => p.id === projectId);
  return waitingItems(projectId).length + (project?.projectChatReports ? 1 : 0);
}

/** The user's messages, but for those a terminal cannot take while Project chat runs in one. */
function ownMessages(projectId: string): OwnMessage[] {
  const inChat = !!chatState(projectId);
  return projectChatOutbox(projectId).filter(
    (item): item is OwnMessage => isOwnMessage(item) && (inChat || fitsTerminal(item)),
  );
}

/** The user's messages that can go in the next turn, once Project chat takes one. */
function nextOwn(projectId: string): OwnMessage[] {
  return nextOwnMessages(ownMessages(projectId));
}

/** Whether messages of the user's are paused until they send them on, as after they stopped
 *  Project chat. The app's items wait behind them. */
export function ownMessagesHeld(projectId: string): boolean {
  return ownMessages(projectId).some((item) => item.held);
}

// Reports or a project setup would start a turn and clear a flagged decision
// before the user answered it. A scheduled prompt is the user's own words, so it
// goes out, together with anything queued ahead of it.
/** Whether the app's items wait for the user to answer a decision Project chat flagged. */
export function outboxWaitsForDecision(projectId: string): boolean {
  const items = projectChatOutbox(projectId).filter((item) => !isOwnMessage(item));
  return (
    items.length > 0 &&
    !!projectChatDecision(kanbanAgentTaskId(projectId)) &&
    items.every((item) => item.kind === 'reports' || item.kind === 'setup')
  );
}

/** Why the app's items wait, or null when the oldest can go. */
function appItemBlocker(projectId: string): string | null {
  if (ownMessagesHeld(projectId)) return 'Your own messages are paused';
  const blocker = projectChatBlocker(projectId);
  if (blocker) return blocker;
  return outboxWaitsForDecision(projectId) ? 'Project chat is waiting for an answer' : null;
}

/** The items Project chat can take in a turn now; none while they wait. */
function nextTurn(projectId: string): readonly ProjectChatOutboxItem[] {
  const own = nextOwn(projectId);
  if (own.length) return ownMessageBlocker(projectId) ? [] : own;
  const oldest = projectChatOutbox(projectId).find((item) => !isOwnMessage(item));
  return oldest && !appItemBlocker(projectId) ? [oldest] : [];
}

const userMessages = (chat: AgentChatState) =>
  chat.items.filter((item) => item.kind === 'user').length;

/**
 * Ends a delivery the chat has confirmed once it also shows the turn. Its state arrives
 * apart from the receipt: until then it still looks ready for the next message, and its log
 * lacks this one.
 */
function endOnceShown(
  projectId: string,
  delivery: Delivery,
  before: Pick<AgentChatState, 'threadId' | 'startedAt'>,
): void {
  const shown = () => {
    const chat = chatState(projectId);
    // Its pane closed: the state stands still, and may belong to another process after that.
    if (!projectChatRendered(projectId)) return true;
    if (!chat || chat.threadId !== before.threadId) return true;
    if (chat.status === 'ready') return chat.startedAt !== before.startedAt;
    if (chat.status !== 'working' || !delivery.sending) return true;
    return userMessages(chat) > delivery.sending.after;
  };
  createRoot((dispose) =>
    createEffect(() => {
      if (!shown()) return;
      if (untrack(() => deliveries.get(projectId)) === delivery)
        deliveries.set(projectId, undefined);
      dispose();
    }),
  );
}

/** Writes a turn to Project chat; `arrived` is the item that was just queued, if any. */
function deliver(
  projectId: string,
  items: readonly ProjectChatOutboxItem[],
  arrived?: string,
): void {
  const taskId = kanbanAgentTaskId(projectId);
  const agentId = store.tasks[taskId]?.agentIds[0];
  if (!agentId) return;
  const generation = store.agents[agentId]?.generation;
  const chat = chatState(projectId);
  const own = items.filter(isOwnMessage);
  const command = own[0] && ownCommand(own[0]);
  const { text, images } = own.length
    ? ownMessagesContent(own)
    : { text: itemText(projectId, items[0]), images: [] };
  const ids = items.map((item) => item.id);
  const delivery: Delivery = {
    ids,
    ...(arrived && ids.includes(arrived) && { straightOut: arrived }),
    // A command shows up in the log as soon as it starts; nothing to stand in for it.
    ...(chat &&
      own.length &&
      command === undefined && { sending: { text, images, after: userMessages(chat) } }),
  };
  const before = chat && { threadId: chat.threadId, startedAt: chat.startedAt };
  deliveries.set(projectId, delivery);
  const sent =
    command === undefined
      ? sendPrompt(taskId, agentId, text, {
          // Reports and a setup are the app's own text; a scheduled prompt is the user's.
          appPrompt: items[0].kind === 'reports' || items[0].kind === 'setup',
          ...(images.length && { images }),
          canSend: () => {
            const next = nextTurn(projectId).map((item) => item.id);
            return (
              ids.every((id) => next.includes(id)) &&
              store.tasks[taskId]?.agentIds[0] === agentId &&
              store.agents[agentId]?.generation === generation
            );
          },
        })
      : invoke(IPC.AgentChat, { action: 'shell', agentId, command });
  sent.then(
    () => {
      batch(() => {
        setOutbox(
          projectId,
          projectChatOutbox(projectId).filter((item) => !ids.includes(item.id)),
        );
        if (!before) deliveries.set(projectId, undefined);
      });
      if (before) endOnceShown(projectId, delivery, before);
      // At once: a message still saved as waiting would go again after a restart.
      void saveState();
      // Sent by hand from the chat's message box: "remember that…" also saves a note.
      for (const item of own)
        if (item.kind === 'typed' && command === undefined)
          void rememberFromPrompt(taskId, item.text);
    },
    (err: unknown) =>
      batch(() => {
        deliveries.set(projectId, undefined);
        // Check again on the next tick.
        if (err instanceof AgentInputBusyError) return failures.set(projectId, { retryAt: 0 });
        warn('project-chat', 'Could not send to Project chat', {
          projectId,
          kind: items[0].kind,
          error: errMessage(err),
        });
        // A chat that closed or works on something else holds what waits by itself.
        const status = chatState(projectId)?.status;
        if (status && status !== 'ready') return;
        failures.set(projectId, {
          retryAt: Date.now() + PROJECT_CHAT_RETRY_MS,
          ...(own.length && { reason: errMessage(err).replace(REMOTE_ERROR_PREFIX, '') }),
        });
      }),
  );
}

function flushProject(projectId: string, arrived?: string): void {
  if (projectChatDelivering(projectId)) return;
  if ((failures.get(projectId)?.retryAt ?? 0) > Date.now()) return;
  const turn = nextTurn(projectId);
  if (!turn.length) return;
  // One update: the watcher in `startProjectChatOutbox` would else send it between the two.
  batch(() => {
    failures.set(projectId, undefined);
    deliver(projectId, turn, arrived);
  });
}

/** Why nothing more of the app's can join a project's outbox: it holds as much as it keeps. */
export const PROJECT_CHAT_OUTBOX_FULL = `${PROJECT_CHAT_OUTBOX_LIMITS.items} messages already wait for Project chat.`;

/** Whether a new item of the app's would find the outbox full; a report batch may still join one. */
export function projectChatOutboxFull(projectId: string): boolean {
  const items = projectChatOutbox(projectId).filter((item) => !isOwnMessage(item));
  return items.length >= PROJECT_CHAT_OUTBOX_LIMITS.items;
}

/**
 * Queues an item for Project chat and sends it at once when Project chat can
 * take it and nothing that goes first waits. 'sending' when it is being written
 * now, 'waiting' when it waits in the outbox, 'full' when the outbox has no room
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
  const outbox = addToOutbox(
    projectChatOutbox(projectId),
    queued,
    deliveries.get(projectId)?.ids[0],
  );
  if (!outbox) return 'full';
  // One update, so phones never see an item that goes straight out as waiting.
  batch(() => {
    setOutbox(projectId, outbox);
    flushProject(projectId, queued.id);
  });
  // A batch that joined an older one is being written when nothing else is left.
  const ids = deliveries.get(projectId)?.ids;
  const written = (id: string) => ids?.includes(id);
  return written(queued.id) || projectChatOutbox(projectId).every((item) => written(item.id))
    ? 'sending'
    : 'waiting';
}

/** The user writes, or sends on what waits: whatever held it back until they did no longer
 *  does, be it an error in the chat or the pause after a failed send. */
function goOn(projectId: string): void {
  const chat = chatState(projectId);
  writtenPast.set(projectId, chat && chatErrorId(chat));
  failures.set(projectId, undefined);
}

/** Queues a message of the user's, which goes with those that waited for them to go on. */
function sendOwnMessage(
  projectId: string,
  message: Extract<NewProjectChatItem, { kind: OwnMessage['kind'] }>,
): ReturnType<typeof sendToProjectChat> {
  // One update: otherwise what waits would go just ahead of it, in a turn of its own.
  return batch(() => {
    goOn(projectId);
    return sendToProjectChat(projectId, message);
  });
}

/**
 * Takes what the user sends from the chat's message box, a message or a `!` command. It goes
 * at once when Project chat can take it, else it waits, saved. Throws when no more fits.
 */
function typeToProjectChat(
  projectId: string,
  text: string,
  images: readonly ChatImage[] = [],
): void {
  if (text.length > PROJECT_CHAT_OUTBOX_LIMITS.typed)
    throw new Error(
      `Enter a message of at most ${PROJECT_CHAT_OUTBOX_LIMITS.typed.toLocaleString('en-US')} characters.`,
    );
  const size = (list: readonly ChatImage[]) =>
    list.reduce((sum, image) => sum + image.data.length, 0);
  const waiting = projectChatOutbox(projectId).filter(isOwnMessage).flatMap(ownImages);
  if (images.length && size(waiting) + size(images) > PROJECT_CHAT_OUTBOX_LIMITS.images)
    throw new Error(
      'Too many images already wait for Project chat. Send this once some have gone.',
    );
  const outcome = sendOwnMessage(projectId, {
    kind: 'typed',
    text,
    ...(images.length && { images: [...images] }),
  });
  if (!outcome) throw new Error('Project not found');
  if (outcome === 'full')
    throw new Error(
      `${PROJECT_CHAT_OUTBOX_LIMITS.messages} messages already wait for Project chat. Send this once some have gone.`,
    );
  if (outcome === 'waiting') void saveState();
}

function changeOwnMessages(projectId: string, change: (item: OwnMessage) => OwnMessage): void {
  setOutbox(
    projectId,
    projectChatOutbox(projectId).map((item) => (isOwnMessage(item) ? change(item) : item)),
  );
  void saveState();
}

/** Pauses the user's messages that wait, or only the commands among them: they stay until
 *  the user sends them on. */
function holdOwnMessages(projectId: string, commandsOnly = false): void {
  const goes = (item: OwnMessage) =>
    !item.held && (!commandsOnly || ownCommand(item) !== undefined);
  if (projectChatOutbox(projectId).some((item) => isOwnMessage(item) && goes(item)))
    changeOwnMessages(projectId, (item) => (goes(item) ? { ...item, held: true } : item));
}

/** Sends the user's paused messages on, or only `itemId`, as soon as Project chat takes them. */
export function sendOwnMessagesOn(projectId: string, itemId?: string): void {
  batch(() => {
    goOn(projectId);
    if (ownMessagesHeld(projectId))
      changeOwnMessages(projectId, (item) =>
        item.held && (!itemId || item.id === itemId) ? { ...item, held: undefined } : item,
      );
    flushProject(projectId);
  });
}

/**
 * The user's messages in the outbox, for the chat's message box: it hands everything it sends
 * to them and shows what waits, which the outbox sends by itself.
 */
export function projectChatQueue(projectId: string) {
  /** The user's messages that wait, without those on their way. */
  const waiting = () => {
    const ids = deliveries.get(projectId)?.ids;
    return projectChatOutbox(projectId).filter(
      (item): item is OwnMessage => isOwnMessage(item) && !ids?.includes(item.id),
    );
  };
  return {
    get messages() {
      return waiting();
    },
    get sending() {
      return deliveries.get(projectId)?.sending;
    },
    get together() {
      const messages = waiting();
      return nextOwnMessages(messages).length === messages.filter((item) => !item.held).length;
    },
    get stuck() {
      return sessionBlocker(projectId) === AFTER_ERROR;
    },
    get failure() {
      const reason = failures.get(projectId)?.reason;
      return reason && nextOwn(projectId).length && !ownMessageBlocker(projectId) ? reason : '';
    },
    add: (text: string, images: ChatImage[]) => typeToProjectChat(projectId, text, images),
    remove: (id: string) => discardFromOutbox(projectId, id),
    hold: (commandsOnly?: boolean) => holdOwnMessages(projectId, commandsOnly),
    sendOn: () => sendOwnMessagesOn(projectId),
  };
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
  [AFTER_ERROR]: 'Project chat stopped on an error. Send it a message to go on.',
  'Your own messages are paused':
    'Project chat was stopped or restarted on your computer, which paused them.',
};

const phoneReason = (blocker: string) => PHONE_REASONS[blocker] ?? `${blocker}.`;

/** Why the next to go waits, as a phone puts it; undefined when it is about to go. */
function phoneWaitReason(projectId: string): string | undefined {
  const own = nextOwn(projectId).length > 0;
  const blocker = own ? ownMessageBlocker(projectId) : appItemBlocker(projectId);
  if (blocker) return phoneReason(blocker);
  const failure = failures.get(projectId)?.reason;
  if (failure) return `Not sent, trying again: ${failure}`;
  // All that is left is what a terminal cannot take.
  if (!own && projectChatOutbox(projectId).every(isOwnMessage))
    return 'Images and commands wait for the chat view on your computer.';
}

/** What waits in the outbox and why, for the phones that list Project chat. */
export function projectChatWaitForPhones(projectId: string): {
  waiting?: number;
  waitReason?: string;
} {
  const waiting = waitingItems(projectId).length;
  if (!waiting) return {};
  const waitReason = phoneWaitReason(projectId);
  return { waiting, ...(waitReason && { waitReason }) };
}

const OLDER_FIRST = 'Older messages go to Project chat first.';

/**
 * Hands the user's message from a paired phone to Project chat, as one typed on
 * the desktop, and says why it waits if it does. With `onlyNow` it throws that
 * reason instead of keeping the message.
 */
export function sendToProjectChatFromPhone(
  projectId: string,
  text: string,
  { onlyNow = false }: { onlyNow?: boolean } = {},
): RemoteProjectChatSendResult {
  if (onlyNow) {
    goOn(projectId);
    const blocker = ownMessageBlocker(projectId);
    // One of the user's that waits goes first.
    if (blocker || projectChatDelivering(projectId) || nextOwn(projectId).length)
      throw new Error(`Not sent. ${(blocker && phoneReason(blocker)) ?? OLDER_FIRST}`);
  }
  const outcome = sendOwnMessage(projectId, { kind: 'phone', text });
  if (!outcome) throw new Error('Project not found');
  if (outcome === 'full')
    throw new Error(
      `${PROJECT_CHAT_OUTBOX_LIMITS.messages} messages already wait for Project chat on your computer. Send this once some have gone.`,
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
  // The user's messages go to the chat the moment it can take them, not up to a tick later.
  const stopWatching = createRoot((dispose) => {
    createEffect(() => {
      const ready = store.projects.filter(
        ({ id }) =>
          chatState(id) &&
          !projectChatDelivering(id) &&
          !failures.get(id) &&
          nextOwn(id).length > 0 &&
          !ownMessageBlocker(id),
      );
      untrack(() => ready.forEach(({ id }) => flushProject(id)));
    });
    return dispose;
  });
  return () => {
    clearInterval(timer);
    stopWatching();
  };
}

/** Test seam: forgets in-flight sends and retry waits. */
export function resetProjectChatSendState(): void {
  for (const values of [rendered, writtenPast, deliveries, failures]) values.clear();
  handingOver.clear();
}
