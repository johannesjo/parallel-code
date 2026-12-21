// Scheduled runs: presets rather than cron, the next-run arithmetic, and the
// checks a saved schedule passes when it is restored. Pure: the runner lives in
// `src/store/schedules.ts`.

import { SCHEDULE_PROPOSAL_LIMITS } from '../../electron/shared/schedule-proposal';
import {
  fnv1a,
  restoreChangeCheck,
  restoreCheckState,
  SCHEDULE_CHECK_LIMITS,
  type ScheduleChangeCheck,
  type ScheduleCheckState,
} from './schedule-check';

export type SchedulePreset =
  | { kind: 'daily' | 'weekdays'; time: string }
  | { kind: 'weekly'; day: number; time: string }
  | { kind: 'every-hours'; hours: number }
  | { kind: 'once'; at: string };

/** Where a run's prompt goes: a new task, or Project chat, which may start tasks itself. */
export type ScheduleTarget = 'task' | 'project-chat';

export interface ProjectSchedule {
  id: string;
  name: string;
  preset: SchedulePreset;
  prompt: string;
  /** Unset: each run starts a task. Project chat runs use its session, so the agent,
   *  permissions and Close if nothing changed below do not apply to them. */
  target?: ScheduleTarget;
  /** Project chat runs only: wake Project chat only when this command's output changed. */
  check?: ScheduleChangeCheck;
  /** The check's baseline and today's wakes; written by the runner. */
  checkState?: ScheduleCheckState;
  agentId: string;
  /** Default false: the run stops at its first permission prompt and waits for the user. */
  skipPermissions: boolean;
  /** Default false: a run can do its work outside the repository and still change nothing. */
  closeIfUnchanged: boolean;
  enabled: boolean;
  /** Runs are counted from here: when the schedule was created, enabled or retimed. */
  activeSince: string;
  /** The latest run time already handled: started, missed or skipped. */
  lastSlotAt?: string;
  lastRunAt?: string;
  lastTaskId?: string;
  /** A run time that passed while the app was closed or asleep; cleared by Run now. */
  missedAt?: string;
  /** Why the latest run did not start. */
  skipped?: { at: string; reason: string };
  /** What the user confirmed: a fingerprint of the agent, permissions and prompt. */
  confirmed?: string;
  /** Project chat proposed it and the user has not saved it or turned it on yet. */
  proposed?: true;
}

export const SCHEDULE_LIMITS = {
  nameChars: SCHEDULE_PROPOSAL_LIMITS.nameLength,
  promptChars: SCHEDULE_PROPOSAL_LIMITS.promptLength,
  maxHours: 24 * 7,
  perProject: 20,
  /** Open scheduled tasks per project; further runs are recorded as skipped. */
  openTasksPerProject: 5,
  /** A run this late still starts; later than this it is missed. */
  graceMs: 10 * 60_000,
} as const;

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const LOCAL_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d)$/;
const SCHEDULE_ID = /^sched_[a-f0-9]{8}$/;
const MS_PER_HOUR = 3_600_000;

export function newScheduleId(): string {
  return `sched_${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`;
}

function parseTime(time: string): { hours: number; minutes: number } | null {
  const match = TIME.exec(time);
  return match ? { hours: Number(match[1]), minutes: Number(match[2]) } : null;
}

/** A local "YYYY-MM-DDTHH:MM", as a datetime-local input gives it. */
export function parseLocalDateTime(value: string): Date | null {
  const match = LOCAL_DATE_TIME.exec(value);
  if (!match) return null;
  const [year, month, day, hours, minutes] = match.slice(1).map(Number);
  const date = new Date(year, month - 1, day, hours, minutes);
  // Rejects dates such as February 30, which Date rolls over.
  return date.getMonth() === month - 1 && date.getDate() === day ? date : null;
}

/**
 * The first run strictly after `after`, or null when there is none (a `once`
 * already past). Clock times are local and built day by day, so a DST change
 * moves no run: a time skipped by the spring change runs an hour later, and a
 * time repeated in autumn runs once.
 */
export function nextRunAfter(preset: SchedulePreset, after: Date): Date | null {
  if (preset.kind === 'every-hours') return new Date(after.getTime() + preset.hours * MS_PER_HOUR);
  if (preset.kind === 'once') {
    const at = parseLocalDateTime(preset.at);
    return at && at > after ? at : null;
  }
  const time = parseTime(preset.time);
  if (!time) return null;
  for (let offset = 0; offset <= 8; offset++) {
    const day = new Date(
      after.getFullYear(),
      after.getMonth(),
      after.getDate() + offset,
      time.hours,
      time.minutes,
    );
    if (day <= after) continue;
    const weekday = day.getDay();
    if (preset.kind === 'weekdays' && (weekday === 0 || weekday === 6)) continue;
    if (preset.kind === 'weekly' && weekday !== preset.day) continue;
    return day;
  }
  return null;
}

export type ScheduleCheck =
  | { kind: 'waiting'; next: Date | null }
  | { kind: 'due'; slot: Date }
  | { kind: 'missed'; slot: Date };

/** Runs are counted from the later of when it became active and the last run handled. */
export function scheduleAnchor(
  schedule: Pick<ProjectSchedule, 'activeSince' | 'lastSlotAt'>,
): Date {
  const since = Date.parse(schedule.activeSince);
  const last = schedule.lastSlotAt ? Date.parse(schedule.lastSlotAt) : Number.NaN;
  return new Date(Math.max(Number.isNaN(since) ? 0 : since, Number.isNaN(last) ? 0 : last));
}

/**
 * Whether a run is due now. Of several run times that passed, only the latest
 * counts: a run within the grace window starts; an older one is missed and
 * starts nothing, so a week away does not start seven tasks.
 */
export function checkSchedule(preset: SchedulePreset, anchor: Date, now: Date): ScheduleCheck {
  const first = nextRunAfter(preset, anchor);
  if (!first || first > now) return { kind: 'waiting', next: first };
  let latest = first;
  if (preset.kind === 'every-hours') {
    const period = preset.hours * MS_PER_HOUR;
    latest = new Date(
      first.getTime() + Math.floor((now.getTime() - first.getTime()) / period) * period,
    );
  } else {
    // Bounded: a longer absence leaves an older slot, which is missed all the same.
    for (let i = 0; i < 400; i++) {
      const next = nextRunAfter(preset, latest);
      if (!next || next > now) break;
      latest = next;
    }
  }
  return now.getTime() - latest.getTime() < SCHEDULE_LIMITS.graceMs
    ? { kind: 'due', slot: latest }
    : { kind: 'missed', slot: latest };
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function weekdayName(day: number): string {
  return WEEKDAYS[day] ?? 'Monday';
}

export function describePreset(preset: SchedulePreset): string {
  switch (preset.kind) {
    case 'daily':
      return `Every day at ${preset.time}`;
    case 'weekdays':
      return `Weekdays at ${preset.time}`;
    case 'weekly':
      return `${weekdayName(preset.day)}s at ${preset.time}`;
    case 'every-hours':
      return preset.hours === 1 ? 'Every hour' : `Every ${preset.hours} hours`;
    case 'once': {
      const at = parseLocalDateTime(preset.at);
      return at
        ? `Once, ${at.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`
        : 'Once';
    }
  }
}

/** What the user confirms: a change to any of these asks again. */
export function scheduleFingerprint(
  schedule: Pick<ProjectSchedule, 'agentId' | 'skipPermissions' | 'prompt' | 'target' | 'check'>,
): string {
  // Unchanged text for runs from before targets and checks, so saved confirmations still hold.
  if (schedule.target !== 'project-chat')
    return fnv1a(`${schedule.agentId}\n${schedule.skipPermissions}\n${schedule.prompt}`);
  // The check runs a command on this computer, so changing it asks again. The
  // command's length comes first, so no prompt text can pass for a check.
  if (!schedule.check) return fnv1a(`project-chat\n${schedule.prompt}`);
  const { command, dailyWakes } = schedule.check;
  return fnv1a(
    `project-chat-check\n${dailyWakes}\n${command.length}\n${command}\n${schedule.prompt}`,
  );
}

/** The prompt as sent: `{{lastRun}}` names the previous run, so a check can look at what is new. */
export function expandSchedulePrompt(prompt: string, lastRunAt: string | undefined): string {
  // Re-formatted, not copied: a lenient date parser accepts text in parentheses,
  // and the stored value is not part of what the user confirmed.
  const time = lastRunAt ? Date.parse(lastRunAt) : NaN;
  const last = Number.isNaN(time) ? 'never' : new Date(time).toISOString();
  return prompt.split('{{lastRun}}').join(last);
}

export interface ScheduleTemplate {
  id: string;
  name: string;
  preset: SchedulePreset;
  prompt: string;
}

export const SCHEDULE_TEMPLATES: readonly ScheduleTemplate[] = [
  {
    id: 'tidy-memory',
    name: 'Tidy project memory',
    preset: { kind: 'weekly', day: 1, time: '09:00' },
    prompt:
      'Read the project memory with memory_read. Look for entries that repeat each other, contradict each other, or describe code that has changed. For each, propose one replacement with memory_propose, listing the entries it replaces in supersedes, or propose nothing if the memory is in good shape. Do not change any files. Every proposal waits for the user on the Memory page.',
  },
  {
    id: 'triage-issues',
    name: 'Triage new issues',
    preset: { kind: 'weekdays', time: '09:00' },
    prompt:
      "List this repository's GitHub issues opened since {{lastRun}} (all open issues if that says never), for example with `gh issue list`. For each one worth doing, suggest a task with suggest_task that includes the issue link and what to do. Skip duplicates, questions and issues already being worked on. Do not change any files.",
  },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** A time the app wrote: canonical ISO only, so nothing else rides along in it. */
function optionalIso(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const time = Date.parse(value);
  return !Number.isNaN(time) && new Date(time).toISOString() === value ? value : undefined;
}

export function parseSchedulePreset(value: unknown): SchedulePreset | null {
  if (!isRecord(value)) return null;
  switch (value.kind) {
    case 'daily':
    case 'weekdays':
      return typeof value.time === 'string' && parseTime(value.time)
        ? { kind: value.kind, time: value.time }
        : null;
    case 'weekly':
      return typeof value.time === 'string' &&
        parseTime(value.time) &&
        Number.isInteger(value.day) &&
        (value.day as number) >= 0 &&
        (value.day as number) <= 6
        ? { kind: 'weekly', day: value.day as number, time: value.time }
        : null;
    case 'every-hours':
      return Number.isInteger(value.hours) &&
        (value.hours as number) >= 1 &&
        (value.hours as number) <= SCHEDULE_LIMITS.maxHours
        ? { kind: 'every-hours', hours: value.hours as number }
        : null;
    case 'once':
      return typeof value.at === 'string' && parseLocalDateTime(value.at)
        ? { kind: 'once', at: value.at }
        : null;
    default:
      return null;
  }
}

/** Why a draft cannot be saved, or null when it can. */
export function scheduleDraftError(
  draft: Pick<ProjectSchedule, 'name' | 'prompt' | 'agentId' | 'preset' | 'target' | 'check'>,
): string | null {
  if (!draft.name.trim()) return 'Give the schedule a name.';
  if (draft.name.length > SCHEDULE_LIMITS.nameChars)
    return `Keep the name under ${SCHEDULE_LIMITS.nameChars} characters.`;
  if (!draft.prompt.trim()) return 'Write the prompt the run starts with.';
  if (draft.prompt.length > SCHEDULE_LIMITS.promptChars) return 'The prompt is too long.';
  if (draft.target !== 'project-chat' && !draft.agentId) return 'Choose an agent.';
  if (!parseSchedulePreset(draft.preset)) return 'Choose when it runs.';
  if (draft.target === 'project-chat' && draft.check) {
    // A one-off's only run would record the first output and wake nothing.
    if (draft.preset.kind === 'once')
      return 'A one-off run has nothing to compare with; choose a repeating time.';
    return checkDraftError(draft.check);
  }
  return null;
}

function checkDraftError(check: ScheduleChangeCheck): string | null {
  if (!check.command.trim()) return 'Write the command the check runs.';
  if (check.command.length > SCHEDULE_CHECK_LIMITS.commandChars)
    return 'The check command is too long.';
  const { dailyWakes } = check;
  if (
    !Number.isInteger(dailyWakes) ||
    dailyWakes < 1 ||
    dailyWakes > SCHEDULE_CHECK_LIMITS.maxDailyWakes
  )
    return `Allow 1 to ${SCHEDULE_CHECK_LIMITS.maxDailyWakes} wakes a day.`;
  return null;
}

function restoreSchedule(value: unknown): ProjectSchedule | null {
  if (!isRecord(value)) return null;
  const preset = parseSchedulePreset(value.preset);
  const activeSince = optionalIso(value.activeSince);
  if (
    typeof value.id !== 'string' ||
    !SCHEDULE_ID.test(value.id) ||
    typeof value.name !== 'string' ||
    typeof value.prompt !== 'string' ||
    typeof value.agentId !== 'string' ||
    !preset ||
    !activeSince
  )
    return null;
  const schedule: ProjectSchedule = {
    id: value.id,
    name: value.name.slice(0, SCHEDULE_LIMITS.nameChars),
    preset,
    prompt: value.prompt.slice(0, SCHEDULE_LIMITS.promptChars),
    agentId: value.agentId,
    skipPermissions: value.skipPermissions === true,
    closeIfUnchanged: value.closeIfUnchanged === true,
    enabled: value.enabled === true,
    activeSince,
  };
  if (value.target === 'project-chat') {
    schedule.target = 'project-chat';
    const check = restoreChangeCheck(value.check);
    if (check) schedule.check = check;
    const checkState = restoreCheckState(value.checkState);
    if (checkState) schedule.checkState = checkState;
  }
  const lastSlotAt = optionalIso(value.lastSlotAt);
  if (lastSlotAt) schedule.lastSlotAt = lastSlotAt;
  const lastRunAt = optionalIso(value.lastRunAt);
  if (lastRunAt) schedule.lastRunAt = lastRunAt;
  if (typeof value.lastTaskId === 'string') schedule.lastTaskId = value.lastTaskId;
  const missedAt = optionalIso(value.missedAt);
  if (missedAt) schedule.missedAt = missedAt;
  if (isRecord(value.skipped)) {
    const at = optionalIso(value.skipped.at);
    if (at && typeof value.skipped.reason === 'string')
      schedule.skipped = { at, reason: value.skipped.reason.slice(0, 300) };
  }
  if (typeof value.confirmed === 'string') schedule.confirmed = value.confirmed;
  // On only with the user's confirmation of exactly this run: a hand-edited or
  // damaged file cannot start agents nobody agreed to.
  if (schedule.enabled && schedule.confirmed !== scheduleFingerprint(schedule))
    schedule.enabled = false;
  if (value.proposed === true && !schedule.enabled) schedule.proposed = true;
  return schedule;
}

/** Saved schedules, keeping the valid ones; undefined when there are none. */
export function restoreSchedules(value: unknown): ProjectSchedule[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const schedules = value
    .map(restoreSchedule)
    .filter((s): s is ProjectSchedule => s !== null)
    .slice(0, SCHEDULE_LIMITS.perProject);
  return schedules.length ? schedules : undefined;
}
