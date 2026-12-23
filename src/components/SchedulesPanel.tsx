// The schedules half of the Library: recurring prompts that start a task or go
// to Project chat, with
// missed and skipped runs shown where the user looks for them rather than as
// notifications, which share one short-lived slot.

import { For, Show, createMemo, createSignal, untrack, type JSX } from 'solid-js';
import {
  SCHEDULE_TEMPLATES,
  checkSchedule,
  describePreset,
  nextRunAfter,
  scheduleAnchor,
  scheduleDraftError,
  scheduleFingerprint,
  weekdayName,
  type ProjectSchedule,
  type SchedulePreset,
} from '../lib/schedules';
import { errMessage } from '../lib/log';
import {
  SCHEDULE_CHECK_LIMITS,
  wakesToday,
  type ScheduleCheckOutcome,
} from '../lib/schedule-check';
import { store } from '../store/core';
import {
  dismissMissedRun,
  installedAgent,
  needsScheduleConfirmation,
  openScheduledTask,
  projectSchedules,
  removeSchedule,
  runScheduleNow,
  saveSchedule,
  scheduleRunWaiting,
  setScheduleEnabled,
  type ScheduleDraft,
} from '../store/schedules';
import type { Project } from '../store/types';

const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const formatTime = (iso: string | Date) => timeFormat.format(new Date(iso));

const CHECK_OUTCOMES: Record<ScheduleCheckOutcome, string> = {
  baseline: 'recorded its first output',
  unchanged: 'no change',
  // A change found while Project chat was busy is held, so this does not claim a wake.
  changed: 'output changed',
  failed: 'failed',
  capped: 'daily wakes used up',
};

/** The check's latest result and today's wakes, for the schedule's card. */
export function checkStatusLabel(schedule: ProjectSchedule, now = new Date()): string | null {
  if (!schedule.check) return null;
  const state = schedule.checkState;
  const wakes = `${wakesToday(state, now)} of ${schedule.check.dailyWakes} wakes today`;
  if (!state?.checkedAt || !state.outcome) return `Not checked yet · ${wakes}`;
  return `Last check ${formatTime(state.checkedAt)}: ${CHECK_OUTCOMES[state.outcome]} · ${wakes}`;
}

function agentLabel(agentId: string): string {
  return store.availableAgents.find((a) => a.id === agentId)?.name ?? agentId;
}

/** When it runs next, as the runner will see it at its next check, within a minute. */
export function nextRunLabel(schedule: ProjectSchedule, now = new Date()): string {
  if (!schedule.enabled) return schedule.proposed ? 'Proposed by Project chat' : 'Off';
  const check = checkSchedule(schedule.preset, scheduleAnchor(schedule), now);
  if (check.kind === 'due') return 'Starting within a minute';
  // A missed run is only recorded, so the next one counts from now.
  const next = check.kind === 'waiting' ? check.next : nextRunAfter(schedule.preset, now);
  return next ? `Next run ${formatTime(next)}` : 'No run left';
}

/** The editor's subject; `turnOn` opens it switched on, from the card's toggle. */
interface Editing {
  id: string;
  turnOn: boolean;
}

export function SchedulesPanel(props: { project: Project }) {
  const schedules = () => projectSchedules(props.project.id);
  // null: no editor; id 'new': a new schedule; otherwise the schedule being edited.
  // One editor at a time: its draft belongs to the schedule it opened for.
  const [editing, setEditing] = createSignal<Editing | null>(null);

  return (
    <>
      <div
        class="memory-body"
        id="library-view"
        role="tabpanel"
        aria-labelledby="library-tab-schedules"
      >
        <div class="library-toolbar">
          <small class="library-count">
            {`${schedules().length} schedules, ${schedules().filter((s) => s.enabled).length} on`}
          </small>
          <button
            type="button"
            disabled={editing() !== null}
            onClick={() => setEditing({ id: 'new', turnOn: false })}
          >
            New schedule
          </button>
        </div>
        <Show when={editing()} keyed>
          {(subject) => (
            <ScheduleEditor
              project={props.project}
              existing={schedules().find((s) => s.id === subject.id)}
              turnOn={subject.turnOn}
              onDone={() => setEditing(null)}
            />
          )}
        </Show>
        <For
          each={schedules()}
          fallback={
            <Show when={!editing()}>
              <p class="library-empty">
                No schedules yet. A schedule starts a task with the same prompt at set times, or
                sends it to Project chat, such as a weekly tidy-up of the project memory or a
                morning issue triage.
              </p>
            </Show>
          }
        >
          {(schedule) => (
            <ScheduleCard
              project={props.project}
              schedule={schedule}
              onEdit={(turnOn) => setEditing({ id: schedule.id, turnOn })}
              editorOpen={editing() !== null}
            />
          )}
        </For>
      </div>
    </>
  );
}

function ScheduleCard(props: {
  project: Project;
  schedule: ProjectSchedule;
  /** Another editor's draft would be lost, so Edit waits until it closes. */
  editorOpen: boolean;
  onEdit: (turnOn: boolean) => void;
}) {
  const [error, setError] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [deleting, setDeleting] = createSignal(false);
  const open = () => openScheduledTask(props.schedule.id);
  const toChat = () => props.schedule.target === 'project-chat';
  const waiting = () => toChat() && scheduleRunWaiting(props.project.id, props.schedule.id);

  async function act(action: () => unknown): Promise<void> {
    if (busy()) return;
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(errMessage(err));
    } finally {
      setBusy(false);
    }
  }

  // Run now starts what the user confirmed; anything else first shows what it does.
  const [confirmingRun, setConfirmingRun] = createSignal(false);
  const runNow = (confirm = false) => {
    if (!confirm && props.schedule.confirmed !== scheduleFingerprint(props.schedule)) {
      setError('');
      setConfirmingRun(true);
      return;
    }
    setConfirmingRun(false);
    const projectId = props.project.id;
    const scheduleId = props.schedule.id;
    void act(() => runScheduleNow(projectId, scheduleId, { confirm }));
  };

  return (
    <article class="memory-card schedule-card" data-enabled={props.schedule.enabled}>
      <header>
        <b>{props.schedule.name}</b>
        <small>{describePreset(props.schedule.preset)}</small>
      </header>
      <p class="memory-stale">
        {nextRunLabel(props.schedule)}
        {' · '}
        <Show
          when={toChat()}
          fallback={
            <>
              {agentLabel(props.schedule.agentId)}
              {props.schedule.skipPermissions ? ', without permission prompts' : ''}
            </>
          }
        >
          To Project chat
        </Show>
        <Show when={props.schedule.lastRunAt}>{(at) => <> · Last run {formatTime(at())}</>}</Show>
        <Show when={open()}>{(task) => <> · {task().name} is still open</>}</Show>
        <Show when={waiting()}> · Its last run waits for Project chat</Show>
      </p>
      <Show when={toChat() && checkStatusLabel(props.schedule)}>
        {(label) => <p class="memory-stale">{label()}</p>}
      </Show>
      <Show when={props.schedule.missedAt}>
        {(at) => (
          <div class="memory-row schedule-missed">
            <span>Missed the run at {formatTime(at())}: the app was closed or asleep.</span>
            <button type="button" disabled={busy()} onClick={() => runNow()}>
              Run now
            </button>
            <button
              type="button"
              disabled={busy()}
              onClick={() => dismissMissedRun(props.project.id, props.schedule.id)}
            >
              Dismiss
            </button>
          </div>
        )}
      </Show>
      <Show when={props.schedule.skipped}>
        {(skipped) => (
          <p class="memory-stale">
            Did not run at {formatTime(skipped().at)}: {skipped().reason}
          </p>
        )}
      </Show>
      <div class="memory-row">
        <label class="memory-toggle">
          <input
            type="checkbox"
            checked={props.schedule.enabled}
            disabled={busy()}
            onChange={(e) => {
              const on = e.currentTarget.checked;
              const input = e.currentTarget;
              // Turning on something unconfirmed goes through the editor, which shows what it does.
              if (
                on &&
                needsScheduleConfirmation(props.schedule, { ...props.schedule, enabled: on })
              ) {
                input.checked = false;
                if (props.editorOpen) setError('Save or cancel the schedule being edited first.');
                else props.onEdit(true);
                return;
              }
              const projectId = props.project.id;
              const scheduleId = props.schedule.id;
              void act(() => setScheduleEnabled(projectId, scheduleId, on));
            }}
          />
          On
        </label>
        <Show when={!props.schedule.missedAt}>
          <button
            type="button"
            disabled={busy() || !!open() || waiting()}
            title={
              open()
                ? 'The previous run is still open'
                : waiting()
                  ? 'The previous run still waits for Project chat'
                  : undefined
            }
            onClick={() => runNow()}
          >
            Run now
          </button>
        </Show>
        <button type="button" disabled={props.editorOpen} onClick={() => props.onEdit(false)}>
          Edit
        </button>
        <Show
          when={deleting()}
          fallback={
            <button type="button" onClick={() => setDeleting(true)}>
              Delete
            </button>
          }
        >
          <span>Delete this schedule?</span>
          <button
            type="button"
            class="schedule-confirm-action"
            onClick={() => removeSchedule(props.project.id, props.schedule.id)}
          >
            Delete
          </button>
          <button type="button" onClick={() => setDeleting(false)}>
            Keep
          </button>
        </Show>
        {/* In the row, always there: an error appearing moves nothing below it. */}
        <span class="library-error" role="alert">
          {error()}
        </span>
      </div>
      <Show when={confirmingRun()}>
        <ScheduleConfirmation project={props.project} draft={props.schedule} next={null} runNow />
        <div class="memory-row">
          <button
            type="button"
            class="schedule-confirm-action"
            disabled={busy()}
            onClick={() => runNow(true)}
          >
            Confirm and run
          </button>
          <button type="button" onClick={() => setConfirmingRun(false)}>
            Cancel
          </button>
        </div>
      </Show>
    </article>
  );
}

type PresetKind = SchedulePreset['kind'];

function defaultPreset(kind: PresetKind): SchedulePreset {
  switch (kind) {
    case 'daily':
    case 'weekdays':
      return { kind, time: '09:00' };
    case 'weekly':
      return { kind, day: 1, time: '09:00' };
    case 'every-hours':
      return { kind, hours: 6 };
    case 'once': {
      const tomorrow = new Date(Date.now() + 86_400_000);
      const pad = (n: number) => String(n).padStart(2, '0');
      return {
        kind,
        at: `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())}T09:00`,
      };
    }
  }
}

function presetTime(preset: SchedulePreset): string | undefined {
  return 'time' in preset ? preset.time : undefined;
}

function PresetFields(props: { preset: SchedulePreset; onChange: (p: SchedulePreset) => void }) {
  return (
    <>
      <select
        aria-label="Repeats"
        value={props.preset.kind}
        onChange={(e) => props.onChange(defaultPreset(e.currentTarget.value as PresetKind))}
      >
        <option value="daily">Every day</option>
        <option value="weekdays">Weekdays</option>
        <option value="weekly">Every week</option>
        <option value="every-hours">Every few hours</option>
        <option value="once">Once</option>
      </select>
      <Show when={props.preset.kind === 'weekly' && props.preset}>
        {(preset) => (
          <select
            aria-label="Day"
            value={String(preset().day)}
            onChange={(e) => props.onChange({ ...preset(), day: Number(e.currentTarget.value) })}
          >
            <For each={[1, 2, 3, 4, 5, 6, 0]}>
              {(day) => <option value={String(day)}>{weekdayName(day)}</option>}
            </For>
          </select>
        )}
      </Show>
      <Show when={presetTime(props.preset)}>
        {(time) => (
          <input
            type="time"
            aria-label="Time"
            value={time()}
            onInput={(e) => {
              const preset = props.preset;
              if ('time' in preset) props.onChange({ ...preset, time: e.currentTarget.value });
            }}
          />
        )}
      </Show>
      <Show when={props.preset.kind === 'every-hours' && props.preset}>
        {(preset) => (
          <label class="memory-toggle">
            every
            <input
              type="number"
              aria-label="Hours"
              min="1"
              max="168"
              value={preset().hours}
              style={{ width: '64px' }}
              onInput={(e) =>
                props.onChange({ ...preset(), hours: Math.trunc(Number(e.currentTarget.value)) })
              }
            />
            hours
          </label>
        )}
      </Show>
      <Show when={props.preset.kind === 'once' && props.preset}>
        {(preset) => (
          <input
            type="datetime-local"
            aria-label="Date and time"
            value={preset().at}
            onInput={(e) => props.onChange({ ...preset(), at: e.currentTarget.value })}
          />
        )}
      </Show>
    </>
  );
}

function ScheduleEditor(props: {
  project: Project;
  existing: ProjectSchedule | undefined;
  /** Opened from the card's On toggle: the draft starts switched on. */
  turnOn?: boolean;
  onDone: () => void;
}) {
  const installed = () => store.availableAgents.filter((a) => a.available !== false);
  const firstAgent = () => installedAgent(store.lastAgentId ?? '')?.id ?? installed()[0]?.id ?? '';
  // The editor edits a copy; a change saved elsewhere meanwhile does not reset the form.
  const existing = untrack(() => props.existing);
  const initial: ScheduleDraft = existing
    ? { ...existing, enabled: existing.enabled || untrack(() => props.turnOn === true) }
    : {
        name: '',
        preset: defaultPreset('daily'),
        prompt: '',
        agentId: firstAgent(),
        skipPermissions: false,
        closeIfUnchanged: false,
        enabled: true,
      };
  const [draft, setDraft] = createSignal<ScheduleDraft>(initial);
  const [confirming, setConfirming] = createSignal(false);
  const [error, setError] = createSignal('');
  const set = (change: Partial<ScheduleDraft>) => {
    setDraft((d) => ({ ...d, ...change }));
    setConfirming(false);
  };
  const preview = createMemo(() => nextRunAfter(draft().preset, new Date()));

  function save(confirmed: boolean) {
    setError('');
    if (!confirmed && needsScheduleConfirmation(props.existing, draft())) {
      // Show what it will do only for a draft that can be saved.
      const problem = scheduleDraftError(draft());
      if (problem) setError(problem);
      else setConfirming(true);
      return;
    }
    try {
      // The schedule the editor opened on, even once it is gone: saving then
      // says so, rather than bringing a deleted schedule back as a new one.
      saveSchedule(props.project.id, draft(), existing?.id);
      props.onDone();
    } catch (err) {
      setError(errMessage(err));
    }
  }

  return (
    <form
      class="memory-add schedule-editor"
      aria-label={props.existing ? 'Edit schedule' : 'New schedule'}
      onSubmit={(e) => {
        e.preventDefault();
        save(false);
      }}
    >
      <Show when={!props.existing}>
        <div class="memory-row">
          <span>Start from</span>
          <For each={SCHEDULE_TEMPLATES}>
            {(template) => (
              <button
                type="button"
                onClick={() =>
                  set({ name: template.name, preset: template.preset, prompt: template.prompt })
                }
              >
                {template.name}
              </button>
            )}
          </For>
        </div>
      </Show>
      <div class="memory-row">
        <input
          type="text"
          aria-label="Name"
          placeholder="Name"
          value={draft().name}
          onInput={(e) => set({ name: e.currentTarget.value })}
        />
      </div>
      <div class="memory-row">
        <PresetFields preset={draft().preset} onChange={(preset) => set({ preset })} />
        <span class="memory-stale">
          {preview() ? `First run ${formatTime(preview() ?? '')}` : 'That time has passed.'}
        </span>
      </div>
      <textarea
        aria-label="Prompt"
        rows={5}
        placeholder="The prompt each run starts with. {{lastRun}} becomes the time of the previous run."
        value={draft().prompt}
        onInput={(e) => set({ prompt: e.currentTarget.value })}
      />
      <div class="memory-row">
        <select
          aria-label="Each run"
          value={draft().target ?? 'task'}
          onChange={(e) =>
            set({ target: e.currentTarget.value === 'project-chat' ? 'project-chat' : undefined })
          }
        >
          <option value="task">Starts a task</option>
          <option value="project-chat">Goes to Project chat</option>
        </select>
        {/* Project chat runs in its own session, with its own agent and permissions. */}
        <Show when={draft().target !== 'project-chat'}>
          <select
            aria-label="Agent"
            value={draft().agentId}
            onChange={(e) => set({ agentId: e.currentTarget.value })}
          >
            <For each={installed()}>
              {(agent) => <option value={agent.id}>{agent.name}</option>}
            </For>
            {/* A saved schedule keeps its agent after it is uninstalled; runs are skipped. */}
            <Show when={draft().agentId && !installedAgent(draft().agentId)}>
              <option value={draft().agentId}>{agentLabel(draft().agentId)} (not installed)</option>
            </Show>
          </select>
          <label class="memory-toggle">
            <input
              type="checkbox"
              checked={draft().skipPermissions}
              onChange={(e) => set({ skipPermissions: e.currentTarget.checked })}
            />
            Skip permission prompts
          </label>
          <label class="memory-toggle">
            <input
              type="checkbox"
              checked={draft().closeIfUnchanged}
              onChange={(e) => set({ closeIfUnchanged: e.currentTarget.checked })}
            />
            Close if nothing changed
          </label>
        </Show>
        <label class="memory-toggle">
          <input
            type="checkbox"
            checked={draft().enabled}
            onChange={(e) => set({ enabled: e.currentTarget.checked })}
          />
          On
        </label>
      </div>
      <Show when={draft().target === 'project-chat'}>
        <CheckFields check={draft().check} onChange={(check) => set({ check })} />
      </Show>
      <Show when={confirming()}>
        <ScheduleConfirmation project={props.project} draft={draft()} next={preview()} />
      </Show>
      <div class="memory-row">
        <Show
          when={confirming()}
          fallback={
            <button type="submit" class="schedule-confirm-action">
              Save
            </button>
          }
        >
          <button type="button" class="schedule-confirm-action" onClick={() => save(true)}>
            Confirm and save
          </button>
        </Show>
        <button type="button" onClick={() => props.onDone()}>
          Cancel
        </button>
        <span class="library-error" role="alert">
          {error()}
        </span>
      </div>
    </form>
  );
}

/** "Only when this changes": the command, and how often a day it may wake Project chat. */
function CheckFields(props: {
  check: ScheduleDraft['check'];
  onChange: (check: ScheduleDraft['check']) => void;
}) {
  return (
    <>
      <div class="memory-row">
        <label class="memory-toggle">
          <input
            type="checkbox"
            checked={!!props.check}
            onChange={(e) =>
              props.onChange(
                e.currentTarget.checked
                  ? { command: '', dailyWakes: SCHEDULE_CHECK_LIMITS.defaultDailyWakes }
                  : undefined,
              )
            }
          />
          Only when this changes
        </label>
        <Show when={props.check}>
          {(check) => (
            <label class="memory-toggle">
              at most
              <input
                type="number"
                aria-label="Wakes a day"
                min="1"
                max={SCHEDULE_CHECK_LIMITS.maxDailyWakes}
                value={check().dailyWakes}
                style={{ width: '64px' }}
                onInput={(e) =>
                  props.onChange({
                    ...check(),
                    dailyWakes: Math.trunc(Number(e.currentTarget.value)),
                  })
                }
              />
              wakes a day
            </label>
          )}
        </Show>
      </div>
      <Show when={props.check}>
        {(check) => (
          <input
            type="text"
            aria-label="Check command"
            placeholder="A command run in the project folder, e.g. gh issue list --label bug --json number"
            value={check().command}
            onInput={(e) => props.onChange({ ...check(), command: e.currentTarget.value })}
          />
        )}
      </Show>
    </>
  );
}

/** What each run will do, shown before a schedule is turned on or its run changes. */
export function ScheduleConfirmation(props: {
  project: Project;
  draft: ScheduleDraft;
  next: Date | null;
  /** Shown for one run now, not for the schedule's timing. */
  runNow?: boolean;
}): JSX.Element {
  const where = () =>
    props.project.isGitRepo === false
      ? 'in the project folder'
      : 'in a new worktree of its own, branched from the project’s base branch';
  const when = () =>
    props.runNow
      ? 'Now it '
      : `${props.next ? `From ${formatTime(props.next)}, ` : ''}${describePreset(
          props.draft.preset,
        ).replace(/^./, (c) => c.toLowerCase())}, it `;
  return (
    <section class="schedule-confirmation" aria-label="What this schedule does">
      <Show
        when={props.draft.target === 'project-chat'}
        fallback={
          <>
            <p>
              {when()}starts a {agentLabel(props.draft.agentId)} task {where()}, on this computer
              rather than in Docker. Each run starts a paid agent session.
            </p>
            <p>
              {props.draft.skipPermissions
                ? 'Permission prompts are skipped, so the run works unattended, including commands and file changes the agent decides on.'
                : 'The run stops at its first permission prompt and waits until you answer it.'}
              {props.draft.closeIfUnchanged && props.project.isGitRepo !== false
                ? ' A run that changes nothing in the repository closes itself, and History keeps its prompt and last output.'
                : ''}
            </p>
          </>
        }
      >
        <p>
          {when()}sends this prompt to the project’s Project chat, which may start tasks to carry it
          out. Each run is a paid turn of Project chat’s session, with its own agent and permission
          settings.
        </p>
        <p>
          While Project chat is working, or Plan has not opened it, the prompt waits above its
          prompt box. A run is skipped while the previous one still waits.
        </p>
        <Show when={props.draft.check}>
          {(check) => (
            <>
              <p>
                Each run first runs this command in the project folder, on this computer. Project
                chat is woken only when its output differs from the last run's, with the output
                quoted, and at most {check().dailyWakes} times a day. The first run only records the
                output.
              </p>
              <pre class="library-output">{check().command}</pre>
            </>
          )}
        </Show>
      </Show>
      <pre class="library-output">{props.draft.prompt}</pre>
    </section>
  );
}
