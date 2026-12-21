// Tasks Project chat proposes while the user confirms tasks first: its
// create_task leaves a card above its prompt box instead of starting a task,
// and only the user starts one, edits it first or dismisses it. A proposal is a
// task suggestion on Project chat's own task (see `task-suggestions.ts`) marked
// by the create_task request id, so a repeated request finds the same card. A
// task started from one is created as Project chat would have created it, and
// Project chat hears what the user did.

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
import { PROJECT_CHAT_OUTBOX_LIMITS } from '../lib/project-chat-outbox';
import { boardShowsProposals } from './board-chat';
import { setStore, store } from './core';
import { linkTaskToIssueReference } from './github-issue-link';
import { hasKanbanCard, linkNewTaskToKanbanCard } from './kanban';
import { showNotification } from './notification';
import { openProjectChat, projectChatOnScreen } from './project-chat';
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
import { reviewerWithModel } from '../lib/agent-handoff';
import { requestedModelChoice } from '../lib/agent-model-choices';
import type { ModelChoice } from '../../electron/shared/ask-code-models';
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

/** The card a request already has: its own, or the one still waiting with the same task. */
function cardFor(creator: Task, request: ProposedWork): TaskSuggestion | undefined {
  const own = creator.taskSuggestions?.find((s) => s.requestId === request.requestId);
  if (own) return own;
  const { title, prompt, card } = parseTaskProposalInput(request);
  const projectId = request.projectId === creator.projectId ? undefined : request.projectId;
  return taskProposals(creator.id).find(
    (s) =>
      s.title.toLowerCase() === title.toLowerCase() &&
      s.prompt === prompt &&
      s.card === card &&
      s.projectId === projectId,
  );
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

/**
 * Where Project chat's proposal for this request stands, if it made one: kept with the
 * task, it outlives the main process's memory of the request. Answered proposals are
 * kept as long as the newest answered suggestions are.
 */
export async function answerFromProposal(
  request: ProposedWork,
): Promise<TaskProposalResult | undefined> {
  const creator = ownTask(request.creatorTaskId);
  if (!creator || !isKanbanAgentTaskId(creator.id)) return undefined;
  const card = cardFor(creator, request);
  return card && answerFromCard(creator, card, request);
}

async function propose(
  request: Extract<TaskProposalRequest, { action: 'propose' }>,
): Promise<TaskProposalResult> {
  const creator = ownTask(request.creatorTaskId);
  if (!creator || !isKanbanAgentTaskId(creator.id)) throw new Error('Project chat not found.');
  const card = cardFor(creator, request);
  if (card) return answerFromCard(creator, card, request);
  const input = parseTaskProposalInput(request);
  // Checked now, as starting it will, so the agent hears at once that it cannot start there.
  const { id: projectId, name: projectName } = projectForTask(creator, request.projectId);
  const elsewhere = projectId !== creator.projectId ? projectId : undefined;
  // Checked now, as a task started directly would be, so the agent can correct its request.
  if (input.card !== undefined && !(await hasKanbanCard(creator.projectId, input.card)))
    throw new Error(
      `No card titled “${input.card}” on KANBAN.md; pass a card's exact title, or no card.`,
    );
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
 * follows it. It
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
    dockerSource: creator.dockerSource,
    dockerImage: creator.dockerImage,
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

async function startHeld(creator: Task, proposal: TaskSuggestion): Promise<string> {
  const { id, title, prompt, card, projectId } = proposal;
  const taskId = await createTaskForAgent(creator, {
    name: title,
    prompt,
    model: suggestionModel(proposal, newTaskAgentDef(creator)),
    ...(card !== undefined && { card }),
    ...(projectId !== undefined && { projectId }),
  });
  markSuggestionStarted(creator.id, id, taskId);
  return taskId;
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
