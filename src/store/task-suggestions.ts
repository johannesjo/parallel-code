/**
 * Separate tasks an agent suggests through `suggest_task`. They wait on the
 * suggesting task as preview cards; only the user starts one, now or once the
 * suggesting task is done, edits it first or dismisses it. Once the user acts,
 * the agent can no longer withdraw it.
 */
import { createSignal } from 'solid-js';
import { produce } from 'solid-js/store';
import {
  parseTaskSuggestionRequest,
  pruneTaskSuggestions,
  TASK_SUGGESTION_LIMITS,
  type TaskSuggestion,
  type TaskSuggestionResult,
} from '../../electron/shared/task-suggestion';
import { resolveSkipPermissionsArgs } from '../../electron/shared/skip-permissions';
import { store, setStore } from './core';
import { removeTaskIdea } from './ideas';
import { toggleNewTaskPanel } from './navigation';
import { createTask } from './tasks';
import { modelProvider } from '../lib/agent-args';
import {
  DEFAULT_MODEL_CHOICE,
  reviewerWithModel,
  withoutExtraBypassArgs,
} from '../lib/agent-handoff';
import { newTaskAgentDef } from './project-chat-models';
import { newTaskGitDefaults } from './task-git-defaults';
import { linkTaskToIssueReference } from './github-issue-link';
import { isHiddenAgentTaskId } from '../documents/task-id';
import type { ModelChoice } from '../../electron/shared/ask-code-models';
import type { AgentDef } from '../ipc/types';
import type { Task } from './types';

function ownTask(taskId: string): Task | undefined {
  return Object.hasOwn(store.tasks, taskId) ? store.tasks[taskId] : undefined;
}

export function newTaskSuggestionId(): string {
  return `suggestion_${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`;
}

// Runtime-only: suggestions whose task is being built from a Start click. The
// worktree takes seconds; meanwhile the card stays pending but is the user's.
const [starting, setStarting] = createSignal<ReadonlySet<string>>(new Set());

function setStartingFlag(id: string, on: boolean): void {
  setStarting((prev) => {
    const next = new Set(prev);
    if (on) next.add(id);
    else next.delete(id);
    return next;
  });
}

/**
 * Marks a suggestion as the user's while a task is being built from it outside
 * startTaskSuggestion (the New task form); call the result once that settles.
 */
export function holdTaskSuggestion(suggestionId: string): () => void {
  setStartingFlag(suggestionId, true);
  return () => setStartingFlag(suggestionId, false);
}

/** The New task form, opened with "Edit first", holds this suggestion. */
function heldByNewTaskForm(suggestionId: string): boolean {
  return (
    store.showNewTaskPanel &&
    store.newTaskPrefillPrompt?.taskSuggestion?.suggestionId === suggestionId
  );
}

/** The user is acting on it: starting it now, or editing it in the New task form. */
export function isTaskSuggestionInHand(suggestionId: string): boolean {
  return starting().has(suggestionId) || heldByNewTaskForm(suggestionId);
}

export function isTaskSuggestionStarting(suggestionId: string): boolean {
  return starting().has(suggestionId);
}

export function pendingTaskSuggestions(task: Pick<Task, 'taskSuggestions'>): TaskSuggestion[] {
  return task.taskSuggestions?.filter((s) => s.status === 'pending') ?? [];
}

function findSuggestion(taskId: string, suggestionId: string): TaskSuggestion | undefined {
  return ownTask(taskId)?.taskSuggestions?.find((s) => s.id === suggestionId);
}

/**
 * The model and reasoning level a suggestion starts with, as its card shows them. A choice
 * holds only for the CLI it was made for: the suggesting task can switch agents while the
 * card waits.
 */
export function suggestionModel(
  { modelChoice }: Pick<TaskSuggestion, 'modelChoice'>,
  agent: AgentDef | undefined,
): ModelChoice {
  return modelChoice && agent && modelChoice.provider === modelProvider(agent)
    ? { model: modelChoice.model, effort: modelChoice.effort }
    : DEFAULT_MODEL_CHOICE;
}

/** Keeps what the user picked on a suggestion's card; empty strings are a pick too: the agent's own. */
export function pickSuggestionModel(
  taskId: string,
  suggestionId: string,
  choice: ModelChoice,
): void {
  const task = ownTask(taskId);
  const agent = task && newTaskAgentDef(task);
  const provider = agent && modelProvider(agent);
  if (!provider) return;
  setStore('tasks', taskId, 'taskSuggestions', (s) => s.id === suggestionId, {
    modelChoice: { provider, ...choice },
  });
}

/**
 * Records an answer. Withdraw and dismiss only move a pending suggestion; a
 * start always wins, since its task exists either way.
 */
function answer(
  taskId: string,
  suggestionId: string,
  status: Exclude<TaskSuggestion['status'], 'pending'>,
  startedTaskId?: string,
): boolean {
  let changed = false;
  setStore(
    produce((s) => {
      const list = s.tasks[taskId]?.taskSuggestions;
      const target = list?.find((item) => item.id === suggestionId);
      if (!list || !target) return;
      if (target.status !== 'pending' && !(status === 'started' && target.status !== 'started'))
        return;
      target.status = status;
      target.answeredAt = Date.now();
      if (startedTaskId) target.startedTaskId = startedTaskId;
      s.tasks[taskId].taskSuggestions = pruneTaskSuggestions(list);
      changed = true;
    }),
  );
  return changed;
}

const ANSWER_MESSAGES: Record<TaskSuggestion['status'], string> = {
  pending:
    'Not withdrawn: the user is starting or editing it right now, or set it to start once this task is done. Their answer is final; do not retry or do the work here.',
  started:
    'Not withdrawn: the user already started it as a task. That answer is final; do not retry or do the work here.',
  dismissed:
    'Not withdrawn: the user already dismissed it. That answer is final; do not suggest it again.',
  withdrawn: 'Already withdrawn.',
};

/** Handles an agent's `suggest_task` or `withdraw_task_suggestion` call for its own task. */
export function changeTaskSuggestions(taskId: string, input: unknown): TaskSuggestionResult {
  const request = parseTaskSuggestionRequest(input);
  const task = ownTask(taskId);
  if (!task || task.closingStatus || isHiddenAgentTaskId(taskId))
    throw new Error('Task not available.');
  if (request.action === 'withdraw') {
    const current = findSuggestion(taskId, request.suggestionId);
    if (!current) throw new Error('No suggestion with that suggestionId on this task.');
    const withdrawn =
      !isTaskSuggestionInHand(request.suggestionId) &&
      !current.startWhenDone &&
      answer(taskId, request.suggestionId, 'withdrawn');
    return {
      action: 'withdraw',
      suggestionId: request.suggestionId,
      withdrawn,
      status: withdrawn ? 'withdrawn' : current.status,
      message: withdrawn ? 'Withdrawn.' : ANSWER_MESSAGES[current.status],
    };
  }
  const sameTitle = (s: TaskSuggestion) => s.title.toLowerCase() === request.title.toLowerCase();
  const pending = pendingTaskSuggestions(task);
  // A repeat of a suggestion still on screen returns the card already shown.
  const repeat = pending.find((s) => sameTitle(s) && s.prompt === request.prompt);
  if (repeat) return { action: 'suggest', suggestionId: repeat.id, status: 'pending' };
  if (task.taskSuggestions?.some((s) => s.status === 'dismissed' && sameTitle(s)))
    throw new Error(
      'The user already dismissed a suggestion with this title. Do not suggest it again.',
    );
  if (pending.length >= TASK_SUGGESTION_LIMITS.pending)
    throw new Error(
      `This task already shows ${pending.length} suggestions the user has not answered. Withdraw one that matters less, or wait.`,
    );
  const suggestion: TaskSuggestion = {
    id: newTaskSuggestionId(),
    title: request.title,
    tldr: request.tldr,
    prompt: request.prompt,
    createdAt: Date.now(),
    status: 'pending',
  };
  setStore('tasks', taskId, 'taskSuggestions', (list) => [...(list ?? []), suggestion]);
  return { action: 'suggest', suggestionId: suggestion.id, status: 'pending' };
}

/** Dismisses a suggestion the user is not acting on; true if it was pending. */
export function dismissTaskSuggestion(taskId: string, suggestionId: string): boolean {
  if (isTaskSuggestionInHand(suggestionId)) return false;
  return answer(taskId, suggestionId, 'dismissed');
}

/** Sets whether a pending suggestion starts by itself once its task is done. */
export function setStartWhenDone(taskId: string, suggestionId: string, on: boolean): void {
  if (findSuggestion(taskId, suggestionId)?.status !== 'pending') return;
  setStore('tasks', taskId, 'taskSuggestions', (s) => s.id === suggestionId, {
    startWhenDone: on || undefined,
  });
}

/** The suggestions that start by themselves once `task` is done. */
export function suggestionsStartingWhenDone(task: Pick<Task, 'taskSuggestions'>): TaskSuggestion[] {
  return pendingTaskSuggestions(task).filter((s) => s.startWhenDone);
}

/** What closing `task` starts, as a sentence for every prompt that asks to close it. */
export function closeStartsNotice(task: Pick<Task, 'taskSuggestions'>): string | undefined {
  const titles = suggestionsStartingWhenDone(task).map((s) => `“${s.title}”`);
  return titles.length > 0
    ? `Closing it starts ${titles.join(', ')}, set to start when this task is done.`
    : undefined;
}

/** Records the task the user started from a suggestion, through either path; true if new. */
export function markTaskSuggestionStarted(
  taskId: string,
  suggestionId: string,
  startedTaskId: string,
): boolean {
  return answer(taskId, suggestionId, 'started', startedTaskId);
}

/**
 * Starts the suggestion as a top-level task in the suggesting task's project,
 * with its agent and sandbox, the model picked on its card and the New task
 * dialog's defaults. It stays in the background: the user is reading the
 * suggesting task. That one may already be on its way out, when the suggestion
 * was set to start once it is done.
 */
export async function startTaskSuggestion(taskId: string, suggestionId: string): Promise<string> {
  const task = ownTask(taskId);
  const suggestion = findSuggestion(taskId, suggestionId);
  const closing = task?.closingStatus && task.closingStatus !== 'removing';
  if (!task || closing || suggestion?.status !== 'pending')
    throw new Error('This suggestion is no longer available.');
  if (isTaskSuggestionInHand(suggestionId))
    throw new Error('This suggestion is already being started or edited.');
  const project = store.projects.find((p) => p.id === task.projectId);
  if (!project) throw new Error('Project not found');
  const agentDef = newTaskAgentDef(task);
  if (!agentDef) throw new Error('The suggesting task has no agent to start it with.');
  const choice = suggestionModel(suggestion, agentDef);
  setStartingFlag(suggestionId, true);
  try {
    const startedTaskId = await createTask({
      name: suggestion.title,
      // Bypass typed into the pane's "Resume with flags…" is for that pane alone; the
      // agent's own args apply to every task the user starts with it, so they stay.
      agentDef: reviewerWithModel(withoutExtraBypassArgs(agentDef), choice.model, choice.effort),
      projectId: project.id,
      ...(await newTaskGitDefaults(project)),
      initialPrompt: suggestion.prompt,
      // The user's own New task default: an agent-written prompt never brings
      // permission bypass along by itself.
      skipPermissions:
        store.defaultSkipPermissions && resolveSkipPermissionsArgs(agentDef).length > 0,
      dockerMode: task.dockerMode,
      dockerSource: task.dockerSource,
      dockerImage: task.dockerImage,
      activate: false,
      // Saved together with the new task, so a restart never starts it twice.
      onAdded: (added) => {
        markTaskSuggestionStarted(taskId, suggestionId, added);
        // The suggesting task closed meanwhile and left the suggestion as an idea.
        removeTaskIdea(suggestionId);
      },
    });
    void linkTaskToIssueReference(startedTaskId, project.path, suggestion.prompt);
    return startedTaskId;
  } finally {
    setStartingFlag(suggestionId, false);
  }
}

/**
 * Opens the New task form prefilled with the suggestion and the model on its card,
 * so the user can change the prompt, agent or branch first. Never replaces an open
 * form or its draft. It no longer starts by itself: a cancelled form would let the
 * unedited prompt go.
 */
export function editTaskSuggestion(taskId: string, suggestionId: string): boolean {
  const task = ownTask(taskId);
  const suggestion = findSuggestion(taskId, suggestionId);
  if (
    !task ||
    suggestion?.status !== 'pending' ||
    store.showNewTaskPanel ||
    isTaskSuggestionInHand(suggestionId)
  )
    return false;
  setStartWhenDone(taskId, suggestionId, false);
  const agentDef = newTaskAgentDef(task);
  const choice = suggestionModel(suggestion, agentDef);
  setStore('newTaskDropUrl', null);
  setStore('newTaskPrefillPrompt', {
    prompt: suggestion.prompt,
    name: suggestion.title,
    projectId: suggestion.projectId ?? task.projectId,
    taskSuggestion: { taskId, suggestionId },
    // A proposal from a plan card: the task created from the form is linked to it.
    ...(suggestion.card !== undefined && {
      kanban: { projectId: task.projectId, title: suggestion.card },
    }),
    ...(agentDef &&
      (choice.model || choice.effort) && { taskModel: { agentId: agentDef.id, ...choice } }),
  });
  toggleNewTaskPanel(true);
  return true;
}
