import { createEffect, createMemo, createSignal, on, Show, untrack, type Accessor } from 'solid-js';
import { kanbanAgentTaskId } from '../documents/task-id';
import { projectChatSettingOn, type ProjectChatSetting } from '../lib/project-chat';
import { isUsersMessage } from '../lib/project-chat-app-messages';
import {
  projectChatSettings,
  projectChatCreatedTaskIds,
  setProjectChatSetting,
  startedFromProjectChatCard,
} from '../store/project-chat';
import { openProjectChatSettings } from '../store/project-chat-settings-dialog';
import { isAgentSuspended } from '../store/agent-suspend';
import { waitingTasks } from '../store/task-queue';
import { isTaskSuggestionInHand } from '../store/task-suggestions';
import { sendStagedReports } from '../store/project-chat-reports';
import { store } from '../store/core';
import type { Task } from '../store/types';

// The tray offers each Project chat setting that is off where it would have
// helped: turning it on ends the offer while it stays on, hiding the offer ends
// it for the project. Quiet on purpose, as routine as the tray's own rows.

/** Whether the offer for `setting` may show: the setting is off and the user has not hidden it. */
function offered(projectId: string, setting: ProjectChatSetting, hidden: ProjectChatSetting) {
  const settings = projectChatSettings(projectId);
  return !projectChatSettingOn(settings, setting) && settings[hidden] !== true;
}

function HintOffer(props: {
  label: string;
  title: string;
  hideLabel?: string;
  onAccept: () => void;
  onHide: () => void;
}) {
  return (
    <span class="project-chat-offer">
      <button type="button" title={props.title} onClick={() => props.onAccept()}>
        {props.label}
      </button>
      <button
        type="button"
        class="project-chat-offer-hide"
        aria-label={props.hideLabel ?? `Hide “${props.label}” for this project`}
        title={props.hideLabel ?? 'Hide for this project'}
        onClick={() => props.onHide()}
      >
        ×
      </button>
    </span>
  );
}

/** Beside a staged batch's Send: turns automatic sending on and sends this batch. */
export function AutoSendHint(props: { projectId: string }) {
  return (
    <Show when={offered(props.projectId, 'autoSendReports', 'autoSendHintHidden')}>
      <HintOffer
        label="Always send automatically"
        title="Turns on Send task reports automatically for this project and sends these reports"
        onAccept={() => {
          setProjectChatSetting(props.projectId, 'autoSendReports', true);
          sendStagedReports(props.projectId);
        }}
        onHide={() => setProjectChatSetting(props.projectId, 'autoSendHintHidden', true)}
      />
    </Show>
  );
}

/**
 * Whether Project chat's session has ended, so what waits cannot reach it until
 * it runs again. Not while its agent is still being set up, which passes, or
 * while it is suspended.
 */
export function outboxWaitsForStart(projectId: string): boolean {
  const agentId = store.tasks[kanbanAgentTaskId(projectId)]?.agentIds[0];
  const agent = agentId ? store.agents[agentId] : undefined;
  // A suspended session waits for the user's Resume, which keeping it running skips.
  return agent?.status === 'exited' && !isAgentSuspended(agent);
}

/** Beside what waits while Project chat is not running: keeps it running, which restarts it. */
export function KeepRunningHint(props: { projectId: string }) {
  return (
    <Show
      when={
        outboxWaitsForStart(props.projectId) &&
        offered(props.projectId, 'keepRunning', 'keepRunningHintHidden')
      }
    >
      <HintOffer
        label="Keep Project chat running"
        title="Restarts Project chat in a few seconds and after each exit, so what waits here reaches it"
        onAccept={() => setProjectChatSetting(props.projectId, 'keepRunning', true)}
        onHide={() => setProjectChatSetting(props.projectId, 'keepRunningHintHidden', true)}
      />
    </Show>
  );
}

/**
 * Whether the user is starting one of Project chat's cards now, or one in its
 * line has its turn. It is marked started only after its task exists, so a task
 * appearing meanwhile is that one, not one Project chat started on its own.
 */
function cardInHand(projectId: string): boolean {
  return waitingTasks(kanbanAgentTaskId(projectId)).some((card) => isTaskSuggestionInHand(card.id));
}

/** Whether the user's own message is what Project chat acts on, so a task it starts now is theirs. */
function askedByUser(projectId: string): boolean {
  return isUsersMessage(store.tasks[kanbanAgentTaskId(projectId)]?.lastPrompt ?? '');
}

/**
 * The task Project chat started on its own while the tray was mounted, for the
 * confirm offer: one that appeared while confirming was off and that the user
 * did not ask for. Tasks open before the tray mounted are not counted, so an
 * old task, or one the user approved from a card before turning confirming off,
 * never raises it.
 */
export function createConfirmHintTask(projectId: string): Accessor<Task | undefined> {
  const seen = new Set(untrack(() => projectChatCreatedTaskIds(projectId)));
  const [startedId, setStartedId] = createSignal<string>();
  createEffect(
    on(
      () => projectChatCreatedTaskIds(projectId),
      (ids) => {
        for (const id of ids) {
          if (seen.has(id)) continue;
          seen.add(id);
          if (
            untrack(
              () =>
                projectChatSettings(projectId).confirmTasks === false &&
                !askedByUser(projectId) &&
                !cardInHand(projectId),
            )
          )
            setStartedId(id);
        }
      },
    ),
  );
  const task = createMemo(() => {
    const id = startedId();
    const found = id ? store.tasks[id] : undefined;
    return found &&
      !found.closingStatus &&
      !startedFromProjectChatCard(projectId, found.id) &&
      offered(projectId, 'confirmTasks', 'confirmTasksHintHidden')
      ? found
      : undefined;
  });
  return task;
}

/** After Project chat started a task on its own: says so, and leads to the setting. */
export function StartedAlone(props: { projectId: string; task: Task | undefined }) {
  return (
    <Show when={props.task}>
      {(task) => (
        <p class="project-chat-offer-row">
          <span>Project chat started “{task().name}” on its own.</span>
          <HintOffer
            label="Change this…"
            hideLabel="Hide such notices for this project"
            title="Opens Project chat’s settings: turn off Start tasks you didn’t ask for, and what it creates unasked waits for you under Proposed"
            onAccept={() => openProjectChatSettings(props.projectId)}
            onHide={() => setProjectChatSetting(props.projectId, 'confirmTasksHintHidden', true)}
          />
        </p>
      )}
    </Show>
  );
}
