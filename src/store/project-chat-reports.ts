// Task reports: what happened to the tasks Project chat follows, so it can
// follow up without polling them. The renderer watches what the Board shows
// for each followed task and records a report when the task finishes a turn,
// starts waiting on the user, reports its work done, fails, exits, or opens a
// Finish request. Reports gather for 30 seconds per project, the newest per
// task, then become one batch: staged above Project chat's prompt box for the
// user, or sent through the outbox with "Send task reports automatically".

import { createEffect, createRoot, on } from 'solid-js';
import { quotableText } from '../../electron/shared/memory';
import { coordinatorFollows, kanbanAgentTaskId } from '../../electron/shared/project-page-agents';
import type { CardTaskState } from '../components/board/task-state';
import { taskPrUrl } from '../components/pr-actions';
import { boardLaneOf, boardLaneTitle, boardTaskState } from '../components/task-board-lanes';
import {
  mergeReports,
  PROJECT_CHAT_OUTBOX_LIMITS,
  replyExcerpt,
  taskReportsText,
  type StagedTaskReports,
  type TaskReport,
  type TaskReportEvent,
} from '../lib/project-chat-outbox';
import { latestAgentMessage } from './agent-message';
import { isAgentSuspended } from './agent-suspend';
import { setStore, store } from './core';
import { triggerFocus } from './focused-panel';
import { showNotification } from './notification';
import { projectChatSettingOn } from '../lib/project-chat';
import { projectChatSettings } from './project-chat';
import { PROJECT_CHAT_OUTBOX_FULL, sendToProjectChat } from './project-chat-send';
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
}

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
  };
}

function firstSentence(text: string): string {
  const trimmed = text.trim();
  return /^[\s\S]*?[.!?](?=\s|$)/.exec(trimmed)?.[0] ?? trimmed;
}

// A finished turn quotes the agent's own last reply, so Project chat needn't fetch
// it; a terminal screen snapshot is no reply and is never quoted.
function reportSummary(task: Task, event: TaskReportEvent): string {
  if (event === 'turn-done') {
    const message = latestAgentMessage(task, { thisTurn: true });
    const excerpt = message.isReply ? replyExcerpt(message.text) : '';
    if (excerpt) return excerpt;
  }
  const summary = task.completion?.result?.summary;
  return summary ? quotableText(firstSentence(summary), PROJECT_CHAT_OUTBOX_LIMITS.summary) : '';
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
    ...(looseEnds > 0 && { looseEnds }),
  };
}

// Reports gathering per project, and the timer that ends each gathering.
const gathering = new Map<string, Map<string, TaskReport>>();
const gatherTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** Adds a report to the project's next batch; a newer one about the same thing replaces it. */
export function reportToProjectChat(projectId: string, report: TaskReport): void {
  let reports = gathering.get(projectId);
  if (!reports) {
    reports = new Map();
    gathering.set(projectId, reports);
  }
  reports.delete(report.key);
  reports.set(report.key, report);
  if (!gatherTimers.has(projectId))
    gatherTimers.set(
      projectId,
      setTimeout(() => endGathering(projectId), REPORT_GATHER_MS),
    );
}

// Superseded once the task works again: the turn, question or review is over.
const OVER_WHEN_WORKING: ReadonlySet<TaskReportEvent> = new Set(['turn-done', 'waiting', 'review']);

function endGathering(projectId: string): void {
  gatherTimers.delete(projectId);
  const gathered = [...(gathering.get(projectId)?.values() ?? [])];
  gathering.delete(projectId);
  const reports = gathered.flatMap((report) => {
    const task = report.taskId ? store.tasks[report.taskId] : undefined;
    // Closed meanwhile, or not about a task: as it was heard.
    if (!task) return [report];
    if (OVER_WHEN_WORKING.has(report.event) && boardTaskState(task) === 'active') return [];
    // Refreshed, keeping its key: a hand-over is reported apart from the task's own changes.
    return [{ ...taskReport(task, report.event, report.at), key: report.key }];
  });
  if (reports.length) deliverReports(projectId, reports);
}

export function stagedTaskReports(projectId: string): StagedTaskReports | undefined {
  return store.projects.find((p) => p.id === projectId)?.projectChatReports;
}

function setStaged(projectId: string, staged: StagedTaskReports | undefined): void {
  const index = store.projects.findIndex((p) => p.id === projectId);
  // Set from the project: at its own path the batch would be merged into the old one.
  if (index >= 0) setStore('projects', index, { projectChatReports: staged });
}

function deliverReports(projectId: string, reports: TaskReport[]): void {
  if (!store.projects.some((p) => p.id === projectId)) return;
  const staged = stagedTaskReports(projectId);
  const merged = staged ? mergeReports(staged.reports, reports) : reports;
  // One stream: a batch staged before the setting was turned on goes with it. With
  // the outbox full, the batch stays staged in the tray, where the user sees it.
  if (
    projectChatSettingOn(projectChatSettings(projectId), 'autoSendReports') &&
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

/**
 * The staged batch's Send: through the outbox, so it waits while Project chat
 * works. With the outbox full, the batch stays staged and the user hears why.
 */
export function sendStagedReports(projectId: string): void {
  const staged = stagedTaskReports(projectId);
  if (!staged) return;
  if (sendToProjectChat(projectId, { kind: 'reports', reports: staged.reports }) === 'full') {
    showNotification(`${PROJECT_CHAT_OUTBOX_FULL} Send these reports once some have gone.`);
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
  const text = taskReportsText(staged.reports);
  setPrefillPrompt(task.id, draft ? `${draft}\n\n${text}` : text);
  setStaged(projectId, undefined);
  queueMicrotask(() => triggerFocus(`${task.id}:prompt`));
  return true;
}

export function dismissStagedReports(projectId: string): void {
  setStaged(projectId, undefined);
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
            const event = reportEvent(before, now);
            if (event) reportToProjectChat(task.projectId, taskReport(task, event));
          }
          for (const id of seen.keys()) if (!present.has(id)) seen.delete(id);
        },
      ),
    );
    return disposeRoot;
  });
  return () => {
    dispose();
    for (const timer of gatherTimers.values()) clearTimeout(timer);
    gatherTimers.clear();
    gathering.clear();
  };
}
