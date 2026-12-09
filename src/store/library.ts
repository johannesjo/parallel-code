// Records a Library snapshot of every task as it leaves the store, from both
// removal paths. Unlike Super Productivity completions, a snapshot does not
// need arming: arming only says the task merged. Project removal suppresses
// snapshots, since its tasks were not finished.

import { IPC } from '../../electron/ipc/channels';
import {
  fitLibrarySnapshot,
  type LibraryIndexEntry,
  type LibraryOutcome,
  type LibrarySnapshotInput,
} from '../../electron/shared/library';
import { invoke } from '../lib/ipc';
import { errMessage, warn as logWarn } from '../lib/log';
import { taskConfidence } from './confidence';
import { store } from './core';
import { bumpLibraryRevision } from './library-page';
import { isLandedTaskState } from './landing';
import type { Task } from './types';

const armedOutcomes = new Map<string, { outcome: LibraryOutcome; lastOutput?: string[] }>();
const suppressed = new Set<string>();

/**
 * The task is about to leave because it merged, or as a scheduled run with nothing
 * to report; without this its outcome reads as closed.
 */
export function armLibraryOutcome(
  taskId: string,
  outcome: LibraryOutcome,
  extras: { lastOutput?: string[] } = {},
): void {
  armedOutcomes.set(taskId, { outcome, ...extras });
}

/** Undoes `armLibraryOutcome` for a task that did not leave after all. */
export function disarmLibraryOutcome(taskId: string): void {
  armedOutcomes.delete(taskId);
}

/**
 * The task leaves without a snapshot, as when its project is removed. An armed
 * outcome stays: a removal that keeps the project lets a merge in flight finish
 * and record as merged, and a snapshot that is suppressed consumes it anyway.
 */
export function suppressLibrarySnapshot(taskId: string): void {
  suppressed.add(taskId);
}

/** Undoes `suppressLibrarySnapshot` for a task that did not leave after all. */
export function allowLibrarySnapshot(taskId: string): void {
  suppressed.delete(taskId);
}

function agentName(task: Task): string | undefined {
  const agentId = task.selectedAgentId ?? task.agentIds[0];
  return (agentId && store.agents[agentId]?.def.name) || task.savedAgentDef?.name || undefined;
}

function prompts(task: Task): { texts: string[]; startedAt?: number } {
  const history = task.promptHistory ?? [];
  if (history.length > 0) {
    return { texts: history.map((entry) => entry.text), startedAt: history[0].sentAt };
  }
  const first = task.savedInitialPrompt ?? task.initialPrompt ?? task.lastPrompt;
  return { texts: first ? [first] : [] };
}

/** What the Library keeps of a task, read from the store while the task is still there. */
export function buildLibrarySnapshot(
  task: Task,
  outcome: LibraryOutcome,
  closedAt = Date.now(),
): LibrarySnapshotInput {
  const { texts, startedAt } = prompts(task);
  const snapshot: LibrarySnapshotInput = {
    taskId: task.id,
    name: task.name,
    outcome,
    closedAt,
    prompts: texts,
  };
  if (task.branchName) snapshot.branch = task.branchName;
  if (task.baseBranch) snapshot.baseBranch = task.baseBranch;
  const prUrl = task.prUrl;
  if (prUrl && /^https?:\/\//.test(prUrl)) snapshot.prUrl = prUrl;
  const agent = agentName(task);
  if (agent) snapshot.agent = agent;
  if (startedAt !== undefined) snapshot.startedAt = startedAt;
  const confidence = taskConfidence(task);
  if (confidence?.scores.length) {
    snapshot.confidence = confidence.scores.map((s) => ({ label: s.label, score: s.score }));
  }
  if (task.planContent?.trim()) {
    snapshot.plan = {
      content: task.planContent,
      ...(task.planFileName && { fileName: task.planFileName }),
    };
  }
  if (task.agentTour) snapshot.tour = { ...task.agentTour.payload };
  const report = task.completion?.result;
  if (report?.summary) {
    snapshot.report = {
      summary: report.summary,
      ...(report.unresolvedIssues?.length && { unresolvedIssues: [...report.unresolvedIssues] }),
    };
  }
  if (task.finishItems?.items.length) snapshot.looseEnds = [...task.finishItems.items];
  return snapshot;
}

/** Nothing to keep: no prompt was sent and no artifact was published. */
function isEmpty(snapshot: LibrarySnapshotInput): boolean {
  return (
    snapshot.prompts.length === 0 &&
    !snapshot.plan &&
    !snapshot.tour &&
    !snapshot.report &&
    !snapshot.looseEnds
  );
}

/**
 * Writes the task's snapshot. Called from both ways a task leaves the store
 * (`removeTaskFromStore` and the `MCP_TaskClosed` handler) while the task is
 * still readable. Once per task: the outcome and suppression are consumed.
 */
export function fireLibrarySnapshot(taskId: string): void {
  const armed = armedOutcomes.get(taskId);
  armedOutcomes.delete(taskId);
  if (suppressed.delete(taskId)) return;
  const task = store.tasks[taskId];
  // Already recorded as it started to leave; a close event arriving during the
  // removal animation must not record it again.
  if (!task || task.closingStatus === 'removing') return;
  const outcome = armed?.outcome ?? (isLandedTaskState(task.landingState) ? 'merged' : 'closed');
  const snapshot = buildLibrarySnapshot(task, outcome);
  if (armed?.lastOutput?.length) snapshot.lastOutput = armed.lastOutput;
  if (isEmpty(snapshot)) return;
  const projectPath = store.projects.find((p) => p.id === task.projectId)?.path;
  if (!projectPath) return;
  void (async () => {
    try {
      await invoke<LibraryIndexEntry>(IPC.LibraryRecordSnapshot, {
        projectId: task.projectId,
        projectPath,
        snapshot: fitLibrarySnapshot(snapshot),
      });
      bumpLibraryRevision();
    } catch (err) {
      logWarn('library', 'Could not record a task in the Library', {
        taskId,
        err: errMessage(err),
      });
    }
  })();
}
