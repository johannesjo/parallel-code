// The tasks in Project chat's line, in its Open tasks list. Each starts by itself as a place frees
// up; one that could not start waits for the user apart from them.

import './TaskSuggestionCards.css';
import './project-chat.css';
import { For } from 'solid-js';
import type { TaskSuggestion } from '../../electron/shared/task-suggestion';
import { countLabel } from '../lib/plural';
import { store } from '../store/core';
import { openSettingsTab } from '../store/focus';
import { dismissTaskProposal, startTaskProposal } from '../store/task-proposals';
import { clearQueueFailures, queueFailure, queueMoves } from '../store/task-queue';
import { isTaskSuggestionInHand, isTaskSuggestionStarting } from '../store/task-suggestions';
import type { HeldRows } from './held-rows';
import { announceStart } from './TaskSuggestionCards';

/** Where a task starts that is not for this project. */
function rowNote(task: TaskSuggestion): string {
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
    <li class="queued-task" classList={{ 'queued-task-past': !props.waits }}>
      <div class="queued-task-head">
        <span class="queued-task-name" title={props.task.title}>
          {props.task.title}
        </span>
        <span class="queued-task-status" title={note()}>
          <span class="queued-task-standing">{note()}</span>
        </span>
      </div>
      <p class="task-suggestion-tldr queued-task-result" title={props.task.tldr}>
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

const start = (creatorTaskId: string, task: TaskSuggestion) =>
  void announceStart(task.title, startTaskProposal(creatorTaskId, task.id));

/** `list`: the tasks in line, the next one first (`queuedTasks`). */
export function QueuedTasks(props: { creatorTaskId: string; list: HeldRows<TaskSuggestion> }) {
  const standing = () => {
    if (queueMoves(props.creatorTaskId)) return 'They start as open ones close.';
    return store.mcpOrchestrationEnabled
      ? 'On hold while Project chat is paused.'
      : 'On hold while agents may not orchestrate tasks.';
  };
  return (
    <div class="task-suggestion">
      <div class="project-chat-tray-item">
        <span class="task-suggestion-tldr">
          Project chat keeps at most {countLabel(store.maxIndependentTasksPerCreator, 'task')} open.{' '}
          {standing()}
        </span>
        <button
          type="button"
          title="Opens Settings → Orchestration, which has the limit"
          onClick={() => openSettingsTab('orchestration')}
        >
          Change limit
        </button>
      </div>
      <ul class="queued-tasks">
        <For each={props.list.rows()}>
          {(task) => (
            <QueuedRow
              task={task}
              waits={props.list.listed().includes(task)}
              onStart={() => start(props.creatorTaskId, task)}
              onDismiss={() => dismissTaskProposal(props.creatorTaskId, task.id)}
            />
          )}
        </For>
      </ul>
    </div>
  );
}

/** One that lost its turn: the line goes on without it until the user decides. */
export function UnstartedTask(props: { creatorTaskId: string; task: TaskSuggestion }) {
  const busy = () => isTaskSuggestionInHand(props.task.id);
  return (
    <article class="task-suggestion" aria-label={`Could not start: ${props.task.title}`}>
      <div class="task-suggestion-title">{props.task.title}</div>
      <p class="task-suggestion-tldr">Could not start: {queueFailure(props.task.id)}</p>
      <div class="task-suggestion-actions">
        <button
          type="button"
          class="task-suggestion-start"
          title="Puts it back in line"
          disabled={busy()}
          onClick={() => clearQueueFailures([props.task.id])}
        >
          Try again
        </button>
        <button
          type="button"
          title="Starts it at once, past the limit of open tasks"
          disabled={busy()}
          onClick={() => start(props.creatorTaskId, props.task)}
        >
          {isTaskSuggestionStarting(props.task.id) ? 'Starting…' : 'Start now'}
        </button>
        <button
          type="button"
          class="task-suggestion-dismiss"
          title="Takes it out of the line; Project chat hears of it"
          disabled={busy()}
          onClick={() => dismissTaskProposal(props.creatorTaskId, props.task.id)}
        >
          Dismiss
        </button>
      </div>
    </article>
  );
}
