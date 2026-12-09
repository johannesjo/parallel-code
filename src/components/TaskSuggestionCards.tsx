import './TaskSuggestionCards.css';
import { createSignal, For, Show } from 'solid-js';
import type { TaskSuggestion } from '../../electron/shared/task-suggestion';
import {
  dismissTaskSuggestion,
  editTaskSuggestion,
  isTaskSuggestionInHand,
  isTaskSuggestionStarting,
  pendingTaskSuggestions,
  startTaskSuggestion,
} from '../store/task-suggestions';
import {
  dismissTaskProposal,
  startAllTaskProposals,
  startTaskProposal,
  taskProposals,
} from '../store/task-proposals';
import { setActiveTask } from '../store/navigation';
import { NOTIFICATION_ERROR_MS, showNotification } from '../store/notification';
import { store } from '../store/core';
import { errMessage } from '../lib/log';
import type { Task } from '../store/types';
import { ChevronDownIcon, ChevronRightIcon } from './icons';

function agentNameOf(taskId: string): string {
  const agentId = store.tasks[taskId]?.agentIds[0];
  return (agentId && store.agents[agentId]?.def.name) || 'its agent';
}

/** Which prompts are shown, by suggestion id: kept apart from the list, which the store rebuilds. */
function createExpanded() {
  const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set());
  return {
    isOpen: (id: string) => expanded().has(id),
    toggle: (id: string) =>
      setExpanded((prev) => {
        const next = new Set(prev);
        if (!next.delete(id)) next.add(id);
        return next;
      }),
  };
}

async function start(title: string, starting: Promise<string>) {
  try {
    const taskId = await starting;
    // A notice, not a line here: removing a line later would resize the terminal.
    showNotification(`Started “${title}”`, {
      tone: 'success',
      action: {
        label: 'Open',
        run: () => {
          if (taskId in store.tasks) setActiveTask(taskId);
        },
      },
    });
  } catch (error) {
    showNotification(`Could not start “${title}”: ${errMessage(error)}`, {
      durationMs: NOTIFICATION_ERROR_MS,
    });
  }
}

function edit(taskId: string, suggestionId: string) {
  if (!editTaskSuggestion(taskId, suggestionId))
    showNotification('Finish or close the open New Task form first.');
}

/** One previewed task: its title, summary and prompt on demand, and the user's choices. */
function SuggestionCard(props: {
  suggestion: TaskSuggestion;
  label: string;
  startTitle: string;
  open: boolean;
  onToggle: () => void;
  onStart: () => void;
  onEdit: () => void;
  onDismiss: () => void;
}) {
  const busy = () => isTaskSuggestionInHand(props.suggestion.id);
  return (
    <article class="task-suggestion" aria-label={`${props.label}: ${props.suggestion.title}`}>
      <div class="task-suggestion-label" title={props.label}>
        {props.label}
      </div>
      <div class="task-suggestion-title">{props.suggestion.title}</div>
      <p class="task-suggestion-tldr">{props.suggestion.tldr}</p>
      <div class="task-suggestion-actions">
        <button
          type="button"
          class="task-suggestion-start"
          disabled={busy()}
          title={props.startTitle}
          onClick={() => props.onStart()}
        >
          {isTaskSuggestionStarting(props.suggestion.id) ? 'Starting…' : 'Start task'}
        </button>
        <button
          type="button"
          disabled={busy()}
          title="Open in the New Task form to change the prompt, agent or branch"
          onClick={() => props.onEdit()}
        >
          Edit first
        </button>
        <button
          type="button"
          class="task-suggestion-dismiss"
          disabled={busy()}
          onClick={() => props.onDismiss()}
        >
          Dismiss
        </button>
        <button
          type="button"
          class="task-suggestion-disclosure"
          aria-expanded={props.open}
          onClick={() => props.onToggle()}
        >
          {props.open ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
          {props.open ? 'Hide prompt' : 'Show prompt'}
        </button>
      </div>
      <Show when={props.open}>
        <pre class="task-suggestion-prompt">{props.suggestion.prompt}</pre>
      </Show>
    </article>
  );
}

/**
 * Separate tasks this task's agent suggested through `suggest_task`, previewed
 * before anything starts: the user reads the title, summary and full prompt,
 * then starts it, edits it in the New Task form, or dismisses it.
 */
export function TaskSuggestionCards(props: { task: Task }) {
  const pending = () => pendingTaskSuggestions(props.task);
  const expanded = createExpanded();
  return (
    <Show when={pending().length > 0}>
      <section class="task-suggestions" aria-label="Suggested tasks">
        <For each={pending()}>
          {(suggestion) => (
            <SuggestionCard
              suggestion={suggestion}
              label="Suggested task"
              startTitle={`Starts a new task with ${agentNameOf(props.task.id)} in the background`}
              open={expanded.isOpen(suggestion.id)}
              onToggle={() => expanded.toggle(suggestion.id)}
              onStart={() =>
                void start(suggestion.title, startTaskSuggestion(props.task.id, suggestion.id))
              }
              onEdit={() => edit(props.task.id, suggestion.id)}
              onDismiss={() => dismissTaskSuggestion(props.task.id, suggestion.id)}
            />
          )}
        </For>
      </section>
    </Show>
  );
}

async function startAll(creatorTaskId: string) {
  const { started, failed } = await startAllTaskProposals(creatorTaskId);
  if (started.length)
    showNotification(started.length === 1 ? 'Started 1 task' : `Started ${started.length} tasks`, {
      tone: 'success',
    });
  if (failed.length)
    showNotification(
      failed.length === 1
        ? `Could not start “${failed[0].title}”: ${failed[0].error}`
        : `Could not start ${failed.length} tasks, such as “${failed[0].title}”: ${failed[0].error}`,
      { durationMs: NOTIFICATION_ERROR_MS },
    );
}

/**
 * Tasks Project chat proposed while the user confirms tasks first, for its
 * tray above the prompt box: nothing starts until the user starts it. Cards
 * only; the tray around them is the list.
 */
export function TaskProposalCards(props: { creatorTaskId: string }) {
  const proposals = () => taskProposals(props.creatorTaskId);
  const expanded = createExpanded();
  // Starting every card at once holds them all, so the button waits for the last.
  const idle = () => proposals().filter((p) => !isTaskSuggestionInHand(p.id));
  return (
    <>
      <Show when={proposals().length > 1}>
        <div class="task-proposals-head">
          <span>{proposals().length} proposed tasks</span>
          <button
            type="button"
            disabled={idle().length === 0}
            title={`Starts every proposed task with ${agentNameOf(props.creatorTaskId)}, one after another, in the background`}
            onClick={() => void startAll(props.creatorTaskId)}
          >
            Start all
          </button>
        </div>
      </Show>
      <For each={proposals()}>
        {(proposal) => (
          <SuggestionCard
            suggestion={proposal}
            label={
              proposal.card === undefined
                ? 'Proposed by Project chat'
                : `Proposed by Project chat for the card “${proposal.card}”`
            }
            startTitle={`Starts the task as Project chat asked, with ${agentNameOf(props.creatorTaskId)}, in the background`}
            open={expanded.isOpen(proposal.id)}
            onToggle={() => expanded.toggle(proposal.id)}
            onStart={() =>
              void start(proposal.title, startTaskProposal(props.creatorTaskId, proposal.id))
            }
            onEdit={() => edit(props.creatorTaskId, proposal.id)}
            onDismiss={() => dismissTaskProposal(props.creatorTaskId, proposal.id)}
          />
        )}
      </For>
    </>
  );
}
