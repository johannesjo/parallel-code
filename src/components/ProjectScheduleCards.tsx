// Schedules Project chat proposed, decided beside the chat. Turning one on takes
// two steps, as on the Schedules tab: its runs cost money and start without the
// user, so a dialog first shows what each one does.

import { For, Show, createSignal } from 'solid-js';
import { errMessage } from '../lib/log';
import { describePreset, nextRunAfter, type ProjectSchedule } from '../lib/schedules';
import { store } from '../store/core';
import { NOTIFICATION_ERROR_MS, showNotification } from '../store/notification';
import { openProjectTab } from '../store/project-tab';
import { scheduleProposals } from '../store/schedule-proposals';
import { removeSchedule, saveSchedule } from '../store/schedules';
import type { Project } from '../store/types';
import { ConfirmDialog } from './ConfirmDialog';
import { ScheduleConfirmation } from './SchedulesPanel';

function ScheduleProposalCard(props: { project: Project; schedule: ProjectSchedule }) {
  const [confirming, setConfirming] = createSignal(false);
  const action = () =>
    props.schedule.target === 'project-chat' ? 'Sends a prompt to Project chat' : 'Starts a task';

  function turnOn() {
    const { id, name } = props.schedule;
    setConfirming(false);
    try {
      saveSchedule(props.project.id, { ...props.schedule, enabled: true }, id);
      showNotification(`Schedule turned on: ${name}`, { tone: 'success' });
    } catch (error) {
      showNotification(`The schedule stays off: ${errMessage(error)}`, {
        durationMs: NOTIFICATION_ERROR_MS,
      });
    }
  }

  return (
    <article class="task-suggestion" aria-label={`Proposed schedule: ${props.schedule.name}`}>
      <div class="task-suggestion-label">Schedule from Project chat</div>
      <div class="task-suggestion-title">{props.schedule.name}</div>
      <p class="task-suggestion-tldr">
        {describePreset(props.schedule.preset)} · {action()}
      </p>
      <div class="task-suggestion-actions">
        <button
          type="button"
          class="task-suggestion-start"
          title="Shows what each run does before you turn it on"
          onClick={() => setConfirming(true)}
        >
          Turn on…
        </button>
        <button
          type="button"
          title="Opens the Schedules tab, where you can change it before turning it on"
          onClick={() => openProjectTab(props.project.id, 'schedules')}
        >
          Edit
        </button>
        <button
          type="button"
          class="task-suggestion-dismiss"
          onClick={() => removeSchedule(props.project.id, props.schedule.id)}
        >
          Dismiss
        </button>
      </div>
      <ConfirmDialog
        open={confirming()}
        width="560px"
        title={`Turn on “${props.schedule.name}”?`}
        message={
          <ScheduleConfirmation
            project={props.project}
            draft={props.schedule}
            next={nextRunAfter(props.schedule.preset, new Date())}
          />
        }
        confirmLabel="Turn on"
        onConfirm={turnOn}
        onCancel={() => setConfirming(false)}
      />
    </article>
  );
}

/** One card per schedule that still waits for the user's decision. */
export function ScheduleProposalCards(props: { projectId: string }) {
  return (
    <Show when={store.projects.find((p) => p.id === props.projectId)}>
      {(project) => (
        <For each={scheduleProposals(props.projectId)}>
          {(schedule) => <ScheduleProposalCard project={project()} schedule={schedule} />}
        </For>
      )}
    </Show>
  );
}
