import './TaskSuggestionCards.css';
import { createSignal, For, Show } from 'solid-js';
import type { TaskSuggestion } from '../../electron/shared/task-suggestion';
import {
  dismissTaskSuggestion,
  editTaskSuggestion,
  isTaskSuggestionInHand,
  isTaskSuggestionStarting,
  pendingTaskSuggestions,
  pickSuggestionModel,
  setStartWhenDone,
  startTaskSuggestion,
  suggestionModel,
} from '../store/task-suggestions';
import {
  dismissTaskProposal,
  startAllTaskProposals,
  startsWithTheOthers,
  startTaskProposal,
  taskProposals,
} from '../store/task-proposals';
import { isTaskDone } from '../store/task-done';
import { newTaskAgentDef } from '../store/project-chat-models';
import { openThread } from '../store/agent-threads';
import { showNotification } from '../store/notification';
import { store } from '../store/core';
import { uncover } from '../store/uncover';
import { toggleVisualizations } from '../store/visualizations';
import { errMessage } from '../lib/log';
import { modelProvider } from '../lib/agent-args';
import type { ModelChoice } from '../../electron/shared/ask-code-models';
import type { AgentDef } from '../ipc/types';
import type { Task } from '../store/types';
import { ChevronDownIcon, ChevronRightIcon } from './icons';
import { NewTaskModelPicker } from './NewTaskModelPicker';

function agentDefOf(taskId: string): AgentDef | undefined {
  const task = store.tasks[taskId];
  return task && newTaskAgentDef(task);
}

function agentNameOf(taskId: string): string {
  return agentDefOf(taskId)?.name || 'its agent';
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

/** Says how the start of a task ended. */
export async function announceStart(title: string, starting: Promise<string>): Promise<void> {
  try {
    const taskId = await starting;
    // A notice, not a line here: removing a line later would resize the terminal.
    showNotification(`Started “${title}”`, {
      tone: 'success',
      action: {
        label: 'Open',
        run: () => {
          // The notice lies over these, the task would show behind them.
          toggleVisualizations(false);
          openThread(taskId);
          uncover('the task');
        },
        available: () => taskId in store.tasks,
      },
    });
  } catch (error) {
    showNotification(`Could not start “${title}”: ${errMessage(error)}`, { tone: 'error' });
  }
}

function edit(taskId: string, suggestionId: string) {
  if (!editTaskSuggestion(taskId, suggestionId))
    showNotification('Finish or close the open New task form first.');
}

/** One previewed task: its title, summary and prompt on demand, and the user's choices. */
function SuggestionCard(props: {
  suggestion: TaskSuggestion;
  label: string;
  startTitle: string;
  /** Lets it start by itself once its task is done; absent where that never comes. */
  whenDone?: { on: boolean; done: boolean; onToggle: () => void };
  open: boolean;
  /** The agent the task starts with; its model and reasoning level can be picked. */
  agent: AgentDef | undefined;
  model: ModelChoice;
  onModel: (choice: ModelChoice) => void;
  onToggle: () => void;
  onStart: () => void;
  onEdit: () => void;
  onDismiss: () => void;
}) {
  const busy = () => isTaskSuggestionInHand(props.suggestion.id);
  const modelChoice = () => {
    const agent = props.agent;
    const provider = agent && modelProvider(agent);
    return agent && provider ? { agent, provider } : undefined;
  };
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
        <Show when={props.whenDone}>
          {(whenDone) => (
            <button
              type="button"
              class="task-suggestion-when-done"
              aria-pressed={whenDone().on}
              // Kept in place once it is too late, so the buttons after it do not move.
              disabled={busy() || whenDone().done}
              title={
                whenDone().done
                  ? 'This task is merged already: start the new one now'
                  : 'Starts the new task by itself once this one is merged or closed'
              }
              onClick={() => whenDone().onToggle()}
            >
              <span class="task-suggestion-switch" aria-hidden="true" />
              Start when done
            </button>
          )}
        </Show>
        <button
          type="button"
          disabled={busy()}
          title="Open in the New task form to change the prompt, agent or branch"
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
        <Show when={modelChoice()}>
          {(choice) => (
            // Before Show prompt, whose auto margin pins it right: a longer label moves nothing.
            <NewTaskModelPicker
              agent={choice().agent}
              provider={choice().provider}
              model={props.model.model}
              effort={props.model.effort}
              disabled={busy()}
              onChange={(model, effort) => props.onModel({ model, effort })}
            />
          )}
        </Show>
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
 * then starts it, edits it in the New task form, or dismisses it.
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
              label={
                suggestion.startWhenDone
                  ? 'Suggested task · starts when this task is merged or closed'
                  : 'Suggested task'
              }
              startTitle={`Starts a new task with ${agentNameOf(props.task.id)} in the background`}
              whenDone={
                // A subtask is done once its parent takes its work, often long before that
                // reaches the main branch, where the new task starts.
                props.task.coordinatedBy
                  ? undefined
                  : {
                      on: !!suggestion.startWhenDone,
                      done: isTaskDone(props.task),
                      onToggle: () =>
                        setStartWhenDone(props.task.id, suggestion.id, !suggestion.startWhenDone),
                    }
              }
              open={expanded.isOpen(suggestion.id)}
              agent={agentDefOf(props.task.id)}
              model={suggestionModel(suggestion, agentDefOf(props.task.id))}
              onModel={(choice) => pickSuggestionModel(props.task.id, suggestion.id, choice)}
              onToggle={() => expanded.toggle(suggestion.id)}
              onStart={() =>
                void announceStart(
                  suggestion.title,
                  startTaskSuggestion(props.task.id, suggestion.id),
                )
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
      { tone: 'error' },
    );
}

/** Where a proposal's task starts: a plan card, or another project, named so the card is its confirmation; short, as the label truncates. */
function proposalLabel(proposal: TaskSuggestion): string {
  if (proposal.card !== undefined)
    return `Proposed by Project chat for the card “${proposal.card}”`;
  if (proposal.projectId === undefined) return 'Proposed by Project chat';
  const id = proposal.projectId;
  const name = store.projects.find((p) => p.id === id)?.name ?? 'a removed project';
  return `Proposed for project “${name}”`;
}

/**
 * Tasks Project chat proposed, for its Open tasks list and the Board's Proposed lane:
 * nothing starts until the user starts it here or tells Project chat to. Cards only;
 * what is around them is the list.
 */
export function TaskProposalCards(props: { creatorTaskId: string }) {
  const proposals = () => taskProposals(props.creatorTaskId);
  const expanded = createExpanded();
  // One for another project takes its own click, so the button leaves it out.
  const here = () => proposals().filter((p) => p.projectId === undefined);
  return (
    <>
      <Show when={here().length > 1}>
        <div class="task-proposals-head">
          <span>{here().length} proposed tasks</span>
          <button
            type="button"
            // Starting every card at once holds them all, so the button waits for the last.
            disabled={!here().some(startsWithTheOthers)}
            title={`Starts every task proposed for this project with ${agentNameOf(props.creatorTaskId)} and the model picked on its card, one after another, in the background`}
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
            label={proposalLabel(proposal)}
            startTitle={`Starts the task as Project chat asked, with ${agentNameOf(props.creatorTaskId)}, in the background`}
            open={expanded.isOpen(proposal.id)}
            agent={agentDefOf(props.creatorTaskId)}
            model={suggestionModel(proposal, agentDefOf(props.creatorTaskId))}
            onModel={(choice) => pickSuggestionModel(props.creatorTaskId, proposal.id, choice)}
            onToggle={() => expanded.toggle(proposal.id)}
            onStart={() =>
              void announceStart(
                proposal.title,
                startTaskProposal(props.creatorTaskId, proposal.id),
              )
            }
            onEdit={() => edit(props.creatorTaskId, proposal.id)}
            onDismiss={() => dismissTaskProposal(props.creatorTaskId, proposal.id)}
          />
        )}
      </For>
    </>
  );
}
