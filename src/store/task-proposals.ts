// Tasks Project chat proposes: where the user did not ask for the task, or asked
// only for ideas, its create_task leaves a card above its prompt box instead of
// starting one. The user starts it there, edits it first, dismisses it or tells
// Project chat to start it. A proposal is a task suggestion on Project chat's own
// task (see `task-suggestions.ts`) marked by the create_task request id, so a
// repeated request finds the same card. A task started from one is created as
// Project chat would have created it, and Project chat hears what the user did.

import { IPC } from '../../electron/ipc/channels';
import { quotableText } from '../../electron/shared/memory';
import { isKanbanAgentTaskId } from '../../electron/shared/project-page-agents';
import type {
  IndependentTaskResult,
  TaskProposalRequest,
  TaskProposalResult,
  WaitingTaskProposal,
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
import { PROJECT_CHAT_OUTBOX_LIMITS } from '../lib/project-chat-outbox';
import { PROJECT_SETUP_HEAD } from '../lib/project-setup';
import { boardShowsProposals } from './board-chat';
import { setStore, store } from './core';
import { linkTaskToIssueReference } from './github-issue-link';
import { hasKanbanCard, linkNewTaskToKanbanCard } from './kanban';
import { showNotification } from './notification';
import { openProjectChat, projectChatOnScreen, projectChatSettings } from './project-chat';
import { isPlannableProject } from './projects';
import { reportToProjectChat } from './project-chat-reports';
import { newTaskAgentDef } from './project-chat-models';
import { newTaskGitDefaults } from './task-git-defaults';
import {
  dismissTaskSuggestion,
  holdTaskSuggestion,
  isTaskSuggestionInHand,
  markTaskSuggestionStarted,
  newTaskSuggestionId,
  suggestionModel,
} from './task-suggestions';
import { createTask } from './tasks';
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
  return (
    ownTask(creatorTaskId)?.taskSuggestions?.filter(
      (s) => s.status === 'pending' && s.requestId !== undefined,
    ) ?? []
  );
}

function resultOf(creator: Task, proposal: TaskSuggestion): TaskProposalResult {
  if (proposal.status === 'pending') {
    const { model, effort } = suggestionModel(proposal, newTaskAgentDef(creator));
    return {
      status: 'awaiting_approval',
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

/** The card a request made itself, whatever became of it: its id again is a retry. */
function ownCard(creator: Task, request: ProposedWork): TaskSuggestion | undefined {
  return creator.taskSuggestions?.find((s) => s.requestId === request.requestId);
}

/** The cards still waiting under the name a request gives its task, in the same project. */
function cardsNamed(creator: Task, request: ProposedWork): TaskSuggestion[] {
  const name = line(request.name, 'name', TASK_SUGGESTION_LIMITS.title).toLowerCase();
  const projectId = request.projectId === creator.projectId ? undefined : request.projectId;
  return taskProposals(creator.id).filter(
    (s) => s.title.toLowerCase() === name && s.projectId === projectId,
  );
}

/** The one card still waiting under the request's name; none when several share it. */
function cardNamed(creator: Task, request: ProposedWork): TaskSuggestion | undefined {
  const named = cardsNamed(creator, request);
  return named.length === 1 ? named[0] : undefined;
}

/**
 * The card a request already has: its own, or the one still waiting for the same task.
 * Without a prompt, a request means the card waiting under its name.
 */
function cardFor(creator: Task, request: ProposedWork): TaskSuggestion | undefined {
  const own = ownCard(creator, request);
  if (own) return own;
  if (request.prompt === undefined) return cardNamed(creator, request);
  const { prompt, card } = parseTaskProposalInput({ ...request, prompt: request.prompt });
  return cardsNamed(creator, request).find((s) => s.prompt === prompt && s.card === card);
}

/**
 * Answers a request from its card. The card's own request id, its latest, is a retry, which
 * must not undo what the user picked since. Under another id the task is asked for again, as
 * in "do this one with a smaller model": the card takes the model named, and keeps showing
 * what was left out.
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
      'The user is starting or editing this proposal right now, so its model can no longer change.',
    );
  setStore('tasks', creator.id, 'taskSuggestions', (s) => s.id === card.id, {
    requestId: request.requestId,
    ...(modelChoice && { modelChoice }),
  });
  return resultOf(creator, suggestionOf(creator.id, card.id) ?? card);
}

function projectChatTask(taskId: string): Task {
  const task = ownTask(taskId);
  if (!task || !isKanbanAgentTaskId(task.id)) throw new Error('Project chat not found.');
  return task;
}

/** Refuses a plan card the board does not have before anything starts, so the agent can name it again. */
export async function assertPlanCard(projectId: string, title: string): Promise<void> {
  if (!(await hasKanbanCard(projectId, title)))
    throw new Error(
      `No card titled “${title}” on KANBAN.md; pass a card's exact title, or no card.`,
    );
}

/** The prompt of a task to create; one without a prompt only names a card, and none waits. */
export function newTaskPrompt({ name, prompt }: Pick<ProposedWork, 'name' | 'prompt'>): string {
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
 * Answers Project chat's create_task where a card decides: with the task started from the
 * card the user's own message asked for, or with where the card stands that waits for them.
 * Undefined when no card is involved and the task is to be created.
 *
 * A request's own card, kept with Project chat's task, outlives the main process's memory
 * of the request; answered ones stay as long as the newest answered suggestions do.
 */
export async function answerFromProposals(
  request: ProposedWork,
  launchGuard: (taskId: string) => Promise<void>,
): Promise<IndependentTaskResult | undefined> {
  const creator = projectChatTask(request.creatorTaskId);
  const own = ownCard(creator, request);
  if (own) return { proposal: resultOf(creator, own) };
  if (isUsersMessage(creator.lastPrompt)) {
    const card = cardFor(creator, request) ?? cardNamed(creator, request);
    return card && { taskId: await startAsked(creator, card, request, launchGuard) };
  }
  if (!waitsForUser(creator) && !cardFor(creator, request)) return undefined;
  return { proposal: await propose(request) };
}

async function propose(request: ProposedWork): Promise<TaskProposalResult> {
  const creator = projectChatTask(request.creatorTaskId);
  const card = cardFor(creator, request);
  if (card) return answerFromCard(creator, card, request);
  const input = parseTaskProposalInput({ ...request, prompt: newTaskPrompt(request) });
  // Checked now, as starting it will, so the agent hears at once that it cannot start there.
  const { id: projectId, name: projectName } = projectForTask(creator, request.projectId);
  const elsewhere = projectId !== creator.projectId ? projectId : undefined;
  // Checked now, as a task started directly would be.
  if (input.card !== undefined) await assertPlanCard(creator.projectId, input.card);
  const modelChoice = await requestedModelChoice(newTaskAgentDef(creator), request);
  // The same task may have been proposed while the board or the models were read.
  const proposed = cardFor(creator, request);
  if (proposed) return answerFromCard(creator, proposed, request);
  const waiting = taskProposals(creator.id);
  if (waiting.length >= TASK_SUGGESTION_LIMITS.pending)
    throw new Error(
      `${waiting.length} proposals already wait for the user. Wait until they start or dismiss some before proposing more.`,
    );
  const proposal: TaskSuggestion = {
    id: newTaskSuggestionId(),
    ...input,
    createdAt: Date.now(),
    status: 'pending',
    requestId: request.requestId,
    ...(elsewhere && { projectId: elsewhere }),
    ...(modelChoice && { modelChoice }),
  };
  setStore('tasks', creator.id, 'taskSuggestions', (list) => [...(list ?? []), proposal]);
  // Off screen, the card would wait unseen; the Board shows it in its Proposed lane.
  const chatProjectId = creator.projectId;
  if (!projectChatOnScreen(chatProjectId) && !boardShowsProposals(chatProjectId)) {
    const count = waiting.length + 1;
    showNotification(
      count === 1
        ? `Project chat proposes “${input.title}”${elsewhere ? ` in project “${projectName}”` : ''}`
        : `Project chat proposes ${count} tasks`,
      { action: { label: 'Open Project chat', run: () => openProjectChat(chatProjectId) } },
    );
  }
  return resultOf(creator, proposal);
}

/** Answers the main process for Project chat: leaves a proposal, or lists those waiting. */
export async function answerTaskProposalRequest(
  request: TaskProposalRequest,
): Promise<TaskProposalResult | WaitingTaskProposal[]> {
  if (request.action === 'list')
    return taskProposals(request.creatorTaskId).map((p) => {
      const project = p.projectId && store.projects.find((x) => x.id === p.projectId)?.name;
      return { proposalId: p.id, name: p.title, ...(project && { project }) };
    });
  return propose(request);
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
  launchGuard?: (taskId: string) => Promise<void>,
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
    ...(launchGuard && { launchGuard }),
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
  changed: { prompt?: string; card?: string; model?: ModelChoice } = {},
  launchGuard?: (taskId: string) => Promise<void>,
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
    launchGuard,
  );
}

async function startHeld(creator: Task, proposal: TaskSuggestion): Promise<string> {
  const { id } = proposal;
  const taskId = await createProposed(creator, proposal);
  markSuggestionStarted(creator.id, id, taskId);
  return taskId;
}

/**
 * Starts the proposal the user told Project chat to start, as its card shows it except for
 * what the request changes. Project chat has the task as its answer, so no report follows.
 */
async function startAsked(
  creator: Task,
  proposal: TaskSuggestion,
  request: ProposedWork,
  launchGuard: (taskId: string) => Promise<void>,
): Promise<string> {
  const { id } = proposal;
  if (isTaskSuggestionInHand(id))
    throw new Error(
      'This proposal is already being started or edited; list_created_tasks shows what becomes of it.',
    );
  const { prompt, card } = request;
  const release = holdTaskSuggestion(id);
  try {
    if (card !== undefined && card !== proposal.card) await assertPlanCard(creator.projectId, card);
    const agent = newTaskAgentDef(creator);
    const model = await requestedModelChoice(agent, request, suggestionModel(proposal, agent));
    const taskId = await createProposed(
      creator,
      proposal,
      {
        ...(prompt !== undefined && { prompt }),
        ...(card !== undefined && { card }),
        ...(model && { model }),
      },
      launchGuard,
    );
    markTaskSuggestionStarted(creator.id, id, taskId);
    return taskId;
  } finally {
    release();
  }
}

/**
 * Starts a proposal as Project chat would have started the task, with the model
 * and reasoning level its card shows; resolves to its id.
 */
export async function startTaskProposal(
  creatorTaskId: string,
  proposalId: string,
): Promise<string> {
  const creator = ownTask(creatorTaskId);
  const proposal = taskProposals(creatorTaskId).find((p) => p.id === proposalId);
  if (!creator || !proposal) throw new Error('This proposal is no longer available.');
  if (isTaskSuggestionInHand(proposalId))
    throw new Error('This proposal is already being started or edited.');
  const release = holdTaskSuggestion(proposalId);
  try {
    return await startHeld(creator, proposal);
  } finally {
    release();
  }
}

/**
 * Starts every waiting proposal the user is not already acting on, one after
 * another, since each builds a worktree. All of them show as starting at once.
 */
export async function startAllTaskProposals(
  creatorTaskId: string,
): Promise<{ started: string[]; failed: { title: string; error: string }[] }> {
  const creator = ownTask(creatorTaskId);
  const proposals = creator
    ? taskProposals(creatorTaskId).filter((p) => !isTaskSuggestionInHand(p.id))
    : [];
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

/** Dismisses a proposal; Project chat hears of it. */
export function dismissTaskProposal(creatorTaskId: string, proposalId: string): void {
  const creator = ownTask(creatorTaskId);
  const proposal = taskProposals(creatorTaskId).find((p) => p.id === proposalId);
  if (!creator || !proposal) return;
  const title = proposal.title;
  if (dismissTaskSuggestion(creatorTaskId, proposalId))
    reportAnswer(creator, title, proposalId, 'dismissed');
}
