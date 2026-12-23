// The tasks Project chat asks for that do not start at once. Where the user did not ask
// for the task, or asked only for ideas, its create_task leaves a proposal: a card above
// its prompt box, which the user starts there, edits first, dismisses or tells Project
// chat to start. Where they did, but as many tasks as it may keep open already are, the
// task waits in line and starts as a place frees up (`task-queue.ts`). Both are task
// suggestions on Project chat's own task (see `task-suggestions.ts`) marked by the
// create_task request id, so a repeated request finds the same one. A task started from
// one is created as Project chat would have created it, and Project chat hears what the
// user did with its proposal.

import { IPC } from '../../electron/ipc/channels';
import { quotableText } from '../../electron/shared/memory';
import { isKanbanAgentTaskId } from '../../electron/shared/project-page-agents';
import type {
  IndependentTaskResult,
  TaskProposalRequest,
  TaskProposalResult,
  WaitingTaskProposal,
  WaitingTaskStatus,
} from '../../electron/shared/delegation-types';
import {
  line,
  parseTaskProposalInput,
  TASK_SUGGESTION_LIMITS,
  type TaskSuggestion,
} from '../../electron/shared/task-suggestion';
import { invoke } from '../lib/ipc';
import { isUsersMessage } from '../lib/project-chat-app-messages';
import { projectChatSettingOn } from '../lib/project-chat';
import { promptHistoryOf } from '../lib/prompt-history';
import { PROJECT_CHAT_OUTBOX_LIMITS } from '../lib/project-chat-outbox';
import { PROJECT_SETUP_HEAD } from '../lib/project-setup';
import { setStore, store } from './core';
import { linkTaskToIssueReference } from './github-issue-link';
import { hasKanbanCard, linkNewTaskToKanbanCard } from './kanban';
import { projectChatSettings } from './project-chat';
import { isPlannableProject } from './projects';
import { reportToProjectChat } from './project-chat-reports';
import { newTaskAgentDef } from './project-chat-models';
import { newTaskGitDefaults } from './task-git-defaults';
import {
  clearQueueFailures,
  holdPlace,
  queuedTasks,
  queueFailure,
  takePlace,
  takeTurn,
  waitingTasks,
} from './task-queue';
import {
  dismissTaskSuggestion,
  holdTaskSuggestion,
  isTaskSuggestionInHand,
  markTaskSuggestionStarted,
  newTaskSuggestionId,
  suggestionModel,
} from './task-suggestions';
import { createTask, type CreateTaskOptions } from './tasks';
import { reviewerWithModel, withoutBypassArgs } from '../lib/agent-handoff';
import { requestedModelChoice } from '../lib/agent-model-choices';
import type { ModelChoice } from '../../electron/shared/ask-code-models';
import type { Project, Task } from './types';

function ownTask(taskId: string): Task | undefined {
  return Object.hasOwn(store.tasks, taskId) ? store.tasks[taskId] : undefined;
}

function suggestionOf(taskId: string, suggestionId: string): TaskSuggestion | undefined {
  return ownTask(taskId)?.taskSuggestions?.find((s) => s.id === suggestionId);
}

/** Project chat's proposals still waiting for the user, oldest first. */
export function taskProposals(creatorTaskId: string): TaskSuggestion[] {
  return waitingTasks(creatorTaskId).filter((s) => s.queuedAt === undefined);
}

function resultOf(creator: Task, proposal: TaskSuggestion): TaskProposalResult {
  if (proposal.status === 'pending') {
    const { model, effort } = suggestionModel(proposal, newTaskAgentDef(creator));
    return {
      status: proposal.queuedAt === undefined ? 'awaiting_approval' : 'queued',
      proposalId: proposal.id,
      ...(model && { model }),
      ...(effort && { effort }),
    };
  }
  if (proposal.status === 'started')
    return {
      status: 'started',
      proposalId: proposal.id,
      ...(proposal.startedTaskId && { taskId: proposal.startedTaskId }),
    };
  return { status: 'dismissed', proposalId: proposal.id };
}

type ProposedWork = Omit<Extract<TaskProposalRequest, { action: 'propose' }>, 'action'>;

/** The card or place in line a request made itself, whatever became of it: its id again is a retry. */
function ownCard(creator: Task, request: ProposedWork): TaskSuggestion | undefined {
  return creator.taskSuggestions?.find((s) => s.requestId === request.requestId);
}

/** The tasks still waiting under the name a request gives its task, in the same project. */
function cardsNamed(creator: Task, request: ProposedWork): TaskSuggestion[] {
  const name = line(request.name, 'name', TASK_SUGGESTION_LIMITS.title).toLowerCase();
  const projectId = request.projectId === creator.projectId ? undefined : request.projectId;
  return waitingTasks(creator.id).filter(
    (s) => s.title.toLowerCase() === name && s.projectId === projectId,
  );
}

/** The one task still waiting under the request's name; none when several share it. */
function cardNamed(creator: Task, request: ProposedWork): TaskSuggestion | undefined {
  const named = cardsNamed(creator, request);
  return named.length === 1 ? named[0] : undefined;
}

/**
 * Whether the user's latest message can mean this task: it waited when they wrote it. One
 * that the same message asked for is another task, even under the same name.
 */
function waitedBefore(creator: Task, task: TaskSuggestion): boolean {
  const sentAt = promptHistoryOf(creator).at(-1)?.sentAt;
  return !sentAt || task.createdAt < sentAt;
}

/**
 * Where a request already waits: its own card or place in line, or the one still waiting for
 * the same task. Without a prompt, a request means the task waiting under its name.
 */
function cardFor(creator: Task, request: ProposedWork): TaskSuggestion | undefined {
  const own = ownCard(creator, request);
  if (own) return own;
  if (request.prompt === undefined) return cardNamed(creator, request);
  const { prompt, card } = parseTaskProposalInput({ ...request, prompt: request.prompt });
  return cardsNamed(creator, request).find((s) => s.prompt === prompt && s.card === card);
}

/**
 * Answers a request from its card, or from its place in line. The card's own request id, its
 * latest, is a retry, which must not undo what the user picked since. Under another id the
 * task is asked for again, as in "do this one with a smaller model": the card takes the model
 * named, and keeps showing what was left out.
 */
async function answerFromCard(
  creator: Task,
  card: TaskSuggestion,
  request: ProposedWork,
): Promise<TaskProposalResult> {
  if (card.requestId === request.requestId) return resultOf(creator, card);
  const agent = newTaskAgentDef(creator);
  const modelChoice = await requestedModelChoice(agent, request, suggestionModel(card, agent));
  if (modelChoice && isTaskSuggestionInHand(card.id))
    throw new Error(
      'This task is being started or edited right now, so its model can no longer change.',
    );
  setStore('tasks', creator.id, 'taskSuggestions', (s) => s.id === card.id, {
    requestId: request.requestId,
    ...(modelChoice && { modelChoice }),
  });
  // Asked for again, a task in line that could not start takes its turn again.
  clearQueueFailures([card.id]);
  return resultOf(creator, suggestionOf(creator.id, card.id) ?? card);
}

function projectChatTask(taskId: string): Task {
  const task = ownTask(taskId);
  if (!task || !isKanbanAgentTaskId(task.id)) throw new Error('Project chat not found.');
  return task;
}

/** Refuses a plan card the board does not have before anything starts, so the agent can name it again. */
async function assertPlanCard(projectId: string, title: string): Promise<void> {
  if (!(await hasKanbanCard(projectId, title)))
    throw new Error(
      `No card titled “${title}” on KANBAN.md; pass a card's exact title, or no card.`,
    );
}

/** The prompt of a task to create; one without a prompt only names a waiting task, and none waits. */
function newTaskPrompt({ name, prompt }: Pick<ProposedWork, 'name' | 'prompt'>): string {
  if (prompt === undefined)
    throw new Error(
      `No single proposal named “${name}” waits. Use its exact name from list_created_tasks, or pass prompt to create a new task.`,
    );
  return prompt;
}

/**
 * Whether a task Project chat creates now waits for the user: while they confirm tasks
 * they did not ask for, and during "Set up this project" whatever the settings say, as
 * that promises that nothing starts before they answer. What their own message asked for
 * never waits; without a message to go by, it counts as not asked for.
 */
function waitsForUser(creator: Task): boolean {
  if (isUsersMessage(creator.lastPrompt)) return false;
  return (
    creator.lastPrompt.startsWith(PROJECT_SETUP_HEAD) ||
    projectChatSettingOn(projectChatSettings(creator.projectId), 'confirmTasks')
  );
}

/**
 * Answers Project chat's create_task. What the user did not ask for waits on a card for them.
 * The rest starts now or, while no place is free, joins the line. A task that already waits is
 * not created again: the user's own message starts its card.
 *
 * What a request left waiting, kept with Project chat's task, outlives the main process's
 * memory of the request; answered ones stay as long as the newest answered suggestions do.
 */
export async function createForProjectChat(
  request: ProposedWork,
  launchGuard: (taskId: string) => Promise<void>,
): Promise<IndependentTaskResult> {
  const creator = projectChatTask(request.creatorTaskId);
  const own = ownCard(creator, request);
  if (own) return { proposal: resultOf(creator, own) };
  if (isUsersMessage(creator.lastPrompt)) {
    const named = cardNamed(creator, request);
    const card =
      cardFor(creator, request) ?? (named && waitedBefore(creator, named) ? named : undefined);
    if (card) return startAsked(creator, card, request, launchGuard);
  } else if (waitsForUser(creator) || cardFor(creator, request)) {
    return { proposal: await propose(request) };
  }
  return createAsked(creator, request, launchGuard);
}

/** Creates a task that may start without the user, or lines it up while no place is free. */
async function createAsked(
  creator: Task,
  request: ProposedWork,
  launchGuard: (taskId: string) => Promise<void>,
): Promise<IndependentTaskResult> {
  const { name, card, projectId } = request;
  const prompt = newTaskPrompt(request);
  // Taken before anything is awaited: Project chat often asks for several tasks at once.
  const release = takePlace(creator.id);
  if (!release) return { proposal: await addWaiting(creator, request, 'queued') };
  try {
    if (card !== undefined) await assertPlanCard(creator.projectId, card);
    const model = await requestedModelChoice(newTaskAgentDef(creator), request);
    const task = {
      name,
      prompt,
      ...(card !== undefined && { card }),
      ...(projectId !== undefined && { projectId }),
      ...(model && { model }),
    };
    return { taskId: await createTaskForAgent(creator, task, { launchGuard }) };
  } finally {
    release();
  }
}

/** Leaves a card for the user, or answers where the task already waits. */
async function propose(request: ProposedWork): Promise<TaskProposalResult> {
  const creator = projectChatTask(request.creatorTaskId);
  const card = cardFor(creator, request);
  return card
    ? answerFromCard(creator, card, request)
    : addWaiting(creator, request, 'awaiting_approval');
}

/** Refuses a task too many: cards would bury the chat, and an agent in a loop fills the line. */
function assertRoom(creatorTaskId: string, waitsFor: WaitingTaskStatus): void {
  const cards = taskProposals(creatorTaskId).length;
  if (waitsFor === 'awaiting_approval' && cards >= TASK_SUGGESTION_LIMITS.pending)
    throw new Error(
      `${cards} proposals already wait for the user. Wait until they start or dismiss some before proposing more.`,
    );
  const queued = queuedTasks(creatorTaskId).length;
  if (waitsFor === 'queued' && queued >= TASK_SUGGESTION_LIMITS.queued)
    throw new Error(
      `${queued} tasks already wait in line for a free place. Wait until some have started before creating more.`,
    );
}

/** Keeps a task that does not start now with Project chat's task: on a card, or in line. */
async function addWaiting(
  creator: Task,
  request: ProposedWork,
  waitsFor: WaitingTaskStatus,
): Promise<TaskProposalResult> {
  const input = parseTaskProposalInput({ ...request, prompt: newTaskPrompt(request) });
  // Checked now, as starting it will, so the agent hears at once that it cannot start there.
  const { id: projectId } = projectForTask(creator, request.projectId);
  const elsewhere = projectId !== creator.projectId ? projectId : undefined;
  // Taken before anything is awaited, so tasks asked for at once keep their order.
  const queuedAt = waitsFor === 'queued' ? takeTurn(creator.id) : undefined;
  // Checked now, as a task started directly would be.
  if (input.card !== undefined) await assertPlanCard(creator.projectId, input.card);
  const modelChoice = await requestedModelChoice(newTaskAgentDef(creator), request);
  // The same task may have been asked for while the board or the models were read.
  const waiting = cardFor(creator, request);
  if (waiting) return answerFromCard(creator, waiting, request);
  assertRoom(creator.id, waitsFor);
  const task: TaskSuggestion = {
    id: newTaskSuggestionId(),
    ...input,
    createdAt: Date.now(),
    status: 'pending',
    requestId: request.requestId,
    ...(queuedAt !== undefined && { queuedAt }),
    ...(elsewhere && { projectId: elsewhere }),
    ...(modelChoice && { modelChoice }),
  };
  setStore('tasks', creator.id, 'taskSuggestions', (list) => [...(list ?? []), task]);
  return resultOf(creator, task);
}

/** Answers the main process for Project chat: leaves a proposal, or lists what has not started. */
export async function answerTaskProposalRequest(
  request: TaskProposalRequest,
): Promise<TaskProposalResult | WaitingTaskProposal[]> {
  if (request.action !== 'list') return propose(request);
  const { creatorTaskId } = request;
  return [...taskProposals(creatorTaskId), ...queuedTasks(creatorTaskId)].map((task) => {
    const project = task.projectId && store.projects.find((x) => x.id === task.projectId)?.name;
    const failure = queueFailure(task.id);
    return {
      proposalId: task.id,
      name: task.title,
      state: task.queuedAt === undefined ? 'awaiting_approval' : 'queued',
      ...(project && { project }),
      ...(failure && { startError: quotableText(failure, TASK_SUGGESTION_LIMITS.reason) }),
    };
  });
}

/** The project a task the creator asks for starts in: its own, or another that can take it. */
function projectForTask(creator: Task, projectId = creator.projectId): Project {
  const project = store.projects.find((p) => p.id === projectId);
  if (!project) throw new Error('Project not found');
  // The user allows a task with its own worktree; without one the agent would work
  // straight in the other project's folder.
  if (
    projectId !== creator.projectId &&
    (!isPlannableProject(projectId) || project.isGitRepo === false)
  )
    throw new Error(
      `Project "${project.name}" cannot take a task with its own Git worktree; ask the user to start it there.`,
    );
  return project;
}

/** What `createTask` runs on the way for a task an agent asked for. */
type CreationSteps = Pick<CreateTaskOptions, 'launchGuard' | 'onAdded'>;

/**
 * Creates a task an agent asked for as the New task dialog would, in the
 * creator's project, or another the user allowed, with the creator's agent and
 * sandbox, but with permission prompts on unless the user let the creator hand
 * on skipped prompts and the task is in the creator's project; the creator
 * follows it. In another project, a creator in Docker hands on its container
 * but not always its image: the task runs in that project's own image when it
 * is built. It stays in the background: the user is with its creator, or
 * elsewhere. A task from a plan card is linked to it, as starting it from the
 * card would; a card gone meanwhile leaves the task unlinked, and the user is
 * told.
 */
export async function createTaskForAgent(
  creator: Task,
  request: {
    name: string;
    prompt: string;
    card?: string;
    projectId?: string;
    /** Asked for through Project chat or picked on a proposal card; else the agent's own. */
    model?: ModelChoice;
  },
  steps: CreationSteps = {},
): Promise<string> {
  const project = projectForTask(creator, request.projectId);
  const agentDef = newTaskAgentDef(creator);
  if (!agentDef) throw new Error('Creating agent not found');
  // Same rule as children: an agent may hand on permission bypass only when the
  // user allowed it, and may not start work outside its own container. That
  // allowance covers the creator's project; another project never opted in, so
  // a task there always starts with permission prompts on.
  const skipPermissions =
    project.id === creator.projectId && creator.propagateSkipPermissions === true;
  const ownImage =
    project.id !== creator.projectId && creator.dockerMode
      ? await builtProjectImage(project)
      : undefined;
  const taskId = await createTask({
    name: request.name,
    agentDef: reviewerWithModel(
      // Bypass flags set on the agent itself would skip the prompts all the same.
      skipPermissions ? agentDef : withoutBypassArgs(agentDef),
      request.model?.model ?? '',
      request.model?.effort ?? '',
    ),
    projectId: project.id,
    ...(await newTaskGitDefaults(project)),
    initialPrompt: request.prompt,
    skipPermissions,
    dockerMode: creator.dockerMode,
    dockerSource: ownImage !== undefined ? 'project' : creator.dockerSource,
    dockerImage: ownImage ?? creator.dockerImage,
    activate: false,
    // Saved with the task: the creator's open-task cap and the project
    // coordinator's follow-ups both survive a restart through it.
    createdByTaskId: creator.id,
    ...steps,
  });
  void linkTaskToIssueReference(taskId, project.path, request.prompt);
  if (request.card !== undefined)
    await linkNewTaskToKanbanCard(
      taskId,
      { projectId: project.id, title: request.card },
      project.id,
    );
  return taskId;
}

/**
 * The image a project's own `.parallel-code/Dockerfile` builds, when it is built from that
 * Dockerfile as it is now: the check the New task panel runs. Only the user builds images,
 * so anything else, a failed check included, leaves the task in the creator's image.
 */
async function builtProjectImage(project: Project): Promise<string | undefined> {
  try {
    const own = await invoke<{ dockerfilePath: string; imageTag: string } | null>(
      IPC.ResolveProjectDockerfile,
      { projectRoot: project.path },
    );
    if (!own) return undefined;
    const built = await invoke<boolean>(IPC.CheckDockerImageExists, {
      image: own.imageTag,
      dockerfilePath: own.dockerfilePath,
    });
    return built ? own.imageTag : undefined;
  } catch (error) {
    console.warn('Could not check the project Docker image:', error);
    return undefined;
  }
}

// Apart from the started task's own reports, so a turn ending right after does not replace it.
function reportAnswer(
  creator: Task,
  title: string,
  proposalId: string,
  event: 'started' | 'dismissed',
  startedTaskId?: string,
): void {
  reportToProjectChat(creator.projectId, {
    key: `proposal:${proposalId}`,
    ...(startedTaskId && { taskId: startedTaskId }),
    name: quotableText(title, PROJECT_CHAT_OUTBOX_LIMITS.name) || 'Untitled task',
    event,
    at: new Date().toISOString(),
  });
}

/**
 * Records the task the user started from a suggestion or proposal, through
 * either path; Project chat hears of its proposals.
 */
export function markSuggestionStarted(
  taskId: string,
  suggestionId: string,
  startedTaskId: string,
): void {
  const suggestion = suggestionOf(taskId, suggestionId);
  const creator = ownTask(taskId);
  // Read before answering: an answered entry keeps only its title.
  const proposal = suggestion?.requestId !== undefined && creator ? suggestion.title : undefined;
  if (markTaskSuggestionStarted(taskId, suggestionId, startedTaskId) && creator && proposal)
    reportAnswer(creator, proposal, suggestionId, 'started', startedTaskId);
}

/**
 * The Project chat a task made from this suggestion belongs to: a proposal's,
 * when the task is in the project the proposal named.
 */
export function proposalCreatorFor(
  source: { taskId: string; suggestionId: string } | undefined,
  projectId: string,
): string | undefined {
  if (!source) return undefined;
  const creator = ownTask(source.taskId);
  const proposal = suggestionOf(source.taskId, source.suggestionId);
  return creator &&
    proposal?.requestId !== undefined &&
    (proposal.projectId ?? creator.projectId) === projectId
    ? creator.id
    : undefined;
}

/** Creates a proposal's task as Project chat would have, with what `changed` replaces. */
function createProposed(
  creator: Task,
  proposal: TaskSuggestion,
  changed: { prompt?: string; card?: string; model?: ModelChoice },
  steps: CreationSteps,
): Promise<string> {
  const { title, prompt, card, projectId } = proposal;
  return createTaskForAgent(
    creator,
    {
      name: title,
      prompt,
      model: suggestionModel(proposal, newTaskAgentDef(creator)),
      ...(card !== undefined && { card }),
      ...(projectId !== undefined && { projectId }),
      ...changed,
    },
    steps,
  );
}

/** Builds a task from a held proposal, or one in line, and records it as started. */
async function startHeld(
  creator: Task,
  proposal: TaskSuggestion,
  launchGuard?: (taskId: string) => Promise<void>,
): Promise<string> {
  const { id, queuedAt } = proposal;
  // Whoever starts it, and also past the limit: the line counts it while it is built.
  const release = holdPlace(creator.id);
  try {
    const onAdded = (taskId: string) => {
      // Project chat was told that a task in line starts: a report would only cost it a turn.
      if (queuedAt === undefined) markSuggestionStarted(creator.id, id, taskId);
      else markTaskSuggestionStarted(creator.id, id, taskId);
    };
    return await createProposed(creator, proposal, {}, { launchGuard, onAdded });
  } finally {
    release();
  }
}

/**
 * Starts the task the user told Project chat to start, as its card shows it except for what
 * the request changes. Project chat has the task as its answer, so no report follows. While
 * no place is free the card joins the line instead, and one in line keeps its turn: only the
 * user's click goes past the limit and the tasks before it.
 */
async function startAsked(
  creator: Task,
  proposal: TaskSuggestion,
  request: ProposedWork,
  launchGuard: (taskId: string) => Promise<void>,
): Promise<IndependentTaskResult> {
  // Read now: joining the line changes the entry itself.
  const { id, queuedAt, prompt: waitedWith } = proposal;
  if (isTaskSuggestionInHand(id))
    throw new Error(
      'This task is already being started or edited; list_created_tasks shows what becomes of it.',
    );
  const { prompt, card } = request;
  const releasePlace = takePlace(creator.id);
  const turn = releasePlace ? undefined : (queuedAt ?? takeTurn(creator.id));
  const release = holdTaskSuggestion(id);
  try {
    if (card !== undefined && card !== proposal.card) await assertPlanCard(creator.projectId, card);
    const agent = newTaskAgentDef(creator);
    const model = await requestedModelChoice(agent, request, suggestionModel(proposal, agent));
    const changed = {
      ...(prompt !== undefined && { prompt }),
      ...(card !== undefined && { card }),
    };
    if (turn !== undefined) {
      lineUp(creator, proposal, turn, {
        ...changed,
        requestId: request.requestId,
        ...(model && { modelChoice: model }),
      });
      const now = suggestionOf(creator.id, id) ?? proposal;
      // In line for the user already, it may have been other work under the same name.
      const replaced = queuedAt !== undefined && now.prompt !== waitedWith;
      return {
        proposal: { ...resultOf(creator, now), ...(replaced && { replacedPrompt: waitedWith }) },
      };
    }
    const taskId = await createProposed(
      creator,
      proposal,
      { ...changed, ...(model && { model }) },
      { launchGuard, onAdded: (added) => void markTaskSuggestionStarted(creator.id, id, added) },
    );
    return { taskId };
  } finally {
    release();
    releasePlace?.();
  }
}

/** Puts a waiting task in line, or keeps it there, with what a request changes. */
function lineUp(
  creator: Task,
  { id, title, prompt, card, queuedAt }: TaskSuggestion,
  turn: number,
  changed: Pick<Partial<TaskSuggestion>, 'prompt' | 'card' | 'requestId' | 'modelChoice'>,
): void {
  if (queuedAt === undefined) assertRoom(creator.id, 'queued');
  setStore('tasks', creator.id, 'taskSuggestions', (s) => s.id === id, {
    ...changed,
    // Its summary is the opening of its prompt.
    ...parseTaskProposalInput({ name: title, prompt, card, ...changed }),
    queuedAt: turn,
  });
  // As above: asked for again, it takes its turn again.
  clearQueueFailures([id]);
}

/**
 * Starts a proposal, or a task in line, as Project chat would have started it, with the
 * model and reasoning level its card shows; resolves to its id.
 */
export async function startTaskProposal(
  creatorTaskId: string,
  proposalId: string,
  launchGuard?: (taskId: string) => Promise<void>,
): Promise<string> {
  const creator = ownTask(creatorTaskId);
  const proposal = waitingTasks(creatorTaskId).find((p) => p.id === proposalId);
  if (!creator || !proposal) throw new Error('This proposal is no longer available.');
  if (isTaskSuggestionInHand(proposalId))
    throw new Error('This proposal is already being started or edited.');
  const release = holdTaskSuggestion(proposalId);
  try {
    return await startHeld(creator, proposal, launchGuard);
  } finally {
    release();
  }
}

/**
 * Whether Start all takes the proposal: one for another project takes its own click, and one
 * the user acts on already is theirs.
 */
export const startsWithTheOthers = (proposal: TaskSuggestion): boolean =>
  proposal.projectId === undefined && !isTaskSuggestionInHand(proposal.id);

/**
 * Starts every waiting proposal for this project the user is not already acting on, one after
 * another, since each builds a worktree. All of them show as starting at once.
 */
export async function startAllTaskProposals(
  creatorTaskId: string,
): Promise<{ started: string[]; failed: { title: string; error: string }[] }> {
  const creator = ownTask(creatorTaskId);
  const proposals = creator ? taskProposals(creatorTaskId).filter(startsWithTheOthers) : [];
  const releases = new Map(proposals.map((p) => [p.id, holdTaskSuggestion(p.id)]));
  const started: string[] = [];
  const failed: { title: string; error: string }[] = [];
  try {
    for (const proposal of proposals) {
      const title = proposal.title;
      try {
        if (!creator || proposal.status !== 'pending')
          throw new Error('This proposal is no longer available.');
        started.push(await startHeld(creator, proposal));
      } catch (error) {
        failed.push({ title, error: error instanceof Error ? error.message : String(error) });
      } finally {
        releases.get(proposal.id)?.();
        releases.delete(proposal.id);
      }
    }
  } finally {
    for (const release of releases.values()) release();
  }
  return { started, failed };
}

/** Dismisses a proposal, or takes a task out of the line; Project chat hears of it. */
export function dismissTaskProposal(creatorTaskId: string, proposalId: string): void {
  const creator = ownTask(creatorTaskId);
  const proposal = waitingTasks(creatorTaskId).find((p) => p.id === proposalId);
  if (!creator || !proposal) return;
  const title = proposal.title;
  if (dismissTaskSuggestion(creatorTaskId, proposalId))
    reportAnswer(creator, title, proposalId, 'dismissed');
}
