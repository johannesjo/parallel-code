// Scheduled runs: recurring prompts that start a task, or go to Project chat. The renderer hosts the
// runner, as it does PR checks and status polling: it lives exactly as long as
// the app, and background throttling is off. One 60-second timer starts due
// runs and closes runs that had nothing to report. Time arithmetic and
// validation are in `src/lib/schedules.ts`.

import { produce } from 'solid-js/store';
import { IPC } from '../../electron/ipc/channels';
import { kanbanAgentTaskId } from '../../electron/shared/project-page-agents';
import { stripAnsi } from '../../electron/shared/prompt-detect';
import { resolveSkipPermissionsArgs } from '../../electron/shared/skip-permissions';
import type { VerificationRun, WorktreeStatus } from '../ipc/types';
import { invoke } from '../lib/ipc';
import { errMessage, warn as logWarn } from '../lib/log';
import { promptHistoryOf } from '../lib/prompt-history';
import { readNestedWork } from '../lib/uncommitted-files';
import {
  checkSchedule,
  expandSchedulePrompt,
  newScheduleId,
  nextRunAfter,
  scheduleAnchor,
  scheduleDraftError,
  scheduleFingerprint,
  SCHEDULE_LIMITS,
  type ProjectSchedule,
} from '../lib/schedules';
import {
  capReason,
  checkReportOutput,
  checkRunResult,
  judgeCheck,
  wakeCapReached,
  type CheckRunResult,
  type ScheduleCheckState,
} from '../lib/schedule-check';
import { agentsLoaded } from './agents';
import { setStore, store } from './core';
import { armLibraryOutcome, disarmLibraryOutcome } from './library';
import { NOTIFICATION_ERROR_MS, showNotification } from './notification';
import { saveState } from './persistence';
import { codeProjects } from './projects';
import { wasTaskOpened } from './opened-tasks';
import { newTaskGitDefaults } from './task-git-defaults';
import { pendingTaskSuggestions } from './task-suggestions';
import {
  PROJECT_CHAT_OUTBOX_FULL,
  projectChatOutbox,
  projectChatOutboxFull,
  sendToProjectChat,
} from './project-chat-send';
import { armSpCompletion } from './superProductivity';
import { closeTask, createTask } from './tasks';
import { getAgentOutputTail, getTaskAttentionState } from './taskStatus';
import type { Project, Task } from './types';

export type ScheduleDraft = Pick<
  ProjectSchedule,
  | 'name'
  | 'preset'
  | 'prompt'
  | 'target'
  | 'check'
  | 'agentId'
  | 'skipPermissions'
  | 'closeIfUnchanged'
  | 'enabled'
>;

/**
 * What a run did: started a task, went to Project chat (at once or to wait in its
 * outbox), or ran its check and found nothing new, or only recorded a first baseline.
 */
export type ScheduleRun =
  | { taskId: string }
  | { projectChat: 'sending' | 'waiting' }
  | { check: 'baseline' | 'unchanged' };

export function projectSchedules(projectId: string): ProjectSchedule[] {
  return store.projects.find((p) => p.id === projectId)?.schedules ?? [];
}

function findSchedule(projectId: string, scheduleId: string): ProjectSchedule | undefined {
  return projectSchedules(projectId).find((s) => s.id === scheduleId);
}

type ScheduleChange = { [K in keyof ProjectSchedule]?: ProjectSchedule[K] | undefined };

/** Applies a change; an undefined value removes the field. */
function updateSchedule(projectId: string, scheduleId: string, change: ScheduleChange): void {
  const projectIndex = store.projects.findIndex((p) => p.id === projectId);
  if (projectIndex < 0) return;
  setStore(
    'projects',
    projectIndex,
    produce((project: Project) => {
      const schedule = project.schedules?.find((s) => s.id === scheduleId);
      if (!schedule) return;
      const target = schedule as unknown as Record<string, unknown>;
      for (const [key, value] of Object.entries(change)) {
        if (value === undefined) delete target[key];
        else target[key] = value;
      }
    }),
  );
}

/**
 * Whether saving this draft first shows the user what it will do: enabling it the
 * first time, or a change to its agent, permissions or prompt while enabled.
 */
export function needsScheduleConfirmation(
  existing: ProjectSchedule | undefined,
  draft: ScheduleDraft,
): boolean {
  return draft.enabled && existing?.confirmed !== scheduleFingerprint(draft);
}

/**
 * Adds a schedule, or replaces the one with `scheduleId`. Callers confirm with
 * the user first where `needsScheduleConfirmation` says so; saving an enabled
 * schedule records that confirmation.
 */
export function saveSchedule(
  projectId: string,
  draft: ScheduleDraft,
  scheduleId?: string,
  now = new Date(),
): ProjectSchedule {
  const error = scheduleDraftError(draft);
  if (error) throw new Error(error);
  // A one-off whose time has passed would stay on and never run.
  if (draft.enabled && draft.preset.kind === 'once' && !nextRunAfter(draft.preset, now))
    throw new Error('That time has passed; choose a later one.');
  const projectIndex = store.projects.findIndex((p) => p.id === projectId);
  if (projectIndex < 0) throw new Error('The project is no longer open.');
  const existing = scheduleId ? findSchedule(projectId, scheduleId) : undefined;
  if (scheduleId && !existing) throw new Error('This schedule no longer exists.');
  if (!existing && projectSchedules(projectId).length >= SCHEDULE_LIMITS.perProject)
    throw new Error(`A project keeps at most ${SCHEDULE_LIMITS.perProject} schedules.`);
  // Runs count from now when it is new, turned on or retimed, so none starts at once.
  const restart =
    !existing ||
    (draft.enabled && !existing.enabled) ||
    JSON.stringify(existing.preset) !== JSON.stringify(draft.preset);
  const toChat = draft.target === 'project-chat';
  const schedule: ProjectSchedule = {
    ...(existing ?? { id: newScheduleId() }),
    name: draft.name.trim(),
    preset: draft.preset,
    prompt: draft.prompt,
    agentId: draft.agentId,
    // Project chat runs in its own session: no permissions or close of their own.
    skipPermissions: !toChat && draft.skipPermissions,
    closeIfUnchanged: !toChat && draft.closeIfUnchanged,
    enabled: draft.enabled,
    activeSince: restart || !existing ? now.toISOString() : existing.activeSince,
  };
  if (toChat) schedule.target = 'project-chat';
  else delete schedule.target;
  // A check belongs to Project chat runs; another command starts from a new baseline.
  if (toChat && draft.check) schedule.check = { ...draft.check };
  else delete schedule.check;
  // Today's wake count stays, so editing the command does not lift the cap.
  if (!schedule.check) delete schedule.checkState;
  else if (schedule.check.command !== existing?.check?.command && schedule.checkState) {
    const { wakeDay, wakes } = schedule.checkState;
    schedule.checkState = { wakeDay, wakes };
  }
  if (draft.enabled) schedule.confirmed = scheduleFingerprint(draft);
  // Saving it, on or off, is the user's decision about a proposal.
  delete schedule.proposed;
  const schedules = projectSchedules(projectId);
  setStore(
    'projects',
    projectIndex,
    'schedules',
    existing
      ? schedules.map((s) => (s.id === existing.id ? schedule : s))
      : [...schedules, schedule],
  );
  return schedule;
}

/** Adds a schedule Project chat proposes: off, and marked until the user decides. */
export function saveProposedSchedule(
  projectId: string,
  draft: Pick<ScheduleDraft, 'name' | 'preset' | 'prompt' | 'target' | 'agentId'>,
  now = new Date(),
): ProjectSchedule {
  const off = { ...draft, skipPermissions: false, closeIfUnchanged: false, enabled: false };
  const schedule = saveSchedule(projectId, off, undefined, now);
  updateSchedule(projectId, schedule.id, { proposed: true });
  return schedule;
}

export function removeSchedule(projectId: string, scheduleId: string): void {
  const projectIndex = store.projects.findIndex((p) => p.id === projectId);
  if (projectIndex < 0) return;
  const rest = projectSchedules(projectId).filter((s) => s.id !== scheduleId);
  setStore('projects', projectIndex, 'schedules', rest.length ? rest : undefined);
}

/** Turns a confirmed schedule on or off; turning on counts runs from now. */
export function setScheduleEnabled(
  projectId: string,
  scheduleId: string,
  enabled: boolean,
  now = new Date(),
): void {
  const schedule = findSchedule(projectId, scheduleId);
  if (!schedule || schedule.enabled === enabled) return;
  if (enabled && needsScheduleConfirmation(schedule, { ...schedule, enabled }))
    throw new Error('Confirm what this schedule does before turning it on.');
  updateSchedule(
    projectId,
    scheduleId,
    enabled ? { enabled, activeSince: now.toISOString(), proposed: undefined } : { enabled },
  );
}

export function dismissMissedRun(projectId: string, scheduleId: string): void {
  updateSchedule(projectId, scheduleId, { missedAt: undefined });
}

/**
 * Whether a task still holds its place: one whose close failed keeps its worktree,
 * so it counts until it is gone.
 */
function stillOpen(task: Task): boolean {
  return !task.closingStatus || task.closingStatus === 'error';
}

/** The open task a schedule started, if any; one schedule never has two. */
export function openScheduledTask(scheduleId: string): Task | undefined {
  return Object.values(store.tasks).find((t) => t.scheduleId === scheduleId && stillOpen(t));
}

/**
 * Runs still building their worktree, by schedule id, with their project. A task
 * reaches the store only once `createTask` finishes, so without these a timed
 * run and a Run now could both start, or quick clicks pass the project's cap.
 */
const starting = new Map<string, string>();

export function scheduleRunStarting(scheduleId: string): boolean {
  return starting.has(scheduleId);
}

function openScheduledTaskCount(projectId: string): number {
  const open = Object.values(store.tasks).filter(
    (t) => t.scheduleId && t.projectId === projectId && stillOpen(t),
  ).length;
  return open + [...starting.values()].filter((id) => id === projectId).length;
}

/** The agent a schedule can start: known and not found missing on this machine. */
export function installedAgent(agentId: string) {
  return store.availableAgents.find((a) => a.id === agentId && a.available !== false);
}

/** The run of a Project chat schedule that still waits in Project chat's outbox. */
export function scheduleRunWaiting(projectId: string, scheduleId: string): boolean {
  return projectChatOutbox(projectId).some(
    (item) => item.kind === 'schedule' && item.scheduleId === scheduleId,
  );
}

/** Project chat schedules whose check is running; a second run waits for it. */
const checking = new Set<string>();

/** Why a run cannot start now, or null. */
function runBlocker(project: Project, schedule: ProjectSchedule): string | null {
  if (schedule.target === 'project-chat') {
    if (checking.has(schedule.id)) return 'Its check is still running.';
    if (scheduleRunWaiting(project.id, schedule.id))
      return 'The previous run still waits for Project chat.';
    return projectChatOutboxFull(project.id) ? PROJECT_CHAT_OUTBOX_FULL : null;
  }
  if (!installedAgent(schedule.agentId)) return 'Its agent is not installed.';
  if (starting.has(schedule.id)) return 'A run is already starting.';
  if (openScheduledTask(schedule.id)) return 'The previous run is still open.';
  if (openScheduledTaskCount(project.id) >= SCHEDULE_LIMITS.openTasksPerProject)
    return `${SCHEDULE_LIMITS.openTasksPerProject} scheduled tasks are already open in this project.`;
  return null;
}

/** One run as `startRun` began it: which schedule, and what to record on it. */
interface RunContext {
  projectId: string;
  scheduleId: string;
  /** The run time a timer reached, or null for Run now. */
  slot: Date | null;
  now: Date;
  /** Recorded whatever the run does: the slot it handled, and a one-off turned off. */
  timed: ScheduleChange;
  /** Recorded once a run goes out: a one-off has had its run. */
  once: ScheduleChange;
}

/** Records why a run did nothing. Throws only for Run now, which reports to the user. */
function skipRun(run: RunContext, reason: string, change: ScheduleChange = {}): null {
  updateSchedule(run.projectId, run.scheduleId, {
    ...run.timed,
    ...change,
    skipped: { at: run.now.toISOString(), reason },
  });
  void saveState();
  if (!run.slot) throw new Error(reason);
  return null;
}

/** Queues the prompt for Project chat; with `wake`, quoting what the check found. */
function queueChatRun(
  schedule: ProjectSchedule,
  run: RunContext,
  wake?: { output: string; state: ScheduleCheckState },
): ScheduleRun | null {
  const projectChat = sendToProjectChat(run.projectId, {
    kind: 'schedule',
    scheduleId: schedule.id,
    name: schedule.name,
    text: expandSchedulePrompt(schedule.prompt, schedule.lastRunAt),
    // Only what the report sends is kept, so the outbox stays small.
    ...(wake &&
      schedule.check && {
        check: {
          command: schedule.check.command,
          output: checkReportOutput(wake.output),
        },
      }),
  });
  // Callers checked the outbox with no await since: it cannot have filled meanwhile.
  if (!projectChat || projectChat === 'full') {
    if (!run.slot)
      throw new Error(projectChat ? PROJECT_CHAT_OUTBOX_FULL : 'The project is no longer open.');
    return null;
  }
  updateSchedule(run.projectId, run.scheduleId, {
    ...run.timed,
    ...run.once,
    lastRunAt: run.now.toISOString(),
    lastTaskId: undefined,
    missedAt: undefined,
    skipped: undefined,
    ...(wake && { checkState: wake.state }),
  });
  void saveState();
  return { projectChat };
}

async function runCheckCommand(
  project: Project,
  scheduleId: string,
  command: string,
): Promise<CheckRunResult> {
  try {
    const run = await invoke<VerificationRun>(IPC.RunScheduleCheck, {
      projectRoot: project.path,
      scheduleId,
      taskId: kanbanAgentTaskId(project.id),
      command,
    });
    return checkRunResult(run);
  } catch (err) {
    return { ok: false, reason: `The check did not run: ${errMessage(err)}` };
  }
}

/**
 * A run of a schedule with "Only when this changes": runs the check, and wakes
 * Project chat only when its output differs from the last good run's, at most
 * `dailyWakes` times a local day. The first good run only records a baseline;
 * a failed or skipped wake keeps the old one, so the next run sees the change again.
 */
async function checkedChatRun(project: Project, run: RunContext): Promise<ScheduleRun | null> {
  const schedule = findSchedule(run.projectId, run.scheduleId);
  const check = schedule?.check;
  if (!schedule || !check) return null;
  if (wakeCapReached(check, schedule.checkState, run.now))
    return skipRun(run, capReason(check), {
      checkState: { ...schedule.checkState, checkedAt: run.now.toISOString(), outcome: 'capped' },
    });
  checking.add(run.scheduleId);
  // Recorded before the await, so the next tick does not run this slot again.
  updateSchedule(run.projectId, run.scheduleId, run.timed);
  void saveState();
  let result: CheckRunResult;
  try {
    result = await runCheckCommand(project, run.scheduleId, check.command);
  } finally {
    checking.delete(run.scheduleId);
  }
  // Edited or deleted meanwhile: this result is for a command that no longer applies.
  const current = findSchedule(run.projectId, run.scheduleId);
  // A timed run also stops when the schedule was turned off meanwhile.
  if (
    current?.check?.command !== check.command ||
    current.confirmed !== scheduleFingerprint(current) ||
    // A one-off turns itself off at its time; only the user turning it off counts.
    (run.slot && !current.enabled && run.timed.enabled !== false)
  ) {
    if (!run.slot) throw new Error('The schedule changed while its check ran.');
    return null;
  }
  const verdict = judgeCheck(current.checkState, result, run.now);
  if (verdict.outcome === 'failed')
    return skipRun(run, result.ok ? 'The check failed.' : result.reason, {
      checkState: verdict.state,
    });
  if (verdict.outcome !== 'changed') {
    updateSchedule(run.projectId, run.scheduleId, {
      checkState: verdict.state,
      missedAt: undefined,
      skipped: undefined,
    });
    void saveState();
    return { check: verdict.outcome };
  }
  // The outbox may have changed while the check ran.
  const blocked = runBlocker(project, current);
  // The baseline stays, so the next run sees this change again; the card says it was found.
  if (blocked)
    return skipRun(run, blocked, {
      checkState: { ...current.checkState, checkedAt: run.now.toISOString(), outcome: 'changed' },
    });
  return queueChatRun(current, run, verdict);
}

/**
 * Starts one run. `slot` is the run time a timer reached, or null for Run now.
 * Records the run and saves before creating the task, so a reload cannot start
 * the same run twice. Throws only for Run now, which reports to the user.
 * Either way, it runs only what the user confirmed.
 */
async function startRun(
  projectId: string,
  scheduleId: string,
  slot: Date | null,
  now: Date,
): Promise<ScheduleRun | null> {
  const project = store.projects.find((p) => p.id === projectId);
  const schedule = findSchedule(projectId, scheduleId);
  if (!project || !schedule) {
    if (!slot) throw new Error('This schedule no longer exists.');
    return null;
  }
  // Only what the user confirmed runs, timed or not; `runDueSchedules` re-reads
  // each schedule, so one turned off meanwhile never gets here.
  if (schedule.confirmed !== scheduleFingerprint(schedule)) {
    if (!slot) throw new Error('Confirm what this schedule does before running it.');
    return null;
  }
  // A one-off has run (or tried to) once it reached its time, or once the user ran it.
  const once: ScheduleChange = schedule.preset.kind === 'once' ? { enabled: false } : {};
  const timed: ScheduleChange = slot ? { lastSlotAt: slot.toISOString(), ...once } : {};
  const run: RunContext = { projectId, scheduleId, slot, now, timed, once };
  const blocked = runBlocker(project, schedule);
  if (blocked) return skipRun(run, blocked);
  if (schedule.target === 'project-chat') {
    // No await between the check above and the outbox: a second run sees this one waiting.
    return schedule.check ? checkedChatRun(project, run) : queueChatRun(schedule, run);
  }
  const agentDef = installedAgent(schedule.agentId);
  if (!agentDef) return null;
  const previousRun = schedule.lastRunAt;
  // Set before the first await: the check above and this claim must not be split.
  starting.set(scheduleId, projectId);
  updateSchedule(projectId, scheduleId, {
    ...timed,
    ...once,
    lastRunAt: now.toISOString(),
    missedAt: undefined,
    skipped: undefined,
  });
  try {
    await saveState();
    const taskId = await createTask({
      name: schedule.name,
      agentDef,
      projectId,
      ...(await newTaskGitDefaults(project)),
      initialPrompt: expandSchedulePrompt(schedule.prompt, previousRun),
      skipPermissions: schedule.skipPermissions && resolveSkipPermissionsArgs(agentDef).length > 0,
      extraFolders: project.extraFolders,
      scheduleId,
      // Nobody asked for this task just now, so it must not take focus.
      activate: false,
    });
    updateSchedule(projectId, scheduleId, { lastTaskId: taskId });
    void saveState();
    return { taskId };
  } catch (err) {
    updateSchedule(projectId, scheduleId, {
      // {{lastRun}} keeps pointing at the last run that started, so nothing is skipped over.
      lastRunAt: previousRun,
      skipped: { at: new Date().toISOString(), reason: `Could not start: ${errMessage(err)}` },
    });
    void saveState();
    if (!slot) throw err;
    logWarn('schedules', 'A scheduled run did not start', { scheduleId, err: errMessage(err) });
    return null;
  } finally {
    starting.delete(scheduleId);
  }
}

/**
 * The user's Run now: also how a missed run is caught up. A schedule nobody
 * confirmed runs only with `confirm`, once the user saw what it does.
 */
export async function runScheduleNow(
  projectId: string,
  scheduleId: string,
  options: { confirm?: boolean } = {},
): Promise<ScheduleRun> {
  const schedule = findSchedule(projectId, scheduleId);
  if (options.confirm && schedule)
    updateSchedule(projectId, scheduleId, { confirmed: scheduleFingerprint(schedule) });
  const run = await startRun(projectId, scheduleId, null, new Date());
  if (!run) throw new Error('The run did not start.');
  // A run decides on a proposal too: Project chat must not replace it after that.
  // One that did not start leaves the proposal waiting.
  updateSchedule(projectId, scheduleId, { proposed: undefined });
  return run;
}

/**
 * Says once that runs were missed, since the note on the schedule only shows on
 * its project's pages. One run offers Run now; several point to those pages.
 */
type MissedRun = { projectId: string; schedule: ProjectSchedule; slot: Date };

function notifyMissedRuns(missed: MissedRun[], now: Date): void {
  const first = missed[0];
  if (!first) return;
  if (missed.length > 1) {
    showNotification(
      `${missed.length} schedules missed their runs while the app was closed or asleep. Each project's overview lists them.`,
      { durationMs: NOTIFICATION_ERROR_MS },
    );
    return;
  }
  const { projectId, schedule, slot } = first;
  const clock: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit' };
  // A run missed on an earlier day names the date, so it does not read as today.
  const when =
    slot.toDateString() === now.toDateString()
      ? `at ${slot.toLocaleTimeString(undefined, clock)}`
      : `on ${slot.toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', ...clock })}`;
  showNotification(`“${schedule.name}” missed its run ${when}: the app was closed or asleep.`, {
    durationMs: NOTIFICATION_ERROR_MS,
    action: {
      label: 'Run now',
      run: () => {
        runScheduleNow(projectId, schedule.id).catch((err: unknown) =>
          showNotification(`“${schedule.name}” did not run: ${errMessage(err)}`, { tone: 'error' }),
        );
      },
      // Not once it was caught up or dismissed on the project's page.
      available: () => findSchedule(projectId, schedule.id)?.missedAt === slot.toISOString(),
    },
  });
}

/** Starts due runs and records missed ones. Waits for the agent list before judging agents. */
export async function runDueSchedules(now = new Date()): Promise<void> {
  if (!agentsLoaded()) return;
  // Only newly missed runs: lastSlotAt moves past each, so a later tick does not repeat it.
  const missed: MissedRun[] = [];
  // In finally: a recorded miss is not new on the next tick, so an error must not drop its notice.
  try {
    await checkDueSchedules(now, missed);
  } finally {
    notifyMissedRuns(missed, now);
  }
}

async function checkDueSchedules(now: Date, missed: MissedRun[]): Promise<void> {
  for (const project of codeProjects()) {
    // By id: starting a run waits for its worktree, and the user may edit,
    // turn off or delete the schedules after it meanwhile.
    for (const { id } of project.schedules ?? []) {
      const schedule = findSchedule(project.id, id);
      if (!schedule?.enabled) continue;
      const check = checkSchedule(schedule.preset, scheduleAnchor(schedule), now);
      if (check.kind === 'waiting') continue;
      if (check.kind === 'missed') {
        updateSchedule(project.id, schedule.id, {
          lastSlotAt: check.slot.toISOString(),
          missedAt: check.slot.toISOString(),
          ...(schedule.preset.kind === 'once' && { enabled: false }),
        });
        void saveState();
        missed.push({ projectId: project.id, schedule, slot: check.slot });
        continue;
      }
      // shortcut: checks are awaited in turn, so a slow one delays later schedules
      // by up to its timeout — run checks in the background if that bites.
      await startRun(project.id, schedule.id, check.slot, now);
    }
  }
}

// Close if nothing changed. Runtime only: after a restart a task is checked again,
// which is safe because every condition is re-read.
const idleTicks = new Map<string, number>();
const decided = new Set<string>();

/**
 * The run's first turn is over: its prompt went out, the agent is idle without a
 * question, and nobody else wrote to it. Once the user writes to the task, opens
 * it (now or earlier in this app run) or types in it, it is theirs: a
 * running shell or an unsent prompt, such as one auto-send gave up on, keeps it
 * open too.
 */
function firstTurnEnded(task: Task): boolean {
  if (task.closingStatus || task.gitIsolation !== 'worktree' || task.initialPrompt !== undefined)
    return false;
  if (promptHistoryOf(task).length > 1) return false;
  // On screen, or opened earlier. Not a visit alone: focus lands on a run by
  // itself when the task above it leaves.
  if (store.activeTaskId === task.id || wasTaskOpened(task.id)) return false;
  if (task.promptDraft?.trim() || task.promptDraftActive || task.terminalInputPending) return false;
  return getTaskAttentionState(task.id) === 'idle';
}

/**
 * Still on its branch, without commits ahead of the base, a clean tree, no Finish request, no
 * suggestions, and no repository inside the worktree with work of its own.
 */
export async function runChangedNothing(task: Task): Promise<boolean> {
  if (task.finishRequest || pendingTaskSuggestions(task).length > 0) return false;
  const status = await invoke<WorktreeStatus>(IPC.GetWorktreeStatus, {
    worktreePath: task.worktreePath,
    baseBranch: task.baseBranch,
    forTaskClose: true,
  });
  // Only a status that was read counts: an unreadable worktree or an unresolved base
  // reports its flags false or missing, which must not read as "nothing changed".
  return (
    !!status.head_sha &&
    status.current_branch === task.branchName &&
    status.has_commits_ahead === false &&
    status.has_uncommitted_changes === false &&
    (await readNestedWork(task.worktreePath)).length === 0
  );
}

/** The last lines the agent printed, for the Library's record of a quiet run. */
function lastOutputLines(task: Task): string[] {
  const agentId = task.agentIds[0];
  if (!agentId) return [];
  const lines = stripAnsi(getAgentOutputTail(agentId))
    .split(/\r?\n/)
    .map((line) => line.trimEnd());
  // One blank line between blocks, none at the end.
  const kept = lines.filter((line, i) => line || (i > 0 && lines[i - 1]));
  while (kept.length && !kept[kept.length - 1]) kept.pop();
  return kept.slice(-40).map((line) => line.slice(0, 500));
}

/** Closes runs of schedules with Close if nothing changed, once two ticks found them idle. */
export async function closeQuietRuns(): Promise<void> {
  for (const task of Object.values(store.tasks)) {
    if (!task.scheduleId || decided.has(task.id)) continue;
    if (!findSchedule(task.projectId, task.scheduleId)?.closeIfUnchanged) continue;
    if (!firstTurnEnded(task)) {
      idleTicks.delete(task.id);
      continue;
    }
    const ticks = (idleTicks.get(task.id) ?? 0) + 1;
    idleTicks.set(task.id, ticks);
    // One idle reading may be a pause between tool calls; two are a minute apart.
    if (ticks < 2) continue;
    decided.add(task.id);
    idleTicks.delete(task.id);
    try {
      if (!(await runChangedNothing(task))) continue;
      const current = store.tasks[task.id];
      if (!current || !firstTurnEnded(current)) continue;
      armLibraryOutcome(task.id, 'nothing', { lastOutput: lastOutputLines(current) });
      armSpCompletion(task.id, { kind: 'closed' });
      await closeTask(task.id);
      // closeTask reports a failure itself and keeps the task; whatever closes it
      // later is not this quiet run's close.
      const after = store.tasks[task.id];
      if (after && after.closingStatus !== 'removing') disarmLibraryOutcome(task.id);
    } catch (err) {
      logWarn('schedules', 'Could not check a scheduled run for changes', {
        taskId: task.id,
        err: errMessage(err),
      });
    }
  }
}

const TICK_MS = 60_000;

/** Starts the runner; returns the stop. */
export function startScheduleRunner(): () => void {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await runDueSchedules();
      await closeQuietRuns();
    } catch (err) {
      logWarn('schedules', 'Schedule check failed', { err: errMessage(err) });
    } finally {
      running = false;
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), TICK_MS);
  return () => clearInterval(timer);
}
