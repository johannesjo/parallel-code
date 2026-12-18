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
import { modelProvider } from '../lib/agent-args';
import { DEFAULT_MODEL_CHOICE, type ModelChoice } from '../lib/agent-handoff';
import type { AgentDef } from '../ipc/types';
import type { Task } from '../store/types';
import { ChevronDownIcon, ChevronRightIcon } from './icons';
import { NewTaskModelPicker } from './NewTaskModelPicker';

function agentDefOf(taskId: string): AgentDef | undefined {
  const agentId = store.tasks[taskId]?.agentIds[0];
  return agentId ? store.agents[agentId]?.def : undefined;
}

function agentNameOf(taskId: string): string {
  return agentDefOf(taskId)?.name || 'its agent';
}

/**
 * The model and reasoning level picked per card, by suggestion id, like
 * `createExpanded`. A pick holds only for the CLI it was made for: the
 * suggesting task can switch agents while the card waits.
 */
function createModelChoices(agent: () => AgentDef | undefined) {
  const [choices, setChoices] = createSignal<
    ReadonlyMap<string, { command: string; choice: ModelChoice }>
  >(new Map());
  return {
    of: (id: string): ModelChoice => {
      const picked = choices().get(id);
      return picked && picked.command === agent()?.command ? picked.choice : DEFAULT_MODEL_CHOICE;
    },
    set: (id: string, choice: ModelChoice) =>
      setChoices((prev) => new Map(prev).set(id, { command: agent()?.command ?? '', choice })),
  };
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
    showNotification('Finish or close the open New task form first.');
}

/** One previewed task: its title, summary and prompt on demand, and the user's choices. */
function SuggestionCard(props: {
  suggestion: TaskSuggestion;
  label: string;
  startTitle: string;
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
            <NewTaskModelPicker
              agent={choice().agent}
              provider={choice().provider}
              model={props.model.model}
              effort={props.model.effort}
              disabled={busy()}
              // Before Show prompt, whose auto margin pins it right: a longer label moves nothing.
              style={{ 'margin-left': '0', padding: '3px 10px' }}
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
  const models = createModelChoices(() => agentDefOf(props.task.id));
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
              agent={agentDefOf(props.task.id)}
              model={models.of(suggestion.id)}
              onModel={(choice) => models.set(suggestion.id, choice)}
              onToggle={() => expanded.toggle(suggestion.id)}
              onStart={() =>
                void start(
                  suggestion.title,
                  startTaskSuggestion(props.task.id, suggestion.id, models.of(suggestion.id)),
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

async function startAll(creatorTaskId: string, modelFor: (proposalId: string) => ModelChoice) {
  const { started, failed } = await startAllTaskProposals(creatorTaskId, modelFor);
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
 * Tasks Project chat proposed while the user confirms tasks first, for its
 * tray above the prompt box: nothing starts until the user starts it. Cards
 * only; the tray around them is the list.
 */
export function TaskProposalCards(props: { creatorTaskId: string }) {
  const proposals = () => taskProposals(props.creatorTaskId);
  const expanded = createExpanded();
  const models = createModelChoices(() => agentDefOf(props.creatorTaskId));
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
            title={`Starts every proposed task with ${agentNameOf(props.creatorTaskId)} and the model picked on its card, one after another, in the background`}
            onClick={() => void startAll(props.creatorTaskId, models.of)}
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
            model={models.of(proposal.id)}
            onModel={(choice) => models.set(proposal.id, choice)}
            onToggle={() => expanded.toggle(proposal.id)}
            onStart={() =>
              void start(
                proposal.title,
                startTaskProposal(props.creatorTaskId, proposal.id, models.of(proposal.id)),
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
