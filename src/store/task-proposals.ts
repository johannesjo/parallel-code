// Tasks Project chat proposes while the user confirms tasks first: its
// create_task leaves a card above its prompt box instead of starting a task,
// and only the user starts one, edits it first or dismisses it. A proposal is a
// task suggestion on Project chat's own task (see `task-suggestions.ts`) marked
// by the create_task request id, so a repeated request finds the same card. A
// task started from one is created as Project chat would have created it, and
// Project chat hears what the user did.

import { IPC } from '../../electron/ipc/channels';
import { quotableText } from '../../electron/shared/memory';
import { isKanbanAgentTaskId } from '../../electron/shared/project-page-agents';
import { stripPermissionBypassArgs } from '../../electron/shared/skip-permissions';
import type {
  TaskProposalRequest,
  TaskProposalResult,
  WaitingTaskProposal,
} from '../../electron/shared/delegation-types';
import {
  parseTaskProposalInput,
  TASK_SUGGESTION_LIMITS,
  type TaskSuggestion,
} from '../../electron/shared/task-suggestion';
import { invoke } from '../lib/ipc';
import { PROJECT_CHAT_OUTBOX_LIMITS } from '../lib/project-chat-outbox';
import { boardShowsProposals } from './board-chat';
import { setStore, store } from './core';
import { linkTaskToIssueReference } from './github-issue-link';
import { hasKanbanCard, linkNewTaskToKanbanCard } from './kanban';
import { showNotification } from './notification';
import { openProjectChat, projectChatOnScreen } from './project-chat';
import { isPlannableProject } from './projects';
import { reportToProjectChat } from './project-chat-reports';
import { newTaskGitDefaults } from './task-git-defaults';
import {
  dismissTaskSuggestion,
  holdTaskSuggestion,
  isTaskSuggestionInHand,
  markTaskSuggestionStarted,
  newTaskSuggestionId,
} from './task-suggestions';
import { createTask } from './tasks';
import { DEFAULT_MODEL_CHOICE, reviewerWithModel, type ModelChoice } from '../lib/agent-handoff';
import type { AgentDef } from '../ipc/types';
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

function resultOf(proposal: TaskSuggestion): TaskProposalResult {
  if (proposal.status === 'pending')
    return { status: 'awaiting_approval', proposalId: proposal.id };
  if (proposal.status === 'started')
    return {
      status: 'started',
      proposalId: proposal.id,
      ...(proposal.startedTaskId && { taskId: proposal.startedTaskId }),
    };
  return { status: 'dismissed', proposalId: proposal.id };
}

function sameRequest(creatorTaskId: string, requestId: string): TaskSuggestion | undefined {
  return ownTask(creatorTaskId)?.taskSuggestions?.find((s) => s.requestId === requestId);
}

/**
 * Where Project chat's proposal for this request stands, if it made one: kept with the
 * task, it outlives the main process's memory of the request. Answered proposals are
 * kept as long as the newest answered suggestions are.
 */
export function proposalResultFor(
  creatorTaskId: string,
  requestId: string,
): TaskProposalResult | undefined {
  if (!isKanbanAgentTaskId(creatorTaskId)) return undefined;
  const same = sameRequest(creatorTaskId, requestId);
  return same ? resultOf(same) : undefined;
}

async function propose(
  request: Extract<TaskProposalRequest, { action: 'propose' }>,
): Promise<TaskProposalResult> {
  const creator = ownTask(request.creatorTaskId);
  if (!creator || !isKanbanAgentTaskId(creator.id)) throw new Error('Project chat not found.');
  const same = sameRequest(creator.id, request.requestId);
  if (same) return resultOf(same);
  const input = parseTaskProposalInput(request);
  // Checked now, as starting it will, so the agent hears at once that it cannot start there.
  const { id: projectId, name: projectName } = projectForTask(creator, request.projectId);
  const elsewhere = projectId !== creator.projectId ? projectId : undefined;
  // Checked now, as a task started directly would be, so the agent can name the card again.
  if (input.card !== undefined) {
    if (!(await hasKanbanCard(creator.projectId, input.card)))
      throw new Error(
        `No card titled “${input.card}” on KANBAN.md; pass a card's exact title, or no card.`,
      );
    // The same request may have arrived again while the board was read.
    const again = sameRequest(creator.id, request.requestId);
    if (again) return resultOf(again);
  }
  const waiting = taskProposals(creator.id);
  // A retry under a new request id finds the card already shown.
  const repeat = waiting.find(
    (s) =>
      s.title.toLowerCase() === input.title.toLowerCase() &&
      s.prompt === input.prompt &&
      s.card === input.card &&
      s.projectId === elsewhere,
  );
  if (repeat) return resultOf(repeat);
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
  return resultOf(proposal);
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
 * is built. It
 * stays in the background, since the user did not ask for it directly. A task
 * from a plan card is linked to it, as starting it from the card would; a card
 * gone meanwhile leaves the task unlinked, and the user is told.
 */
export async function createTaskForAgent(
  creator: Task,
  request: {
    name: string;
    prompt: string;
    card?: string;
    projectId?: string;
    /** Picked by the user on a proposal card; else the creator's agent as it is. */
    model?: ModelChoice;
  },
  launchGuard?: (taskId: string) => Promise<void>,
): Promise<string> {
  const project = projectForTask(creator, request.projectId);
  const agentDef = creator.agentIds[0] ? store.agents[creator.agentIds[0]]?.def : undefined;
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

function withoutBypassArgs(def: AgentDef): AgentDef {
  return {
    ...def,
    args: stripPermissionBypassArgs(def.command, def.args),
    resume_args: stripPermissionBypassArgs(def.command, def.resume_args),
    // Flags the user added to the creator's pane through "Resume with flags…".
    ...(def.extra_args && { extra_args: stripPermissionBypassArgs(def.command, def.extra_args) }),
  };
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

async function startHeld(
  creator: Task,
  proposal: TaskSuggestion,
  model: ModelChoice,
): Promise<string> {
  const { id, title, prompt, card, projectId } = proposal;
  const taskId = await createTaskForAgent(creator, {
    name: title,
    prompt,
    model,
    ...(card !== undefined && { card }),
    ...(projectId !== undefined && { projectId }),
  });
  markSuggestionStarted(creator.id, id, taskId);
  return taskId;
}

/**
 * Starts a proposal as Project chat would have started the task, with the model
 * and reasoning level picked on its card; resolves to its id.
 */
export async function startTaskProposal(
  creatorTaskId: string,
  proposalId: string,
  model: ModelChoice = DEFAULT_MODEL_CHOICE,
): Promise<string> {
  const creator = ownTask(creatorTaskId);
  const proposal = taskProposals(creatorTaskId).find((p) => p.id === proposalId);
  if (!creator || !proposal) throw new Error('This proposal is no longer available.');
  if (isTaskSuggestionInHand(proposalId))
    throw new Error('This proposal is already being started or edited.');
  const release = holdTaskSuggestion(proposalId);
  try {
    return await startHeld(creator, proposal, model);
  } finally {
    release();
  }
}

/**
 * Starts every waiting proposal the user is not already acting on, one after
 * another, since each builds a worktree. All of them show as starting at once.
 * `modelFor` gives the model and reasoning level picked on each card.
 */
export async function startAllTaskProposals(
  creatorTaskId: string,
  modelFor: (proposalId: string) => ModelChoice = () => DEFAULT_MODEL_CHOICE,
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
        started.push(await startHeld(creator, proposal, modelFor(proposal.id)));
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
