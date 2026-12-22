// Handles task-creation requests from paired phones and agents. The remote HTTP server
// and the MCP runtime (main process) forward them here so we can run the renderer's normal
// createTask orchestration — the same path the desktop "New task" dialog uses —
// and reply with the resulting task id. See electron/ipc/register.ts for the
// main-side bridge.

import { listenForMemoryChanges, taskMemoryContext } from './memory';
import { publishAgentTour } from './agent-tour';
import { publishTaskConfidence } from './confidence';
import { changeCardConfig, readCardConfig } from './card-config';
import { listAgentCards, publishCardValues } from './card-publish';
import { publishAgentPrDraft } from './pr-draft';
import { publishFinishItems } from './finish-items';
import { publishGitHubList } from './github-lists';
import { linkTaskToIssueReference } from './github-issue-link';
import { getTaskMindMap, updateTaskMindMapFromAgent } from './canvas';
import { openCanvasViewFromAgent } from './canvas-agent';
import { getTaskReasoning, updateTaskReasoningFromAgent } from './reasoning';
import { store } from './core';
import { delegationRequest } from './delegation';
import { importWorktreeForAgent } from './agent-import-worktree';
import { newTaskGitDefaults } from './task-git-defaults';
import { changeTaskSuggestions } from './task-suggestions';
import {
  answerFromProposal,
  answerTaskProposalRequest,
  createTaskForAgent,
} from './task-proposals';
import { projectChatMergeImpact } from './project-chat-merge-impact';
import { newTaskAgentDef } from './project-chat-models';
import { sendToProjectChatFromPhone } from './project-chat-send';
import { offerVisualization } from './visualization-offers';
import { requestFinish } from './finish-requests';
import { flagProjectChatDecision } from './project-chat-decision';
import { proposeSchedule } from './schedule-proposals';
import { createdTaskDetails } from './created-tasks';
import { codeProjects, getProject, getProjectPath } from './projects';
import {
  closeTask,
  createTask,
  getCoordinatorCloseWarning,
  mergeTask,
  sendPrompt,
  updateTaskNotes,
} from './tasks';
import { armSpCompletion } from './superProductivity';
import { cloudHandoffForMobile, startCloudHandoffFromMobile } from './claude-cloud';
import { getVerifyCommand } from './verification';
import { getPrChecks } from './pr-checks-state';
import { loadFailedChecksPrompt } from './github';
import { advanceKanbanCard, hasKanbanCard } from './kanban';
import { buildMergeReadiness, type MergeReadinessCheck } from '../components/merge-readiness';
import { taskPrUrl } from '../components/pr-actions';
import { parseGitHubUrl } from '../lib/github-url';
import { invoke } from '../lib/ipc';
import { errMessage } from '../lib/log';
import { canSetAside, describeTargetChanges } from '../lib/merge-target';
import { getTaskDiffBaseBranch, loadTaskDiff } from '../lib/load-task-diff';
import { PROJECT_SETUP_HEAD } from '../lib/project-setup';
import { IPC } from '../../electron/ipc/channels';
import { isKanbanAgentTaskId } from '../../electron/shared/project-page-agents';
import { resolveSkipPermissionsArgs } from '../../electron/shared/skip-permissions';
import { reviewerWithModel } from '../lib/agent-handoff';
import {
  agentEffortChoices,
  agentModelChoices,
  codexModelList,
  requestedModelChoice,
} from '../lib/agent-model-choices';
import { effortInArgs, modelInArgs, modelProvider } from '../lib/agent-args';
import type { AgentDef, MergeStatus, MergeTargetChanges, WorktreeStatus } from '../ipc/types';
import type { Task } from './types';
import type {
  ImportWorktreeRequest as ImportWorktreeInput,
  TaskProposalRequest,
} from '../../electron/shared/delegation-types';
import type {
  RemoteAgentChoice,
  RemoteCloseResult,
  RemoteTaskDiff,
} from '../../electron/remote/protocol';

interface RendererRequest {
  reqId: string;
}

interface CreateTaskRequest extends RendererRequest {
  projectId: string;
  name: string;
  prompt: string;
  agentId?: string;
  model?: string;
  effort?: string;
}

interface CreateIndependentTaskRequest extends RendererRequest {
  creatorTaskId: string;
  name: string;
  prompt: string;
  projectId?: string;
  card?: string;
  model?: string;
  effort?: string;
  requestId?: string;
  launchId: string;
}

interface ImportWorktreeRequest extends RendererRequest, ImportWorktreeInput {}

interface GetNotesRequest extends RendererRequest {
  taskId: string;
}

interface SetNotesRequest extends RendererRequest {
  taskId: string;
  notes: string;
}

interface CloseTaskRequest extends RendererRequest {
  taskId: string;
  force: boolean;
}
interface GetTaskDiffRequest extends RendererRequest {
  taskId: string;
}

interface SendFixCiPromptRequest extends RendererRequest {
  taskId: string;
  prompt: string;
}

interface StartCloudHandoffRequest extends RendererRequest {
  taskId: string;
  prompt: string;
  push: boolean;
  commit?: boolean;
}

function reply(reqId: string, ok: boolean, data?: unknown, error?: string): void {
  // Fire-and-forget: main resolves/rejects the pending HTTP response by reqId.
  invoke(IPC.Remote_RendererReply, { reqId, ok, data, error }).catch(() => {});
}

async function handleGetProjects(req: RendererRequest): Promise<void> {
  try {
    const agent = defaultAgent();
    const efforts = agent ? agentEffortChoices(agent, await codexModelList()) : [];
    const configuredEffort = agent ? effortInArgs(agent.args) : '';
    reply(
      req.reqId,
      true,
      codeProjects().map((p) => ({
        id: p.id,
        name: p.name,
        color: p.color,
        icon: p.icon,
        lastUsed: p.id === store.lastProjectId,
        agentName: agent?.name ?? '',
        efforts,
        configuredEffort,
      })),
    );
  } catch (err) {
    reply(req.reqId, false, undefined, errMessage(err));
  }
}

/** The agent the desktop New task dialog preselects: the last one used, else the first. */
export function defaultAgent(): AgentDef | undefined {
  return store.availableAgents.find((a) => a.id === store.lastAgentId) ?? store.availableAgents[0];
}

async function handleGetAgents(req: RendererRequest): Promise<void> {
  try {
    const fallback = defaultAgent();
    const codexModels = await codexModelList();
    const agents: RemoteAgentChoice[] = store.availableAgents
      .filter((agent) => agent.available !== false)
      .map((agent) => ({
        id: agent.id,
        name: agent.name,
        isDefault: agent.id === fallback?.id,
        models: agentModelChoices(agent, codexModels),
        efforts: agentEffortChoices(agent, codexModels),
        configuredModel: modelProvider(agent) ? modelInArgs(agent.args) : '',
        configuredEffort: effortInArgs(agent.args),
      }));
    reply(req.reqId, true, agents);
  } catch (err) {
    reply(req.reqId, false, undefined, errMessage(err));
  }
}

/** The agent a phone asked for, with its model and reasoning overrides applied. Throws on a stale choice. */
async function resolveMobileAgent(req: CreateTaskRequest): Promise<AgentDef> {
  const agentDef = req.agentId
    ? store.availableAgents.find((a) => a.id === req.agentId && a.available !== false)
    : defaultAgent();
  if (!agentDef) throw new Error(req.agentId ? 'Agent not available' : 'No agent configured');
  const model = req.model ?? '';
  const effort = req.effort ?? '';
  if (!model && !effort) return agentDef;
  const codexModels = await codexModelList();
  if (model && !agentModelChoices(agentDef, codexModels).some((m) => m.id === model))
    throw new Error('Model not available for this agent');
  if (effort && !agentEffortChoices(agentDef, codexModels, model).includes(effort))
    throw new Error('Reasoning level not available for this agent');
  return reviewerWithModel(agentDef, model, effort);
}

/**
 * Whether a task created from a paired phone should launch with the agent's
 * skip-permissions flag.
 *
 * Mirrors the New task dialog, which pre-ticks its checkbox from
 * `defaultSkipPermissions` and only offers it for an agent that takes such a
 * flag. Resolved by command too, so an agent restored from an older profile is
 * treated the same as a freshly probed one.
 */
export function remoteSkipPermissions(
  defaultSkipPermissions: boolean,
  agentDef: Pick<AgentDef, 'command'> & Partial<Pick<AgentDef, 'skip_permissions_args'>>,
): boolean {
  return defaultSkipPermissions && resolveSkipPermissionsArgs(agentDef).length > 0;
}

async function handleCreateTask(req: CreateTaskRequest): Promise<void> {
  try {
    const project = store.projects.find((p) => p.id === req.projectId);
    if (!project) throw new Error('Project not found');

    // Without a choice from the phone, the agent the New task dialog preselects.
    const agentDef = await resolveMobileAgent(req);

    const taskId = await createTask({
      name: req.name,
      agentDef,
      projectId: req.projectId,
      ...(await newTaskGitDefaults(project)),
      initialPrompt: req.prompt,
      // Without this the flag was simply never passed, so every task created
      // from a phone launched bare regardless of the setting.
      skipPermissions: remoteSkipPermissions(store.defaultSkipPermissions, agentDef),
      // The phone has no box to untick, so it gets what New task offers ticked.
      extraFolders: project.extraFolders,
      // Someone at the desktop may be mid-task; only they decide what gets focus.
      activate: false,
    });
    void linkTaskToIssueReference(taskId, project.path, req.prompt);
    reply(req.reqId, true, { taskId });
  } catch (err) {
    reply(req.reqId, false, undefined, errMessage(err));
  }
}

/**
 * A top-level task an agent asked for: the creator's agent and sandbox, no parent, in the
 * creator's project or another the user allowed.
 */
async function handleCreateIndependentTask(req: CreateIndependentTaskRequest): Promise<void> {
  try {
    if (!isKnownTask(store.tasks, req.creatorTaskId)) throw new Error('Creating task not found');
    const creator = store.tasks[req.creatorTaskId];
    // Already on a card, from before a restart or before confirming was turned off: the
    // user's answer stands, so the request stays a proposal and starts nothing.
    const proposed =
      typeof req.requestId === 'string'
        ? await answerFromProposal({ ...req, requestId: req.requestId })
        : undefined;
    if (proposed) {
      reply(req.reqId, true, { proposal: proposed });
      return;
    }
    // "Set up this project" promises that nothing starts before the user answers, so until
    // the next message its tasks wait also where created tasks start at once.
    if (isKanbanAgentTaskId(creator.id) && creator.lastPrompt.startsWith(PROJECT_SETUP_HEAD)) {
      const asProposal = proposalRequest({ ...req, action: 'propose' });
      reply(req.reqId, true, { proposal: await answerTaskProposalRequest(asProposal) });
      return;
    }
    // Refused before anything starts, so the agent can name the card again.
    if (typeof req.card === 'string' && !(await hasKanbanCard(creator.projectId, req.card)))
      throw new Error(
        `No card titled “${req.card}” on KANBAN.md; pass a card's exact title, or no card.`,
      );
    const model = await requestedModelChoice(newTaskAgentDef(creator), req);
    const taskId = await createTaskForAgent(
      creator,
      {
        name: req.name,
        prompt: req.prompt,
        ...(typeof req.card === 'string' && { card: req.card }),
        ...(typeof req.projectId === 'string' && { projectId: req.projectId }),
        ...(model && { model }),
      },
      // Building the worktree takes a while; the user may pause creation meanwhile. The
      // task is named so that its creator's cap counts it as this launch's.
      async (taskId) => {
        await delegationRequest({
          action: 'assertIndependentLaunch',
          launchId: req.launchId,
          taskId,
        });
      },
    );
    reply(req.reqId, true, { taskId });
  } catch (err) {
    reply(req.reqId, false, undefined, errMessage(err));
  }
}

/** Project chat's create_task while the user confirms tasks first, or its list of what waits. */
function proposalRequest(req: Record<string, unknown>): TaskProposalRequest {
  const { action, creatorTaskId, requestId, name, prompt, card, projectId, model, effort } = req;
  if (typeof creatorTaskId !== 'string') throw new Error('Invalid proposal request');
  if (action === 'list') return { action, creatorTaskId };
  if (
    action !== 'propose' ||
    typeof requestId !== 'string' ||
    typeof name !== 'string' ||
    typeof prompt !== 'string' ||
    (card !== undefined && typeof card !== 'string') ||
    (projectId !== undefined && typeof projectId !== 'string') ||
    (model !== undefined && typeof model !== 'string') ||
    (effort !== undefined && typeof effort !== 'string')
  )
    throw new Error('Invalid proposal request');
  return {
    action,
    creatorTaskId,
    requestId,
    name,
    prompt,
    ...(card !== undefined && { card }),
    ...(projectId !== undefined && { projectId }),
    ...(model !== undefined && { model }),
    ...(effort !== undefined && { effort }),
  };
}

async function handleTaskProposal(req: RendererRequest & Record<string, unknown>): Promise<void> {
  try {
    reply(req.reqId, true, await answerTaskProposalRequest(proposalRequest(req)));
  } catch (err) {
    reply(req.reqId, false, undefined, errMessage(err));
  }
}

async function handleImportWorktree(req: ImportWorktreeRequest): Promise<void> {
  try {
    reply(req.reqId, true, await importWorktreeForAgent(req));
  } catch (err) {
    reply(req.reqId, false, undefined, errMessage(err));
  }
}

/**
 * True only when `taskId` is a real, own entry of the tasks record.
 *
 * Uses Object.hasOwn, NOT truthiness: `taskId` arrives from a mobile HTTP
 * request, and Solid's store proxy resolves inherited keys (`__proto__`,
 * `constructor`, `toString`, …) to prototype objects, which are truthy but are
 * not tasks. A truthiness guard would let updateTaskNotes → setStore('tasks',
 * '__proto__', 'notes', …) pollute Object.prototype. hasOwn reports only own
 * properties, so it rejects every inherited/dangerous/missing key.
 */
export function isKnownTask(tasks: Record<string, unknown>, taskId: string): boolean {
  return Object.hasOwn(tasks, taskId);
}

function handleGetNotes(req: GetNotesRequest): void {
  if (!isKnownTask(store.tasks, req.taskId)) {
    reply(req.reqId, false, undefined, 'Task not found');
    return;
  }
  reply(req.reqId, true, { notes: store.tasks[req.taskId].notes ?? '' });
}

/** What closing would lose, worded like the desktop Close task dialog. */
async function closeTaskWarnings(task: Task): Promise<string[]> {
  const warnings: string[] = [];
  const coordinatorWarning = getCoordinatorCloseWarning(task.id);
  if (coordinatorWarning) warnings.push(coordinatorWarning);
  if (task.gitIsolation === 'worktree' && !task.externalWorktree) {
    // The same check as the desktop dialog: untracked files a repo hides from `git status`
    // and merge commits outside the diff base are lost too.
    const status = await invoke<WorktreeStatus>(IPC.GetWorktreeStatus, {
      worktreePath: task.worktreePath,
      baseBranch: task.baseBranch,
      forTaskClose: true,
    });
    if (status.has_uncommitted_changes)
      warnings.push('There are uncommitted changes that will be permanently lost.');
    if (status.has_commits_ahead ?? status.has_committed_changes)
      warnings.push(
        `This branch has commits outside the history of ${status.base_branch ?? 'its base branch'}.`,
      );
  }
  return warnings;
}

async function handleCloseTask(req: CloseTaskRequest): Promise<void> {
  try {
    if (!isKnownTask(store.tasks, req.taskId)) throw new Error('Task not found');
    if (!req.force) {
      const warnings = await closeTaskWarnings(store.tasks[req.taskId]);
      if (warnings.length > 0) {
        reply(req.reqId, true, { closed: false, warnings } satisfies RemoteCloseResult);
        return;
      }
    }
    armSpCompletion(req.taskId, { kind: 'closed' });
    await closeTask(req.taskId);
    // closeTask records backend failures on the task instead of throwing.
    const after = store.tasks[req.taskId];
    if (after?.closingStatus === 'error') throw new Error(after.closingError ?? 'Close failed');
    reply(req.reqId, true, { closed: true } satisfies RemoteCloseResult);
  } catch (err) {
    reply(req.reqId, false, undefined, errMessage(err));
  }
}

/** Past this, a phone gets the start of the diff; the desktop shows all of it. */
const MAX_REMOTE_DIFF_CHARS = 1_000_000;

/** The folder a phone may read a task's images from; main confines reads to it. */
function handleGetTaskFolder(req: GetNotesRequest): void {
  if (!isKnownTask(store.tasks, req.taskId)) {
    reply(req.reqId, false, undefined, 'Task not found');
    return;
  }
  reply(req.reqId, true, { folder: store.tasks[req.taskId].worktreePath });
}

async function handleGetDiff(req: GetNotesRequest): Promise<void> {
  try {
    if (!isKnownTask(store.tasks, req.taskId)) throw new Error('Task not found');
    const task = store.tasks[req.taskId];
    // A 'none' task edits the project folder in place: it has no branch and no
    // worktree of its own, so there is nothing to diff it against. Without this
    // the phone would fall through to the project folder and either report a
    // git error or, worse, show unrelated work already sitting in the repo.
    if (task.gitIsolation === 'none') {
      reply(req.reqId, true, {
        diff: '',
        truncated: false,
        unsupported: true,
      } satisfies RemoteTaskDiff);
      return;
    }
    const { rawDiff } = await loadTaskDiff({
      worktreePath: task.worktreePath,
      projectRoot: getProjectPath(task.projectId),
      branchName: task.branchName,
      baseBranch: getTaskDiffBaseBranch(task.gitIsolation, task.baseBranch),
    });
    const truncated = rawDiff.length > MAX_REMOTE_DIFF_CHARS;
    reply(req.reqId, true, {
      diff: truncated ? rawDiff.slice(0, MAX_REMOTE_DIFF_CHARS) : rawDiff,
      truncated,
    } satisfies RemoteTaskDiff);
  } catch (err) {
    reply(req.reqId, false, undefined, errMessage(err));
  }
}

function handleSetNotes(req: SetNotesRequest): void {
  if (!isKnownTask(store.tasks, req.taskId)) {
    reply(req.reqId, false, undefined, 'Task not found');
    return;
  }
  updateTaskNotes(req.taskId, req.notes);
  reply(req.reqId, true, { ok: true });
}

interface MergeTaskRequest extends RendererRequest {
  taskId: string;
  squash?: boolean;
  cleanup?: boolean;
  setAside?: boolean;
}

/**
 * Readiness for the phone's merge dialog.
 *
 * Reuses the desktop's pure `buildMergeReadiness` so both surfaces agree on what
 * counts as blocked versus merely worth a warning — a phone that invented its own
 * rules could disagree with the desktop about the same branch.
 */
async function handleGetMergeReadiness(req: GetTaskDiffRequest): Promise<void> {
  if (!isKnownTask(store.tasks, req.taskId)) {
    reply(req.reqId, false, undefined, 'Task not found');
    return;
  }
  const task = store.tasks[req.taskId];
  try {
    // A 'none' task works in the project folder and has no branch to merge.
    if (task.gitIsolation !== 'worktree') {
      reply(req.reqId, true, {
        readiness: {
          overall: 'blocked',
          checks: [
            {
              label: 'Merge safety',
              status: 'blocked',
              detail: 'Only worktree tasks can be merged.',
            },
          ],
        },
        canMerge: false,
        baseBranch: task.baseBranch ?? '',
        branchName: task.branchName,
        deleteBranchOnClose: false,
      });
      return;
    }
    const [mergeStatus, worktreeStatus] = await Promise.all([
      invoke<MergeStatus>(IPC.CheckMergeStatus, {
        worktreePath: task.worktreePath,
        baseBranch: task.baseBranch,
        // Also reports uncommitted changes where the merge would land.
        projectRoot: getProjectPath(task.projectId),
      }),
      invoke<WorktreeStatus>(IPC.GetWorktreeStatus, {
        worktreePath: task.worktreePath,
        baseBranch: task.baseBranch,
      }),
    ]);
    const readiness = buildMergeReadiness({
      expectedBranch: task.branchName,
      mergeStatus,
      mergeStatusLoading: false,
      worktreeStatus,
      worktreeStatusLoading: false,
      verification: task.verification,
      verificationRun: task.verificationRun,
      verifyCommandConfigured: Boolean(getVerifyCommand(task.id)),
      prChecks: getPrChecks(task.id),
      // Coverage comparison needs a base report the phone has no way to read;
      // the check reports "no task coverage report" instead of guessing.
      coverage: null,
    });
    const target = targetChangesCheck(mergeStatus.target_uncommitted);
    const checks = target ? [...readiness.checks, target.check] : readiness.checks;
    const overall = summarizeReadiness(checks);
    reply(req.reqId, true, {
      readiness: { overall, checks },
      canMerge: overall !== 'blocked',
      ...(target && { targetChanges: target.targetChanges }),
      baseBranch: task.baseBranch ?? mergeStatus.base_branch ?? '',
      branchName: task.branchName,
      // Same rule closeTask applies, so the phone's close copy matches what happens.
      deleteBranchOnClose: task.externalWorktree
        ? false
        : (getProject(task.projectId)?.deleteBranchOnClose ?? true),
    });
  } catch (err) {
    reply(req.reqId, false, undefined, errMessage(err));
  }
}

/** The desktop's notice about the checkout a merge lands in, as a row the phone shows. */
function targetChangesCheck(
  target: MergeTargetChanges | undefined,
): { check: MergeReadinessCheck; targetChanges: 'set-aside' | 'blocked' } | undefined {
  if (!target) return undefined;
  const ok = canSetAside(target);
  return {
    check: {
      label: 'Merge target',
      status: ok ? 'warning' : 'blocked',
      detail: describeTargetChanges(target),
    },
    targetChanges: ok ? 'set-aside' : 'blocked',
  };
}

/** The phone shows one headline state; the worst check decides it. */
function summarizeReadiness(
  checks: MergeReadinessCheck[],
): 'ready' | 'attention' | 'blocked' | 'checking' {
  if (checks.some((check) => check.status === 'blocked')) return 'blocked';
  if (checks.some((check) => check.status === 'checking')) return 'checking';
  if (checks.some((check) => check.status === 'warning')) return 'attention';
  return 'ready';
}

/** Merge a task from a paired phone. Runs the desktop's own mergeTask. */
async function handleMergeTask(req: MergeTaskRequest): Promise<void> {
  if (!isKnownTask(store.tasks, req.taskId)) {
    reply(req.reqId, false, undefined, 'Task not found');
    return;
  }
  // Read before merging: cleanup removes the task from the store.
  const { projectId, branchName } = store.tasks[req.taskId];
  try {
    await mergeTask(req.taskId, {
      squash: req.squash === true,
      // Cleanup is opt-in and defaults off: a phone tap should not delete a
      // worktree and branch the way the desktop checkbox explicitly allows.
      cleanup: req.cleanup === true,
      // Only a phone that named the changes asks for this.
      allowDirtyTarget: req.setAside === true,
    });
    void advanceKanbanCard(projectId, branchName, 'done');
    reply(req.reqId, true, { ok: true });
  } catch (err) {
    reply(req.reqId, false, undefined, errMessage(err));
  }
}

/** The desktop's Fix CI prompt for a phone to review; null when nothing failed. */
async function handleGetFixCiPrompt(req: GetTaskDiffRequest): Promise<void> {
  try {
    if (!isKnownTask(store.tasks, req.taskId)) throw new Error('Task not found');
    const url = taskPrUrl(store.tasks[req.taskId]);
    const number = url ? Number(parseGitHubUrl(url)?.number) : 0;
    reply(req.reqId, true, {
      prompt: url && number ? await loadFailedChecksPrompt({ number, url }) : null,
    });
  } catch (err) {
    reply(req.reqId, false, undefined, errMessage(err));
  }
}

/** Sends the Fix CI prompt the phone showed, to the agent its task card follows. */
async function handleSendFixCiPrompt(req: SendFixCiPromptRequest): Promise<void> {
  try {
    if (!isKnownTask(store.tasks, req.taskId)) throw new Error('Task not found');
    const task = store.tasks[req.taskId];
    const agentId =
      task.agentIds.find((id) => store.agents[id]?.status === 'running') ?? task.agentIds[0];
    if (!agentId) throw new Error('Task has no agent');
    await sendPrompt(req.taskId, agentId, req.prompt);
    reply(req.reqId, true, { ok: true });
  } catch (err) {
    reply(req.reqId, false, undefined, errMessage(err));
  }
}

async function handleStartCloudHandoff(req: StartCloudHandoffRequest): Promise<void> {
  try {
    await startCloudHandoffFromMobile(req.taskId, {
      prompt: req.prompt,
      push: req.push === true,
      commit: req.commit === true,
    });
    reply(req.reqId, true, { ok: true });
  } catch (err) {
    reply(req.reqId, false, undefined, errMessage(err));
  }
}

/** Subscribe to mobile task-creation requests. Returns an unsubscribe fn. */
export function startRemoteTaskHandlers(): () => void {
  const offReadReasoning = window.electron.ipcRenderer.on(
    IPC.MCP_ReadReasoningRequest,
    (data: unknown) => {
      if (!data || typeof data !== 'object') return;
      const req = data as GetNotesRequest;
      void getTaskReasoning(req.taskId).then(
        (document) => reply(req.reqId, true, document),
        (error: unknown) => reply(req.reqId, false, undefined, errMessage(error)),
      );
    },
  );
  const offUpdateReasoning = window.electron.ipcRenderer.on(
    IPC.MCP_UpdateReasoningRequest,
    (data: unknown) => {
      if (!data || typeof data !== 'object') return;
      const req = data as GetNotesRequest & { update: unknown };
      void updateTaskReasoningFromAgent(req.taskId, req.update).then(
        (document) => reply(req.reqId, true, document),
        (error: unknown) => reply(req.reqId, false, undefined, errMessage(error)),
      );
    },
  );
  const offProjects = window.electron.ipcRenderer.on(
    IPC.Remote_GetProjectsRequest,
    (data: unknown) => {
      if (data && typeof data === 'object') void handleGetProjects(data as RendererRequest);
    },
  );
  const offAgents = window.electron.ipcRenderer.on(IPC.Remote_GetAgentsRequest, (data: unknown) => {
    if (data && typeof data === 'object') void handleGetAgents(data as RendererRequest);
  });
  const offCreate = window.electron.ipcRenderer.on(
    IPC.Remote_CreateTaskRequest,
    (data: unknown) => {
      if (data && typeof data === 'object') void handleCreateTask(data as CreateTaskRequest);
    },
  );
  const offCreateIndependent = window.electron.ipcRenderer.on(
    IPC.MCP_CreateIndependentTaskRequest,
    (data: unknown) => {
      if (data && typeof data === 'object')
        void handleCreateIndependentTask(data as CreateIndependentTaskRequest);
    },
  );
  const offTaskProposal = window.electron.ipcRenderer.on(
    IPC.MCP_TaskProposalRequest,
    (data: unknown) => {
      if (data && typeof data === 'object')
        void handleTaskProposal(data as RendererRequest & Record<string, unknown>);
    },
  );
  const offMergeImpact = window.electron.ipcRenderer.on(
    IPC.MCP_MergeImpactRequest,
    (data: unknown) => {
      if (!data || typeof data !== 'object') return;
      const req = data as RendererRequest & { coordinatorTaskId: unknown; taskId: unknown };
      if (typeof req.coordinatorTaskId !== 'string' || typeof req.taskId !== 'string') {
        reply(req.reqId, false, undefined, 'Invalid merge impact request');
        return;
      }
      projectChatMergeImpact(req.coordinatorTaskId, req.taskId).then(
        (result) => reply(req.reqId, true, result),
        (error: unknown) => reply(req.reqId, false, undefined, errMessage(error)),
      );
    },
  );
  const offImportWorktree = window.electron.ipcRenderer.on(
    IPC.MCP_ImportWorktreeRequest,
    (data: unknown) => {
      if (data && typeof data === 'object')
        void handleImportWorktree(data as ImportWorktreeRequest);
    },
  );
  const offGetNotes = window.electron.ipcRenderer.on(
    IPC.Remote_GetNotesRequest,
    (data: unknown) => {
      if (data && typeof data === 'object') handleGetNotes(data as GetNotesRequest);
    },
  );
  const offSetNotes = window.electron.ipcRenderer.on(
    IPC.Remote_SetNotesRequest,
    (data: unknown) => {
      if (data && typeof data === 'object') handleSetNotes(data as SetNotesRequest);
    },
  );
  const offDiff = window.electron.ipcRenderer.on(IPC.Remote_GetDiffRequest, (data: unknown) => {
    if (data && typeof data === 'object') void handleGetDiff(data as GetNotesRequest);
  });
  const offTaskFolder = window.electron.ipcRenderer.on(
    IPC.Remote_GetTaskFolderRequest,
    (data: unknown) => {
      if (data && typeof data === 'object') handleGetTaskFolder(data as GetNotesRequest);
    },
  );
  const offReadiness = window.electron.ipcRenderer.on(
    IPC.Remote_GetMergeReadinessRequest,
    (data: unknown) => {
      if (data && typeof data === 'object')
        void handleGetMergeReadiness(data as GetTaskDiffRequest);
    },
  );
  const offFixCiPrompt = window.electron.ipcRenderer.on(
    IPC.Remote_GetFixCiPromptRequest,
    (data: unknown) => {
      if (data && typeof data === 'object') void handleGetFixCiPrompt(data as GetTaskDiffRequest);
    },
  );
  const offSendFixCi = window.electron.ipcRenderer.on(
    IPC.Remote_SendFixCiPromptRequest,
    (data: unknown) => {
      if (data && typeof data === 'object')
        void handleSendFixCiPrompt(data as SendFixCiPromptRequest);
    },
  );
  const offGetCloud = window.electron.ipcRenderer.on(
    IPC.Remote_GetCloudHandoffRequest,
    (data: unknown) => {
      if (!data || typeof data !== 'object') return;
      const req = data as GetTaskDiffRequest;
      cloudHandoffForMobile(req.taskId).then(
        (handoff) => reply(req.reqId, true, handoff),
        (err: unknown) => reply(req.reqId, false, undefined, errMessage(err)),
      );
    },
  );
  const offStartCloud = window.electron.ipcRenderer.on(
    IPC.Remote_StartCloudHandoffRequest,
    (data: unknown) => {
      if (data && typeof data === 'object')
        void handleStartCloudHandoff(data as StartCloudHandoffRequest);
    },
  );
  // A paired phone's message for a project's Project chat; the main process checked the text.
  const offProjectChat = window.electron.ipcRenderer.on(
    IPC.Remote_SendProjectChatRequest,
    (data: unknown) => {
      if (!data || typeof data !== 'object') return;
      const req = data as RendererRequest & Record<string, unknown>;
      try {
        const { projectId, text } = req;
        const project =
          typeof projectId === 'string'
            ? store.projects.find((p) => p.id === projectId)
            : undefined;
        if (!project || project.kind === 'document') throw new Error('Project not found');
        if (typeof text !== 'string' || !text.trim()) throw new Error('The message is empty');
        reply(req.reqId, true, sendToProjectChatFromPhone(project.id, text));
      } catch (err) {
        reply(req.reqId, false, undefined, errMessage(err));
      }
    },
  );
  const offMerge = window.electron.ipcRenderer.on(IPC.Remote_MergeTaskRequest, (data: unknown) => {
    if (data && typeof data === 'object') void handleMergeTask(data as MergeTaskRequest);
  });
  const offClose = window.electron.ipcRenderer.on(IPC.Remote_CloseTaskRequest, (data: unknown) => {
    if (data && typeof data === 'object') void handleCloseTask(data as CloseTaskRequest);
  });
  const offReadMap = window.electron.ipcRenderer.on(IPC.MCP_ReadMindMapRequest, (data: unknown) => {
    if (!data || typeof data !== 'object') return;
    const req = data as GetNotesRequest;
    try {
      reply(req.reqId, true, getTaskMindMap(req.taskId));
    } catch (error) {
      reply(req.reqId, false, undefined, errMessage(error));
    }
  });
  const offUpdateMap = window.electron.ipcRenderer.on(
    IPC.MCP_UpdateMindMapRequest,
    (data: unknown) => {
      if (!data || typeof data !== 'object') return;
      const req = data as GetNotesRequest & { update: unknown };
      void updateTaskMindMapFromAgent(req.taskId, req.update).then(
        (map) => reply(req.reqId, true, map),
        (error: unknown) => reply(req.reqId, false, undefined, errMessage(error)),
      );
    },
  );
  const offOpenCanvas = window.electron.ipcRenderer.on(
    IPC.MCP_OpenCanvasRequest,
    (data: unknown) => {
      if (!data || typeof data !== 'object') return;
      const req = data as GetNotesRequest & { view: unknown };
      void openCanvasViewFromAgent(req.taskId, req).then(
        () => reply(req.reqId, true, { ok: true }),
        (error: unknown) => reply(req.reqId, false, undefined, errMessage(error)),
      );
    },
  );
  const offPublishTour = window.electron.ipcRenderer.on(
    IPC.MCP_PublishTourRequest,
    (data: unknown) => {
      if (!data || typeof data !== 'object') return;
      const req = data as GetNotesRequest & { payload: unknown };
      try {
        publishAgentTour(req.taskId, req.payload);
        reply(req.reqId, true, { ok: true });
      } catch (error) {
        reply(req.reqId, false, undefined, errMessage(error));
      }
    },
  );
  const offPublishConfidence = window.electron.ipcRenderer.on(
    IPC.MCP_PublishConfidenceRequest,
    (data: unknown) => {
      if (!data || typeof data !== 'object') return;
      const req = data as GetNotesRequest & { payload: unknown };
      try {
        publishTaskConfidence(req.taskId, req.payload);
        reply(req.reqId, true, { ok: true });
      } catch (error) {
        reply(req.reqId, false, undefined, errMessage(error));
      }
    },
  );
  const offListCards = window.electron.ipcRenderer.on(IPC.MCP_ListCardsRequest, (data: unknown) => {
    if (!data || typeof data !== 'object') return;
    const req = data as GetNotesRequest;
    try {
      reply(req.reqId, true, listAgentCards(req.taskId));
    } catch (error) {
      reply(req.reqId, false, undefined, errMessage(error));
    }
  });
  const offPublishCard = window.electron.ipcRenderer.on(
    IPC.MCP_PublishCardRequest,
    (data: unknown) => {
      if (!data || typeof data !== 'object') return;
      const req = data as GetNotesRequest & { card: unknown; values: unknown };
      try {
        if (typeof req.card !== 'string') throw new Error('"card" must be a card id.');
        publishCardValues(req.taskId, req.card, req.values);
        reply(req.reqId, true, { ok: true });
      } catch (error) {
        reply(req.reqId, false, undefined, errMessage(error));
      }
    },
  );
  const offReadCardConfig = window.electron.ipcRenderer.on(
    IPC.MCP_ReadCardConfigRequest,
    (data: unknown) => {
      if (!data || typeof data !== 'object') return;
      const req = data as GetNotesRequest;
      try {
        reply(req.reqId, true, readCardConfig(req.taskId));
      } catch (error) {
        reply(req.reqId, false, undefined, errMessage(error));
      }
    },
  );
  const offChangeCardConfig = window.electron.ipcRenderer.on(
    IPC.MCP_ChangeCardConfigRequest,
    (data: unknown) => {
      if (!data || typeof data !== 'object') return;
      const req = data as GetNotesRequest & { change: unknown };
      try {
        reply(req.reqId, true, changeCardConfig(req.taskId, req.change));
      } catch (error) {
        reply(req.reqId, false, undefined, errMessage(error));
      }
    },
  );
  const offPublishPrDraft = window.electron.ipcRenderer.on(
    IPC.MCP_PublishPrDraftRequest,
    (data: unknown) => {
      if (!data || typeof data !== 'object') return;
      const req = data as GetNotesRequest & { draft: unknown };
      try {
        publishAgentPrDraft(req.taskId, req.draft);
        reply(req.reqId, true, { ok: true });
      } catch (error) {
        reply(req.reqId, false, undefined, errMessage(error));
      }
    },
  );
  const offPublishFinishItems = window.electron.ipcRenderer.on(
    IPC.MCP_PublishFinishItemsRequest,
    (data: unknown) => {
      if (!data || typeof data !== 'object') return;
      const req = data as GetNotesRequest & { items: unknown };
      try {
        publishFinishItems(req.taskId, req.items);
        reply(req.reqId, true, { ok: true });
      } catch (error) {
        reply(req.reqId, false, undefined, errMessage(error));
      }
    },
  );
  const offTaskSuggestion = window.electron.ipcRenderer.on(
    IPC.MCP_TaskSuggestionRequest,
    (data: unknown) => {
      if (!data || typeof data !== 'object') return;
      const req = data as GetNotesRequest & { request: unknown };
      try {
        reply(req.reqId, true, changeTaskSuggestions(req.taskId, req.request));
      } catch (error) {
        reply(req.reqId, false, undefined, errMessage(error));
      }
    },
  );
  const offVisualizationOffer = window.electron.ipcRenderer.on(
    IPC.MCP_VisualizationOfferRequest,
    (data: unknown) => {
      if (!data || typeof data !== 'object') return;
      const req = data as GetNotesRequest & { offer: unknown };
      try {
        reply(req.reqId, true, offerVisualization(req.taskId, req.offer));
      } catch (error) {
        reply(req.reqId, false, undefined, errMessage(error));
      }
    },
  );
  const offFinishRequest = window.electron.ipcRenderer.on(
    IPC.MCP_FinishRequest,
    (data: unknown) => {
      if (!data || typeof data !== 'object') return;
      const req = data as GetNotesRequest & { input: unknown };
      void requestFinish(req.taskId, req.input).then(
        (result) => reply(req.reqId, true, result),
        (error: unknown) => reply(req.reqId, false, undefined, errMessage(error)),
      );
    },
  );
  const offFlagDecision = window.electron.ipcRenderer.on(
    IPC.MCP_FlagDecisionRequest,
    (data: unknown) => {
      if (!data || typeof data !== 'object') return;
      const req = data as GetNotesRequest & { input: unknown };
      // Validated again here: the renderer is the boundary that stores it.
      try {
        reply(req.reqId, true, flagProjectChatDecision(req.taskId, req.input));
      } catch (error) {
        reply(req.reqId, false, undefined, errMessage(error));
      }
    },
  );
  const offProposeSchedule = window.electron.ipcRenderer.on(
    IPC.MCP_ProposeScheduleRequest,
    (data: unknown) => {
      if (!data || typeof data !== 'object') return;
      const req = data as GetNotesRequest & { input: unknown };
      // Validated again here, for the same reason.
      try {
        reply(req.reqId, true, proposeSchedule(req.taskId, req.input));
      } catch (error) {
        reply(req.reqId, false, undefined, errMessage(error));
      }
    },
  );
  const offPublishGitHubList = window.electron.ipcRenderer.on(
    IPC.MCP_PublishGitHubListRequest,
    (data: unknown) => {
      if (!data || typeof data !== 'object') return;
      const req = data as GetNotesRequest & { list: unknown };
      // Validated again here: the renderer is the boundary that stores it.
      publishGitHubList(req.taskId, req.list).then(
        () => reply(req.reqId, true, { ok: true }),
        (error: unknown) => reply(req.reqId, false, undefined, errMessage(error)),
      );
    },
  );
  const offMemoryContext = window.electron.ipcRenderer.on(
    IPC.MCP_MemoryContextRequest,
    (data: unknown) => {
      if (!data || typeof data !== 'object') return;
      const req = data as GetNotesRequest;
      try {
        reply(req.reqId, true, taskMemoryContext(req.taskId));
      } catch (error) {
        reply(req.reqId, false, undefined, errMessage(error));
      }
    },
  );
  const offCreatedTasks = window.electron.ipcRenderer.on(
    IPC.MCP_CreatedTasksRequest,
    (data: unknown) => {
      if (!data || typeof data !== 'object') return;
      const req = data as { reqId: string; coordinatorTaskId: unknown; taskIds: unknown };
      try {
        if (typeof req.coordinatorTaskId !== 'string' || !Array.isArray(req.taskIds))
          throw new Error('Invalid created-tasks request');
        const taskIds = (req.taskIds as unknown[]).filter(
          (id): id is string => typeof id === 'string',
        );
        reply(req.reqId, true, createdTaskDetails(req.coordinatorTaskId, taskIds));
      } catch (error) {
        reply(req.reqId, false, undefined, errMessage(error));
      }
    },
  );
  // Changes made by agents, or by this window through the main process, reload open views.
  const offMemoryChanged = listenForMemoryChanges();
  return () => {
    offMergeImpact();
    offTaskProposal();
    offCreatedTasks();
    offMemoryContext();
    offMemoryChanged();
    offReadReasoning();
    offUpdateReasoning();
    offReadMap();
    offUpdateMap();
    offOpenCanvas();
    offPublishTour();
    offPublishConfidence();
    offListCards();
    offPublishCard();
    offReadCardConfig();
    offChangeCardConfig();
    offPublishPrDraft();
    offPublishFinishItems();
    offTaskSuggestion();
    offVisualizationOffer();
    offFinishRequest();
    offFlagDecision();
    offProposeSchedule();
    offPublishGitHubList();
    offProjects();
    offCreate();
    offCreateIndependent();
    offImportWorktree();
    offAgents();
    offGetNotes();
    offSetNotes();
    offClose();
    offDiff();
    offTaskFolder();
    offReadiness();
    offFixCiPrompt();
    offSendFixCi();
    offGetCloud();
    offStartCloud();
    offProjectChat();
    offMerge();
  };
}
