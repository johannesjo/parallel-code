// The tasks in Project chat's line, above its prompt box. Each starts by itself as a place
// frees up, so the list stays closed; its summary says when one could not start.

import './TaskSuggestionCards.css';
import './project-chat.css';
import { For, onCleanup, Show, untrack } from 'solid-js';
import type { TaskSuggestion } from '../../electron/shared/task-suggestion';
import { countLabel } from '../lib/plural';
import { store } from '../store/core';
import { openSettingsTab } from '../store/focus';
import { dismissTaskProposal, startTaskProposal } from '../store/task-proposals';
import { clearQueueFailures, queueFailure, queueMoves } from '../store/task-queue';
import { isTaskSuggestionInHand, isTaskSuggestionStarting } from '../store/task-suggestions';
import type { HeldRows } from './held-rows';
import { announceStart } from './TaskSuggestionCards';

/** What a row says besides its name: why it could not start, or where it starts if elsewhere. */
function rowNote(task: TaskSuggestion): string {
  const failure = queueFailure(task.id);
  if (failure) return `Could not start: ${failure}`;
  if (task.projectId === undefined) return '';
  const name = store.projects.find((p) => p.id === task.projectId)?.name ?? 'a removed project';
  return `In project “${name}”`;
}

function QueuedRow(props: {
  task: TaskSuggestion;
  waits: boolean;
  onStart: () => void;
  onDismiss: () => void;
}) {
  const busy = () => isTaskSuggestionInHand(props.task.id);
  const note = () => {
    if (props.waits) return rowNote(props.task);
    return props.task.status === 'started' ? 'Started' : 'No longer in line';
  };
  return (
    <li class="finished-task" classList={{ 'finished-task-past': !props.waits }}>
      <div class="finished-task-head">
        <span class="finished-task-name" title={props.task.title}>
          {props.task.title}
        </span>
        <span class="finished-task-status" title={note()}>
          <span
            class="finished-task-standing"
            classList={{ 'finish-request-conflict': props.waits && !!queueFailure(props.task.id) }}
          >
            {note()}
          </span>
        </span>
      </div>
      <p class="task-suggestion-tldr finished-task-result" title={props.task.tldr}>
        {props.task.tldr}
      </p>
      <div class="task-suggestion-actions">
        <button
          type="button"
          class="task-suggestion-start"
          aria-label={`Start now: ${props.task.title}`}
          title="Starts it at once, past the limit of open tasks"
          disabled={!props.waits || busy()}
          onClick={() => props.onStart()}
        >
          {isTaskSuggestionStarting(props.task.id) ? 'Starting…' : 'Start now'}
        </button>
        <button
          type="button"
          class="task-suggestion-dismiss"
          aria-label={`Dismiss: ${props.task.title}`}
          title="Takes it out of the line; Project chat hears of it"
          disabled={!props.waits || busy()}
          onClick={() => props.onDismiss()}
        >
          Dismiss
        </button>
      </div>
    </li>
  );
}

/** `list`: the tasks in line, the next one first (`queuedTasks`). */
export function QueuedTasks(props: { creatorTaskId: string; list: HeldRows<TaskSuggestion> }) {
  const failed = () => props.list.listed().filter((task) => queueFailure(task.id));
  const standing = () => {
    if (queueMoves(props.creatorTaskId)) return 'started as open ones close';
    return store.mcpOrchestrationEnabled
      ? 'on hold while Project chat is paused'
      : 'on hold while agents may not orchestrate tasks';
  };
  // Removing the list from under the pointer, as dismissing its last row does, fires no leave.
  onCleanup(() => props.list.hold(false));
  function dismiss(task: TaskSuggestion): void {
    // Goes at once, also under the pointer; the next move holds the others again.
    props.list.hold(false);
    dismissTaskProposal(props.creatorTaskId, task.id);
  }
  return (
    <details
      class="task-suggestion"
      aria-label="Tasks in line"
      // As the list first shows only: opening later would move what the user reads.
      open={untrack(() => failed().length > 0)}
    >
      <summary>
        Tasks in line ({props.list.listed().length}),{' '}
        <Show when={failed().length > 0} fallback={standing()}>
          <span class="finish-request-conflict">{failed().length} could not start</span>
        </Show>
      </summary>
      <div class="project-chat-tray-item">
        <span class="task-suggestion-tldr">
          Project chat keeps at most {countLabel(store.maxIndependentTasksPerCreator, 'task')} open.
        </span>
        <Show when={failed().length > 0}>
          <button
            type="button"
            title="Puts the tasks that could not start back in line"
            onClick={() => clearQueueFailures(failed().map((task) => task.id))}
          >
            Try again
          </button>
        </Show>
        <button
          type="button"
          title="Opens Settings → Orchestration, which has the limit"
          onClick={() => openSettingsTab('orchestration')}
        >
          Change limit
        </button>
      </div>
      <ul
        class="finished-tasks"
        onPointerMove={() => props.list.hold(true)}
        onPointerLeave={() => props.list.hold(false)}
      >
        <For each={props.list.rows()}>
          {(task) => (
            <QueuedRow
              task={task}
              waits={props.list.listed().includes(task)}
              onStart={() =>
                void announceStart(task.title, startTaskProposal(props.creatorTaskId, task.id))
              }
              onDismiss={() => dismiss(task)}
            />
          )}
        </For>
      </ul>
    </details>
  );
}
