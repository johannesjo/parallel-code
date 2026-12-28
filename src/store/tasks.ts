import { matchesTaskProjectFilter } from './task-project-filter';
import { parseCompletionRecord } from '../../electron/shared/completion-report';
import {
  registerTaskAuthority,
  delegationRequest,
  applyDelegationChange,
  startDelegationStateHydration,
  startPeerMessageDelivery,
} from './delegation';
import { startConsults } from './consults';
import type { IntegrationPolicy } from '../../electron/shared/delegation-types';
import { produce } from 'solid-js/store';
import { isAgentChat, reopenClaudeChatInTerminal, supportsAgentChat } from './agent-chat';
import { refreshBranchFacts } from './app-facts';
import { invoke, Channel } from '../lib/ipc';
import { asStoreVerificationRun } from '../lib/verification-run';
import { sanitizeExtraFolders, supportsExtraFolders } from '../lib/extra-folders';
import { IPC } from '../../electron/ipc/channels';
import {
  getSkipPermissionsArgs,
  resolveSkipPermissionsArgs,
} from '../../electron/shared/skip-permissions';
import { isCodexCommand } from '../lib/agent-args';
import { withoutBypassArgs } from '../lib/agent-handoff';
import { projectChatSettingOn } from '../lib/project-chat';
import { kanbanAgentTaskId } from '../documents/task-id';
import { CANVAS_INSTRUCTIONS } from '../../electron/shared/canvas-view';
import { MERGE_CANCELLED } from '../../electron/shared/git-cancelled';
import { taskSuggestionIdeaText } from '../../electron/shared/task-suggestion';
import {
  AGENT_INPUT_WAITING_MESSAGE,
  followTerminalDraft,
  keepsTerminalDraft,
} from '../../electron/shared/terminal-input';
import type { ChatImage } from '../../electron/shared/agent-chat-types';
import { store, setStore, cleanupPanelEntries } from './core';
import { assignFreshSessionId } from './session-ids';
import { effectiveAgentId } from './agent-select';
import { saveState } from './persistence';
import { MAX_PROMPT_HISTORY, promptHistoryOf } from '../lib/prompt-history';
import type { TeleportTarget } from '../lib/claude-session-url';
import { AI_TERMINAL_PANEL, setTaskFocusedPanel, shellPanelId } from './focused-panel';
import { hasShellToolbar } from './shell-toolbar';
import { dockerSubTaskFields } from './docker-task';
import { noteTaskMerged } from './task-done';
import { holdsForeignCode, isForeignBranch, rememberForeignBranch } from './task-prs';
import { getProject, getProjectPath, getProjectBranchPrefix, isProjectMissing } from './projects';
import {
  isProgramShell,
  setPendingShellCommand,
  setPendingShellLaunch,
  type ShellLaunch,
} from '../lib/bookmarks';
import {
  forgetSetupShells,
  reportTeardownWarning,
  resumeScriptFor,
  runWorktreeLifecycleScript,
  setPendingSetupScript,
  suspendScriptFor,
  teardownScriptFor,
} from './worktree-setup';
import {
  forgetRunShells,
  markRunStopRequested,
  runShellId,
  runState,
  setPendingRunScript,
} from './runs';
import {
  markAgentSpawned,
  markAgentBusy,
  clearAgentActivity,
  clearTaskGitStatusTracking,
  isAgentBracketedPasteEnabled,
  isAgentIdle,
  rescheduleTaskStatusPolling,
} from './taskStatus';
import { getAgentHookStatus } from './agentHookStatus';
import { forgetCheckCardRuns } from './card-checks';
import { recordMergedLines, recordTaskMerged } from './completion';
import { NOTIFICATION_ERROR_MS, showNotification } from './notification';
import { errMessage, warn as logWarn } from '../lib/log';
import { cleanTaskName } from '../lib/clean-task-name';
import { prefersMotion } from '../lib/reducedMotion';
import { releaseBoardSidePanel } from './project-pages';
import { clearProjectChatDecision } from './project-chat-decision';
import { concealTaskPromptInput } from './prompt-input-visibility';
import type {
  AgentDef,
  CreatePrTaskResult,
  CreateTaskResult,
  DeleteTaskResult,
  ImportableWorktree,
  MergeResult,
  ShownWork,
} from '../ipc/types';
import { parseGitHubUrl, taskNameFromGitHubUrl } from '../lib/github-url';
import { linkTaskToIssueReference } from './github-issue-link';
import type {
  Agent,
  Task,
  GitIsolationMode,
  AppStore,
  Project,
  RunCommand,
  SentChildUpdate,
} from './types';
import type { DockerSource } from '../lib/docker';
import {
  clampCoordinatorConcurrentTasks,
  DEFAULT_COORDINATOR_CONCURRENT_TASKS,
} from '../lib/coordinator-limits';
import {
  computeTileOrder,
  computeVisualReorder,
  getCoordinatorChildren,
  sortByProjectGroup,
} from './sidebar-order';
import { isLandedTaskState } from './landing';
import { cleanPasteText } from '../lib/paste-text';
import { forgetAgentPublication } from './reasoning-activity';
import {
  armSpCompletion,
  disarmSpCompletion,
  fireSpCompletion,
  onTaskRenamed,
} from './superProductivity';
import { armLibraryOutcome, disarmLibraryOutcome, fireLibrarySnapshot } from './library';
import { runTaskGit, taskGitCancelling, taskGitWork } from './task-git';
import { memoryForFirstPrompt } from './memory';

export function createAgentRecord(args: {
  id: string;
  taskId: string;
  def: AgentDef;
  resumed?: boolean;
  attachExisting?: boolean;
  spawnDelayMs?: number;
}): Agent {
  return {
    id: args.id,
    taskId: args.taskId,
    def: args.def,
    resumed: args.resumed ?? false,
    status: 'running',
    exitCode: null,
    signal: null,
    lastOutput: [],
    generation: 0,
    attachExisting: args.attachExisting,
    spawnDelayMs: args.spawnDelayMs,
  };
}

function createBaseTaskRecord(args: {
  id: string;
  name: string;
  nameIsAutoGenerated?: boolean;
  projectId: string;
  gitIsolation: GitIsolationMode;
  branchName: string;
  worktreePath: string;
  agentId: string;
  baseBranch?: string;
}): Task {
  return {
    id: args.id,
    name: args.name,
    nameIsAutoGenerated: args.nameIsAutoGenerated ?? false,
    projectId: args.projectId,
    gitIsolation: args.gitIsolation,
    baseBranch: args.baseBranch,
    branchName: args.branchName,
    worktreePath: args.worktreePath,
    agentIds: [args.agentId],
    selectedAgentId: args.agentId,
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
  };
}

export function selectActiveNeighborAfterRemoval(
  order: readonly string[],
  removedTaskId: string,
): string | null {
  const idx = order.indexOf(removedTaskId);
  const filteredOrder = order.filter((id) => id !== removedTaskId);
  const neighborIdx = idx <= 0 ? 0 : idx - 1;
  return filteredOrder[neighborIdx] ?? null;
}

function removeTaskDraftEntries(
  s: AppStore,
  taskId: string,
  agentIds: readonly string[],
  activeAgentForTask: (task: Task) => string | null,
): void {
  // Before the task is deleted: its project decides where it sits on screen.
  const neighborId =
    s.activeTaskId === taskId
      ? selectActiveNeighborAfterRemoval(
          sortByProjectGroup(
            s.taskOrder.filter((id) => id === taskId || matchesTaskProjectFilter(id)),
          ),
          taskId,
        )
      : null;

  // Suggestions the user never answered outlive their task as board ideas.
  const unanswered = s.tasks[taskId]?.taskSuggestions?.filter((t) => t.status === 'pending') ?? [];
  if (unanswered.length > 0) {
    const projectId = s.tasks[taskId].projectId;
    s.taskIdeas = [
      ...unanswered.map((suggestion) => ({
        // The same id, so a suggestion that starts once its task closed can remove its idea.
        id: suggestion.id,
        text: taskSuggestionIdeaText(suggestion),
        projectId,
        createdAt: Date.now(),
      })),
      ...s.taskIdeas,
    ];
  }

  delete s.tasks[taskId];
  delete s.taskGitStatus[taskId];

  cleanupPanelEntries(s, taskId);

  if (s.activeTaskId === taskId) {
    s.activeTaskId = neighborId;
    const neighborTask = neighborId ? s.tasks[neighborId] : null;
    s.activeAgentId = neighborTask ? activeAgentForTask(neighborTask) : null;
    // The board's side panel, or the Visualizations view's, was opened for this
    // task; with it gone, the panel would show an empty workspace or an
    // unrelated neighbour.
    s.boardPeek = false;
    s.vizSidePanel = false;
  }
  // Keyboard focus must not stay on a row that is gone.
  if (s.sidebarFocusedTaskId === taskId) s.sidebarFocusedTaskId = s.activeTaskId;

  for (const agentId of agentIds) {
    delete s.agents[agentId];
  }
}

function initTaskInStore(
  task: Task,
  agent: Agent,
  opts: { agentDef: AgentDef | undefined; activate: boolean },
): void {
  const taskId = task.id;
  setStore(
    produce((s) => {
      s.tasks[taskId] = task;
      s.agents[agent.id] = agent;
      if (s.preferUiMode && task.mainAgentView === undefined && supportsAgentChat(task)) {
        s.tasks[taskId].mainAgentView = 'chat';
      }
      // The task's own first pane needs an id as much as any pane added later.
      // Without this it launches with the positional default, and once a second
      // pane exists that default means "the newest session in this worktree" —
      // the second pane's — so pane one comes back with the wrong conversation.
      // A teleported pane is the exception: `--teleport` picks the session; so is
      // a resumed one, which already names the session it reopens.
      if (!task.teleport && !agent.resumed)
        assignFreshSessionId(s, taskId, agent.id, agent.def.command);
      s.taskOrder.push(taskId);
      if (opts.activate) {
        if (s.taskProjectFilter && s.taskProjectFilter !== task.projectId)
          s.taskProjectFilter = null;
        s.activeTaskId = taskId;
        s.activeAgentId = agent.id;
        // A task created from the board stays beside it.
        if (s.boardView) s.boardPeek = true;
      }
      s.lastProjectId = task.projectId;
      if (task.teleport) s.lastTeleportProjectId = task.projectId;
      if (opts.agentDef) s.lastAgentId = opts.agentDef.id;
    }),
  );
  markAgentSpawned(agent.id);
  rescheduleTaskStatusPolling();
}

const AGENT_WRITE_READY_TIMEOUT_MS = 8_000;
const AGENT_WRITE_RETRY_MS = 50;
const BRACKETED_PASTE_START = '\x1b[200~';
const BRACKETED_PASTE_END = '\x1b[201~';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Delay between writing pasted text and the Enter key.  Claude Code (and other
// TUI agents) process bracketed paste asynchronously — if \r arrives before
// the paste is fully consumed, it gets absorbed into the input buffer instead
// of submitting it.  We scale the delay by line count so large prompts (e.g.
// initial task prompts of 30+ lines) reliably submit.  Cap at 500ms to avoid
// noticeable lag on normal sends.
export function pasteDelayMs(text: string): number {
  const lines = text.split('\n').length;
  return Math.min(500, Math.max(50, lines * 15));
}

function isAgentNotFoundError(err: unknown): boolean {
  return String(err).toLowerCase().includes('agent not found');
}

function assertTaskCanReceiveInput(taskId: string, agentId: string): void {
  if (isLandedTaskState(store.tasks[taskId]?.landingState)) {
    throw new Error(`Task ${taskId} has already landed; agent ${agentId} is no longer writable.`);
  }
}

interface TerminalWriteOptions {
  signal?: AbortSignal;
  /** Recheck reported questions in the main process before each PTY write. */
  stopOnQuestion?: boolean;
}

/** A guarded write yielded to a prompt already being delivered to this terminal. */
export class AgentInputBusyError extends Error {}

/** A guarded write was refused before reaching the terminal because the agent is waiting. */
export class AgentInputWaitingError extends Error {}

/** The paste reached the terminal, but its Enter did not complete successfully. */
export class AgentPromptPastedError extends Error {}

async function writeToAgentWhenReady(
  taskId: string,
  agentId: string,
  data: string,
  { signal, stopOnQuestion }: TerminalWriteOptions = {},
): Promise<void> {
  const deadline = Date.now() + AGENT_WRITE_READY_TIMEOUT_MS;
  let lastErr: unknown;

  while (Date.now() <= deadline) {
    signal?.throwIfAborted();
    assertTaskCanReceiveInput(taskId, agentId);
    try {
      const written = await invoke<false | undefined>(IPC.WriteToAgent, {
        agentId,
        data,
        ...(signal ? { automation: true } : {}),
        ...(stopOnQuestion ? { stopOnQuestion: true, taskId } : {}),
      });
      if (written === false) throw new AgentInputBusyError('Another prompt is being delivered.');
      return;
    } catch (err) {
      if (stopOnQuestion) {
        if (errMessage(err) === AGENT_INPUT_WAITING_MESSAGE)
          throw new AgentInputWaitingError(AGENT_INPUT_WAITING_MESSAGE, { cause: err });
      }
      lastErr = err;
      if (!isAgentNotFoundError(err)) throw err;
      const agent = store.agents[agentId];
      if (!agent || agent.status !== 'running') throw err;
      await sleep(AGENT_WRITE_RETRY_MS);
    }
  }

  throw lastErr ?? new Error(`Timed out waiting for agent ${agentId} to become writable`);
}

export interface CreateTaskOptions {
  name: string;
  nameIsAutoGenerated?: boolean;
  agentDef: AgentDef;
  projectId: string;
  gitIsolation: GitIsolationMode;
  baseBranch: string;
  symlinkDirs?: string[];
  /** Root-level ignored entries copied into the worktree instead of symlinked. */
  copyDirs?: string[];
  branchPrefixOverride?: string;
  initialPrompt?: string;
  githubUrl?: string;
  /** Check out this open pull request instead of branching from baseBranch. */
  pullRequestNumber?: number;
  /** Claude web session to `--teleport` into on the agent's first launch. */
  teleport?: TeleportTarget;
  /** The project-level agent creating it, which may then follow up on it. */
  createdByTaskId?: string;
  /** The project schedule starting this task. */
  scheduleId?: string;
  skipPermissions?: boolean;
  /** Other folders the task's agents may also edit; dropped for a Docker task,
   *  whose container does not mount them. */
  extraFolders?: string[];
  dockerMode?: boolean;
  dockerSource?: DockerSource;
  dockerImage?: string;
  autoMergeChildren?: boolean;
  autoSendChildUpdates?: boolean;
  propagateSkipPermissions?: boolean;
  maxConcurrentTasks?: number;
  /** Defaults to true. Pass false when the desktop user did not ask for the task
   *  (e.g. a phone created it), so it cannot take focus from their current work.
   *  A function decides once the task exists, after a slow creation. */
  activate?: boolean | (() => boolean);
  /** Runs once the worktree exists, before the task registers or its agent starts.
   *  A rejection removes the new worktree and fails the creation. */
  launchGuard?: (taskId: string) => Promise<void>;
  /** Runs in the tick the task is added, before it is saved: for what else must be saved
   *  along with it, never one without the other. */
  onAdded?: (taskId: string) => void;
}

/**
 * Who answers what a new Codex task of Project chat asks, see `Task.codexAutoReview`. Only the
 * tick lets the review do it. After an untick the task is told that the user does, as newer
 * Codex versions use the review by themselves.
 */
function projectChatReviewChoice(projectId: string): boolean | undefined {
  if (projectChatSettingOn(getProject(projectId)?.projectChat, 'codexAutoReview')) return true;
  const chat = store.tasks[kanbanAgentTaskId(projectId)];
  return chat?.codexAutoReview === undefined ? undefined : false;
}

/** Removes a worktree whose task was refused before it registered, then rethrows. */
async function refuseLaunch(
  err: unknown,
  cleanup: {
    taskId: string;
    branchName: string;
    worktreePath: string;
    projectRoot: string;
    deleteBranch: boolean;
  },
): Promise<never> {
  try {
    await invoke(IPC.DeleteTask, { ...cleanup, agentIds: [] });
  } catch (cleanupErr) {
    logWarn('tasks', 'Failed to remove the worktree of a refused task', {
      taskId: cleanup.taskId,
      err: String(cleanupErr),
    });
  }
  throw err;
}

export async function createTask(opts: CreateTaskOptions): Promise<string> {
  const {
    name,
    nameIsAutoGenerated,
    agentDef,
    projectId,
    gitIsolation,
    baseBranch,
    symlinkDirs = [],
    copyDirs = [],
    initialPrompt,
    githubUrl,
    skipPermissions,
    dockerMode,
    dockerSource,
    dockerImage,
  } = opts;
  const projectRoot = getProjectPath(projectId);
  if (!projectRoot) throw new Error('Project not found');
  if (isProjectMissing(projectId)) throw new Error('Project folder not found');

  let taskId: string;
  let branchName: string;
  let worktreePath: string;
  let effectiveBaseBranch = baseBranch;
  let prUrl: string | undefined;

  if (gitIsolation === 'worktree' && opts.pullRequestNumber) {
    const result = await invoke<CreatePrTaskResult>(IPC.CreatePrTask, {
      name,
      projectRoot,
      symlinkDirs,
      ...(copyDirs.length > 0 && { copyDirs }),
      branchPrefix: opts.branchPrefixOverride ?? getProjectBranchPrefix(projectId),
      prNumber: opts.pullRequestNumber,
    });
    taskId = result.id;
    branchName = result.branch_name;
    worktreePath = result.worktree_path;
    effectiveBaseBranch = result.base_branch || baseBranch;
    prUrl = result.pr_url;
  } else if (gitIsolation === 'worktree') {
    const branchPrefix = opts.branchPrefixOverride ?? getProjectBranchPrefix(projectId);
    const result = await invoke<CreateTaskResult>(IPC.CreateTask, {
      name,
      projectRoot,
      symlinkDirs,
      ...(copyDirs.length > 0 && { copyDirs }),
      branchPrefix,
      baseBranch: baseBranch || undefined,
      startFromLocalBase: getProject(projectId)?.startFromLocalBase === true,
    });
    taskId = result.id;
    branchName = result.branch_name;
    worktreePath = result.worktree_path;
  } else if (gitIsolation === 'direct') {
    if (hasDirectTask(projectId)) {
      throw new Error('This project already has a task on the current branch');
    }
    taskId = crypto.randomUUID();
    branchName = baseBranch;
    worktreePath = projectRoot;
  } else {
    // 'none' — no git, work directly in the project folder
    taskId = crypto.randomUUID();
    branchName = '';
    worktreePath = projectRoot;
  }

  if (opts.launchGuard) {
    try {
      await opts.launchGuard(taskId);
    } catch (err) {
      if (gitIsolation !== 'worktree') throw err;
      await refuseLaunch(err, {
        taskId,
        branchName,
        worktreePath,
        projectRoot,
        // A PR checkout's branch tracks the PR, so only remove a branch this task made.
        deleteBranch: !opts.pullRequestNumber,
      });
    }
  }

  const agentId = crypto.randomUUID();
  const effectiveMaxConcurrentTasks = clampCoordinatorConcurrentTasks(
    opts.maxConcurrentTasks ?? DEFAULT_COORDINATOR_CONCURRENT_TASKS,
  );

  const task: Task = {
    ...createBaseTaskRecord({
      id: taskId,
      name,
      nameIsAutoGenerated,
      projectId,
      gitIsolation,
      baseBranch: effectiveBaseBranch || undefined,
      branchName,
      worktreePath,
      agentId,
    }),
    initialPrompt: initialPrompt ?? undefined,
    savedInitialPrompt: initialPrompt ?? undefined,
    teleport: opts.teleport,
    // `--teleport` is a terminal launch flag; the chat view's launch would drop it.
    ...(opts.teleport && { mainAgentView: 'terminal' as const }),
    skipPermissions: skipPermissions ?? undefined,
    // Only when the starting agent can use them: an agent added later must not inherit
    // folders that were never offered for this task.
    extraFolders:
      dockerMode || !supportsExtraFolders(agentDef.command)
        ? undefined
        : sanitizeExtraFolders(opts.extraFolders),
    // Only for the Codex tasks Project chat starts in its own project: no other project opted
    // in, and a Codex agent added later to another agent's task must not get the review.
    codexAutoReview:
      opts.createdByTaskId === kanbanAgentTaskId(projectId) && isCodexCommand(agentDef.command)
        ? projectChatReviewChoice(projectId)
        : undefined,
    dockerMode: dockerMode ?? undefined,
    dockerSource: dockerSource ?? undefined,
    dockerImage: dockerImage ?? undefined,
    // A PR checkout's source is the PR. Recording it here too keeps the PR
    // link when a branch rename clears prUrl (see updateTaskBranch).
    githubUrl: prUrl ?? githubUrl,
    ...(isForeignBranch(projectId, effectiveBaseBranch) && { foreignCode: true }),
    prUrl,
    autoMergeChildren: opts.autoMergeChildren,
    autoSendChildUpdates: opts.autoSendChildUpdates,
    ...(opts.createdByTaskId && { createdByTaskId: opts.createdByTaskId }),
    ...(opts.scheduleId && { scheduleId: opts.scheduleId }),
    propagateSkipPermissions:
      gitIsolation === 'worktree' ? (opts.propagateSkipPermissions ?? false) : undefined,
    maxConcurrentTasks: gitIsolation === 'worktree' ? effectiveMaxConcurrentTasks : undefined,
  };

  const agent = createAgentRecord({
    id: agentId,
    taskId,
    def: agentDef,
  });

  await registerTaskAuthority(task, agentDef);
  const activate = typeof opts.activate === 'function' ? opts.activate() : opts.activate;
  initTaskInStore(task, agent, { agentDef, activate: activate ?? true });
  opts.onAdded?.(taskId);
  // Same tick as the task appearing, so its setup terminal is there from the
  // first frame and nothing waits on the script.
  if (gitIsolation === 'worktree') startWorktreeSetup(taskId, getProject(projectId));

  saveState(); // fire-and-forget — errors handled internally
  return taskId;
}

export interface CreateImportedTaskOptions {
  projectId: string;
  worktree: ImportableWorktree;
  agentDef: AgentDef;
  /** A session recorded in this worktree; the first pane reopens it instead of
   *  starting a new conversation. */
  resumeSessionId?: string;
  /** Close and merge remove the worktree and branch, as for tasks the app
   *  created. Off by default: the worktree may belong to someone else. */
  cleanupOnClose?: boolean;
  /** Defaults to true; an import an agent asked for must not take focus. */
  activate?: boolean;
}

function deriveImportedTaskName(branchName: string, worktreePath: string): string {
  const branchTail = branchName.split('/').pop()?.trim() ?? '';
  const normalized = branchTail.replace(/[-_]+/g, ' ').trim();
  if (normalized) return cleanTaskName(normalized);
  return worktreePath.split('/').pop()?.trim() || branchName;
}

function hasTaskForWorktreePath(worktreePath: string): boolean {
  const allIds = [...store.taskOrder, ...store.collapsedTaskOrder];
  return allIds.some((id) => store.tasks[id]?.worktreePath === worktreePath);
}

/** Worktree paths whose import is between the duplicate check and the task
 *  reaching the store; an agent retry or a dialog import racing an agent's
 *  would otherwise start two agents in one worktree. */
const importsInFlight = new Set<string>();

export async function createImportedTask(opts: CreateImportedTaskOptions): Promise<string> {
  const path = opts.worktree.path;
  if (importsInFlight.has(path) || hasTaskForWorktreePath(path)) {
    throw new Error('Worktree is already tracked as a task');
  }
  importsInFlight.add(path);
  try {
    return await addImportedTask(opts);
  } finally {
    importsInFlight.delete(path);
  }
}

async function addImportedTask(opts: CreateImportedTaskOptions): Promise<string> {
  const { projectId, worktree, agentDef, resumeSessionId } = opts;
  if (!getProjectPath(projectId)) throw new Error('Project not found');
  if (isProjectMissing(projectId)) throw new Error('Project folder not found');

  const id = crypto.randomUUID();
  const agentId = crypto.randomUUID();
  const name = deriveImportedTaskName(worktree.branch_name, worktree.path);
  const baseBranch = getProject(projectId)?.defaultBaseBranch || undefined;

  const task: Task = {
    ...createBaseTaskRecord({
      id,
      name,
      projectId,
      gitIsolation: 'worktree',
      baseBranch,
      branchName: worktree.branch_name,
      worktreePath: worktree.path,
      agentId,
    }),
    externalWorktree: !opts.cleanupOnClose,
    foreignCode: true,
    ...(resumeSessionId && { agentSessionIds: { [agentId]: resumeSessionId } }),
  };

  const agent = createAgentRecord({
    id: agentId,
    taskId: id,
    def: agentDef,
    resumed: !!resumeSessionId,
  });

  await registerTaskAuthority(task, agentDef);
  initTaskInStore(task, agent, { agentDef, activate: opts.activate ?? true });
  saveState();
  return id;
}

/**
 * Check if closing a coordinator would leave orphaned children.
 * Returns a warning message if so, or null if safe to close.
 */
export function getCoordinatorCloseWarning(taskId: string): string | null {
  const task = store.tasks[taskId];
  if (!task) return null;
  const children = getCoordinatorChildren(taskId);
  const count = children.active.length + children.collapsed.length;
  if (count === 0) return null;
  return `This task has ${count} child task(s). Closing it will detach them — they will become standalone tasks and continue running independently.`;
}

/**
 * Has the main process stop the task's agents and delete its worktree. With the
 * `mergedHead` of a merge it only does so when that merge has all the task's
 * work; `kept` then says why the task stays, also when the request failed.
 */
async function deleteTaskWorktree(
  task: Task,
  opts: { deleteBranch: boolean; mergedHead?: string; shown?: ShownWork },
): Promise<DeleteTaskResult> {
  try {
    const result = await invoke<DeleteTaskResult | undefined>(IPC.DeleteTask, {
      taskId: task.id,
      agentIds: [...task.agentIds, ...task.shellAgentIds],
      branchName: task.branchName,
      projectRoot: getProjectPath(task.projectId) ?? '',
      // The folder keeps its original branch-derived name even if the task
      // later adopted the branch the agent switched to — pass the real path.
      worktreePath: task.worktreePath,
      ...opts,
      ...teardownScriptFor(task.projectId),
    });
    return result ?? {};
  } catch (err) {
    if (!opts.mergedHead) throw err;
    logWarn('tasks', 'Failed to remove a merged task', { taskId: task.id, err: String(err) });
    return { kept: [`It could not be removed (${errMessage(err)}).`] };
  }
}

/**
 * Closes a task. Pass the `mergedHead` its pull request was merged at to close
 * only what that merge has: a task with more work than that stays open.
 */
export async function closeTask(
  taskId: string,
  { mergedHead }: { mergedHead?: string } = {},
): Promise<void> {
  const task = store.tasks[taskId];
  if (!task || task.closingStatus === 'closing' || task.closingStatus === 'removing') return;

  const childIdsToDetach: string[] =
    task.coordinatorMode || task.delegationParent
      ? (() => {
          const children = getCoordinatorChildren(taskId);
          return [...children.active, ...children.collapsed];
        })()
      : [];

  const allAgentIds = [...task.agentIds, ...task.shellAgentIds];
  const deleteBranch = task.externalWorktree
    ? false
    : (getProject(task.projectId)?.deleteBranchOnClose ?? true);
  if (!deleteBranch) rememberForeignBranch(task);

  // Mark as closing — task stays visible but UI shows closing state
  setStore('tasks', taskId, 'closingStatus', 'closing');
  setStore('tasks', taskId, 'closingError', undefined);

  // Stop plan file watcher to prevent FSWatcher leak. A task that may yet stay needs it.
  if (!mergedHead) invoke(IPC.StopPlanWatcher, { taskId }).catch(console.error);

  try {
    if (task.coordinatorMode || task.delegationParent || childIdsToDetach.length > 0) {
      const result = await delegationRequest<{
        detachedChildIds: string[];
        teardownWarning?: string;
      }>({
        action: 'closeParent',
        taskId,
        deleteBranch,
      });
      applyDelegationChange({ taskId, detachedChildIds: result.detachedChildIds });
      reportTeardownWarning(task.name, result.teardownWarning);
      removeTaskFromStore(taskId, allAgentIds);
      return;
    }
    const deletesWorktree = task.gitIsolation === 'worktree' && !task.externalWorktree;
    // Kill agents. A removal that depends on what they leave behind stops them itself.
    if (!deletesWorktree || !mergedHead)
      for (const agentId of allAgentIds)
        await invoke(IPC.KillAgent, { agentId }).catch(console.error);

    // Skip git cleanup for direct mode (no worktree/branch) and imported worktrees (user-owned).
    // Their checkout stays, so the task's reasoning reports must be removed on their own.
    if (!deletesWorktree) {
      if (task.worktreePath)
        await invoke(IPC.RemoveReasoningFeeds, { worktreePath: task.worktreePath, taskId }).catch(
          (err: unknown) =>
            logWarn('tasks', 'Failed to remove reasoning reports', { taskId, err: String(err) }),
        );
    } else {
      // Remove worktree + branch
      const result = await deleteTaskWorktree(task, { deleteBranch, mergedHead });
      const warnings = removalWarnings(result);
      if (result.kept) {
        setStore('tasks', taskId, 'closingStatus', undefined);
        disarmSpCompletion(taskId);
        disarmLibraryOutcome(taskId);
        showMerged(`Merged “${task.name}”`, [staysOpen(result.kept)], warnings);
        return;
      }
      // Kept as "Close failed", so that it can be tried again.
      if (result.removalWarning) throw new Error(warnings.join(' '));
      reportTeardownWarning(task.name, warnings.join(' '));
    }

    // Notify backend to clean up this task from its coordinator's state map.
    if (task.coordinatedBy) {
      await invoke(IPC.MCP_CoordinatedTaskClosed, {
        taskId,
        coordinatorTaskId: task.coordinatedBy,
      }).catch((err) => console.warn('[MCP] Failed to notify coordinator of task close:', err));
    }

    await delegationRequest({ action: 'unregister', taskId });

    removeTaskFromStore(taskId, allAgentIds);
  } catch (err) {
    // Backend cleanup failed — show error, allow retry
    console.error('Failed to close task:', err);
    setStore('tasks', taskId, 'closingStatus', 'error');
    setStore('tasks', taskId, 'closingError', errMessage(err));
  }
}

/** What went wrong with a task's removal, a sentence each. */
const removalWarnings = ({ teardownWarning, removalWarning }: DeleteTaskResult): string[] =>
  [teardownWarning, removalWarning].flatMap((warning) => warning ?? []);

const staysOpen = (kept: string[]) => ['The task stays open.', ...kept].join(' ');

/** One notice for a merge and all there is to say about it, as the next one takes its place. */
function showMerged(merged: string, notes: string[], warnings: string[]): void {
  const details = [...notes, ...warnings].join(' ');
  showNotification(details ? `${merged}. ${details}` : merged, {
    tone: warnings.length ? 'error' : 'success',
    ...(details && { durationMs: NOTIFICATION_ERROR_MS }),
  });
}

export async function retryCloseTask(taskId: string): Promise<void> {
  setStore('tasks', taskId, 'closingStatus', undefined);
  setStore('tasks', taskId, 'closingError', undefined);
  await closeTask(taskId);
}

// Matches the `.task-removing` and `.task-item-removing` animations in styles.css.
const REMOVE_ANIMATION_MS = 160;
// Under reduced motion nothing animates, so a closed task need not linger.
const removeDelayMs = () => (prefersMotion() ? REMOVE_ANIMATION_MS : 0);
const RESTORED_AGENT_SPAWN_STAGGER_MS = 1_000;

/**
 * Stops and forgets what runs or is recorded outside the store for a task that is leaving,
 * shells included. Every removal calls this, so anything new that each leaving task needs
 * goes here. The agents need it explicitly: once their store entries are gone,
 * `markAgentExited` can't find them and skips the cleanup, leaking module-level Map entries.
 */
function forgetTaskRuntime(taskId: string, agentIds: readonly string[]): void {
  // The backend's plan file watcher (fs.FSWatcher + poll interval). Idempotent if already stopped.
  invoke(IPC.StopPlanWatcher, { taskId }).catch(console.error);
  for (const agentId of agentIds) clearAgentActivity(agentId);
  forgetSetupShells(agentIds);
  forgetRunShells(agentIds);

  const activityTimer = activityReleaseTimers.get(taskId);
  if (activityTimer !== undefined) {
    clearTimeout(activityTimer);
    activityReleaseTimers.delete(taskId);
  }
  forgetAgentPublication(taskId);
  forgetCheckCardRuns(taskId);
}

// Closes from the desktop and the phone, merges with cleanup and project removal all
// end here. The coordinator's closes, merges and lands of a sub-task go through the
// MCP_TaskClosed handler instead.
function removeTaskFromStore(taskId: string, agentIds: string[]): void {
  // Same convergence point: a close/merge that armed a Super Productivity
  // completion sends it only now that the task is really gone.
  fireSpCompletion(taskId);
  // Every task that leaves here gets a Library snapshot, read while it is still in the store.
  fireLibrarySnapshot(taskId);
  forgetTaskRuntime(taskId, agentIds);

  // Phase 1: mark as removing so UI can animate
  setStore('tasks', taskId, 'closingStatus', 'removing');
  releaseBoardSidePanel(taskId);

  // Phase 2: actually delete after animation completes
  setTimeout(() => {
    clearTaskGitStatusTracking(taskId);
    setStore(
      produce((s) => {
        removeTaskDraftEntries(s, taskId, agentIds, effectiveAgentId);
      }),
    );

    rescheduleTaskStatusPolling();
  }, removeDelayMs());
}

/** Drops a task and its agents from the store at once, with no closing
 *  animation: for a task that was never listed, such as a document
 *  workspace's agent task. The caller has killed the agents already. */
export function forgetTask(taskId: string, agentIds: readonly string[]): void {
  forgetTaskRuntime(taskId, agentIds);
  clearTaskGitStatusTracking(taskId);
  setStore(
    produce((s) => {
      removeTaskDraftEntries(s, taskId, agentIds, effectiveAgentId);
    }),
  );
}

/** The task, if it can merge now. Failures throw so the merge dialog can say why nothing
 *  happened; a silent return reads as "Merge did nothing" to the user. */
function mergeableTask(taskId: string): Task {
  const task = store.tasks[taskId];
  if (!task) throw new Error('Task no longer exists');
  if (task.closingStatus === 'closing' || task.closingStatus === 'removing')
    throw new Error('Task is being closed');
  // It would wait for that one and land the task's commits again, which a squash had made one.
  if (taskGitWork(taskId).includes('merge')) throw new Error('Task is being merged already');
  if (task.gitIsolation !== 'worktree') throw new Error('Only worktree tasks can be merged');
  return task;
}

/**
 * Merges a task's branch and, with `cleanup`, closes the task. Work the cleanup would delete that
 * nobody was shown keeps the task open instead: resolves to that work, a sentence each.
 */
export async function mergeTask(
  taskId: string,
  options?: {
    squash?: boolean;
    message?: string;
    cleanup?: boolean;
    /** What the user was told the cleanup deletes with the worktree. */
    shown?: ShownWork;
    /** Set the base checkout's uncommitted changes aside instead of refusing. */
    allowDirtyTarget?: boolean;
    /** Merge here instead of the task's base, e.g. a sub-task into main rather than its parent. */
    baseBranch?: string;
    /** A sentence for the notice that it merged. */
    note?: string;
    /** Merge only while this is the branch's last commit. */
    expectedHead?: string;
  },
): Promise<string[]> {
  const task = mergeableTask(taskId);
  const projectRoot = getProjectPath(task.projectId);
  if (!projectRoot)
    throw new Error('Project folder not found — use Relink in the project settings');

  const name = task.name;
  const shown = options?.shown;
  // Imported worktrees are user-owned; never let cleanup delete them or their branch,
  // even if the caller (or a dialog toggle) requests it.
  const cleanup = !task.externalWorktree && options?.cleanup === true;

  // NOTE: the merge leaves agents and worktree alone. They go in a second step, once it
  // has landed: killing agents before would destroy terminals with no way to recover if
  // the merge fails (e.g. due to uncommitted changes in the project root).
  const merge = await runTaskGit(task, 'merge', async () => {
    const landed = await invoke<MergeResult>(IPC.MergeTask, {
      projectRoot,
      branchName: task.branchName,
      worktreePath: task.worktreePath,
      baseBranch: options?.baseBranch ?? task.baseBranch,
      squash: options?.squash ?? false,
      message: options?.message,
      cleanup,
      shown,
      allowDirtyTarget: options?.allowDirtyTarget ?? false,
      expectedHead: options?.expectedHead,
    }).catch((err: unknown) => {
      // Approved with "Merge when ready", it would merge all the same once its checks pass.
      // Something else may have stopped it before the user's Cancel did.
      const cancelled = taskGitCancelling(taskId) || errMessage(err).startsWith(MERGE_CANCELLED);
      if (cancelled && store.tasks[taskId]?.finishRequest)
        setStore('tasks', taskId, 'finishRequest', 'userApproved', false);
      throw err;
    });
    // Merged by any route, e.g. the Finish dialog: the agent's request to finish is done,
    // and a saved one would keep offering Merge on a task that stays open. An approved one
    // would even merge again as soon as this merge counts as over.
    hideFinishedTurn(taskId);
    if (store.tasks[taskId]?.finishRequest) setStore('tasks', taskId, 'finishRequest', undefined);
    return landed;
  });

  const removal: DeleteTaskResult = !cleanup
    ? {}
    : merge.kept
      ? { kept: merge.kept }
      : await removeMergedTask(taskId, merge, shown);
  if (!cleanup || removal.kept) noteTaskMerged(taskId);
  const kept = removal.kept ?? [];
  const { main_branch, lines_added, lines_removed, warning } = merge;
  showMerged(
    `Merged “${name}” into ${main_branch} · +${lines_added} −${lines_removed}`,
    [...(options?.note ? [options.note] : []), ...(kept.length ? [staysOpen(kept)] : [])],
    [...(warning ? [warning] : []), ...removalWarnings(removal)],
  );
  return kept;
}

/**
 * Removes a task the user wanted gone with its merge. The main process may find
 * work the merge does not have once the agents have stopped; the task then stays.
 */
async function removeMergedTask(
  taskId: string,
  merge: MergeResult,
  shown: ShownWork | undefined,
): Promise<DeleteTaskResult> {
  const task = store.tasks[taskId];
  // Closed by hand while it merged.
  if (!task || task.closingStatus === 'closing' || task.closingStatus === 'removing') return {};
  const agentIds = [...task.agentIds, ...task.shellAgentIds];
  // Marking it closing keeps the agents' exits from reading as failures in the meantime.
  setStore('tasks', taskId, 'closingStatus', 'closing');
  // As for a close: the merge landed, so the panel goes and the card shows the teardown.
  releaseBoardSidePanel(taskId);
  const result = await deleteTaskWorktree(task, {
    deleteBranch: true,
    mergedHead: merge.merged_head,
    shown,
  });
  if (result.kept) {
    setStore('tasks', taskId, 'closingStatus', undefined);
    return result;
  }
  recordMergedLines(merge.lines_added, merge.lines_removed);
  recordTaskMerged(task.prUrl ?? task.githubUrl);
  armSpCompletion(taskId, {
    kind: 'merged',
    linesAdded: merge.lines_added,
    linesRemoved: merge.lines_removed,
  });
  armLibraryOutcome(taskId, 'merged');
  // Notify backend coordinator to remove this task from its state map so MCP
  // tools (list_tasks, send_prompt, etc.) don't operate on a phantom task.
  if (task.coordinatedBy) {
    await invoke(IPC.MCP_CoordinatedTaskClosed, {
      taskId,
      coordinatorTaskId: task.coordinatedBy,
    }).catch((err) => console.warn('[MCP] Failed to notify coordinator of task close:', err));
  }
  // The worktree and branch are already gone, so the task must leave the store
  // regardless: a kept task cannot be restored and fails on every restart.
  await delegationRequest({ action: 'unregister', taskId }).catch((err: unknown) =>
    logWarn('tasks', 'Failed to unregister merged task', { taskId, err: String(err) }),
  );
  removeTaskFromStore(taskId, agentIds);
  return result;
}

export async function pushTask(taskId: string, onOutput: Channel<string>): Promise<void> {
  const task = store.tasks[taskId];
  if (!task) throw new Error('Task no longer exists');
  if (task.gitIsolation !== 'worktree') throw new Error('Only worktree tasks can be pushed');

  const projectRoot = getProjectPath(task.projectId);
  if (!projectRoot)
    throw new Error('Project folder not found — use Relink in the project settings');

  await invoke(IPC.PushTask, {
    projectRoot,
    branchName: task.branchName,
    onOutput,
  });
  // Origin moved without a turn ending, which is when branch facts are otherwise read.
  void refreshBranchFacts(taskId);
  void invoke(IPC.RefreshPrChecksWatcher, { taskId, pushed: true }).catch((err: unknown) =>
    logWarn('tasks', 'Failed to refresh PR checks after push', { err: String(err) }),
  );
}

export function updateTaskName(taskId: string, name: string): void {
  setStore('tasks', taskId, 'name', name);
  setStore('tasks', taskId, 'nameIsAutoGenerated', false);
  onTaskRenamed(taskId);
}

export function updateTaskNotes(taskId: string, notes: string): void {
  setStore('tasks', taskId, 'notes', notes);
}

/** Canvas guidance goes out once per agent session; later mentions would only repeat it. */
function canvasGuidanceDue(agentId: string, text: string): boolean {
  const agent = store.agents[agentId];
  // A prompt that quotes the guidance (e.g. pasted back to ask about it) mentions the canvases too.
  if (
    !agent?.canvasTools ||
    text.includes(CANVAS_INSTRUCTIONS) ||
    !/\b(?:reasoning\s+graph|mind\s*map|live\s+map)\b/i.test(text)
  )
    return false;
  const sent = agent.canvasGuidanceGeneration;
  return sent === undefined || sent !== agent.generation;
}

/** Recorded only after delivery, so a failed send does not silence the guidance. */
function markCanvasGuided(agentId: string, generation: number | undefined): void {
  // A restart mid-send spawns a session that never saw the guidance.
  if (store.agents[agentId]?.generation === generation)
    setStore('agents', agentId, 'canvasGuidanceGeneration', generation);
}

// Send a Focus In escape sequence before the prompt text.  When the user focuses
// the PromptInput textarea, the xterm.js terminal loses DOM focus.  For agents
// that enable focus tracking (\x1b[?1004h), xterm.js sends \x1b[O (Focus Out)
// to the PTY, which may suspend readline input processing; \x1b[I re-activates it.
function focusAgent(
  taskId: string,
  agentId: string,
  options?: TerminalWriteOptions,
): Promise<void> {
  return writeToAgentWhenReady(taskId, agentId, '\x1b[I', options);
}

/**
 * Types `text` into a terminal agent's prompt and submits it, without the
 * prompt bookkeeping of `sendPrompt`: for slash commands that start no turn.
 */
export async function typeIntoAgent(taskId: string, agentId: string, text: string): Promise<void> {
  assertTaskCanReceiveInput(taskId, agentId);
  await focusAgent(taskId, agentId);
  await submitToAgent(taskId, agentId, text);
}

/** Resolves to false if a dialog took the Enter, which leaves the agent's prompt unsent. */
async function submitToAgent(
  taskId: string,
  agentId: string,
  text: string,
  options?: TerminalWriteOptions,
): Promise<boolean> {
  // Send text and Enter separately so TUI apps (Claude Code, Codex)
  // don't treat the \r as part of a pasted block.  When the agent has enabled
  // bracketed paste, wrap only the prompt text; this avoids Codex's paste-burst
  // guard treating rapid synthetic keystrokes plus Enter as a paste.
  const useBracketed = isAgentBracketedPasteEnabled(agentId);
  // Claude Code holds a paste with control or invisible characters instead of submitting it.
  const body = cleanPasteText(text);
  await writeToAgentWhenReady(
    taskId,
    agentId,
    useBracketed ? `${BRACKETED_PASTE_START}${body}${BRACKETED_PASTE_END}` : body,
    options,
  );
  await new Promise((r) => setTimeout(r, pasteDelayMs(body)));
  const inDialog = getAgentHookStatus(agentId)?.state === 'waiting';
  try {
    await writeToAgentWhenReady(taskId, agentId, '\r', options);
  } catch (err) {
    if (!options?.stopOnQuestion) throw err;
    // Retrying the whole prompt here could duplicate text already in the composer.
    throw new AgentPromptPastedError(
      `The pasted prompt may still be in the terminal, unsent. ${errMessage(err)}`,
      { cause: err },
    );
  }
  return !inDialog;
}

/** Takes the task off Project chat's list of finished tasks until it finishes another turn. */
export function hideFinishedTurn(taskId: string): void {
  if (store.tasks[taskId]?.finishedTurn)
    setStore('tasks', taskId, 'finishedTurn', { hidden: true });
}

/** The user merges the task and wants it to stay: it does not close by itself later. */
export function keepTaskAfterMerge(taskId: string): void {
  if (store.tasks[taskId]) setStore('tasks', taskId, 'keptAfterMerge', true);
}

export async function sendPrompt(
  taskId: string,
  agentId: string,
  text: string,
  options: TerminalWriteOptions & {
    /** Recheck a document prompt's target, then let the PTY submit it without interleaving input. */
    assertDocumentTarget?: () => void;
    /** Recheck automatic input after an asynchronous first-prompt memory read. */
    canSend?: () => boolean;
    /** App-composed prompts carry their own canvas contract, so none is appended. */
    appPrompt?: boolean;
    /** Images attached in the chat composer; terminal agents take text only. */
    images?: ChatImage[];
  } = {},
): Promise<void> {
  options.signal?.throwIfAborted();
  const task = store.tasks[taskId];
  assertTaskCanReceiveInput(taskId, agentId);
  const promptedAgentIds = task?.promptedAgentIds ?? [];
  const hasPromptedAgent = promptedAgentIds.includes(agentId);
  const isQueuedInitialPrompt =
    agentId === task?.agentIds[0] && task?.initialPrompt?.trim() === text.trim();
  // The queued prompt, which a plan handoff queues again for a fresh session, or
  // whatever reaches the first pane first: an edited, dropped or typed request.
  // Not for a coordinated sub-task: the main process wrote its assignment, memory
  // included, straight to the terminal, so its history stays empty after it.
  const isFirstTaskPrompt =
    !task?.coordinatedBy &&
    (isQueuedInitialPrompt ||
      (!!task && agentId === task.agentIds[0] && promptHistoryOf(task).length === 0));

  let effectiveText = text;
  // The task's first prompt carries the project memory after the request. Only the
  // agent sees it: initialPrompt, the prompt history and the task name keep `text`.
  if (isFirstTaskPrompt) {
    // canvasTools: the session got the app's MCP server, memory_read included.
    const memory = await memoryForFirstPrompt(taskId, {
      tools: store.agents[agentId]?.canvasTools === true,
    });
    options.signal?.throwIfAborted();
    // The task may have closed, or its agent exited, while the memory was read.
    assertTaskCanReceiveInput(taskId, agentId);
    if (memory) effectiveText += `\n\n---\n${memory}`;
  }

  if (options.canSend && !options.canSend()) throw new AgentInputBusyError('Delivery deferred.');
  options.assertDocumentTarget?.();
  if (isAgentChat(task, agentId)) {
    const withChatGuidance = !options.appPrompt && canvasGuidanceDue(agentId, text);
    const chatGeneration = store.agents[agentId]?.generation;
    if (withChatGuidance) effectiveText += `\n\n---\n${CANVAS_INSTRUCTIONS}`;
    await invoke(IPC.AgentChat, {
      action: 'send',
      agentId,
      text: effectiveText,
      ...(options.images?.length ? { images: options.images } : {}),
    });
    clearProjectChatDecision(taskId);
    if (withChatGuidance) markCanvasGuided(agentId, chatGeneration);
    setTaskLastInputAt(taskId);
    setLastPrompt(taskId, text, agentId);
    if (task && !hasPromptedAgent)
      setStore('tasks', taskId, 'promptedAgentIds', [...promptedAgentIds, agentId]);
    if (isQueuedInitialPrompt) setStore('tasks', taskId, 'initialPrompt', undefined);
    void saveState();
    return;
  }

  if (!options.assertDocumentTarget) await focusAgent(taskId, agentId, options);
  // MCP server instructions are not always surfaced by the CLI. Include the
  // canvas contract with the first explicit mention of a session, including resumes.
  // Check availability after waiting for startup to finish.
  const withGuidance = !options.appPrompt && canvasGuidanceDue(agentId, text);
  // The session the guidance is written to; a restart mid-send spawns one that never saw it.
  const guidedGeneration = store.agents[agentId]?.generation;
  if (withGuidance) effectiveText += `\n\n---\n${CANVAS_INSTRUCTIONS}`;
  setTaskLastInputAt(taskId);
  let submitted = true;
  if (options.assertDocumentTarget) {
    const result = await invoke<boolean | { pasteError: string }>(IPC.WriteToAgent, {
      taskId,
      agentId,
      data: cleanPasteText(effectiveText),
      documentPrompt: true,
    });
    if (result === false) throw new AgentInputBusyError('Another prompt is being delivered.');
    if (typeof result === 'object')
      throw new AgentPromptPastedError(
        `The pasted prompt may still be in the terminal, unsent. ${result.pasteError}`,
      );
  } else {
    submitted = await submitToAgent(taskId, agentId, effectiveText, options);
  }
  markAgentBusy(agentId);
  // Whoever sends Project chat a message answers, or moves past, the decision it
  // flagged; only once delivered, so a failed send keeps the card.
  clearProjectChatDecision(taskId);
  if (!options.assertDocumentTarget) {
    // App sends bypass xterm's onData handler. A document send starts with an empty
    // terminal and replays new keystrokes after Enter, so its draft flag must stand.
    if (agentId === task?.agentIds[0]) {
      // Enter also submits a held paste in the prompt, unless a dialog above it took the Enter.
      if (submitted || !task.interruptedPromptPaste) {
        settleSubmittedPaste(taskId);
        setTaskTerminalInputPending(taskId, false);
      }
    } else if (store.agents[agentId]?.terminalInputPending)
      setStore('agents', agentId, 'terminalInputPending', undefined);
  }
  if (withGuidance) markCanvasGuided(agentId, guidedGeneration);
  setLastPrompt(taskId, text, agentId);
  if (task && !hasPromptedAgent) {
    setStore('tasks', taskId, 'promptedAgentIds', [...promptedAgentIds, agentId]);
    if (isQueuedInitialPrompt) setStore('tasks', taskId, 'initialPrompt', undefined);
    void saveState();
  }
}

export function setLastPrompt(taskId: string, text: string, agentId?: string): void {
  const task = store.tasks[taskId];
  if (!task || !text.trim()) return;
  const history = promptHistoryOf(task);
  setStore(
    'tasks',
    taskId,
    'promptHistory',
    [
      ...history,
      {
        text,
        sentAt: Date.now(),
        agentId,
      },
    ].slice(-MAX_PROMPT_HISTORY),
  );
  setStore('tasks', taskId, 'lastPrompt', text);
}

/** Flip a multi-agent task between side-by-side and tabbed AI terminals. */
export function toggleAITerminalLayout(taskId: string): void {
  const task = store.tasks[taskId];
  if (!task) return;
  const next = (task.aiTerminalLayout ?? 'split') === 'split' ? 'tabs' : 'split';
  setStore('tasks', taskId, 'aiTerminalLayout', next);
}

export function clearInitialPrompt(taskId: string): void {
  setStore('tasks', taskId, 'initialPrompt', undefined);
}

export function holdInterruptedPromptPaste(
  taskId: string,
  agentId: string,
  generation: number | undefined,
  recovery: { initialText?: string; stagedText?: string; childUpdate?: SentChildUpdate },
): boolean {
  const task = store.tasks[taskId];
  if (
    !task ||
    task.agentIds[0] !== agentId ||
    generation === undefined ||
    store.agents[agentId]?.generation !== generation
  )
    return false;
  const { childUpdate } = recovery;
  const sendsChildUpdate = !!childUpdate;
  setStore('tasks', taskId, 'interruptedPromptPaste', { agentId, generation, sendsChildUpdate });
  if (childUpdate) setStore('tasks', taskId, 'pastedChildUpdate', childUpdate);
  clearTerminalInputPendingFromQuestion(taskId);
  setTaskTerminalInputPending(taskId, true);
  // The terminal may already hold this copy. Keep the desktop draft editable for manual recovery.
  if (recovery.initialText && task.initialPrompt?.trim() === recovery.initialText)
    clearInitialPrompt(taskId);
  if (recovery.stagedText && !task.promptDraft) setTaskPromptDraft(taskId, recovery.stagedText);
  if (task.promptDraft?.trim()) setStore('tasks', taskId, 'promptInputRevealed', true);
  void saveState();
  return true;
}

function taskHoldingPasteFor(agentId: string): string | undefined {
  const taskId = store.agents[agentId]?.taskId;
  const held = taskId ? store.tasks[taskId]?.interruptedPromptPaste : undefined;
  return held?.agentId === agentId ? taskId : undefined;
}

/** Follows keys pressed while a prompt that the app pasted waits unsent in the terminal. */
export function noteHeldPasteInput(agentId: string, data: string, submitted: boolean): void {
  const taskId = taskHoldingPasteFor(agentId);
  if (!taskId) return;
  if (!keepsTerminalDraft(data))
    setStore('tasks', taskId, 'interruptedPromptPaste', 'sendsChildUpdate', false);
  if (submitted) settleSubmittedPaste(taskId);
}

/** Keys from a phone go straight to the agent, so the terminal pane does not see them. */
function noteRemoteTerminalInput({ agentId, data }: { agentId: string; data: string }): void {
  const taskId = taskHoldingPasteFor(agentId);
  if (!taskId) return;
  const { submitted, pending } = followTerminalDraft({ pending: true, partialKill: true }, data);
  noteHeldPasteInput(agentId, data, submitted);
  setTaskTerminalInputPending(taskId, pending);
}

/** The held paste went to the agent: settle its child update and drop the unchanged copy. */
function settleSubmittedPaste(taskId: string): void {
  const task = store.tasks[taskId];
  const update = task?.pastedChildUpdate;
  if (!update || !task.interruptedPromptPaste?.sendsChildUpdate) return;
  if (task.promptDraft?.trim() === update.text.trim()) {
    setTaskPromptDraft(taskId, '');
    setTaskPromptDraftActive(taskId, false);
    concealTaskPromptInput(taskId);
  }
  settleChildUpdate(taskId, update);
}

/** The user sent a child update: acknowledge its batch, so that only newer updates remain. */
export function settleChildUpdate(
  taskId: string,
  { batchId, notificationIds }: SentChildUpdate,
): void {
  // Cleared first: the acknowledgment stages what is left, which a held batch would keep held.
  if (
    store.tasks[taskId]?.stagedNotification?.notificationIds.some((id) =>
      notificationIds.includes(id),
    )
  )
    clearStagedNotification(taskId);
  setStore('tasks', taskId, 'pastedChildUpdate', undefined);
  // On failure the main process stages the update again within minutes.
  void invoke(IPC.MCP_CoordinatorNotificationAck, { coordinatorTaskId: taskId, batchId }).catch(
    (err: unknown) =>
      logWarn('coordinator.notification.renderer', 'failed to acknowledge a sent update', {
        coordinatorTaskId: taskId,
        batchId,
        err: String(err),
      }),
  );
}

// Re-arm the queued initial prompt after a failed auto-send echo-verification.
// `sendPrompt` clears `initialPrompt` once it writes the first prompt, so the
// renderer auto-send loop needs to restore it to retry (and to keep the
// "Waiting to send prompt…" status accurate while the prompt is undelivered).
export function setInitialPrompt(taskId: string, text: string): void {
  setStore('tasks', taskId, 'initialPrompt', text);
}

export function clearPrefillPrompt(taskId: string): void {
  setStore('tasks', taskId, 'prefillPrompt', undefined);
}

export function setPrefillPrompt(taskId: string, text: string): void {
  setStore('tasks', taskId, 'prefillPrompt', text);
}

export function clearStagedNotification(taskId: string): void {
  setStore('tasks', taskId, 'stagedNotification', undefined);
}

export function clearTaskLandingReview(taskId: string): void {
  const task = store.tasks[taskId];
  if (!task) return;
  setStore('tasks', taskId, 'needsReview', false);
  if (task.landingState === 'landed_pending_review') {
    setStore('tasks', taskId, 'landingState', 'reviewed');
    void invoke(IPC.MCP_TaskLandingReviewCleared, { taskId }).catch((err: unknown) =>
      logWarn('tasks', 'Failed to clear backend landing review state', { err: String(err) }),
    );
  }
  void saveState();
}

/** `hiddenCompletionCount`: completions in the held batch that its draft does not mention. */
export function setStagedNotificationUserEdited(taskId: string, hiddenCompletionCount = 0): void {
  setStore(
    produce((s) => {
      const n = s.tasks[taskId]?.stagedNotification;
      if (!n) return;
      n.userEdited = true;
      if (hiddenCompletionCount > 0) n.hiddenCompletionCount = hiddenCompletionCount;
    }),
  );
}

/**
 * Reorder a task in the visual tile order (project-grouped, terminals last).
 * Cross-project drops are ignored. `targetIndex` targets the slot in the visual
 * order with only the moved tile removed, as a drag reports it.
 */
export function reorderTaskInTileOrder(movedId: string, targetIndex: number): void {
  const next = computeVisualReorder(computeTileOrder(), movedId, targetIndex);
  if (next) setStore('taskOrder', next);
}

/**
 * Reorder a task using visible sidebar indices (excluding hidden coordinated children).
 * Keeps coordinator+children blocks contiguous in taskOrder and inside the
 * task's own project group; cross-group drops are ignored.
 *
 * @param movedId - ID of the task being dragged
 * @param targetVisibleIdx - target position in the visible draggable order (after removal of movedId)
 */
export function reorderTaskVisually(
  shownOrder: readonly string[],
  movedId: string,
  targetVisibleIdx: number,
): void {
  const next = computeVisualReorder(shownOrder, movedId, targetVisibleIdx);
  if (next) setStore('taskOrder', next);
}

export function spawnShellForTask(taskId: string, initialCommand?: string): string {
  const shellId = crypto.randomUUID();
  if (initialCommand) setPendingShellCommand(shellId, initialCommand);
  addShellToTask(taskId, shellId);
  return shellId;
}

/** Opens a task terminal that runs `launch` directly instead of the user's shell. */
export function spawnProgramForTask(taskId: string, launch: ShellLaunch): string {
  const shellId = crypto.randomUUID();
  setPendingShellLaunch(shellId, launch);
  addShellToTask(taskId, shellId);
  return shellId;
}

function addShellToTask(taskId: string, shellId: string): void {
  markAgentSpawned(shellId);
  setStore(
    produce((s) => {
      const task = s.tasks[taskId];
      if (!task) return;
      task.shellAgentIds.push(shellId);
    }),
  );
}

/** Opens the task's setup terminal when its project has a setup script. */
function startWorktreeSetup(taskId: string, project: Project | undefined): void {
  const script = project?.worktreeSetupScript;
  if (!script?.trim()) return;
  const shellId = crypto.randomUUID();
  setPendingSetupScript(shellId, script);
  markAgentSpawned(shellId);
  setStore(
    produce((s) => {
      s.tasks[taskId]?.shellAgentIds.push(shellId);
    }),
  );
}

/** Runs whose start or restart is under way, as `taskId:runId`. */
const restartingRuns = new Set<string>();

/**
 * Starts a run in a terminal of its own, or restarts it: the run's previous
 * terminal, running or finished, closes first so each run keeps one log.
 * shortcut: a restart kills the old server and starts the new one at once,
 * because a killed terminal reports no exit to wait on. A server slow to release
 * its port fails the restart, or moves to the next port (Vite without
 * --strictPort) so the link misses it; waiting in the main process for the old
 * PTY to exit would fix both.
 */
export async function startRunInTask(taskId: string, run: RunCommand): Promise<void> {
  // A second click while the old terminal closes would start a second server on the same port.
  const key = `${taskId}:${run.id}`;
  if (restartingRuns.has(key)) return;
  restartingRuns.add(key);
  try {
    const previous = runShellId(taskId, run.id);
    if (previous) await closeShell(taskId, previous);
    if (!store.tasks[taskId]) return;
    const shellId = crypto.randomUUID();
    setPendingRunScript(shellId, { taskId, runId: run.id, name: run.name, command: run.command });
    addShellToTask(taskId, shellId);
    // closeShell focused a neighbour; the user wants to watch the new run.
    const index = store.tasks[taskId]?.shellAgentIds.indexOf(shellId) ?? -1;
    if (index >= 0) setTaskFocusedPanel(taskId, shellPanelId(index));
  } finally {
    restartingRuns.delete(key);
  }
}

/** Stops a run like Ctrl+C would, so the server shuts down cleanly and its log stays. */
export function stopRunInTask(taskId: string, runId: string): void {
  const shellId = runShellId(taskId, runId);
  if (!shellId || runState(taskId, runId) !== 'running') return;
  markRunStopRequested(shellId);
  invoke(IPC.WriteToAgent, { agentId: shellId, data: '\x03' }).catch((err) => {
    logWarn('tasks.shell', 'WriteToAgent failed while stopping a run', { err });
  });
}

/** Send a bookmark command to an existing idle shell, or spawn a new one. */
export function runBookmarkInTask(taskId: string, command: string): void {
  const task = store.tasks[taskId];
  if (!task) return;

  // Prefer the most-recently-created idle shell (sitting at a prompt).
  for (let i = task.shellAgentIds.length - 1; i >= 0; i--) {
    const shellId = task.shellAgentIds[i];
    // A quiet program terminal (e.g. a cloud session) would take the command as input.
    if (isAgentIdle(shellId) && !isProgramShell(shellId)) {
      // Mark busy immediately so rapid clicks don't reuse the same shell.
      markAgentBusy(shellId);
      setTaskFocusedPanel(taskId, shellPanelId(i));
      invoke(IPC.WriteToAgent, { agentId: shellId, data: command + '\r' }).catch((err) => {
        logWarn('tasks.shell', 'WriteToAgent failed; falling back to spawnShell', { err });
        spawnShellForTask(taskId, command);
      });
      return;
    }
  }

  spawnShellForTask(taskId, command);
}

export async function closeShell(taskId: string, shellId: string): Promise<void> {
  const closedIndex = store.tasks[taskId]?.shellAgentIds.indexOf(shellId) ?? -1;
  // Closing a run is a stop: a killed Windows process exits non-zero with no signal.
  markRunStopRequested(shellId);

  await invoke(IPC.KillAgent, { agentId: shellId }).catch((err) => {
    logWarn('tasks.shell', 'KillAgent failed during closeShell', { err });
  });
  clearAgentActivity(shellId);
  forgetSetupShells([shellId]);
  forgetRunShells([shellId]);
  setStore(
    produce((s) => {
      const task = s.tasks[taskId];
      if (task) {
        task.shellAgentIds = task.shellAgentIds.filter((id) => id !== shellId);
      }
    }),
  );

  if (closedIndex >= 0) {
    const remaining = store.tasks[taskId]?.shellAgentIds.length ?? 0;
    if (remaining === 0) {
      // Without its last shell the stacked view may drop the toolbar row too.
      const task = store.tasks[taskId];
      setTaskFocusedPanel(
        taskId,
        task && !hasShellToolbar(task) ? AI_TERMINAL_PANEL : 'shell-toolbar:0',
      );
    } else {
      const focusIndex = Math.min(closedIndex, remaining - 1);
      setTaskFocusedPanel(taskId, shellPanelId(focusIndex));
    }
  }
}

export function hasDirectTask(projectId: string): boolean {
  const allTaskIds = [...store.taskOrder, ...store.collapsedTaskOrder];
  return allTaskIds.some((taskId) => {
    const task = store.tasks[taskId];
    return (
      task &&
      task.projectId === projectId &&
      task.gitIsolation === 'direct' &&
      task.closingStatus !== 'removing'
    );
  });
}

/** `snoozedUntil` is set in the same update that minimizes the task, so nothing
 *  sees it minimized for good in between (a task snoozed until it is done would wake). */
export async function collapseTask(taskId: string, snoozedUntil?: number): Promise<void> {
  const task = store.tasks[taskId];
  if (!task || task.collapsed || task.closingStatus) return;
  if (task.coordinatorMode || task.delegationParent) return;

  // Stop file watchers to prevent FSWatcher leak
  invoke(IPC.StopPlanWatcher, { taskId }).catch(console.error);

  // Save agent def before killing so uncollapse can restart cleanly.
  // Collapsing unmounts the TaskPanel which destroys the TerminalView,
  // so agents must be killed explicitly to avoid orphaned PTY processes.
  const agentIds = [...task.agentIds];
  const shellAgentIds = [...task.shellAgentIds];
  const savedAgentIds = agentIds.filter((id) => store.agents[id]);
  const agentDefs = savedAgentIds
    .map((id) => store.agents[id]?.def)
    .filter((def): def is AgentDef => Boolean(def));
  const promptedAgentIds = new Set(task.promptedAgentIds ?? []);
  const promptedAgentIndexes = agentIds
    .map((id, index) => (promptedAgentIds.has(id) ? index : -1))
    .filter((index) => index !== -1);
  const selectedAgentIndex = agentIds.indexOf(task.selectedAgentId ?? store.activeAgentId ?? '');
  const allIds = [...agentIds, ...shellAgentIds];
  // Collapsing stops the task's servers, and a reopened task must not show them running.
  forgetRunShells(shellAgentIds);
  await Promise.allSettled(
    allIds.map((id) => invoke(IPC.KillAgent, { agentId: id }).catch(console.error)),
  );
  // With the agents stopped, nothing in the worktree needs what the task
  // started (a docker compose stack, a dev server): the project may stop it.
  const suspendScript = store.tasks[taskId] ? suspendScriptFor(task) : undefined;

  setStore(
    produce((s) => {
      if (!s.tasks[taskId]) return;
      s.tasks[taskId].collapsed = true;
      if (suspendScript) s.tasks[taskId].worktreeSuspended = true;
      s.tasks[taskId].snoozedUntil = snoozedUntil;
      s.tasks[taskId].snoozedUntilCi = undefined;
      s.tasks[taskId].snoozedUntilTaskId = undefined;
      s.tasks[taskId].savedAgentDef = agentDefs[0];
      s.tasks[taskId].savedAgentDefs = agentDefs.length > 0 ? agentDefs : undefined;
      s.tasks[taskId].savedAgentSessionIds = savedAgentIds.map(
        (id) => task.agentSessionIds?.[id] ?? null,
      );
      // The backend coordinator registry still holds these IDs; fresh ones on restore
      // would break send_prompt and idle detection for the child.
      if (task.coordinatedBy) s.tasks[taskId].savedAgentIds = savedAgentIds;
      // An archived child folds into its coordinator's closed archive group;
      // keyboard focus must not stay on the hidden row.
      const parent = task.coordinatedBy ? s.tasks[task.coordinatedBy] : undefined;
      // The first child into an empty group starts it closed, even if the user
      // left it open for children that have since been restored.
      const groupWasEmpty = !s.collapsedTaskOrder.some(
        (id) => s.tasks[id]?.collapsed && s.tasks[id]?.coordinatedBy === task.coordinatedBy,
      );
      if (parent && groupWasEmpty) parent.archivedChildrenShown = false;
      if (parent && s.sidebarFocusedTaskId === taskId && !parent.archivedChildrenShown)
        s.sidebarFocusedTaskId = parent.id;
      s.tasks[taskId].agentSessionIds = undefined;
      s.tasks[taskId].savedSelectedAgentIndex =
        selectedAgentIndex >= 0 ? selectedAgentIndex : undefined;
      s.tasks[taskId].savedPromptedAgentIndexes =
        promptedAgentIndexes.length > 0 ? promptedAgentIndexes : undefined;
      s.tasks[taskId].selectedAgentId = undefined;
      s.tasks[taskId].promptedAgentIds = undefined;
      s.tasks[taskId].agentIds = [];
      s.tasks[taskId].shellAgentIds = [];
      const originalOrder = [...s.taskOrder];
      const idx = s.taskOrder.indexOf(taskId);
      if (idx !== -1) s.taskOrder.splice(idx, 1);
      s.collapsedTaskOrder.push(taskId);

      // Clean up agent entries
      for (const agentId of agentIds) {
        delete s.agents[agentId];
      }

      // Switch active task to neighbor
      if (s.activeTaskId === taskId) {
        const neighbor = selectActiveNeighborAfterRemoval(
          sortByProjectGroup(originalOrder.filter(matchesTaskProjectFilter)),
          taskId,
        );
        s.activeTaskId = neighbor;
        const neighborTask = neighbor ? s.tasks[neighbor] : null;
        s.activeAgentId = neighborTask ? effectiveAgentId(neighborTask) : null;
        // As on removal: the neighbour is not what the user put beside the page.
        s.vizSidePanel = false;
      }
    }),
  );

  // A queued document prompt must see the task archived before its agent goes idle.
  for (const id of allIds) clearAgentActivity(id);
  if (suspendScript) runWorktreeLifecycleScript('suspend', task, suspendScript);
  rescheduleTaskStatusPolling();
}

export function uncollapseTask(taskId: string, options: { activate?: boolean } = {}): void {
  const activate = options.activate ?? true;
  const task = store.tasks[taskId];
  if (!task || !task.collapsed) return;

  const savedDefs =
    task.savedAgentDefs && task.savedAgentDefs.length > 0
      ? task.savedAgentDefs
      : task.savedAgentDef
        ? [task.savedAgentDef]
        : [];
  const savedIds = task.savedAgentIds?.length === savedDefs.length ? task.savedAgentIds : undefined;
  const restoredAgents = savedDefs.map((def, i) => ({
    id: savedIds?.[i] ?? crypto.randomUUID(),
    def,
  }));
  const selectedAgentIndex = task.savedSelectedAgentIndex ?? 0;
  const promptedAgentIndexes = task.savedPromptedAgentIndexes ?? [];
  // Only a task whose suspend script ran is resumed, even after a restart, so
  // a task minimized before the scripts were set up is left as it was.
  const resumeScript = task.worktreeSuspended ? resumeScriptFor(task) : undefined;

  setStore(
    produce((s) => {
      const t = s.tasks[taskId];
      t.collapsed = false;
      t.worktreeSuspended = undefined;
      t.snoozedUntil = undefined;
      s.collapsedTaskOrder = s.collapsedTaskOrder.filter((id) => id !== taskId);
      s.taskOrder.push(taskId);
      if (activate) {
        if (s.taskProjectFilter && s.taskProjectFilter !== t.projectId) s.taskProjectFilter = null;
        s.activeTaskId = taskId;
      }

      for (let i = 0; i < restoredAgents.length; i++) {
        const { id: agentId, def } = restoredAgents[i];
        const agent = createAgentRecord({
          id: agentId,
          taskId,
          def,
          resumed: true,
          // A reused ID's killed process may not have exited yet; replace it, never reattach.
          attachExisting: savedIds ? false : undefined,
          spawnDelayMs:
            restoredAgents.length > 1 && i > 0 ? i * RESTORED_AGENT_SPAWN_STAGGER_MS : undefined,
        });
        s.agents[agentId] = agent;
      }

      t.agentIds = restoredAgents.map((agent) => agent.id);
      const sessions: Record<string, string> = {};
      restoredAgents.forEach((agent, index) => {
        const sessionId = t.savedAgentSessionIds?.[index];
        if (sessionId) sessions[agent.id] = sessionId;
      });
      t.agentSessionIds = Object.keys(sessions).length > 0 ? sessions : undefined;
      reopenClaudeChatInTerminal(t, restoredAgents[0]?.def.id, s.disableClaudeUiMode);
      const promptedAgentIds = promptedAgentIndexes
        .map((index) => t.agentIds[index])
        .filter((id): id is string => Boolean(id));
      t.promptedAgentIds = promptedAgentIds.length > 0 ? promptedAgentIds : undefined;
      t.selectedAgentId = t.agentIds[selectedAgentIndex] ?? t.agentIds[0];
      t.savedAgentDef = undefined;
      t.savedAgentDefs = undefined;
      t.savedAgentSessionIds = undefined;
      t.savedAgentIds = undefined;
      t.savedSelectedAgentIndex = undefined;
      t.savedPromptedAgentIndexes = undefined;
      if (activate) s.activeAgentId = t.selectedAgentId ?? null;
    }),
  );

  if (resumeScript) runWorktreeLifecycleScript('resume', task, resumeScript);
  if (restoredAgents.length > 0) {
    for (const { id } of restoredAgents) markAgentSpawned(id);
    rescheduleTaskStatusPolling();
  }
}

// --- GitHub drop-to-create helpers ---

/** Find best matching project by comparing repo name to project directory basenames. */
export function matchProject(repoName: string): string | null {
  const lower = repoName.toLowerCase();
  for (const project of store.projects) {
    // Windows paths separate with backslashes.
    const basename = project.path.split(/[\\/]/).filter(Boolean).pop() ?? '';
    if (basename.toLowerCase() === lower) return project.id;
  }
  return null;
}

/** Derive dialog defaults (name, matched project) from a GitHub URL. */
export function getGitHubDropDefaults(
  url: string,
): { name: string; projectId: string | null } | null {
  const parsed = parseGitHubUrl(url);
  if (!parsed) return null;
  return {
    name: taskNameFromGitHubUrl(parsed),
    projectId: matchProject(parsed.repo),
  };
}

export function setNewTaskDropUrl(url: string): void {
  setStore('newTaskDropUrl', url);
}

// --- MCP coordinator event listeners ---

interface MCPTaskCreatedEvent {
  taskId: string;
  name: string;
  projectId: string;
  branchName: string;
  worktreePath: string;
  agentId: string;
  coordinatorTaskId: string;
  completion?: unknown;
  reviewRevision?: number;
  signalDoneReceived?: boolean;
  signalDoneAt?: string;
  signalDoneConsumed?: boolean;
  baseBranch?: string;
  integrationPolicy?: IntegrationPolicy;
  prompt?: string;
  mcpConfigPath?: string;
  preambleFileExistedBefore?: boolean;
  agentCommand?: string;
  agentArgs?: string[];
  agentSkipArgs?: string[];
  mcpLaunchArgs?: string[];
  skipPermissions?: boolean;
}

/** The definition a sub-task's pane keeps for its later launches and resumes. */
function createdTaskAgentDef(evt: MCPTaskCreatedEvent): AgentDef {
  const cmd = evt.agentCommand ?? 'claude';
  // Resolved, not empty: a def without skip args strands a sub-task carrying
  // skipPermissions: true on a bare launch.
  const skipArgs = evt.agentSkipArgs ?? getSkipPermissionsArgs(cmd);
  const sameCommand = store.availableAgents.filter((a) => a.command === cmd);
  // Custom agents can share a command (`npx`) and differ in their skip args.
  const matchedDef =
    sameCommand.find((a) => resolveSkipPermissionsArgs(a).join(' ') === skipArgs.join(' ')) ??
    sameCommand[0];
  const def: AgentDef = {
    ...(matchedDef ?? { id: cmd, name: cmd, command: cmd, resume_args: [], description: '' }),
    args: evt.agentArgs ?? matchedDef?.args ?? [],
    skip_permissions_args: skipArgs,
  };
  // The main process strips only the launch args; it never sees the resume args.
  return evt.skipPermissions ? def : withoutBypassArgs(def);
}

let activeMCPListenersCleanup: (() => void) | undefined;

/** Call once during app initialization to listen for coordinator events. */
export function initMCPListeners(): () => void {
  activeMCPListenersCleanup?.();

  const cleanups: Array<() => void> = [];
  cleanups.push(
    startPeerMessageDelivery((message) => {
      const { taskId, agentId } = message.recipient;
      setTaskLastInputAt(taskId);
      setLastPrompt(taskId, message.prompt, agentId);
      markAgentBusy(agentId);
    }),
  );
  cleanups.push(startDelegationStateHydration());
  cleanups.push(
    window.electron.ipcRenderer.on(IPC.Remote_TerminalInput, (data: unknown) =>
      noteRemoteTerminalInput(data as { agentId: string; data: string }),
    ),
  );
  cleanups.push(startConsults());

  cleanups.push(
    window.electron.ipcRenderer.on(IPC.MCP_TaskCreated, (data: unknown) => {
      const evt = data as MCPTaskCreatedEvent;
      const parent = store.tasks[evt.coordinatorTaskId];
      const task: Task = {
        ...createBaseTaskRecord({
          id: evt.taskId,
          name: evt.name,
          projectId: evt.projectId,
          gitIsolation: 'worktree',
          branchName: evt.branchName,
          worktreePath: evt.worktreePath,
          agentId: evt.agentId,
        }),
        baseBranch: evt.baseBranch ?? parent?.branchName,
        integrationPolicy: evt.integrationPolicy,
        coordinatedBy: evt.coordinatorTaskId,
        controlledBy: 'coordinator',
        completion: parseCompletionRecord(evt.completion),
        reviewRevision: evt.reviewRevision,
        signalDoneReceived: evt.signalDoneReceived,
        signalDoneAt: evt.signalDoneAt,
        signalDoneConsumed: evt.signalDoneConsumed,
        // Coordinated initial assignments are delivered by the backend because
        // background sub-task panels may never mount a PromptInput.
        initialPrompt: evt.prompt,
        mcpConfigPath: evt.mcpConfigPath,
        mcpLaunchArgs: evt.mcpLaunchArgs,
        preambleFileExistedBefore: evt.preambleFileExistedBefore,
        skipPermissions: evt.skipPermissions ?? false,
        // Backend-spawned children are already attached to a live MCP server;
        // restore-created MCP tasks start pending until hydration marks them ready.
        mcpStartupStatus: 'ready' as const,
        ...dockerSubTaskFields(parent),
        ...(((parent && holdsForeignCode(parent)) ||
          isForeignBranch(evt.projectId, evt.baseBranch)) && { foreignCode: true }),
      };

      const agent = createAgentRecord({
        id: evt.agentId,
        taskId: evt.taskId,
        def: createdTaskAgentDef(evt),
        attachExisting: true,
      });

      let created = false;
      setStore(
        produce((s) => {
          if (s.tasks[evt.taskId]) return; // idempotent — ignore duplicate events
          s.tasks[evt.taskId] = task;
          if (s.tasks[evt.coordinatorTaskId])
            s.tasks[evt.coordinatorTaskId].delegationParent = true;
          s.agents[evt.agentId] = agent;
          s.taskOrder.push(evt.taskId);
          created = true;
        }),
      );
      if (created) {
        markAgentSpawned(evt.agentId);
        // Sub-tasks always get a worktree; set it up like a task the user created.
        // shortcut: not for a Docker coordinator's sub-tasks, whose setup shell once
        // ran on the host. Their shells now start in a container like the
        // coordinator's, so the setup could run there too.
        if (!store.tasks[evt.coordinatorTaskId]?.dockerMode)
          startWorktreeSetup(evt.taskId, getProject(evt.projectId));
        rescheduleTaskStatusPolling();
        const projectRoot = getProjectPath(evt.projectId);
        if (projectRoot && evt.prompt)
          void linkTaskToIssueReference(evt.taskId, projectRoot, evt.prompt);
      }
    }),
  );

  cleanups.push(
    window.electron.ipcRenderer.on(IPC.MCP_TaskClosed, (data: unknown) => {
      const { taskId, merged, teardownWarning } = data as {
        taskId: string;
        merged?: { linesAdded: number; linesRemoved: number };
        teardownWarning?: string;
      };
      const task = store.tasks[taskId];
      if (!task) return;
      reportTeardownWarning(task.name, teardownWarning);
      // The coordinator closed, merged or landed this subtask: it is finished.
      // A merge that was cleaned up separately (approve-and-merge, a land whose
      // cleanup failed) arrives as a plain close; its landing state says it merged.
      armSpCompletion(
        taskId,
        merged
          ? { kind: 'merged', ...merged }
          : { kind: isLandedTaskState(task.landingState) ? 'merged' : 'closed' },
      );
      fireSpCompletion(taskId);
      armLibraryOutcome(
        taskId,
        merged || isLandedTaskState(task.landingState) ? 'merged' : 'closed',
      );
      fireLibrarySnapshot(taskId);

      const agentIds = [...task.agentIds];
      forgetTaskRuntime(taskId, [...agentIds, ...task.shellAgentIds]);
      clearTaskGitStatusTracking(taskId);

      setStore(
        produce((s) => {
          removeTaskDraftEntries(
            s,
            taskId,
            agentIds,
            (neighborTask) => neighborTask.agentIds[0] ?? null,
          );
        }),
      );
      rescheduleTaskStatusPolling();
    }),
  );

  cleanups.push(
    window.electron.ipcRenderer.on(IPC.MCP_TaskCleanupFailed, (data: unknown) => {
      const { taskId, error } = data as { taskId: string; error: string };
      const task = store.tasks[taskId];
      if (!task) return;
      setStore('tasks', taskId, 'closingStatus', 'error');
      setStore('tasks', taskId, 'closingError', error);
    }),
  );

  cleanups.push(
    window.electron.ipcRenderer.on(IPC.MCP_CoordinatorNotificationStaged, (data: unknown) => {
      const evt = data as {
        coordinatorTaskId: string;
        batchId: string;
        notificationIds: string[];
        text: string;
        autoFireAt: number;
      };
      const hasCoordinatorTask = Boolean(store.tasks[evt.coordinatorTaskId]);
      if (!hasCoordinatorTask) {
        logWarn('coordinator.notification.renderer', 'staged notification received', {
          coordinatorTaskId: evt.coordinatorTaskId,
          batchId: evt.batchId,
          notificationIds: evt.notificationIds,
          hadTask: false,
        });
        return;
      }
      const existing = store.tasks[evt.coordinatorTaskId].stagedNotification;
      logWarn('coordinator.notification.renderer', 'staged notification received', {
        coordinatorTaskId: evt.coordinatorTaskId,
        batchId: evt.batchId,
        notificationIds: evt.notificationIds,
        previousBatchId: existing?.batchId,
        hadTask: hasCoordinatorTask,
        userEdited: existing?.userEdited ?? false,
      });
      const overlapsHeldNotification =
        existing?.userEdited &&
        evt.notificationIds.some((id) => existing.notificationIds.includes(id));
      if (overlapsHeldNotification && existing) {
        // Re-staging held completions must not re-enable automatic delivery. Keep
        // the draft and count only newly added completions, including mixed batches.
        setStore('tasks', evt.coordinatorTaskId, 'stagedNotification', {
          ...existing,
          batchId: evt.batchId,
          notificationIds: evt.notificationIds,
          autoFireAt: evt.autoFireAt,
          hiddenCompletionCount:
            (existing.hiddenCompletionCount ?? 0) +
            evt.notificationIds.filter((id) => !existing.notificationIds.includes(id)).length,
        });
      } else {
        // Fresh staging or re-stage after user's edited send — reset to clean state
        // so the notification text appears and auto-fire can trigger. setStore
        // merges into the old object, so the held count is cleared explicitly.
        setStore('tasks', evt.coordinatorTaskId, 'stagedNotification', {
          batchId: evt.batchId,
          notificationIds: evt.notificationIds,
          text: evt.text,
          autoFireAt: evt.autoFireAt,
          userEdited: false,
          hiddenCompletionCount: undefined,
        });
      }
    }),
  );

  cleanups.push(
    window.electron.ipcRenderer.on(IPC.MCP_CoordinatorNotificationCleared, (data: unknown) => {
      const evt = data as { coordinatorTaskId: string };
      logWarn('coordinator.notification.renderer', 'staged notification cleared received', {
        coordinatorTaskId: evt.coordinatorTaskId,
        previousBatchId: store.tasks[evt.coordinatorTaskId]?.stagedNotification?.batchId,
        hadTask: Boolean(store.tasks[evt.coordinatorTaskId]),
      });
      clearStagedNotification(evt.coordinatorTaskId);
    }),
  );

  cleanups.push(
    window.electron.ipcRenderer.on(IPC.MCP_CoordinatorOrphanedNotification, (data: unknown) => {
      const evt = data as { subTaskId: string };
      if (store.tasks[evt.subTaskId]) {
        setStore('tasks', evt.subTaskId, 'needsReview', true);
      }
    }),
  );

  cleanups.push(
    window.electron.ipcRenderer.on(IPC.MCP_TaskStateSync, (data: unknown) => {
      const evt = data as {
        taskId: string;
        delegationParent?: boolean;
        delegationPaused?: boolean;
        integrationPolicy?: IntegrationPolicy;
        completion?: unknown;
        reviewRevision?: number;
        signalDoneReceived?: boolean;
        signalDoneAt?: string;
        signalDoneConsumed?: boolean;
        closeSuggestion?: Task['closeSuggestion'] | null;
        archived?: boolean;
        needsReview?: boolean;
        verification?: Task['verification'];
        verificationRun?: Task['verificationRun'] | null;
        landingState?: Task['landingState'] | null;
        landingReason?: string | null;
        landingSummary?: string | null;
        landedMetadata?: Task['landedMetadata'] | null;
        initialPrompt?: string | null;
        coordinatedBy?: string | null;
        controlledBy?: 'coordinator' | 'human' | null;
        automationWriteInFlight?: boolean;
        mcpConfigPath?: string | null;
        mcpStartupStatus?: 'pending' | 'ready' | 'error' | null;
        mcpStartupError?: string | null;
      };
      if (store.tasks[evt.taskId]) {
        if (evt.delegationParent !== undefined)
          setStore('tasks', evt.taskId, 'delegationParent', evt.delegationParent);
        if (evt.delegationPaused !== undefined)
          setStore('tasks', evt.taskId, 'delegationPaused', evt.delegationPaused);
        if (evt.integrationPolicy !== undefined)
          setStore('tasks', evt.taskId, 'integrationPolicy', evt.integrationPolicy);
        const hasLandingStateUpdate =
          Object.hasOwn(evt, 'completion') ||
          evt.reviewRevision !== undefined ||
          evt.verification !== undefined ||
          evt.landingState !== undefined ||
          evt.landingReason !== undefined ||
          evt.landingSummary !== undefined ||
          evt.landedMetadata !== undefined;
        // A completion is a replacement packet: omitted report fields must not survive.
        if (Object.hasOwn(evt, 'completion'))
          setStore(
            produce((state) => {
              state.tasks[evt.taskId].completion = parseCompletionRecord(evt.completion);
            }),
          );
        if (Number.isSafeInteger(evt.reviewRevision) && (evt.reviewRevision ?? -1) >= 0)
          setStore('tasks', evt.taskId, 'reviewRevision', evt.reviewRevision);
        if (evt.signalDoneReceived !== undefined)
          setStore('tasks', evt.taskId, 'signalDoneReceived', evt.signalDoneReceived);
        if (evt.signalDoneAt !== undefined)
          setStore('tasks', evt.taskId, 'signalDoneAt', evt.signalDoneAt ?? undefined);
        if (evt.signalDoneConsumed !== undefined)
          setStore('tasks', evt.taskId, 'signalDoneConsumed', evt.signalDoneConsumed);
        if (evt.closeSuggestion !== undefined)
          setStore('tasks', evt.taskId, 'closeSuggestion', evt.closeSuggestion ?? undefined);
        if (evt.archived) void collapseTask(evt.taskId);
        if (evt.needsReview !== undefined)
          setStore('tasks', evt.taskId, 'needsReview', evt.needsReview);
        if (evt.verification !== undefined)
          setStore('tasks', evt.taskId, 'verification', evt.verification);
        if (evt.verificationRun !== undefined)
          setStore(
            'tasks',
            evt.taskId,
            'verificationRun',
            evt.verificationRun ? asStoreVerificationRun(evt.verificationRun) : undefined,
          );
        if (evt.landingState !== undefined)
          setStore('tasks', evt.taskId, 'landingState', evt.landingState ?? undefined);
        if (evt.landingReason !== undefined)
          setStore('tasks', evt.taskId, 'landingReason', evt.landingReason ?? undefined);
        if (evt.landingSummary !== undefined)
          setStore('tasks', evt.taskId, 'landingSummary', evt.landingSummary ?? undefined);
        if (evt.landedMetadata !== undefined)
          setStore('tasks', evt.taskId, 'landedMetadata', evt.landedMetadata ?? undefined);
        if (evt.initialPrompt !== undefined)
          setStore('tasks', evt.taskId, 'initialPrompt', evt.initialPrompt ?? undefined);
        if (evt.coordinatedBy !== undefined)
          setStore('tasks', evt.taskId, 'coordinatedBy', evt.coordinatedBy ?? undefined);
        if (evt.controlledBy !== undefined)
          setStore('tasks', evt.taskId, 'controlledBy', evt.controlledBy ?? undefined);
        if (evt.automationWriteInFlight !== undefined)
          setStore('tasks', evt.taskId, 'automationWriteInFlight', evt.automationWriteInFlight);
        if (evt.mcpConfigPath !== undefined)
          setStore('tasks', evt.taskId, 'mcpConfigPath', evt.mcpConfigPath ?? undefined);
        if (evt.mcpStartupStatus !== undefined)
          setStore('tasks', evt.taskId, 'mcpStartupStatus', evt.mcpStartupStatus ?? undefined);
        if (evt.mcpStartupError !== undefined)
          setStore('tasks', evt.taskId, 'mcpStartupError', evt.mcpStartupError ?? undefined);
        if (hasLandingStateUpdate) void saveState();
      }
    }),
  );

  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    for (const cleanup of cleanups) cleanup();
    if (activeMCPListenersCleanup === cleanup) {
      activeMCPListenersCleanup = undefined;
    }
  };

  activeMCPListenersCleanup = cleanup;
  return cleanup;
}

export function markTaskMcpPending(taskId: string): void {
  if (store.tasks[taskId]) setStore('tasks', taskId, 'mcpStartupStatus', 'pending');
}

export function markTaskMcpReady(taskId: string): void {
  if (store.tasks[taskId]) setStore('tasks', taskId, 'mcpStartupStatus', 'ready');
}

export function setTaskMcpLaunchArgs(taskId: string, args: string[] | undefined): void {
  if (store.tasks[taskId]) setStore('tasks', taskId, 'mcpLaunchArgs', args);
}

function isAntigravityCommand(command: string | undefined): boolean {
  return command?.split('/').pop() === 'agy';
}

function taskRequiresMcpLaunchArgs(taskId: string): boolean {
  const task = store.tasks[taskId];
  if (!task) return true;
  const agentDef = task.agentIds[0] ? store.agents[task.agentIds[0]]?.def : undefined;
  return (
    isCodexCommand(agentDef?.command) ||
    (Boolean(task.mcpConfigPath) && !isAntigravityCommand(agentDef?.command))
  );
}

export function applyTaskMcpLaunchResult(
  taskId: string,
  result: { mcpLaunchArgs?: string[] } | undefined,
): boolean {
  if (!store.tasks[taskId]) return false;
  const args = result?.mcpLaunchArgs;
  if ((!Array.isArray(args) || args.length === 0) && taskRequiresMcpLaunchArgs(taskId)) {
    markTaskMcpError(taskId, 'MCP startup returned no launch args');
    return false;
  }
  if (Array.isArray(args)) setTaskMcpLaunchArgs(taskId, args);
  markTaskMcpReady(taskId);
  return true;
}

export function markTaskMcpError(taskId: string, errorMsg: string): void {
  if (!store.tasks[taskId]) return;
  // eslint-disable-next-line no-control-regex -- strip escape chars to prevent injection
  const safe = String(errorMsg).replace(/[\x00-\x1f\x7f]/g, '');
  setStore('tasks', taskId, 'mcpStartupStatus', 'error');
  setStore('tasks', taskId, 'mcpStartupError', safe);
}

export function retryTaskMcpStartup(taskId: string): Promise<void> {
  const task = store.tasks[taskId];
  if (!task) return Promise.resolve();
  const projectRoot = store.projects.find((p) => p.id === task.projectId)?.path;
  if (!projectRoot) {
    markTaskMcpError(taskId, 'Project path not found');
    return Promise.resolve();
  }
  markTaskMcpPending(taskId);

  if (task.coordinatorMode) {
    const agentDef = task.agentIds[0] ? store.agents[task.agentIds[0]]?.def : undefined;
    const dockerContainerName =
      task.dockerMode && task.agentIds[0]
        ? `parallel-code-${task.agentIds[0].slice(0, 12)}`
        : undefined;
    return invoke<{ mcpLaunchArgs?: string[] }>(IPC.StartMCPServer, {
      coordinatorTaskId: task.id,
      projectId: task.projectId,
      projectRoot,
      coordinatorBranch: task.branchName || undefined,
      worktreePath: task.gitIsolation === 'worktree' ? task.worktreePath : undefined,
      skipPermissions: task.skipPermissions ?? false,
      propagateSkipPermissions: task.propagateSkipPermissions ?? false,
      verifyCommand: getProject(task.projectId)?.verifyCommand,
      agentCommand: agentDef?.command ?? 'claude',
      agentArgs: agentDef?.args ?? [],
      agentSkipArgs: agentDef?.skip_permissions_args,
      // Sub-tasks are spawned by the coordinator in the main process, which has
      // no access to the settings store — hand it the env file up front.
      agentEnvFile: agentDef ? store.agentEnvFiles[agentDef.id] : undefined,
      dockerContainerName,
      dockerImage: task.dockerImage,
    })
      .then((result) => {
        applyTaskMcpLaunchResult(taskId, result);
      })
      .catch((err: unknown) => markTaskMcpError(taskId, errMessage(err)));
  }

  if (task.coordinatedBy) {
    if (
      task.landingState === 'landed_pending_review' ||
      task.landingState === 'landed_cleanup_failed' ||
      task.landingState === 'reviewed'
    ) {
      return Promise.resolve();
    }
    const coordinator = store.tasks[task.coordinatedBy];
    if (coordinator?.mcpStartupStatus === 'error') {
      markTaskMcpError(taskId, 'Coordinator MCP failed — retry the coordinator task first');
      return Promise.resolve();
    }
    const agentDef = task.agentIds[0] ? store.agents[task.agentIds[0]]?.def : undefined;
    return invoke<{ mcpLaunchArgs?: string[] }>(IPC.MCP_HydrateCoordinatedTask, {
      id: task.id,
      name: task.name,
      projectId: task.projectId,
      projectRoot,
      branchName: task.branchName,
      baseBranch: task.baseBranch,
      worktreePath: task.worktreePath,
      coordinatorTaskId: task.coordinatedBy,
      integrationPolicy: task.integrationPolicy,
      controlledBy: task.controlledBy,
      agentId: task.agentIds[0],
      completion: task.completion,
      reviewRevision: task.reviewRevision,
      signalDoneAt: task.signalDoneAt,
      signalDoneConsumed: task.signalDoneConsumed,
      closeSuggestion: task.closeSuggestion,
      verification: task.verification,
      landingState: task.landingState,
      landingReason: task.landingReason,
      landingSummary: task.landingSummary,
      landedMetadata: task.landedMetadata,
      mcpConfigPath: task.mcpConfigPath,
      agentCommand: agentDef?.command ?? 'claude',
      preambleFileExistedBefore: task.preambleFileExistedBefore,
    })
      .then((result) => {
        applyTaskMcpLaunchResult(taskId, result);
      })
      .catch((err: unknown) => markTaskMcpError(taskId, errMessage(err)));
  }
  const agent = task.agentIds[0] ? store.agents[task.agentIds[0]]?.def : undefined;
  return registerTaskAuthority(task, agent)
    .then(() => markTaskMcpReady(taskId))
    .catch((error: unknown) => markTaskMcpError(taskId, errMessage(error)));
}

export function setTaskControl(taskId: string, who: 'coordinator' | 'human'): void {
  const task = store.tasks[taskId];
  if (!task) return;
  const prev = task?.controlledBy;
  // Load-bearing: prevents IPC storms from per-keystroke markTaskUserActivity calls.
  if (prev === who) return;
  setStore('tasks', taskId, 'controlledBy', who);
  // Coordinator tasks manage their own control state in the frontend only.
  // Sub-tasks need to notify the backend Coordinator so it can gate send_prompt.
  if (task.coordinatorMode) {
    void saveState();
    return;
  }

  invoke(IPC.MCP_ControlChanged, { taskId, controlledBy: who })
    .then(() => {
      void saveState();
    })
    .catch((err: unknown) => {
      console.warn('[tasks] setTaskControl IPC failed, rolling back controlledBy', err);
      setStore('tasks', taskId, 'controlledBy', prev);
      void saveState();
    });
}

export function setPlanContent(
  taskId: string,
  content: string | null,
  fileName: string | null,
  planPath: string | null = null,
): void {
  setStore('tasks', taskId, 'planContent', content ?? undefined);
  setStore('tasks', taskId, 'planFileName', fileName ?? undefined);
  setStore('tasks', taskId, 'planPath', planPath ?? undefined);
}

export function setTaskLastInputAt(taskId: string): void {
  // Terminals outside the task flow (the document workspace's agent) pass an
  // id no task owns; writing through it would create a half-made task.
  if (!store.tasks[taskId]) return;
  setStore('tasks', taskId, 'lastInputAt', new Date().toISOString());
}

const USER_ACTIVITY_HOLD_MS = 5_000;
const activityReleaseTimers = new Map<string, ReturnType<typeof setTimeout>>();

function shouldHoldTaskAutomation(taskId: string): boolean {
  const task = store.tasks[taskId];
  if (!task) return false;
  const holdUntil = task.userActivityHoldUntil ?? 0;
  return (
    task.promptDraftActive === true || task.terminalInputPending === true || holdUntil > Date.now()
  );
}

function scheduleTaskAutomationRelease(taskId: string): void {
  const existing = activityReleaseTimers.get(taskId);
  if (existing) {
    clearTimeout(existing);
    activityReleaseTimers.delete(taskId);
  }

  const task = store.tasks[taskId];
  if (!task?.coordinatedBy) return;
  if (task.promptDraftActive || task.terminalInputPending) return;

  const delay = Math.max((task.userActivityHoldUntil ?? 0) - Date.now(), 0);
  const timer = setTimeout(() => {
    activityReleaseTimers.delete(taskId);
    if (shouldHoldTaskAutomation(taskId)) {
      scheduleTaskAutomationRelease(taskId);
      return;
    }
    if (store.tasks[taskId]?.controlledBy === 'human') {
      setTaskControl(taskId, 'coordinator');
    }
  }, delay);
  activityReleaseTimers.set(taskId, timer);
}

export function markTaskUserActivity(taskId: string): void {
  const task = store.tasks[taskId];
  if (!task) return;
  const next = Date.now() + USER_ACTIVITY_HOLD_MS;
  if (next - (task.userActivityHoldUntil ?? 0) > 250) {
    setStore('tasks', taskId, 'userActivityHoldUntil', next);
  }
  if (task.coordinatedBy && task.controlledBy !== 'human' && !task.initialPrompt) {
    setTaskControl(taskId, 'human');
  }
  scheduleTaskAutomationRelease(taskId);
}

/** Store the unsent contents of the task's prompt box so a restart restores it.
 *  Empty text is stored as `undefined` to keep the persisted file free of noise. */
export function setTaskPromptDraft(taskId: string, text: string): void {
  if (!store.tasks[taskId]) return;
  setStore('tasks', taskId, 'promptDraft', text || undefined);
}

export function setTaskPromptDraftActive(taskId: string, active: boolean): void {
  if (!store.tasks[taskId]) return;
  setStore('tasks', taskId, 'promptDraftActive', active || undefined);
  if (active) markTaskUserActivity(taskId);
  else scheduleTaskAutomationRelease(taskId);
}

export function setTaskTerminalInputPending(taskId: string, pending: boolean): void {
  if (!store.tasks[taskId]) return;
  setStore('tasks', taskId, 'terminalInputPending', pending || undefined);
  if (!pending) {
    setStore('tasks', taskId, 'terminalInputPendingFromQuestion', undefined);
    setStore('tasks', taskId, 'interruptedPromptPaste', undefined);
  }
  if (pending) markTaskUserActivity(taskId);
  else scheduleTaskAutomationRelease(taskId);
}

export function setTaskTerminalInputPendingFromQuestion(taskId: string): void {
  if (store.tasks[taskId]) {
    setStore('tasks', taskId, 'terminalInputPendingFromQuestion', true);
  }
}

export function clearTerminalInputPendingFromQuestion(taskId: string): void {
  if (store.tasks[taskId]?.terminalInputPendingFromQuestion) {
    setStore('tasks', taskId, 'terminalInputPendingFromQuestion', undefined);
  }
}
