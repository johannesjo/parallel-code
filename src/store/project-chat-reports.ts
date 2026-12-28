// Task reports: what happened to the tasks Project chat follows, so it can
// follow up without polling them. The renderer watches what the Board shows
// for each followed task and records a report when the task finishes a turn,
// starts waiting on the user, reports its work done, fails, exits, opens a
// Finish request, or can be merged. Reports gather for 30 seconds per project, the
// newest per task, then become one batch: staged above Project chat's prompt box for the
// user, or sent through the outbox with "Send task reports automatically".
// Automatic sending holds routine reports, such as a finished turn without a
// question, until a report that needs a decision goes out or they have waited
// 10 minutes. The user need not wait for them: what a finished turn came to is
// also kept with its task, for the list of finished tasks (`finished-tasks.ts`).

import { batch, createEffect, createRoot, createSignal, on, untrack } from 'solid-js';
import { quotableText } from '../../electron/shared/memory';
import { coordinatorFollows, kanbanAgentTaskId } from '../../electron/shared/project-page-agents';
import type { CardTaskState } from '../components/board/task-state';
import { taskPrUrl } from '../components/pr-actions';
import { BOTTOM_LINE_CARD_ID, TLDR_CARD_ID } from '../lib/card-gallery';
import { FINISHED_RESULT_CHARS } from '../lib/finished-turn';
import { plainMarkdownText } from '../lib/plain-markdown';
import { boardLaneOf, boardLaneTitle, boardTaskState } from '../components/task-board-lanes';
import {
  mergeReports,
  PROJECT_CHAT_OUTBOX_LIMITS,
  replyExcerpt,
  replyQuestion,
  taskReportsText,
  type StagedTaskReports,
  type TaskReport,
  type TaskReportEvent,
} from '../lib/project-chat-outbox';
import { latestAgentMessage } from './agent-message';
import { isTaskWorking } from './taskStatus';
import { isAgentSuspended } from './agent-suspend';
import { setStore, store } from './core';
import { triggerFocus } from './focused-panel';
import { NOTIFICATION_ERROR_MS, showNotification } from './notification';
import { pullRequestsLane } from './pr-checks-state';
import { projectChatSettingOn } from '../lib/project-chat';
import { projectChatSettings } from './project-chat';
import { projectChatFollows } from './project-page-chat';
import {
  PROJECT_CHAT_OUTBOX_FULL,
  projectChatDelivering,
  projectChatOutbox,
  sendToProjectChat,
  taskReportsOptions,
} from './project-chat-send';
import { taskPrsChecks, toldPrsReady } from './task-prs';
import { setPrefillPrompt } from './tasks';
import type { Task } from './types';

/** How long reports gather per project before they become one batch. */
export const REPORT_GATHER_MS = 30_000;

/** What the watcher compares between two reads of a followed task. */
export interface ReportedState {
  state: CardTaskState;
  finishRequestAt?: number;
  /** Every agent exited, not suspended. */
  exited: boolean;
  /** The commits Babysit last found ready to merge. */
  readyHeads?: string;
}

/** States of a task whose turn ended without failing or asking at a prompt. */
const RESTING: ReadonlySet<CardTaskState> = new Set(['idle', 'ready', 'review']);

/** The report a change in a followed task calls for; null when none does. */
export function reportEvent(before: ReportedState, now: ReportedState): TaskReportEvent | null {
  if (now.finishRequestAt !== undefined && now.finishRequestAt !== before.finishRequestAt)
    return 'finish-request';
  if (now.state !== before.state) {
    if (now.state === 'error') return 'failed';
    if (now.state === 'needs_input') return 'waiting';
    if (now.state === 'review') return 'review';
  }
  if (now.exited && !before.exited) return 'exited';
  // Idle again only after working: a task reported idle stays quiet until it works again.
  if (before.state === 'active' && (now.state === 'idle' || now.state === 'ready'))
    return 'turn-done';
  return null;
}

function reportedState(task: Task): ReportedState {
  return {
    state: boardTaskState(task),
    finishRequestAt: task.finishRequest?.requestedAt,
    exited:
      task.agentIds.length > 0 &&
      task.agentIds.every((id) => {
        const agent = store.agents[id];
        return agent?.status === 'exited' && !isAgentSuspended(agent);
      }),
    readyHeads: task.prFollowUp?.readyHeads,
  };
}

function firstSentence(text: string): string {
  const trimmed = text.trim();
  return /^[\s\S]*?[.!?](?=\s|$)/.exec(trimmed)?.[0] ?? trimmed;
}

/**
 * A one-line card slot the task's agent published, such as the Bottom line's verdict. A card
 * older than the task's last prompt answers an earlier turn, so it is not this turn's report.
 */
function cardLine(task: Task, cardId: string, slotId: string): string | undefined {
  const card = task.cards?.[cardId];
  if (!card || (task.lastInputAt && card.at < Date.parse(task.lastInputAt))) return undefined;
  const slot = card.values[slotId];
  return slot?.type === 'line' ? slot.text.trim() || undefined : undefined;
}

// A finished turn quotes the agent's own last reply, so Project chat needn't fetch
// it; a terminal screen snapshot is no reply and is never quoted. Without a reply
// or a completion report (top-level tasks never send one), the Bottom line or
// TL;DR card the agent published stands in.
function reportSummary(task: Task, event: TaskReportEvent): string {
  if (event === 'turn-done') {
    const message = latestAgentMessage(task, { thisTurn: true });
    const excerpt = message.isReply ? replyExcerpt(message.text) : '';
    if (excerpt) return excerpt;
  }
  const summary = task.completion?.result?.summary;
  const text =
    (summary && firstSentence(summary)) ||
    cardLine(task, BOTTOM_LINE_CARD_ID, 'verdict') ||
    cardLine(task, TLDR_CARD_ID, 'gist');
  return text ? quotableText(text, PROJECT_CHAT_OUTBOX_LIMITS.summary) : '';
}

// Read from the whole reply: the excerpt quotes its opening, and a question comes last.
function turnQuestion(task: Task): string {
  const message = latestAgentMessage(task, { thisTurn: true });
  return message.isReply ? replyQuestion(message.text) : '';
}

/** A task's report, with what the Board shows about it now. */
export function taskReport(
  task: Task,
  event: TaskReportEvent,
  at = new Date().toISOString(),
): TaskReport {
  const limits = PROJECT_CHAT_OUTBOX_LIMITS;
  const prUrl = taskPrUrl(task);
  const summary = reportSummary(task, event);
  const question = event === 'turn-done' ? turnQuestion(task) : '';
  const looseEnds = task.finishItems?.items.length ?? 0;
  return {
    key: `task:${task.id}`,
    taskId: task.id,
    name: quotableText(task.name, limits.name) || 'Untitled task',
    lane: boardLaneTitle(boardLaneOf(task)),
    event,
    at,
    ...(prUrl?.startsWith('https://') && prUrl.length <= limits.prUrl && { prUrl }),
    ...(summary && { summary }),
    ...(question && { question }),
    ...(looseEnds > 0 && { looseEnds }),
  };
}

/** What a finished turn came to, for the user: the line its agent published, else its reply. */
function turnResult(task: Task): string {
  const published = reportSummary(task, 'review');
  if (published) return plainMarkdownText(published);
  const reply = latestAgentMessage(task, { thisTurn: true });
  if (!reply.isReply) return '';
  // On one line, a heading such as "Summary" would run into what it heads.
  const body = reply.text.replace(/^#{1,6} .*$/gm, '');
  return replyExcerpt(plainMarkdownText(body), FINISHED_RESULT_CHARS);
}

/**
 * Keeps what a turn came to with its task. An agent that resumes looks busy for a moment
 * too, which is no turn and must not bring back a task the user hid: so only one prompted
 * since the app started counts, and without a newer prompt only if it says something new,
 * as when the agent went on by itself.
 */
function keepFinishedTurn(task: Task): void {
  if (!task.lastInputAt) return;
  const last = task.finishedTurn;
  const result = turnResult(task);
  const prompted = !last || Date.parse(task.lastInputAt) > last.at;
  if (!prompted && (!result || result === last.result)) return;
  const asks = turnQuestion(task) !== '';
  // Set from the task: at its own path the turn would be merged into the one before.
  setStore('tasks', task.id, {
    finishedTurn: { at: Date.now(), ...(result && { result }), ...(asks && { asks }) },
  });
}

// Reports gathering per project, and the timer that ends each gathering.
const gathering = new Map<string, Map<string, TaskReport>>();
const gatherTimers = new Map<string, ReturnType<typeof setTimeout>>();

// The failed tasks whose report is on its way to Project chat or in the turn it works on.
// shortcut: kept in memory, so after a restart a failed task waits for the user at once.
const [failures, setFailures] = createSignal<ReadonlySet<string>>(new Set());

/** Whether Project chat has yet to end the turn that reads of the task's failure. */
export const failureInHand = (taskId: string): boolean => failures().has(taskId);

/** Whether the task's report is still ahead of Project chat, or in the turn it works on. */
function inHand(taskId: string): boolean {
  const projectId = store.tasks[taskId]?.projectId;
  if (!projectId) return false;
  const waits = [
    ...(stagedTaskReports(projectId)?.reports ?? []),
    ...projectChatOutbox(projectId).flatMap((item) =>
      item.kind === 'reports' ? item.reports : [],
    ),
  ].some((report) => report.taskId === taskId);
  return (
    waits ||
    gathering.get(projectId)?.has(`task:${taskId}`) === true ||
    // Out of the outbox, but the chat does not show the turn yet.
    projectChatDelivering(projectId) ||
    isTaskWorking(kanbanAgentTaskId(projectId))
  );
}

function dropSettledFailures(): void {
  const next = [...failures()].filter(inHand);
  if (next.length !== untrack(failures).size) setFailures(new Set(next));
}

/** Adds a report to the project's next batch; a newer one about the same thing replaces it. */
export function reportToProjectChat(projectId: string, report: TaskReport): void {
  let reports = gathering.get(projectId);
  if (!reports) {
    reports = new Map();
    gathering.set(projectId, reports);
  }
  reports.delete(report.key);
  reports.set(report.key, report);
  const { taskId } = report;
  if (taskId && (report.event === 'failed' || report.event === 'exited'))
    setFailures((current) => new Set(current).add(taskId));
  if (!gatherTimers.has(projectId))
    gatherTimers.set(
      projectId,
      setTimeout(() => endGathering(projectId), REPORT_GATHER_MS),
    );
}

// Superseded once the task works again: the turn, question or review is over.
const OVER_WHEN_WORKING: ReadonlySet<TaskReportEvent> = new Set(['turn-done', 'waiting', 'review']);

/** Whether a report that the task can be merged no longer holds: it was merged, a newer
 *  commit has yet to pass, or the PR needs the user again. Right after a restart no
 *  checks have loaded, so nobody knows and the report stays. */
function noLongerReady(task: Task): boolean {
  const checks = taskPrsChecks(task);
  if (checks.includes(undefined)) return false;
  return !toldPrsReady(task) || pullRequestsLane(checks, false) === 'needs';
}

/** Reports as the Board shows their tasks now, without those a working task made moot. */
function refreshReports(reports: TaskReport[]): TaskReport[] {
  return reports.flatMap((report) => {
    const task = report.taskId ? store.tasks[report.taskId] : undefined;
    // A task closed meanwhile was merged or given up.
    if (report.event === 'pr-ready' && (!task || noLongerReady(task))) return [];
    // Closed meanwhile, or not about a task: as it was heard.
    if (!task) return [report];
    if (OVER_WHEN_WORKING.has(report.event) && boardTaskState(task) === 'active') return [];
    // Its question stays when the reply read now has none: a restart drops the reply, and
    // the user may have selected another pane. The task's next turn makes a newer report.
    const heard = report.question && { question: report.question };
    // Refreshed, keeping its key: a hand-over is reported apart from the task's own changes.
    return [{ ...heard, ...taskReport(task, report.event, report.at), key: report.key }];
  });
}

function endGathering(projectId: string): void {
  gatherTimers.delete(projectId);
  const reports = refreshReports([...(gathering.get(projectId)?.values() ?? [])]);
  // One update: between the two, a failure in it would look settled.
  batch(() => {
    gathering.delete(projectId);
    if (reports.length) deliverReports(projectId, reports);
  });
}

export function stagedTaskReports(projectId: string): StagedTaskReports | undefined {
  return store.projects.find((p) => p.id === projectId)?.projectChatReports;
}

function setStaged(projectId: string, staged: StagedTaskReports | undefined): void {
  const index = store.projects.findIndex((p) => p.id === projectId);
  // Set from the project: at its own path the batch would be merged into the old one.
  if (index >= 0) setStore('projects', index, { projectChatReports: staged });
}

/** Whether reports go to Project chat on their own: the setting, on unless turned off. */
export const autoSends = (projectId: string) =>
  projectChatSettingOn(projectChatSettings(projectId), 'autoSendReports');

/** Whether none of these needs a decision; a finished turn's question does, whoever answers it. */
export function routineReports(reports: TaskReport[]): boolean {
  return reports.every((report) => ROUTINE_EVENTS.has(report.event) && !report.question);
}

function deliverReports(projectId: string, reports: TaskReport[]): void {
  if (!store.projects.some((p) => p.id === projectId)) return;
  const staged = stagedTaskReports(projectId);
  // Refreshed: a held report may be moot by now, its task working again.
  const merged = staged ? mergeReports(refreshReports(staged.reports), reports) : reports;
  const autoSend = autoSends(projectId);
  // One stream: a batch staged before the setting was turned on goes with it. With
  // the outbox full, the batch stays staged in the tray, where the user sees it.
  if (
    autoSend &&
    !routineReports(merged) &&
    sendToProjectChat(projectId, { kind: 'reports', reports: merged }) !== 'full'
  ) {
    if (staged) setStaged(projectId, undefined);
    return;
  }
  setStaged(projectId, {
    reports: merged,
    createdAt: staged?.createdAt ?? new Date().toISOString(),
  });
}

/** How long automatic sending holds a batch of routine reports before sending it. */
export const ROUTINE_REPORT_HOLD_MS = 10 * 60_000;

// Reports that need no decision. Each wakes Project chat for a turn, so automatic
// sending holds them until a decision goes out or they have waited long enough.
const ROUTINE_EVENTS: ReadonlySet<TaskReportEvent> = new Set([
  'turn-done',
  'pr-ready',
  'started',
  'dismissed',
  'taken-back',
]);
const holdTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** Arms the hold of the staged batch, counted from when it was staged; merges don't extend it. */
function holdStagedReports(projectId: string): void {
  const staged = stagedTaskReports(projectId);
  if (!staged || holdTimers.has(projectId)) return;
  const due = Date.parse(staged.createdAt) + ROUTINE_REPORT_HOLD_MS - Date.now();
  holdTimers.set(
    projectId,
    // Clamped: a createdAt in the future (clock change) must not hold it longer.
    setTimeout(() => endHold(projectId), Math.min(Math.max(0, due), ROUTINE_REPORT_HOLD_MS)),
  );
}

function endHold(projectId: string): void {
  holdTimers.delete(projectId);
  const staged = stagedTaskReports(projectId);
  // Sent, dismissed, or the user turned automatic sending off: theirs to send.
  if (!staged || !autoSends(projectId)) return;
  // Sent and staged anew since the hold began: the new batch gets its own.
  if (Date.parse(staged.createdAt) + ROUTINE_REPORT_HOLD_MS > Date.now())
    return holdStagedReports(projectId);
  const reports = refreshReports(staged.reports);
  if (reports.length && sendToProjectChat(projectId, { kind: 'reports', reports }) === 'full')
    // Held anew, so the tray's "in 10 minutes" stays true and it is tried again.
    return setStaged(projectId, { reports, createdAt: new Date().toISOString() });
  setStaged(projectId, undefined);
}

/**
 * The staged batch's Send: through the outbox, so it waits while Project chat
 * works. With the outbox full, the batch stays staged and the user hears why.
 */
export function sendStagedReports(projectId: string): void {
  const staged = stagedTaskReports(projectId);
  if (!staged) return;
  if (sendToProjectChat(projectId, { kind: 'reports', reports: staged.reports }) === 'full') {
    showNotification(`${PROJECT_CHAT_OUTBOX_FULL} Send these reports once some have gone.`, {
      durationMs: NOTIFICATION_ERROR_MS,
    });
    return;
  }
  setStaged(projectId, undefined);
}

/**
 * The staged batch's Edit: its text goes into Project chat's prompt box, after
 * a draft already there, for the user to change and send.
 */
export function editStagedReports(projectId: string): boolean {
  const staged = stagedTaskReports(projectId);
  const task = store.tasks[kanbanAgentTaskId(projectId)];
  if (!staged || !task) return false;
  const draft = (task.prefillPrompt ?? task.promptDraft ?? '').trim();
  const text = taskReportsText(staged.reports, taskReportsOptions(projectId));
  setPrefillPrompt(task.id, draft ? `${draft}\n\n${text}` : text);
  setStaged(projectId, undefined);
  queueMicrotask(() => triggerFocus(`${task.id}:prompt`));
  return true;
}

export function dismissStagedReports(projectId: string): void {
  setStaged(projectId, undefined);
}

/** Drops the reports still gathering or staged, for a Project chat that the user unlinks. */
export function dropReports(projectId: string): void {
  clearTimeout(gatherTimers.get(projectId));
  gatherTimers.delete(projectId);
  gathering.delete(projectId);
  dismissStagedReports(projectId);
}

// Apart from the task's other reports, since it holds whatever the agent does next.
function reportReady(task: Task): void {
  reportToProjectChat(task.projectId, { ...taskReport(task, 'pr-ready'), key: `pr:${task.id}` });
}

/** Watches the tasks Project chat follows and reports their changes. Returns the stop function. */
export function startProjectChatReports(): () => void {
  const dispose = createRoot((disposeRoot) => {
    const seen = new Map<string, ReportedState>();
    createEffect(
      on(
        () =>
          Object.values(store.tasks).flatMap((task) =>
            task &&
            !task.closingStatus &&
            coordinatorFollows(kanbanAgentTaskId(task.projectId), task)
              ? [{ task, now: reportedState(task) }]
              : [],
          ),
        (followed) => {
          const present = new Set<string>();
          for (const { task, now } of followed) {
            present.add(task.id);
            const before = seen.get(task.id);
            seen.set(task.id, now);
            // First sight (app start, a new task): nothing happened yet.
            if (!before) continue;
            const listener = projectChatFollows(task);
            const event = reportEvent(before, now);
            if (event && listener) reportToProjectChat(task.projectId, taskReport(task, event));
            // Whatever is reported: a turn also ends on a Finish request or a review.
            if (before.state === 'active' && RESTING.has(now.state)) keepFinishedTurn(task);
            if (listener && now.readyHeads && now.readyHeads !== before.readyHeads)
              reportReady(task);
          }
          for (const id of seen.keys()) if (!present.has(id)) seen.delete(id);
        },
      ),
    );
    createEffect(dropSettledFailures);
    // Arms the hold of every batch automatic sending holds: newly staged, staged
    // before a restart (its hold may be over), or staged when the setting turns on.
    createEffect(() => {
      for (const project of store.projects)
        if (project.projectChatReports && autoSends(project.id)) holdStagedReports(project.id);
    });
    return disposeRoot;
  });
  return () => {
    dispose();
    for (const timer of [...gatherTimers.values(), ...holdTimers.values()]) clearTimeout(timer);
    gatherTimers.clear();
    holdTimers.clear();
    gathering.clear();
    setFailures(new Set<string>());
  };
}
