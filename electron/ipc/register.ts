import { ipcMain, dialog, shell, app, BrowserWindow, Notification } from 'electron';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import { fileURLToPath } from 'url';
import { IPC } from './channels.js';
import { getAgentActivitySnapshot } from '../agent-hooks/observations.js';
import {
  startAgentChat,
  startedAgentChat,
  getAgentChat,
  stopAgentChat,
  releaseChat,
  listTaskChats,
  findAgentChat,
  onAgentChatsChanged,
} from '../chat/sessions.js';
import { linkChatSession } from '../chat/peer-sessions.js';
import { askSideQuestion, runChatAction } from '../chat/actions.js';
import { isChatPermissionMode } from '../shared/agent-chat-types.js';
import {
  buildPtySpawnEnv,
  validateCommand,
  handoffCodexTerminal,
  handoffClaudeTerminal,
} from './pty.js';
import { resolveClipboardPaste } from './clipboard-paste.js';
import { imageFileExists, listSiblingImageNames, readImageDataUrl } from './image-file.js';
import { readTaskFile } from '../remote/task-file.js';
import { listTaskImages, readTaskImage, taskImageError } from '../remote/task-image.js';
import { openHtmlPage } from '../html-page/register.js';
import { loadEnvFile } from './env-file.js';
import { registerAttentionHandlers } from './register-attention.js';
import { projectAgentEnv, setProjectAgentEnv } from './project-env.js';
import { withAddDirMemory } from './add-dir-launch.js';
import { setProjectWorktreeSettings } from './project-worktree.js';
import { getResourceSnapshot } from './resources.js';
import { editorLineArgs, spawnDetached, validateEditorCommand } from './open-file.js';
import { defaultAppTarget, editorTarget, opensAsProgram } from './open-file-guard.js';
import { appendGitInfoExcludeBlock, isTrackedByGit } from './git-exclude.js';
import {
  spawnAgent,
  writeToAgent,
  writeDocumentPrompt,
  resizeAgent,
  pauseAgent,
  resumeAgent,
  killAgent,
  countRunningAgents,
  listRunningAgentIds,
  listBusyShellIds,
  killAllAgents,
  getAgentMeta,
  notifyAgentListChanged,
  isDockerAvailable,
  dockerImageExists,
  buildDockerImage,
  resolveProjectDockerfile,
  projectImageTag,
} from './pty.js';
import {
  ensurePlansDirectory,
  startPlanWatcher,
  stopPlanWatcher,
  readPlanForWorktree,
} from './plans.js';
import { readFileTourContext } from './understanding-context.js';
import { verifyTourCitations } from './tour-citations.js';
import { saveTourFile } from './tour-files.js';
import { readKanbanBoard, writeKanbanBoard } from './kanban.js';
import { listThinkingTours } from './thinking-tours.js';
import {
  prepareReasoningFeed,
  readReasoningFeed,
  removeReasoningFeeds,
  appendReasoningUpdate,
} from './reasoning.js';
import type { ReasoningDocument } from '../shared/reasoning.js';
import type { ReasoningUpdate } from '../shared/reasoning-state.js';
import {
  initPrChecks,
  startPrChecksWatcher,
  stopPrChecksWatcher,
  refreshPrChecksWatcher,
  isGhAuthError,
  isGhMissingError,
  isPrUrl,
} from './pr-checks.js';
import { detectTaskPrs } from './task-prs.js';
import { readCoverageSummary } from './coverage.js';
import { loadEslintQualityFindings } from './eslint-quality-findings.js';
import { buildVerifyEnv, validateVerifyCommand, verificationRunner } from './verify.js';
import {
  cancelTaskRuns,
  cardRunKey,
  runCardCheck,
  suiteKeyPrefix,
  suiteRunKey,
} from './card-check.js';
import { runScheduleCheck } from './schedule-check.js';
import { CLOSING_RUN_MESSAGE, closingVerificationRun } from '../shared/verification-run.js';
import { sandboxedWorktreeOf } from './sandboxed-worktrees.js';
import { CARD_ID_PATTERN, CARD_PUBLISH_MAX_BYTES } from '../shared/card-publish.js';
import {
  buildScriptInvocation,
  buildWorktreeScriptEnv,
  describeWorktreeScriptFailure,
  optionalWorktreeScript,
  runWorktreeScript,
  validateWorktreeScript,
} from './worktree-scripts.js';
import { scanChange } from './change-scan.js';
import {
  startRemoteServer,
  getMCPLogs,
  type MobileTaskRequest,
  type RemoteProject,
} from '../remote/server.js';
import { sanitizeRemotePr, sanitizeRemoteThreads } from '../remote/task-context.js';
import type {
  RemoteAgentChoice,
  RemoteAttentionState,
  RemoteBoardLane,
  RemoteCiStatus,
  RemoteCloseResult,
  RemoteCloudHandoff,
  RemoteMergeReadiness,
  RemoteMergeResult,
  RemoteProjectChatMessage,
  RemoteProjectChatSendResult,
  RemoteTaskContext,
  RemoteTaskDiff,
} from '../remote/protocol.js';
import { REMOTE_BOARD_LANES } from '../remote/protocol.js';
import type { IndependentTaskResult } from '../shared/delegation-types.js';
import { isKanbanAgentTaskId } from '../shared/project-page-agents.js';
import { atomicWriteFileSync } from '../mcp/atomic.js';
import { getUserDataDir } from '../user-data-dir.js';
import {
  canConfigureCanvasMcp,
  prepareCanvasMcp,
  prepareCanvasMcpArgs,
  removeCanvasConfig,
} from '../mcp/canvas-config.js';
import type { MindMapDocument, MindMapUpdate } from '../shared/mindmap.js';
import type { CanvasRequest } from '../shared/canvas-view.js';
import type { AgentTourPayload } from '../shared/agent-tour.js';
import type { ConfidencePayload } from '../shared/task-confidence.js';
import type { CardPublishRequest } from '../shared/card-publish.js';
import type { CardConfigChange } from '../shared/card-config.js';
import type { PrDraft } from '../shared/pr-draft.js';
import type { GitHubCustomList } from '../shared/github-list.js';
import type { TaskSuggestionRequest, TaskSuggestionResult } from '../shared/task-suggestion.js';
import type { VisualizationOffer, VisualizationOfferResult } from '../shared/visualization.js';
import type { FinishRequestInput, FinishRequestResult } from '../shared/finish-request.js';
import type { DecisionFlagInput } from '../shared/project-chat-decision.js';
import type { ScheduleProposalInput, ScheduleProposalResult } from '../shared/schedule-proposal.js';
import {
  buildMcpLaunchArgs,
  isAntigravityCommand,
  isCodexCommand,
  type ParallelCodeMcpConfig,
} from '../mcp/agent-args.js';
import { ANTIGRAVITY_MCP_CONFIG, prepareAntigravityConfigDir } from '../mcp/antigravity-config.js';
import {
  getSymlinkCandidates,
  getMainBranch,
  getCurrentBranch,
  getChangedFilesFromBranch,
  getAllFileDiffsFromBranch,
  readDiffSource,
  getFileDiffFromBranch,
  getWorktreeStatus,
  listImportableWorktrees,
  getBranchWorktreePath,
  commitAll,
  discardUncommitted,
  checkMergeStatus,
  mergeTask,
  getBranchLog,
  getBranchCommitMessages,
  pushTask,
  rebaseTask,
  resetBaseToUpstream,
  mergeBaseIntoTask,
  isGitRepo,
  getBranches,
  checkoutBranch,
  getBranchCommits,
  getCommitChangedFiles,
  getCommitDiffs,
} from './git.js';
import { cancelGitOperations } from './git-operations.js';
import { commitTimesUnsupported, setKeepCommitTimes } from './commit-times.js';
import { getMergeImpact } from './git-merge-impact.js';
import {
  findNestedRepos,
  getAllFileDiffsWithNested,
  getChangedFilesWithNested,
  getFileDiffWithNested,
  getUncommittedChangedFilesWithNested,
  getUncommittedFileDiffsWithNested,
} from './nested-repos.js';
import { findNestedWork } from './nested-work.js';
import { getExtraFolderChanges } from './extra-folder-changes.js';
import type { ShownWork } from './shared-types.js';
import { createPrTask, createTask, deleteTask } from './tasks.js';
import { taskStartPoint } from './git-start-point.js';
import { settleWorktreeIntents } from './worktree-intents.js';
import { windowNotifier } from './window-notifier.js';
import { createMcpRuntime } from './mcp-runtime.js';
import {
  copyMcpServerIntoMount,
  getDockerMcpServerDestPath,
  hostMcpServerPath,
} from './mcp-paths.js';
import { listAgents } from './agents.js';
import {
  saveAppState,
  loadAppState,
  loadCustomThemeFiles,
  saveCustomThemeFile,
  deleteCustomThemeFile,
} from './persistence.js';
import { loadKeybindings, saveKeybindings } from './keybindings.js';
import {
  initAutoUpdater,
  getUpdateStatus,
  checkForUpdates,
  downloadUpdate,
  quitAndInstallUpdate,
} from './updater.js';
import { askAboutCode, cancelAskAboutCode } from './ask-code.js';
import { consultBridge, registerConsultHandlers } from '../mcp/consult-register.js';
import { approveTaskScreens, cancelTaskScreens, captureTaskScreens } from './task-screens.js';
import { setMinimaxApiKey } from './ask-code-minimax.js';
import { isStructuredPurpose } from './ask-code-purpose.js';
import { readCheckSources } from './check-sources.js';
import {
  isAskCodeEffort,
  isAskCodeModel,
  isChatModelId,
  type AskCodeProvider,
} from '../shared/ask-code-models.js';
import { listCodexModels } from './codex-models.js';
import { readClaudeLaunchModel } from './claude-launch-model.js';
import { getSystemMonospaceFonts } from './system-fonts.js';
import { fetchClaudeUsage, requestClaudeUsageReport } from './claude-usage.js';
import { fetchCodexUsage } from './codex-usage.js';
import path from 'path';
import {
  assertString,
  assertInt,
  assertBoolean,
  assertStringArray,
  assertOptionalString,
  assertOptionalBoolean,
  expandHome,
  validatePath,
} from './validate.js';
import { registerDocumentHandlers } from '../documents/register.js';
import { registerProjectDataHandlers } from '../projects/register.js';
import { createAgentMemoryOps } from '../projects/memory-agent.js';
import { createAgentLibraryOps } from '../projects/library-agent.js';
import { parseCreatedTaskDetails } from '../shared/created-tasks.js';
import { registerVoiceHandlers } from '../voice/register.js';
import { setKeepAwakePhoneAccess } from '../keep-awake/register.js';
import { registerSuperProductivityHandlers } from '../super-productivity/register.js';
import { registerGitHubHandlers } from '../github/register.js';
import { listSessionsForCwd } from '../sessions/scan.js';
import { validateBranchName as sharedValidateBranchName, validateUUID } from '../mcp/validation.js';
import { debug as logDebug, warn as logWarn, errMessage } from '../log.js';
import { getMCPRemoteServerUrl, detectStaleDockerMCPUrl } from '../mcp/config.js';
import { redactServerUrl } from '../remote/server.js';
import { readTailscaleState } from '../remote/tailscale-status.js';

export function selectMcpJsonDir(worktreePath: string | undefined, projectRoot: string): string {
  return worktreePath ?? projectRoot;
}

/** Workspace MCP file the coordinator's agent discovers; agy has no `--mcp-config` flag. */
export function selectMcpJsonFile(agentCommand: string | undefined): string {
  return agentCommand && isAntigravityCommand(agentCommand) ? ANTIGRAVITY_MCP_CONFIG : '.mcp.json';
}

/**
 * Whether to merge the coordinator token into the workspace `.mcp.json`. A tracked file
 * would carry the token into a commit: skip it when a launch flag already carries the
 * config, and refuse to start when the agent can only discover the server from the file.
 */
export function shouldWriteMcpJson(dir: string, agentNeedsFile: boolean): boolean {
  if (agentNeedsFile) {
    if (isTrackedByGit(dir, '.mcp.json'))
      throw new Error(
        '.mcp.json is tracked by Git; a commit would publish its MCP token. Untrack it or run the coordinator without Docker.',
      );
    return true;
  }
  try {
    if (!isTrackedByGit(dir, '.mcp.json')) return true;
    logWarn('mcp', '.mcp.json is tracked by Git; passing the MCP config only by launch flag');
  } catch (err) {
    logWarn('mcp', `Not writing .mcp.json: ${errMessage(err)}`);
  }
  return false;
}

export interface CoordinatorMCPConfigOpts {
  mcpServerPath: string;
  serverUrl: string;
  token: string;
  coordinatorTaskId: string;
  skipPermissions?: boolean;
  propagateSkipPermissions?: boolean;
}

/** Builds the coordinator MCP server config used for launch args and `.mcp.json`. */
export function buildCoordinatorMCPConfig(opts: CoordinatorMCPConfigOpts): {
  mcpServers: {
    'parallel-code': {
      type: 'stdio';
      command: 'node';
      args: string[];
      env: Record<string, string>;
    };
  };
} {
  return {
    mcpServers: {
      'parallel-code': {
        type: 'stdio',
        command: 'node',
        args: [
          opts.mcpServerPath,
          '--url',
          opts.serverUrl,
          '--coordinator-id',
          opts.coordinatorTaskId,
          ...(opts.skipPermissions && opts.propagateSkipPermissions ? ['--skip-permissions'] : []),
        ],
        env: { PARALLEL_CODE_MCP_TOKEN: opts.token },
      },
    },
  };
}

/** The file is absent in Docker mode or after a prior cleanup; any other failure is logged. */
export function removeCoordinatorTempConfig(file: string): void {
  try {
    fs.unlinkSync(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT')
      logWarn('mcp', `Could not remove coordinator MCP config: ${errMessage(err)}`);
  }
}

/** Codex takes inline config in argv, which any local user can read via `ps`; point it at the
 *  0600 config file for the token instead (Docker has no host-readable file, so it stays inline). */
export function buildCoordinatorLaunchArgs(
  command: string,
  configPath: string | undefined,
  config: ParallelCodeMcpConfig,
): string[] {
  if (!configPath || !isCodexCommand(command))
    return buildMcpLaunchArgs(command, configPath, config);
  const server = config.mcpServers['parallel-code'];
  return buildMcpLaunchArgs(command, configPath, {
    mcpServers: {
      'parallel-code': { ...server, args: [...server.args, '--token-file', configPath], env: {} },
    },
  });
}

/** An empty string is allowed: it clears the command on an already-registered coordinator. */
function validateOptionalVerifyCommand(command: unknown): void {
  assertOptionalString(command, 'verifyCommand');
  if (command) validateVerifyCommand(command);
}

/** Validates renderer-supplied args for StartMCPServer before any file I/O. Exported for testing. */
export function validateStartMCPServerArgs(args: Record<string, unknown>): void {
  validateUUID(args.coordinatorTaskId, 'coordinatorTaskId');
  assertString(args.projectId, 'projectId');
  validatePath(args.projectRoot, 'projectRoot');
  if (args.worktreePath !== undefined) validatePath(args.worktreePath, 'worktreePath');
  if (args.coordinatorBranch !== undefined) {
    validateBranchName(args.coordinatorBranch, 'coordinatorBranch');
  }
  if (args.agentCommand !== undefined) assertString(args.agentCommand, 'agentCommand');
  if (args.agentArgs !== undefined) assertStringArray(args.agentArgs, 'agentArgs');
  if (args.agentSkipArgs !== undefined) assertStringArray(args.agentSkipArgs, 'agentSkipArgs');
  assertOptionalString(args.agentEnvFile, 'agentEnvFile');
  assertOptionalBoolean(args.skipPermissions, 'skipPermissions');
  assertOptionalBoolean(args.propagateSkipPermissions, 'propagateSkipPermissions');
  if (args.maxConcurrentTasks !== undefined)
    assertInt(args.maxConcurrentTasks, 'maxConcurrentTasks');
  validateOptionalVerifyCommand(args.verifyCommand);
  if (args.dockerContainerName !== undefined) {
    assertString(args.dockerContainerName, 'dockerContainerName');
    if (!/^[a-zA-Z0-9_.-]+$/.test(args.dockerContainerName as string)) {
      throw new Error('dockerContainerName contains invalid characters');
    }
  }
  if (args.dockerImage !== undefined) {
    assertString(args.dockerImage, 'dockerImage');
    if (!(args.dockerImage as string).trim()) {
      throw new Error('dockerImage must not be blank');
    }
  }
}

/** Reject relative paths that attempt directory traversal or are absolute. */
function validateRelativePath(p: unknown, label: string): void {
  if (typeof p !== 'string') throw new Error(`${label} must be a string`);
  if (path.isAbsolute(p)) throw new Error(`${label} must not be absolute`);
  if (p.includes('..')) throw new Error(`${label} must not contain ".."`);
}

export function validateExternalHttpUrl(rawUrl: unknown): string {
  assertString(rawUrl, 'url');
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('url must be a valid URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('url must use http or https');
  }
  return parsed.href;
}

export async function openExternalHttpUrl(
  rawUrl: unknown,
  openExternal: (url: string) => Promise<void> = shell.openExternal,
): Promise<void> {
  const url = validateExternalHttpUrl(rawUrl);
  try {
    await openExternal(url);
  } catch {
    throw new Error('Failed to open external URL');
  }
}

const validateBranchName = sharedValidateBranchName;

/** Other open tasks one merge-impact check compares; each costs two in-memory merges. */
const MAX_MERGE_IMPACT_CANDIDATES = 30;

type IpcArgs = Record<string, unknown>;

function absolutePathArg(args: IpcArgs, key: string): string {
  const value = args[key];
  validatePath(value, key);
  return value as string;
}

export function projectRootArg(args: IpcArgs): string {
  return absolutePathArg(args, 'projectRoot');
}

export function worktreePathArg(args: IpcArgs): string {
  return absolutePathArg(args, 'worktreePath');
}

export function branchNameArg(args: IpcArgs): string {
  return validateBranchName(args.branchName, 'branchName');
}

export function optionalBaseBranch(args: IpcArgs): string | undefined {
  const baseBranch = args.baseBranch || undefined;
  return baseBranch ? validateBranchName(baseBranch, 'baseBranch') : undefined;
}

function optionalWorktreePath(args: IpcArgs): string | undefined {
  const worktreePath = args.worktreePath || undefined;
  if (worktreePath) validatePath(worktreePath, 'worktreePath');
  return worktreePath as string | undefined;
}

/** Reject commit hashes that are not valid hex strings. */
function validateCommitHash(hash: unknown, label: string): void {
  if (typeof hash !== 'string') throw new Error(`${label} must be a string`);
  if (!/^[0-9a-f]{4,40}$/i.test(hash)) throw new Error(`${label} must be a valid hex commit hash`);
}

/** A complete commit id: an abbreviated one could name another commit later. */
function fullCommitArg(args: IpcArgs, label: string): string {
  const hash = args[label];
  assertString(hash, label);
  if (!/^[0-9a-f]{40,64}$/.test(hash)) throw new Error(`Invalid ${label}`);
  return hash;
}

/** What the user was told goes with a merged task's worktree. */
function optionalShownWork({ shown }: IpcArgs): ShownWork | undefined {
  if (shown === undefined) return undefined;
  const { files, repositories }: Record<keyof ShownWork, unknown> = Object(shown);
  assertStringArray(files, 'shown.files');
  assertStringArray(repositories, 'shown.repositories');
  return { files, repositories };
}

/** Anything the renderer did not name falls back to the Claude Code CLI. */
function askCodeProvider(value: unknown): AskCodeProvider {
  if (value === 'minimax' || value === 'codex') return value;
  return 'claude';
}

function getOptionalDockerfilePath(value: unknown): string | undefined {
  assertOptionalString(value, 'dockerfilePath');
  if (value !== undefined) validatePath(value, 'dockerfilePath');
  return value;
}

function getOptionalBuildContext(value: unknown): string | undefined {
  assertOptionalString(value, 'buildContext');
  if (value !== undefined) validatePath(value, 'buildContext');
  return value;
}

function getOptionalImageTag(value: unknown): string | undefined {
  assertOptionalString(value, 'imageTag');
  const imageTag = value?.trim();
  if (imageTag === '') throw new Error('imageTag must be a non-empty string');
  return imageTag;
}

/** Strip path separators and clamp to a sane length so a renderer-supplied
 *  filename can't escape the temp dir. Falls back to a generic name when empty.
 *  Always appends a 6-char random suffix so two same-name drops landing in the
 *  same millisecond don't overwrite each other. */
function sanitizeDroppedName(name: string): string {
  const base = name
    // eslint-disable-next-line no-control-regex -- intentional NUL strip for filesystem safety
    .replace(/[\\/\x00]/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 200);
  const stamp = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  if (base) return `parallel-code-drop-${stamp}-${base}`;
  return `parallel-code-drop-${stamp}.png`;
}

/**
 * Create a leading+trailing throttled event forwarder.
 * Fires immediately, suppresses for `intervalMs`, then fires once more
 * if events arrived during suppression (ensures the final state is always forwarded).
 */
function createThrottledForwarder(
  win: BrowserWindow,
  channel: string,
  intervalMs: number,
): () => void {
  let throttled = false;
  let pending = false;
  return () => {
    if (win.isDestroyed()) return;
    if (throttled) {
      pending = true;
      return;
    }
    throttled = true;
    win.webContents.send(channel);
    setTimeout(() => {
      throttled = false;
      if (pending) {
        pending = false;
        if (!win.isDestroyed()) win.webContents.send(channel);
      }
    }, intervalMs);
  };
}

export function registerAllHandlers(win: BrowserWindow): void {
  const notifyMemoryChanged = (projectId: string) => {
    if (!win.isDestroyed()) win.webContents.send(IPC.MemoryChanged, { projectId });
  };
  const notify = windowNotifier(win);
  ipcMain.handle(IPC.AgentHookSnapshot, () => getAgentActivitySnapshot());
  ipcMain.handle(IPC.AgentChat, async (_event, args: Record<string, unknown>) => {
    assertString(args.agentId, 'agentId');
    assertString(args.action, 'action');
    if (args.action === 'handoffToChat') {
      // Any older separate chat must also be idle before adopting the terminal's ID.
      await releaseChat(args.agentId);
      if (args.provider === 'claude') {
        // Claude's session id belongs to the pane, so nothing has to be read
        // back out of the terminal — it only has to stop holding the session.
        await handoffClaudeTerminal(args.agentId);
        return {};
      }
      return { threadId: await handoffCodexTerminal(args.agentId) };
    }
    if (args.action === 'handoffToTerminal') return releaseChat(args.agentId);
    if (args.action === 'start') {
      if (args.provider !== 'codex' && args.provider !== 'claude')
        throw new Error('Unsupported chat provider.');
      if (args.provider === 'codex' && getAgentMeta(args.agentId))
        throw new Error(
          'Switch from Terminal to Chat after Codex is idle to hand off this conversation.',
        );
      assertString(args.taskId, 'taskId');
      assertString(args.command, 'command');
      validateCommand(args.command);
      validatePath(args.cwd, 'cwd');
      assertOptionalString(args.envFile, 'envFile');
      assertOptionalString(args.projectId, 'projectId');
      assertOptionalString(args.threadId, 'threadId');
      assertOptionalBoolean(args.skipPermissions, 'skipPermissions');
      assertOptionalBoolean(args.autoReview, 'autoReview');
      assertOptionalBoolean(args.consultTools, 'consultTools');
      if (args.extraArgs !== undefined) assertStringArray(args.extraArgs, 'extraArgs');
      if (args.extraFolders !== undefined) {
        assertStringArray(args.extraFolders, 'extraFolders');
        for (const folder of args.extraFolders) validatePath(folder, 'extraFolders');
      }
      if (args.permissionMode !== undefined && !isChatPermissionMode(args.permissionMode))
        throw new Error('Invalid permission mode.');
      // Full ids such as claude-opus-5-5 come from an agent's own args, so no alias list here.
      if (args.model !== undefined && !isChatModelId(args.model))
        throw new Error('Invalid chat model.');
      if (args.effort !== undefined && !isAskCodeEffort(args.provider, args.effort))
        throw new Error('Invalid reasoning effort.');
      assertString(args.channelId, 'channelId');
      validateUUID(args.channelId, 'channelId');
      const channel = `channel:${args.channelId}`;
      const taskId = args.taskId;
      const command = args.command;
      const cwd = args.cwd as string;
      const agentId = args.agentId;
      const consultTools = args.consultTools === true;
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(taskId)) throw new Error('Invalid chat task ID.');
      const result = await startAgentChat(
        {
          provider: args.provider,
          agentId: args.agentId,
          taskId,
          command: args.command,
          cwd: args.cwd as string,
          threadId: args.threadId,
          skipPermissions: args.skipPermissions,
          permissionMode: args.permissionMode,
          model: args.model,
          effort: args.effort,
          extraArgs: args.extraArgs,
          extraFolders: args.extraFolders,
          autoReview: args.autoReview,
          env: withAddDirMemory(
            buildPtySpawnEnv(
              {},
              args.envFile ? loadEnvFile(args.envFile) : {},
              projectAgentEnv(args.projectId),
            ),
            command,
            // The SDK hands each additional directory to the CLI as these flags.
            (args.extraFolders ?? []).flatMap((folder: string) => ['--add-dir', folder]),
          ),
        },
        (state) => {
          if (!win.isDestroyed()) win.webContents.send(channel, state);
        },
        async () => {
          // A Claude terminal and chat can coexist: never share their credentials.
          const canvasId = crypto.randomUUID();
          let active = true;
          let unregister: (() => void) | undefined;
          const dispose = () => {
            if (!active) return;
            active = false;
            unregister?.();
            try {
              removeCanvasConfig(canvasId);
            } catch (error) {
              console.warn('Could not remove chat canvas credentials:', error);
            }
            void transport
              .stopIfIdle()
              .catch((error) =>
                console.warn('[MCP] Could not stop the idle chat transport:', error),
              );
          };
          try {
            const server = await transport.ensureForMcp(false);
            // The same task tools as its terminal: a chat often continues the terminal's
            // conversation, and Project chat must keep reading and creating its tasks.
            const capabilities = delegation.capabilities(taskId);
            const token = server.registerCanvasAgent(
              taskId,
              canvasId,
              () => active,
              capabilities && { sessionInstanceId: crypto.randomUUID(), capabilities },
            );
            // Peers reach the chat through this session: they read its transcript and their
            // prompts go through its send action, as consult notices do.
            // A closing chat disposes its session at once, unlinking it, so the agent's
            // current chat is always the one this session was prepared for.
            const unlink = linkChatSession(canvasId, () => findAgentChat(agentId));
            unregister = () => {
              unlink();
              server.unregisterCanvasAgent(canvasId);
            };
            const serverPath = hostMcpServerPath();
            const { args: launchArgs, mcpServers } = prepareCanvasMcp({
              command,
              taskId,
              agentId: canvasId,
              cwd,
              serverPath,
              port: server.port,
              token,
              sessionCapabilities: capabilities,
              consultTools,
            });
            return { args: launchArgs, mcpServers, dispose };
          } catch (error) {
            dispose();
            console.warn('Canvas MCP unavailable; starting chat without canvas tools:', error);
            return undefined;
          }
        },
      );
      try {
        ensurePlansDirectory(args.cwd as string);
        startPlanWatcher(notify, args.taskId, args.cwd as string);
      } catch (err) {
        console.warn('Failed to start chat plan watcher:', err);
      }
      return result;
    }
    if (args.action === 'stop') {
      // Ending the session is how a new conversation starts: the next start has no
      // running chat to reuse, and the caller decides whether to resume a thread.
      stopAgentChat(args.agentId);
      return;
    }
    if (args.action === 'setAutoReview') {
      if (typeof args.autoReview !== 'boolean') throw new Error('autoReview must be a boolean');
      // Without a running chat nothing has to change: the next one starts with the choice.
      const chat = await startedAgentChat(args.agentId);
      await chat?.setAutoReview?.(args.autoReview);
      return;
    }
    const chat = getAgentChat(args.agentId);
    if (args.action === 'setPermissionMode') {
      if (!isChatPermissionMode(args.permissionMode)) throw new Error('Invalid permission mode.');
      if (!chat.setPermissionMode) throw new Error('This agent cannot change its permission mode.');
      return chat.setPermissionMode(args.permissionMode);
    }
    // Desktop only: phones reach chats through their own action list, which omits it.
    if (args.action === 'shell') {
      assertString(args.command, 'command');
      if (!args.command.trim() || args.command.length > 100_000)
        throw new Error('Enter a command of at most 100,000 characters.');
      if (!chat.runShell) throw new Error('This agent cannot run shell commands from Chat.');
      return chat.runShell(args.command);
    }
    if (args.action === 'sideQuestion') return askSideQuestion(chat, args);
    return runChatAction(chat, args);
  });
  // --- Remote access state ---
  // Keep development phone access and coordinator ports separate from the installed app.
  const defaultRemotePort = app.isPackaged ? 7777 : 8777;
  // Read and create confirmations queue separately; native dialogs must not stack on top.
  let dialogQueue: Promise<unknown> = Promise.resolve();
  const oneDialogAtATime = <T>(show: () => Promise<T>): Promise<T> => {
    const shown = dialogQueue.then(show);
    dialogQueue = shown.catch(() => undefined);
    return shown;
  };
  const mcp = createMcpRuntime({
    notify: (channel, payload) => {
      notify(channel, payload);
      // IPC.DeleteTask stops a task's consults, but the coordinator deletes sub-tasks without it.
      if (channel === IPC.MCP_TaskClosed)
        consults.closeTask((payload as { taskId: string }).taskId);
    },
    defaultPort: defaultRemotePort,
    serverOptions: () => remoteServerOptions(),
    rememberedDevicesPath: () => path.join(getUserDataDir(), 'paired-phones.json'),
    onPhoneAccessChange: setKeepAwakePhoneAccess,
    onCoordinatorLoaded: () => registerCoordinatorHandlers(),
    createIndependentTask: (request) =>
      callRenderer<IndependentTaskResult>(IPC.MCP_CreateIndependentTaskRequest, { ...request }),
    importWorktree: (request) =>
      callRenderer<{ taskId: string; resumedSessionId: string | null }>(
        IPC.MCP_ImportWorktreeRequest,
        { ...request },
      ),
    createdTaskDetails: async (request) =>
      parseCreatedTaskDetails(
        // A status read: a stalled renderer must not hold the coordinator for minutes.
        await callRenderer<unknown>(IPC.MCP_CreatedTasksRequest, { ...request }, 10_000),
        request.taskIds,
      ),
    // Only a card to add or read, so a stalled renderer gets no long wait either.
    taskProposals: (request) =>
      callRenderer<unknown>(IPC.MCP_TaskProposalRequest, { ...request }, 10_000),
    // Up to 30 in-memory merges in a large repository can take a while.
    mergeImpact: (request) =>
      callRenderer<unknown>(IPC.MCP_MergeImpactRequest, { ...request }, 60_000),
    confirmCrossProjectRead: (request) =>
      oneDialogAtATime(async () => {
        if (win.isDestroyed()) throw new Error('Desktop app is not available');
        const { response } = await dialog.showMessageBox(win, {
          type: 'question',
          title: 'Allow reading another project?',
          message: `An agent in project "${request.projectName}" wants to read tasks in project "${request.targetProjectName}".`,
          // Task names can come from agents, so the name stays out of the headline the user acts on.
          detail: `Asking task: ${request.taskName.slice(0, 80)}\n\nIf you allow it, this agent session can read the output and diffs of that project’s top-level tasks until the session ends. It cannot send them prompts or change anything there.`,
          buttons: ['Allow', 'Deny'],
          // Deny is the default: Enter or Escape on an unexpected dialog must not grant access.
          defaultId: 1,
          cancelId: 1,
        });
        return response === 0;
      }),
    confirmCrossProjectCreate: (request) =>
      oneDialogAtATime(async () => {
        if (win.isDestroyed()) throw new Error('Desktop app is not available');
        // Agent-chosen text: flattened so a newline cannot forge lines of the dialog.
        const line = (value: string, max: number) =>
          value.replace(/\s+/g, ' ').trim().slice(0, max);
        const { response } = await dialog.showMessageBox(win, {
          type: 'question',
          title: 'Allow starting a task in another project?',
          message: `An agent in project "${request.projectName}" wants to start a task in project "${request.targetProjectName}".`,
          // Task names can come from agents, so they stay out of the headline the user acts on.
          detail: `Asking task: ${line(request.taskName, 80)}
New task: ${line(request.newTaskName, 80)}
Prompt: ${line(request.newTaskPrompt, 300)}

If you allow it, this agent session can start more tasks in that project until the session ends without asking again. The new task uses the asking task's agent and sandbox in its own worktree, and starts with permission prompts on.`,
          buttons: ['Allow', 'Deny'],
          // Deny is the default: Enter or Escape on an unexpected dialog must not grant access.
          defaultId: 1,
          cancelId: 1,
        });
        return response === 0;
      }),
  });
  const { transport, delegation, pendingSpawns, canvasOwners, wideBindAgents, needsWideBind } = mcp;
  const taskNames = new Map<string, string>();
  // Renderer-derived per-task attention (needs input, working, ready, …), pushed
  // from the renderer via Remote_UpdateTaskStatus so the mobile overview can show
  // the same richer status as the desktop. The renderer owns this computation
  // (it depends on reactive terminal/git/steps state), so main just caches it.
  const taskAttention = new Map<string, RemoteAttentionState>();
  const taskContext = new Map<string, RemoteTaskContext>();
  // Not part of the context: a task that has a process again must not keep the flag.
  const suspendedTasks = new Set<string>();

  // --- MCP coordinator (lazy — only loaded when coordinator mode is enabled) ---
  let coordinatorHandlersRegistered = false;
  let lastMcpConfigPath: string | null = null;
  const consults = registerConsultHandlers(win, callRenderer);
  ipcMain.handle(IPC.DelegationRequest, async (_event, request) => {
    // A closed task's consults stop with it, before a parent's worktree is removed.
    const { action, taskId } = request as { action?: unknown; taskId?: unknown };
    if (action === 'closeParent' && typeof taskId === 'string') consults.closeTask(taskId);
    const result = await delegation.request(request);
    if (action === 'unregister' && typeof taskId === 'string') consults.closeTask(taskId);
    return result;
  });

  // --- PTY commands ---
  ipcMain.handle(IPC.SpawnAgent, async (_e, args) => {
    assertString(args.command, 'command');
    assertStringArray(args.args, 'args');
    assertString(args.taskId, 'taskId');
    assertString(args.agentId, 'agentId');
    assertInt(args.cols, 'cols');
    assertInt(args.rows, 'rows');
    assertOptionalBoolean(args.dockerMode, 'dockerMode');
    assertOptionalString(args.dockerImage, 'dockerImage');
    assertOptionalBoolean(args.shareDockerAgentAuth, 'shareDockerAgentAuth');
    assertOptionalBoolean(args.attachExisting, 'attachExisting');
    assertOptionalBoolean(args.canvasMcp, 'canvasMcp');
    assertOptionalBoolean(args.consultTools, 'consultTools');
    if (args.managedMcpLaunchArgs !== undefined)
      assertStringArray(args.managedMcpLaunchArgs, 'managedMcpLaunchArgs');
    assertOptionalString(args.envFile, 'envFile');
    assertOptionalString(args.projectId, 'projectId');
    if (args.cwd) validatePath(args.cwd, 'cwd');
    // A project setup script runs in a task terminal of its own. The main
    // process picks the shell and flags, so the renderer never builds a
    // `-c` command line. A reattach to a running session ignores the command.
    args = { ...args, windowsVerbatimArgs: undefined };
    if (args.shellScript !== undefined) {
      const script = optionalWorktreeScript(args.shellScript, 'shellScript');
      if (script) {
        if (!args.isShell) throw new Error('shellScript is only allowed for shell terminals');
        const invocation = buildScriptInvocation(script, { docker: args.dockerMode === true });
        args = {
          ...args,
          command: invocation.file,
          args: invocation.args,
          windowsVerbatimArgs: invocation.windowsVerbatimArguments === true,
        };
      }
    }
    // Restarted Docker sub-tasks need the coordinator's MCP dir too; derive it
    // here so the renderer cannot choose host paths to mount.
    args = {
      ...args,
      dockerReadOnlyMounts: args.dockerMode
        ? mcp.coordinator()?.getDockerMcpMounts(args.taskId)
        : undefined,
    };
    const attaching = args.attachExisting && getAgentMeta(args.agentId);
    const releaseAdmission =
      attaching || args.isShell ? undefined : mcp.coordinator()?.reserveChildRestart(args.taskId);
    const pending = { sessionInstanceId: crypto.randomUUID() };
    pendingSpawns.set(args.agentId, pending);
    const assertPendingSpawn = () => {
      if (pendingSpawns.get(args.agentId) !== pending || win.isDestroyed())
        throw new Error('Agent startup was cancelled.');
    };
    try {
      if (!args.isShell && args.cwd) {
        try {
          ensurePlansDirectory(args.cwd);
        } catch (err) {
          console.warn('Failed to set up plans directory:', err);
        }
      }
      const existing = args.attachExisting ? getAgentMeta(args.agentId) : null;
      // A same-id restart replaces the running session without a PTY exit; drop its stale need.
      if (!existing) {
        wideBindAgents.delete(args.agentId);
        canvasOwners.delete(args.agentId);
        transport.current()?.unregisterCanvasAgent(args.agentId);
        removeCanvasConfig(args.agentId);
        delegation.expireMessages();
      }
      let canvasTools = existing?.canvasTools === true;
      const coordinator = mcp.coordinator();
      let releaseCanvas: (() => void) | undefined;
      if (
        !existing &&
        !args.isShell &&
        transport.current() &&
        canConfigureCanvasMcp(args.command, [])
      ) {
        canvasTools = !!(
          coordinator?.isRegisteredCoordinator(args.taskId) || coordinator?.getTask(args.taskId)
        );
      }
      if (
        !existing &&
        !args.isShell &&
        coordinator?.getTask(args.taskId) &&
        delegation.getTask(args.taskId)
      ) {
        const server = await transport.ensureForMcp(args.dockerMode === true);
        assertPendingSpawn();
        canvasOwners.set(args.agentId, pending);
        const child = coordinator.getTask(args.taskId);
        let launchArgs: string[] | undefined;
        if (child?.agentId === args.agentId) {
          launchArgs = coordinator.refreshSessionMcp(args.taskId, args.command).mcpLaunchArgs;
        } else {
          // Split panes have independent launch identities and private credential files.
          const capabilities = delegation.capabilities(args.taskId);
          if (!capabilities || !canConfigureCanvasMcp(args.command, []))
            throw new Error('This child pane cannot use the managed MCP integration.');
          const token = server.registerCanvasAgent(args.taskId, args.agentId, undefined, {
            sessionInstanceId: pending.sessionInstanceId,
            capabilities,
          });
          launchArgs = prepareCanvasMcpArgs({
            ...args,
            serverPath: hostMcpServerPath(),
            port: server.port,
            token,
            sessionCapabilities: capabilities,
          });
        }
        const oldArgs: string[] = args.managedMcpLaunchArgs ?? [];
        const nextArgs: string[] = [...args.args];
        if (oldArgs.length) {
          const at = nextArgs.findIndex((_arg, index) =>
            oldArgs.every((arg, offset) => nextArgs[index + offset] === arg),
          );
          if (at < 0)
            throw new Error(
              'Managed child configuration changed. Reopen this task before restarting.',
            );
          nextArgs.splice(at, oldArgs.length, ...(launchArgs ?? []));
        } else if (launchArgs?.length) {
          if (!canConfigureCanvasMcp(args.command, nextArgs))
            throw new Error('Custom MCP configuration cannot be replaced automatically.');
          const separator = nextArgs.indexOf('--');
          nextArgs.splice(separator < 0 ? nextArgs.length : separator, 0, ...launchArgs);
        }
        args = { ...args, args: nextArgs };
        canvasTools = true;
        if (needsWideBind(args.dockerMode === true)) wideBindAgents.add(args.agentId);
        releaseCanvas = () => {
          server.unregisterCanvasAgent(args.agentId);
          wideBindAgents.delete(args.agentId);
        };
      }
      if (
        args.canvasMcp &&
        !args.isShell &&
        !existing &&
        canConfigureCanvasMcp(args.command, args.args)
      ) {
        try {
          const server = await transport.ensureForMcp(args.dockerMode === true);
          assertPendingSpawn();
          const serverPath = hostMcpServerPath();
          const capabilities = delegation.capabilities(args.taskId);
          const token = server.registerCanvasAgent(
            args.taskId,
            args.agentId,
            undefined,
            capabilities
              ? { sessionInstanceId: pending.sessionInstanceId, capabilities }
              : undefined,
          );
          canvasOwners.set(args.agentId, pending);
          if (needsWideBind(args.dockerMode === true)) wideBindAgents.add(args.agentId);
          releaseCanvas = () => {
            server.unregisterCanvasAgent(args.agentId);
            wideBindAgents.delete(args.agentId);
          };
          const launchArgs = prepareCanvasMcpArgs({
            ...args,
            serverPath,
            port: server.port,
            token,
            sessionCapabilities: capabilities,
          });
          // Keep options before an explicit end-of-options marker and preserve its prompt.
          const separator = args.args.indexOf('--');
          const index = separator < 0 ? args.args.length : separator;
          args = {
            ...args,
            args: [...args.args.slice(0, index), ...launchArgs, ...args.args.slice(index)],
          };
          canvasTools = true;
        } catch (error) {
          // The token is revoked here, so drop the ownership claim and the config that named it.
          // The agent still starts, just without canvas tools, and nothing later would clear them.
          if (canvasOwners.get(args.agentId) === pending) canvasOwners.delete(args.agentId);
          releaseCanvas?.();
          releaseCanvas = undefined;
          removeCanvasConfig(args.agentId);
          try {
            assertPendingSpawn();
          } catch (cancelled) {
            // The kill arrived while the transport was starting; nothing will register on it.
            await transport.stopIfIdle();
            throw cancelled;
          }
          console.warn('Canvas MCP unavailable; starting the agent without canvas tools:', error);
        }
      }
      assertPendingSpawn();
      releaseAdmission?.assertAllowed();
      try {
        await spawnAgent(notify, canvasTools ? { ...args, canvasTools: true } : args, () => {
          assertPendingSpawn();
          releaseAdmission?.assertAllowed();
        });
      } catch (error) {
        // No PTY exit will ever arrive for this agent, so this is the last chance to revoke.
        // Skip only when a same-id restart has since minted its own token over ours: tearing
        // down then would strand it. A kill leaves nobody behind, and we must still clean up.
        if (canvasOwners.get(args.agentId) === pending) {
          canvasOwners.delete(args.agentId);
          releaseCanvas?.();
          removeCanvasConfig(args.agentId);
        }
        throw error;
      }
      if (!args.isShell && args.cwd) {
        try {
          startPlanWatcher(notify, args.taskId, args.cwd);
        } catch (err) {
          console.warn('Failed to start plan watcher:', err);
        }
      }
      const session = transport
        .current()
        ?.getSessionAgents()
        .find((item) => item.agentId === args.agentId);
      return {
        canvasTools,
        sessionInstanceId: session?.sessionInstanceId,
        capabilities: session?.capabilities,
      };
    } catch (error) {
      if (canvasOwners.get(args.agentId) === pending) {
        canvasOwners.delete(args.agentId);
        transport.current()?.unregisterCanvasAgent(args.agentId);
        wideBindAgents.delete(args.agentId);
        removeCanvasConfig(args.agentId);
        delegation.expireMessages();
      }
      throw error;
    } finally {
      releaseAdmission?.();
      if (pendingSpawns.get(args.agentId) === pending) pendingSpawns.delete(args.agentId);
    }
  });
  ipcMain.handle(IPC.WriteToAgent, (_e, args) => {
    assertString(args.agentId, 'agentId');
    assertString(args.data, 'data');
    if (args.automation === true && !delegation.isOrchestrationEnabled()) {
      throw new Error('Agent orchestration is disabled');
    }
    if (args.taskId !== undefined) {
      assertString(args.taskId, 'taskId');
      if (mcp.coordinator()?.isAutomationWriteInFlight(args.taskId)) return false;
    }
    if (args.documentPrompt === true) {
      assertString(args.taskId, 'taskId');
      return writeDocumentPrompt(
        args.taskId,
        args.agentId,
        args.data,
        () => mcp.coordinator()?.isAutomationWriteInFlight(args.taskId) ?? false,
      );
    }
    return writeToAgent(args.agentId, args.data, args.stopOnQuestion === true);
  });
  registerAttentionHandlers(
    win,
    (taskId) => mcp.coordinator()?.isAutomationWriteInFlight(taskId) ?? false,
  );
  ipcMain.handle(IPC.ResizeAgent, (_e, args) => {
    assertString(args.agentId, 'agentId');
    assertInt(args.cols, 'cols');
    assertInt(args.rows, 'rows');
    return resizeAgent(args.agentId, args.cols, args.rows);
  });
  ipcMain.handle(IPC.PauseAgent, (_e, args) => {
    assertString(args.agentId, 'agentId');
    return pauseAgent(args.agentId);
  });
  ipcMain.handle(IPC.ResumeAgent, (_e, args) => {
    assertString(args.agentId, 'agentId');
    return resumeAgent(args.agentId);
  });
  ipcMain.handle(IPC.KillAgent, (_e, args) => {
    assertString(args.agentId, 'agentId');
    pendingSpawns.delete(args.agentId);
    return killAgent(args.agentId);
  });
  ipcMain.handle(IPC.CountRunningAgents, () => countRunningAgents());
  ipcMain.handle(IPC.ListBusyShellIds, () => listBusyShellIds());
  ipcMain.handle(IPC.ListRunningAgentIds, () => listRunningAgentIds());
  ipcMain.handle(IPC.KillAllAgents, () => {
    pendingSpawns.clear();
    return killAllAgents();
  });

  // --- Agent commands ---
  ipcMain.handle(IPC.ListAgents, () => listAgents());
  ipcMain.handle(IPC.CheckDockerAvailable, () => isDockerAvailable());
  ipcMain.handle(IPC.CheckDockerImageExists, (_e, args) => {
    assertString(args.image, 'image');
    const dockerfilePath = getOptionalDockerfilePath(args.dockerfilePath);
    return dockerImageExists(args.image, dockerfilePath ? { dockerfilePath } : undefined);
  });
  ipcMain.handle(IPC.BuildDockerImage, (_e, args) => {
    assertString(args.onOutputChannel, 'onOutputChannel');
    const dockerfilePath = getOptionalDockerfilePath(args.dockerfilePath);
    const buildContext = getOptionalBuildContext(args.buildContext);
    const imageTag = getOptionalImageTag(args.imageTag);
    return buildDockerImage(
      notify,
      args.onOutputChannel,
      dockerfilePath || buildContext || imageTag
        ? { dockerfilePath, buildContext, imageTag }
        : undefined,
    );
  });
  ipcMain.handle(IPC.ResolveProjectDockerfile, (_e, args) => {
    validatePath(args.projectRoot, 'projectRoot');
    const dockerfilePath = resolveProjectDockerfile(args.projectRoot);
    if (!dockerfilePath) return null;
    return {
      dockerfilePath,
      imageTag: projectImageTag(dockerfilePath),
      buildContext: args.projectRoot,
    };
  });
  ipcMain.handle(IPC.ReadCheckSources, (_e, args) => {
    validatePath(args.projectRoot, 'projectRoot');
    return readCheckSources(args.projectRoot);
  });

  // --- Task commands ---
  ipcMain.handle(IPC.CreateTask, async (_e, args) => {
    assertString(args.name, 'name');
    validatePath(args.projectRoot, 'projectRoot');
    assertStringArray(args.symlinkDirs, 'symlinkDirs');
    if (args.copyDirs !== undefined) assertStringArray(args.copyDirs, 'copyDirs');
    assertOptionalString(args.branchPrefix, 'branchPrefix');
    assertOptionalString(args.baseBranch, 'baseBranch');
    assertOptionalBoolean(args.startFromLocalBase, 'startFromLocalBase');
    const baseBranch = args.baseBranch || undefined;
    if (baseBranch) validateBranchName(baseBranch, 'baseBranch');
    const startPoint = await taskStartPoint(
      args.projectRoot,
      baseBranch,
      args.startFromLocalBase === true,
    );
    const result = createTask(
      args.name,
      args.projectRoot,
      args.symlinkDirs,
      args.branchPrefix ?? 'task',
      baseBranch,
      startPoint,
      args.copyDirs ?? [],
    );
    result
      .then((r: { id: string }) => taskNames.set(r.id, args.name))
      .catch((err: unknown) => {
        logWarn('tasks', 'createTask resolution failed', { err: errMessage(err) });
      });
    return result;
  });
  ipcMain.handle(IPC.CreatePrTask, (_e, args) => {
    assertString(args.name, 'name');
    validatePath(args.projectRoot, 'projectRoot');
    assertStringArray(args.symlinkDirs, 'symlinkDirs');
    if (args.copyDirs !== undefined) assertStringArray(args.copyDirs, 'copyDirs');
    assertOptionalString(args.branchPrefix, 'branchPrefix');
    if (!Number.isInteger(args.prNumber) || args.prNumber <= 0) {
      throw new Error('prNumber must be a positive integer');
    }
    const result = createPrTask(
      args.projectRoot,
      args.prNumber,
      args.symlinkDirs,
      args.branchPrefix ?? 'task',
      args.copyDirs ?? [],
    );
    result
      .then((r: { id: string }) => taskNames.set(r.id, args.name))
      .catch((err: unknown) => {
        logWarn('tasks', 'createPrTask resolution failed', { err: errMessage(err) });
      });
    return result;
  });
  ipcMain.handle(IPC.DeleteTask, async (_e, args) => {
    assertStringArray(args.agentIds, 'agentIds');
    validatePath(args.projectRoot, 'projectRoot');
    validateBranchName(args.branchName, 'branchName');
    assertBoolean(args.deleteBranch, 'deleteBranch');
    assertOptionalString(args.taskId, 'taskId');
    // Validated before anything is killed or removed.
    const teardownScript = optionalWorktreeScript(args.teardownScript, 'teardownScript');
    const mergedHead =
      args.mergedHead === undefined ? undefined : fullCommitArg(args, 'mergedHead');
    const shown = optionalShownWork(args);
    if (args.taskId) consults.closeTask(args.taskId);
    const authority = args.taskId ? delegation.getTask(args.taskId) : undefined;
    if (authority?.delegationParent || authority?.coordinatorMode) {
      // It started children during the merge; only a close detaches them.
      if (mergedHead) return { kept: ['It has sub-tasks. Close it to detach them.'] };
      return delegation.closeParent(authority.taskId, args.deleteBranch);
    }
    // A parent has returned above: closeParent stops its runs, unless closing is refused.
    if (args.taskId) cancelTaskRuns(verificationRunner, args.taskId);
    for (const agentId of args.agentIds) pendingSpawns.delete(agentId);
    const result = await deleteTask({
      taskId: args.taskId,
      agentIds: args.agentIds,
      branchName: args.branchName,
      deleteBranch: args.deleteBranch,
      projectRoot: args.projectRoot,
      worktreePath: optionalWorktreePath(args),
      teardownScript,
      teardownEnv: teardownScript ? projectAgentEnv(args.projectId) : undefined,
      mergedHead,
      shown,
    });
    // A task whose worktree is still there stays, to be closed again.
    if (args.taskId && !result.kept && !result.removalWarning) delegation.unregister(args.taskId);
    return result;
  });

  // --- Git commands ---
  ipcMain.handle(IPC.GetChangedFiles, (_e, args) => {
    const worktreePath = worktreePathArg(args);
    return getChangedFilesWithNested(worktreePath, optionalBaseBranch(args));
  });
  ipcMain.handle(IPC.GetChangedFilesFromBranch, (_e, args) => {
    const projectRoot = projectRootArg(args);
    const branchName = branchNameArg(args);
    return getChangedFilesFromBranch(projectRoot, branchName, optionalBaseBranch(args));
  });
  ipcMain.handle(IPC.GetAllFileDiffs, (_e, args) => {
    const worktreePath = worktreePathArg(args);
    return getAllFileDiffsWithNested(worktreePath, optionalBaseBranch(args));
  });
  ipcMain.handle(IPC.GetUncommittedChangedFiles, (_e, args) => {
    return getUncommittedChangedFilesWithNested(worktreePathArg(args), args.forCommit === true);
  });
  ipcMain.handle(IPC.GetAllFileDiffsFromBranch, (_e, args) => {
    const projectRoot = projectRootArg(args);
    const branchName = branchNameArg(args);
    return getAllFileDiffsFromBranch(projectRoot, branchName, optionalBaseBranch(args));
  });
  ipcMain.handle(IPC.ReadDiffSource, (_e, args) => {
    const worktreePath = worktreePathArg(args);
    assertString(args.filePath, 'filePath');
    return readDiffSource(worktreePath, args.filePath);
  });
  ipcMain.handle(IPC.GetFileDiff, (_e, args) => {
    const worktreePath = worktreePathArg(args);
    validateRelativePath(args.filePath, 'filePath');
    return getFileDiffWithNested(worktreePath, args.filePath, optionalBaseBranch(args));
  });
  ipcMain.handle(IPC.GetFileDiffFromBranch, (_e, args) => {
    const projectRoot = projectRootArg(args);
    const branchName = branchNameArg(args);
    validateRelativePath(args.filePath, 'filePath');
    return getFileDiffFromBranch(projectRoot, branchName, args.filePath, optionalBaseBranch(args));
  });
  ipcMain.handle(IPC.GetGitignoredDirs, (_e, args) => {
    return getSymlinkCandidates(projectRootArg(args));
  });
  ipcMain.handle(IPC.ListImportableWorktrees, (_e, args) => {
    return listImportableWorktrees(projectRootArg(args));
  });
  ipcMain.handle(IPC.GetBranchWorktreePath, (_e, args) => {
    return getBranchWorktreePath(projectRootArg(args), branchNameArg(args));
  });
  ipcMain.handle(IPC.GetWorktreeStatus, (_e, args) => {
    const worktreePath = worktreePathArg(args);
    return getWorktreeStatus(
      worktreePath,
      optionalBaseBranch(args),
      args.forTaskClose === true,
      args.taskBranch ? validateBranchName(args.taskBranch, 'taskBranch') : undefined,
    );
  });
  ipcMain.handle(IPC.CommitAll, (_e, args) => {
    const worktreePath = worktreePathArg(args);
    assertString(args.message, 'message');
    if (args.shownPaths !== undefined) assertStringArray(args.shownPaths, 'shownPaths');
    return commitAll(worktreePath, args.message, args.shownPaths);
  });
  ipcMain.handle(IPC.DiscardUncommitted, (_e, args) => {
    return discardUncommitted(worktreePathArg(args));
  });
  ipcMain.handle(IPC.CheckMergeStatus, (_e, args) => {
    const worktreePath = worktreePathArg(args);
    const projectRoot = args.projectRoot ? projectRootArg(args) : undefined;
    return checkMergeStatus(worktreePath, optionalBaseBranch(args), projectRoot);
  });
  ipcMain.handle(IPC.GetMergeImpact, (_e, args) => {
    const projectRoot = projectRootArg(args);
    const branch = branchNameArg(args);
    const base = validateBranchName(args.baseBranch, 'baseBranch');
    assertOptionalBoolean(args.viaPullRequest, 'viaPullRequest');
    if (!Array.isArray(args.candidates)) throw new Error('candidates must be an array');
    if (args.candidates.length > MAX_MERGE_IMPACT_CANDIDATES) {
      throw new Error(`candidates has more than ${MAX_MERGE_IMPACT_CANDIDATES} entries`);
    }
    const candidates = (args.candidates as unknown[]).map((raw, i) => {
      if (!raw || typeof raw !== 'object') throw new Error(`candidates[${i}] must be an object`);
      const candidate = raw as IpcArgs;
      assertString(candidate.taskId, `candidates[${i}].taskId`);
      const worktreePath = optionalWorktreePath(candidate);
      // One unusual branch name, which git may accept, leaves only that task unchecked.
      try {
        const branch = validateBranchName(candidate.branch, `candidates[${i}].branch`);
        return { taskId: candidate.taskId, branch, worktreePath };
      } catch {
        return {
          taskId: candidate.taskId,
          branch: '',
          unusable: 'its branch name could not be used',
        };
      }
    });
    return getMergeImpact({
      projectRoot,
      branch,
      base,
      viaPullRequest: args.viaPullRequest === true,
      candidates,
    });
  });
  ipcMain.handle(IPC.MergeTask, async (_e, args) => {
    const projectRoot = projectRootArg(args);
    const branchName = branchNameArg(args);
    assertBoolean(args.squash, 'squash');
    assertOptionalString(args.message, 'message');
    assertOptionalBoolean(args.cleanup, 'cleanup');
    assertOptionalBoolean(args.allowDirtyTarget, 'allowDirtyTarget');
    // Removing the worktree is a request of its own (DeleteTask), sent once the merge
    // has landed; asked for here, it is refused up front where it could not follow.
    const cleanup = args.cleanup ?? false;
    await delegation.assertDirectMergeAllowed(projectRoot, branchName, cleanup);
    const approved =
      args.expectedHead === undefined ? undefined : { head: fullCommitArg(args, 'expectedHead') };
    return mergeTask(
      projectRoot,
      branchName,
      args.squash,
      args.message ?? null,
      cleanup,
      optionalBaseBranch(args),
      optionalWorktreePath(args),
      undefined,
      args.allowDirtyTarget ?? false,
      { shown: optionalShownWork(args) },
      {
        approved,
        // The merge already happened; failing to tell the parent must not report it as failed.
        onLanded: (landed) =>
          delegation
            .recordDirectMerge(projectRoot, branchName, landed)
            .catch((err: unknown) => logWarn('mcp', `Could not record merge: ${errMessage(err)}`)),
      },
    );
  });
  // Also stops an update of the task's branch from its base. False when neither has begun.
  ipcMain.handle(IPC.CancelMerge, (_e, args) => {
    return cancelGitOperations(worktreePathArg(args));
  });
  ipcMain.handle(IPC.GetBranchLog, (_e, args) => {
    const worktreePath = worktreePathArg(args);
    return getBranchLog(worktreePath, optionalBaseBranch(args));
  });
  ipcMain.handle(IPC.GetBranchCommits, (_e, args) => {
    const worktreePath = worktreePathArg(args);
    if (args.withBody === true)
      return getBranchCommitMessages(worktreePath, optionalBaseBranch(args));
    const recentFallback =
      typeof args.recentFallback === 'number' && args.recentFallback > 0
        ? args.recentFallback
        : undefined;
    return getBranchCommits(worktreePath, optionalBaseBranch(args), recentFallback);
  });
  ipcMain.handle(IPC.GetCommitChangedFiles, (_e, args) => {
    const worktreePath = worktreePathArg(args);
    validateCommitHash(args.commitHash, 'commitHash');
    return getCommitChangedFiles(worktreePath, args.commitHash);
  });
  ipcMain.handle(IPC.GetCommitDiffs, (_e, args) => {
    const worktreePath = worktreePathArg(args);
    validateCommitHash(args.commitHash, 'commitHash');
    return getCommitDiffs(worktreePath, args.commitHash);
  });
  ipcMain.handle(IPC.GetUncommittedFileDiffs, (_e, args) => {
    return getUncommittedFileDiffsWithNested(worktreePathArg(args));
  });
  ipcMain.handle(IPC.GetNestedRepos, (_e, args) => {
    return findNestedRepos(worktreePathArg(args));
  });
  ipcMain.handle(IPC.GetNestedWork, (_e, args) => {
    return findNestedWork(worktreePathArg(args));
  });
  ipcMain.handle(IPC.GetExtraFolderChanges, (_e, args) => {
    return getExtraFolderChanges(absolutePathArg(args, 'folder'));
  });
  ipcMain.handle(IPC.GetCoverageSummary, async (_e, args) => {
    validatePath(args.repoRoot, 'repoRoot');
    assertOptionalString(args.reportPath, 'reportPath');
    const reportPath = args.reportPath?.trim() || undefined;
    if (reportPath) validateRelativePath(reportPath, 'reportPath');
    assertOptionalString(args.knownRevision, 'knownRevision');
    const summary = await readCoverageSummary(args.repoRoot, reportPath);
    return summary?.revision && summary.revision === args.knownRevision ? 'unchanged' : summary;
  });
  ipcMain.handle(IPC.ListSessions, (_e, args) => {
    validatePath(args.cwd, 'cwd');
    return listSessionsForCwd(args.cwd);
  });
  ipcMain.handle(IPC.PushTask, (_e, args) => {
    const projectRoot = projectRootArg(args);
    const branchName = branchNameArg(args);
    assertString(args.onOutput?.__CHANNEL_ID__, 'channelId');
    return pushTask(notify, projectRoot, branchName, args.onOutput.__CHANNEL_ID__);
  });
  ipcMain.handle(IPC.RebaseTask, (_e, args) => {
    const worktreePath = worktreePathArg(args);
    return rebaseTask(worktreePath, optionalBaseBranch(args));
  });
  ipcMain.handle(IPC.MergeBaseIntoTask, (_e, args) => {
    const worktreePath = worktreePathArg(args);
    return mergeBaseIntoTask(worktreePath, optionalBaseBranch(args));
  });
  ipcMain.handle(IPC.ResetBaseToUpstream, (_e, args) => {
    const projectRoot = projectRootArg(args);
    const baseBranch = validateBranchName(args.baseBranch, 'baseBranch');
    return resetBaseToUpstream(projectRoot, baseBranch, fullCommitArg(args, 'expectedHead'));
  });
  ipcMain.handle(IPC.GetMainBranch, (_e, args) => {
    return getMainBranch(projectRootArg(args));
  });
  ipcMain.handle(IPC.GetCurrentBranch, (_e, args) => {
    return getCurrentBranch(projectRootArg(args));
  });
  ipcMain.handle(IPC.CheckoutBranch, (_e, args) => {
    const projectRoot = projectRootArg(args);
    const branchName = branchNameArg(args);
    return checkoutBranch(projectRoot, branchName);
  });
  ipcMain.handle(IPC.CheckIsGitRepo, (_e, args) => {
    validatePath(args.path, 'path');
    return isGitRepo(args.path);
  });
  ipcMain.handle(IPC.GetBranches, (_e, args) => {
    return getBranches(projectRootArg(args));
  });

  // --- Persistence ---
  // Extract task names from persisted state so the remote server can
  // show them (taskNames is only populated on CreateTask otherwise).
  function syncTaskNamesFromJson(json: string): void {
    try {
      const state = JSON.parse(json) as {
        tasks?: Record<string, { id: string; name: string }>;
        coordinatorNotificationDelayMs?: unknown;
        maxIndependentTasksPerCreator?: unknown;
        keepCommitTimes?: unknown;
      };
      if (state.tasks) {
        for (const t of Object.values(state.tasks)) {
          if (t.id && t.name) taskNames.set(t.id, t.name);
        }
      }
      const delay = state.coordinatorNotificationDelayMs;
      if (typeof delay === 'number' && Number.isFinite(delay)) {
        mcp.coordinator()?.setNotificationDelayMs(delay);
      }
      const independentLimit = state.maxIndependentTasksPerCreator;
      delegation.setMaxIndependentPerCreator(
        typeof independentLimit === 'number' ? independentLimit : Number.NaN,
      );
      setKeepCommitTimes(state.keepCommitTimes === true);
    } catch (e) {
      console.warn('Ignoring malformed saved state:', e);
    }
  }
  ipcMain.handle(IPC.SaveAppState, (_e, args) => {
    assertString(args.json, 'json');
    const json = delegation.normalizeState(args.json);
    syncTaskNamesFromJson(json);
    saveAppState(json);
    settleWorktreeIntents(json);
  });
  ipcMain.handle(IPC.LoadAppState, () => {
    const json = loadAppState();
    if (json) syncTaskNamesFromJson(json);
    return json;
  });
  ipcMain.handle(IPC.LoadCustomThemes, () => loadCustomThemeFiles());
  ipcMain.handle(IPC.SaveCustomTheme, (_e, args) => {
    assertString(args.id, 'id');
    assertString(args.css, 'css');
    if (!/^[a-zA-Z0-9_-]+$/.test(args.id)) throw new Error('Invalid theme id');
    saveCustomThemeFile(args.id, args.css);
  });
  ipcMain.handle(IPC.DeleteCustomTheme, (_e, args) => {
    assertString(args.id, 'id');
    if (!/^[a-zA-Z0-9_-]+$/.test(args.id)) throw new Error('Invalid theme id');
    deleteCustomThemeFile(args.id);
  });

  // --- Keybindings ---
  ipcMain.handle(IPC.LoadKeybindings, () => {
    return loadKeybindings(getUserDataDir());
  });

  ipcMain.handle(IPC.SaveKeybindings, (_e, args) => {
    assertString(args?.json, 'json');
    saveKeybindings(getUserDataDir(), args.json);
  });

  ipcMain.handle(IPC.CheckPathExists, (_e, args) => {
    assertString(args.path, 'path');
    // Terminal links check ~/ paths too.
    const filePath = expandHome(args.path);
    validatePath(filePath, 'path');
    return fs.existsSync(filePath);
  });

  // --- Plan watcher cleanup ---
  ipcMain.handle(IPC.StopPlanWatcher, (_e, args) => {
    assertString(args.taskId, 'taskId');
    stopPlanWatcher(args.taskId);
  });

  // --- Plan content (one-shot read) ---
  ipcMain.handle(IPC.ReadPlanContent, (_e, args) => {
    validatePath(args.worktreePath, 'worktreePath');
    const fileName = typeof args.fileName === 'string' ? args.fileName : undefined;
    if (fileName) validateRelativePath(fileName, 'fileName');
    return readPlanForWorktree(args.worktreePath, fileName);
  });

  // --- PR CI status watcher ---
  initPrChecks(win);
  ipcMain.handle(IPC.StartPrChecksWatcher, (_e, args) => {
    assertString(args.taskId, 'taskId');
    assertString(args.prUrl, 'prUrl');
    assertString(args.taskName, 'taskName');
    assertString(args.watchId, 'watchId');
    if (!isPrUrl(args.prUrl)) return; // defense in depth — also re-checked downstream
    const branch = args.branch ?? null;
    if (branch !== null) {
      validatePath(branch.worktreePath, 'branch.worktreePath');
      validateBranchName(branch.branchName, 'branch.branchName');
    }
    startPrChecksWatcher({
      taskId: args.taskId,
      prUrl: args.prUrl,
      taskName: args.taskName,
      watchId: args.watchId,
      babysit: args.babysit === true,
      branch: branch && { worktreePath: branch.worktreePath, branchName: branch.branchName },
    });
  });
  ipcMain.handle(IPC.StopPrChecksWatcher, (_e, args) => {
    assertString(args.watchId, 'watchId');
    stopPrChecksWatcher(args.watchId);
  });
  ipcMain.handle(IPC.DetectPrForBranch, (_e, args) => {
    validatePath(args.worktreePath, 'worktreePath');
    validateBranchName(args.branchName, 'branchName');
    assertOptionalString(args.printedPrUrl, 'printedPrUrl');
    // Only compared to branch names, never passed to git.
    assertOptionalString(args.baseBranch, 'baseBranch');
    return detectTaskPrs(args.worktreePath, args.branchName, {
      printedPrUrl: args.printedPrUrl || undefined,
      baseBranch: args.baseBranch || undefined,
    }).catch((err: unknown) => {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (isGhMissingError(err)) {
        return { url: null, unavailable: 'missing' };
      }
      if (code === 'ENOENT') return { url: null };
      if (isGhAuthError(err)) {
        return { url: null, unavailable: 'auth' };
      }
      console.warn('[pr-checks] branch PR detection failed:', (err as Error)?.message ?? err);
      // Unlisted, not PR-less: Finish then asks before merging locally.
      return { url: null, failedRepos: ['.'] };
    });
  });
  ipcMain.handle(IPC.RefreshPrChecksWatcher, (_e, args) => {
    assertString(args.taskId, 'taskId');
    assertBoolean(args.pushed, 'pushed');
    refreshPrChecksWatcher(args.taskId, args.pushed);
  });

  // --- Local ESLint quality findings ---
  ipcMain.handle(IPC.GetEslintQualityFindings, (_e, args) => {
    validatePath(args.worktreePath, 'worktreePath');
    assertStringArray(args.filePaths, 'filePaths');
    for (const filePath of args.filePaths) validateRelativePath(filePath, 'filePath');
    return loadEslintQualityFindings(args.worktreePath, args.filePaths);
  });

  // --- Project verify command ---
  ipcMain.handle(IPC.RunTaskVerification, (_e, args) => {
    assertString(args.taskId, 'taskId');
    const worktreePath = worktreePathArg(args);
    validateVerifyCommand(args.command);
    assertOptionalString(args.branchName, 'branchName');
    assertString(args.onOutput?.__CHANNEL_ID__, 'channelId');
    assertOptionalString(args.onStart?.__CHANNEL_ID__, 'onStart channelId');
    assertOptionalBoolean(args.checkSuite, 'checkSuite');
    if (args.checkSuite) assertString(args.checkId, 'checkId');
    assertOptionalString(args.expectedHeadSha, 'expectedHeadSha');
    assertOptionalBoolean(args.lowPriority, 'lowPriority');
    const channel = `channel:${args.onOutput.__CHANNEL_ID__}`;
    const startChannel = args.onStart && `channel:${args.onStart.__CHANNEL_ID__}`;
    if (mcp.coordinator()?.isTaskClosing(args.taskId)) return closingVerificationRun(args.command);
    return verificationRunner.start({
      // Check-suite checks have their own keys so they never cancel a manual run.
      key: args.checkSuite ? suiteRunKey(args.taskId, args.checkId) : args.taskId,
      taskId: args.taskId,
      expectedHeadSha: args.expectedHeadSha,
      lowPriority: args.lowPriority === true,
      worktreePath,
      command: args.command,
      env: buildVerifyEnv({ taskId: args.taskId, branchName: args.branchName, worktreePath }),
      onOutput: (chunk) => {
        if (!win.isDestroyed()) win.webContents.send(channel, chunk);
      },
      onStart: (startedAt) => {
        if (startChannel && !win.isDestroyed()) win.webContents.send(startChannel, startedAt);
      },
    });
  });
  ipcMain.handle(IPC.RunCardCheck, (_e, args) => {
    assertString(args.taskId, 'taskId');
    if (
      typeof args.cardId !== 'string' ||
      args.cardId.length > 40 ||
      !CARD_ID_PATTERN.test(args.cardId)
    )
      throw new Error('cardId must be a card id');
    const worktreePath = worktreePathArg(args);
    validateVerifyCommand(args.command);
    if (args.mode !== 'exit-code' && args.mode !== 'json')
      throw new Error('mode must be exit-code or json');
    assertOptionalString(args.branchName, 'branchName');
    const baseBranch = optionalBaseBranch(args);
    assertString(args.diff, 'diff');
    assertOptionalString(args.taskName, 'taskName');
    assertOptionalString(args.previous, 'previous');
    assertOptionalBoolean(args.askedByUser, 'askedByUser');
    assertOptionalString(args.onStart?.__CHANNEL_ID__, 'onStart channelId');
    if ((args.taskName?.length ?? 0) > 500) throw new Error('taskName too long');
    if ((args.previous?.length ?? 0) > CARD_PUBLISH_MAX_BYTES)
      throw new Error('previous too large');
    // The check runs on this computer. In a folder a Docker agent writes it runs
    // only when the user asks, whatever the renderer believes about the task.
    if (args.askedByUser !== true && sandboxedWorktreeOf(worktreePath) !== null)
      throw new Error("A Docker task's checks run only when you ask for them.");
    const startChannel = args.onStart && `channel:${args.onStart.__CHANNEL_ID__}`;
    if (mcp.coordinator()?.isTaskClosing(args.taskId))
      return { run: closingVerificationRun(args.command) };
    return runCardCheck(verificationRunner, {
      key: cardRunKey(args.taskId, args.cardId),
      taskId: args.taskId,
      worktreePath,
      command: args.command,
      mode: args.mode,
      env: {
        ...buildVerifyEnv({ taskId: args.taskId, branchName: args.branchName, worktreePath }),
        PC_TASK_NAME: args.taskName ?? '',
        PC_BASE_BRANCH: baseBranch ?? '',
      },
      previous: args.previous,
      diff: args.diff,
      onStart: (startedAt) => {
        if (startChannel && !win.isDestroyed()) win.webContents.send(startChannel, startedAt);
      },
    });
  });
  // A Project chat schedule's change check, in the project root.
  ipcMain.handle(IPC.RunScheduleCheck, (_e, args) => runScheduleCheck(args));
  ipcMain.handle(IPC.CancelTaskVerification, (_e, args) => {
    assertString(args.taskId, 'taskId');
    assertOptionalBoolean(args.checkSuite, 'checkSuite');
    assertOptionalString(args.checkId, 'checkId');
    if (!args.checkSuite) return verificationRunner.cancel(args.taskId);
    // Without a check id, Stop and Rebuild cancel every suite check of the task.
    return args.checkId
      ? verificationRunner.cancel(suiteRunKey(args.taskId, args.checkId))
      : verificationRunner.cancelPrefix(suiteKeyPrefix(args.taskId));
  });
  ipcMain.handle(IPC.GetChangeScan, (_e, args) => {
    const worktreePath = worktreePathArg(args);
    if (args.baseBranch !== undefined) validateBranchName(args.baseBranch, 'baseBranch');
    return scanChange(worktreePath, args.baseBranch);
  });

  // --- Task-scoped reasoning reports ---
  const reasoningArgs = (args: IpcArgs): [string, string, string] => {
    assertString(args.worktreePath, 'worktreePath');
    assertString(args.taskId, 'taskId');
    assertString(args.agentId, 'agentId');
    return [args.worktreePath, args.taskId, args.agentId];
  };
  ipcMain.handle(IPC.ReadReasoningFeed, (_e, args) => {
    const [worktreePath, taskId, agentId] = reasoningArgs(args);
    assertOptionalString(args.knownStamp, 'knownStamp');
    return readReasoningFeed({ worktreePath, taskId, agentId }, args.knownStamp);
  });
  ipcMain.handle(IPC.RemoveReasoningFeeds, (_e, args) => {
    assertString(args.worktreePath, 'worktreePath');
    assertString(args.taskId, 'taskId');
    removeReasoningFeeds(args.worktreePath, args.taskId);
  });
  ipcMain.handle(IPC.PrepareReasoningFeed, (_e, args) => {
    return prepareReasoningFeed(...reasoningArgs(args));
  });
  ipcMain.handle(IPC.AppendReasoningUpdate, (_e, args) => {
    return appendReasoningUpdate(...reasoningArgs(args), args.update);
  });
  ipcMain.handle(IPC.CommitReasoningEdit, (_e, args) => {
    return appendReasoningUpdate(...reasoningArgs(args), args.update, 'user');
  });

  // --- Ask about code ---
  ipcMain.handle(IPC.SetProjectAgentEnv, (_e, args) => {
    assertString(args.projectId, 'projectId');
    setProjectAgentEnv(args.projectId, args.env);
  });

  ipcMain.handle(IPC.SetProjectWorktreeSettings, (_e, args) => {
    assertString(args.projectId, 'projectId');
    setProjectWorktreeSettings(args.projectId, args);
  });

  // A project's suspend or resume script, run headless in the worktree of a
  // task being minimized or restored. The renderer does not wait on it to
  // change the layout; a failure comes back as a warning to show.
  ipcMain.handle(IPC.RunWorktreeLifecycleScript, async (_e, args) => {
    if (args.kind !== 'suspend' && args.kind !== 'resume')
      throw new Error('kind must be "suspend" or "resume"');
    const projectRoot = projectRootArg(args);
    const worktreePath = worktreePathArg(args);
    const branchName = args.branchName ? branchNameArg(args) : undefined;
    assertOptionalString(args.projectId, 'projectId');
    assertOptionalString(args.taskId, 'taskId');
    validateWorktreeScript(args.script, 'script');
    const result = await runWorktreeScript({
      worktreePath,
      projectRoot,
      script: args.script,
      taskId: args.taskId,
      env: {
        ...projectAgentEnv(args.projectId),
        ...buildWorktreeScriptEnv({ projectRoot, worktreePath, branchName }),
      },
    });
    const warning = describeWorktreeScriptFailure(
      args.kind === 'suspend' ? 'Suspend' : 'Resume',
      result,
    );
    return warning ? { warning } : {};
  });

  ipcMain.handle(IPC.SetMinimaxApiKey, (_e, args) => {
    assertString(args.key, 'key');
    setMinimaxApiKey(args.key);
  });

  ipcMain.handle(IPC.AskAboutCode, (_e, args) => {
    // A consult runs only through the consult service, which owns its caps and notice.
    if (
      args.purpose !== undefined &&
      (!isStructuredPurpose(args.purpose) || args.purpose === 'consult')
    )
      throw new Error('Invalid code Q&A purpose');
    assertString(args.requestId, 'requestId');
    assertString(args.prompt, 'prompt');
    assertString(args.onOutput?.__CHANNEL_ID__, 'channelId');
    // Resource samples are app-wide and need no repository context.
    const cwd = args.purpose === 'resources' ? path.dirname(process.execPath) : args.cwd;
    validatePath(cwd, 'cwd');
    const provider = askCodeProvider(args.provider);
    // Validate provider-specific model values before they reach a CLI or API backend.
    if (args.model !== undefined && !isAskCodeModel(provider, args.model))
      throw new Error('Invalid code Q&A model');
    if (args.effort !== undefined && !isAskCodeEffort(provider, args.effort))
      throw new Error('Invalid code Q&A reasoning level');
    assertOptionalString(args.envFile, 'envFile');
    assertOptionalString(args.projectId, 'projectId');
    assertOptionalString(args.taskId, 'taskId');
    // A card asks on its own once the task's agents stop, and closing the task stops them.
    if (args.purpose === 'card' && args.taskId && mcp.coordinator()?.isTaskClosing(args.taskId))
      throw new Error(CLOSING_RUN_MESSAGE);
    askAboutCode(win, {
      purpose: args.purpose,
      requestId: args.requestId,
      channelId: args.onOutput.__CHANNEL_ID__,
      prompt: args.prompt,
      cwd,
      provider,
      model: args.model,
      effort: args.effort,
      envFile: args.envFile,
      projectId: args.projectId,
      taskId: args.taskId,
    });
  });

  ipcMain.handle(IPC.CancelAskAboutCode, (_e, args) => {
    assertString(args.requestId, 'requestId');
    cancelAskAboutCode(args.requestId);
  });

  ipcMain.handle(IPC.CaptureTaskScreens, (_e, args) => {
    assertString(args.taskId, 'taskId');
    validatePath(args.worktreePath, 'worktreePath');
    assertOptionalString(args.baseBranch, 'baseBranch');
    assertOptionalString(args.envFile, 'envFile');
    assertOptionalString(args.projectId, 'projectId');
    return captureTaskScreens({
      taskId: args.taskId,
      worktreePath: args.worktreePath,
      baseBranch: args.baseBranch,
      envFile: args.envFile,
      projectId: args.projectId,
      onStep: (step) => notify(IPC.TaskScreensProgress, { taskId: args.taskId, step }),
      onAsk: (commands) => notify(IPC.TaskScreensProgress, { taskId: args.taskId, commands }),
    });
  });

  ipcMain.handle(IPC.CancelTaskScreens, (_e, args) => {
    assertString(args.taskId, 'taskId');
    cancelTaskScreens(args.taskId);
  });

  ipcMain.handle(IPC.ApproveTaskScreens, (_e, args) => {
    assertString(args.taskId, 'taskId');
    assertString(args.after, 'after');
    assertOptionalString(args.before, 'before');
    approveTaskScreens(args.taskId, { after: args.after, before: args.before });
  });

  ipcMain.handle(IPC.ListCodexModels, () => listCodexModels());

  ipcMain.handle(IPC.ReadClaudeLaunchModel, (_e, args) => {
    assertString(args.command, 'command');
    validatePath(args.cwd, 'cwd');
    if (args.model !== undefined && !isChatModelId(args.model)) throw new Error('Invalid model');
    assertOptionalString(args.envFile, 'envFile');
    assertOptionalString(args.projectId, 'projectId');
    return readClaudeLaunchModel({
      command: args.command,
      cwd: args.cwd,
      model: args.model,
      envFile: args.envFile,
      projectId: args.projectId,
    });
  });

  registerDocumentHandlers(win);
  registerProjectDataHandlers(notifyMemoryChanged);
  registerVoiceHandlers(win);
  registerSuperProductivityHandlers();
  registerGitHubHandlers();

  // --- File links ---
  ipcMain.handle(IPC.OpenPath, async (_e, args) => {
    assertString(args.filePath, 'filePath');
    const filePath = expandHome(args.filePath);
    validatePath(filePath, 'filePath');
    // The default app would run these instead of showing them.
    const target = await defaultAppTarget(filePath);
    if ('refused' in target) throw new Error(target.refused);
    return shell.openPath(target.path);
  });

  ipcMain.handle(IPC.ReadFileText, async (_e, args) => {
    assertString(args.filePath, 'filePath');
    const filePath = expandHome(args.filePath);
    validatePath(filePath, 'filePath');
    if (!/\.(md|markdown)$/i.test(filePath)) {
      throw new Error('Only Markdown files can be read');
    }
    const stat = await fs.promises.stat(filePath);
    if (stat.size > 2 * 1024 * 1024) {
      throw new Error('File too large to preview (max 2 MB)');
    }
    return fs.promises.readFile(filePath, 'utf8');
  });

  ipcMain.handle(IPC.ReadImageFile, (_e, args) => {
    assertString(args.filePath, 'filePath');
    const filePath = expandHome(args.filePath);
    validatePath(filePath, 'filePath');
    return readImageDataUrl(filePath);
  });

  ipcMain.handle(IPC.ImageFileExists, (_e, args) => {
    assertString(args.filePath, 'filePath');
    const filePath = expandHome(args.filePath);
    validatePath(filePath, 'filePath');
    return imageFileExists(filePath);
  });

  ipcMain.handle(IPC.OpenHtmlPage, (_e, args) => {
    assertString(args.filePath, 'filePath');
    const filePath = expandHome(args.filePath);
    validatePath(filePath, 'filePath');
    return openHtmlPage(filePath);
  });

  ipcMain.handle(IPC.ListSiblingImages, (_e, args) => {
    assertString(args.filePath, 'filePath');
    const filePath = expandHome(args.filePath);
    validatePath(filePath, 'filePath');
    return listSiblingImageNames(filePath);
  });

  ipcMain.handle(IPC.ReadFileTourContext, (_e, args) => {
    validatePath(args.worktreePath, 'worktreePath');
    assertString(args.filePath, 'filePath');
    return readFileTourContext(args.worktreePath, args.filePath);
  });

  ipcMain.handle(IPC.VerifyTourCitations, (_e, args) => {
    validatePath(args.worktreePath, 'worktreePath');
    return verifyTourCitations(args.worktreePath, args.citations);
  });

  ipcMain.handle(IPC.SaveTourFile, (_e, args) => {
    validatePath(args.worktreePath, 'worktreePath');
    return saveTourFile(args.worktreePath, args);
  });

  // --- Kanban board (KANBAN.md at the project root) ---
  ipcMain.handle(IPC.ReadKanbanBoard, (_e, args) => readKanbanBoard(args?.projectRoot));
  ipcMain.handle(IPC.WriteKanbanBoard, (_e, args) =>
    writeKanbanBoard(args?.projectRoot, args?.content, args?.expected),
  );

  // Tours written outside any task; they save through SaveTourFile into this folder.
  ipcMain.handle(IPC.ListThinkingTours, () =>
    listThinkingTours(path.join(getUserDataDir(), 'thinking')),
  );

  // --- Clipboard ---
  ipcMain.handle(IPC.ResolveClipboardPaste, async () => {
    try {
      return await resolveClipboardPaste();
    } catch (e) {
      console.error('[clipboard] resolveClipboardPaste failed:', e);
      return { kind: 'empty' };
    }
  });

  // Save image bytes that were dropped from a source without a filesystem path
  // (e.g. <img> dragged from a browser). The renderer reads the dropped File as
  // an ArrayBuffer, base64-encodes it, and forwards it here so the CLI agent
  // can read the result. We require base64 (not Uint8Array / ArrayBuffer)
  // because the renderer's invoke() wrapper does a JSON.parse(JSON.stringify(args))
  // round-trip that destroys typed arrays.
  ipcMain.handle(IPC.SaveDroppedImage, async (_e, args) => {
    if (!args || typeof args !== 'object') throw new Error('invalid args');
    const { name, data } = args as { name?: unknown; data?: unknown };
    if (typeof data !== 'string') throw new Error('data must be a base64 string');
    const buf = Buffer.from(data, 'base64');
    const safeName = sanitizeDroppedName(typeof name === 'string' ? name : '');
    const filePath = path.join(os.tmpdir(), safeName);
    await fs.promises.writeFile(filePath, buf);
    return filePath;
  });

  // --- System ---
  ipcMain.handle(IPC.GetSystemFonts, () => getSystemMonospaceFonts());

  // --- Auto-update ---
  initAutoUpdater(win);
  ipcMain.handle(IPC.GetUpdateStatus, () => getUpdateStatus());
  ipcMain.handle(IPC.CheckForUpdates, () => checkForUpdates());
  ipcMain.handle(IPC.DownloadUpdate, () => downloadUpdate());
  ipcMain.handle(IPC.QuitAndInstallUpdate, () => quitAndInstallUpdate());
  // The quit still goes through the window's close prompt about running
  // terminals. shortcut: Electron cannot unregister a relaunch, so cancelling
  // that prompt, or keeping terminals in the background, leaves the next quit
  // relaunching too — clear a flag from the prompt's cancel path and relaunch
  // in `will-quit` if that surprises anyone.
  ipcMain.handle(IPC.RestartApp, () => {
    app.relaunch();
    app.quit();
  });

  // --- Notifications (fire-and-forget via ipcMain.on) ---
  const activeNotifications = new Set<Notification>();
  ipcMain.handle(IPC.ShowNotification, (_e, args) => {
    try {
      assertString(args.title, 'title');
      assertString(args.body, 'body');
      assertStringArray(args.taskIds, 'taskIds');
      const ctx = { title: args.title, body: args.body, taskIds: args.taskIds };
      const warnCtx = { taskIds: args.taskIds };
      logDebug('notification', 'show requested', ctx);
      if (!Notification.isSupported()) {
        logWarn('notification', 'native notifications are not supported', warnCtx);
        return { ok: false, reason: 'unsupported' };
      }
      const notification = new Notification({
        title: args.title,
        body: args.body,
      });
      activeNotifications.add(notification);
      const release = () => activeNotifications.delete(notification);
      notification.on('show', () => {
        logDebug('notification', 'show event', ctx);
      });
      notification.on('failed', (_event, error) => {
        release();
        logWarn('notification', 'show failed', { ...warnCtx, err: error });
        // Surface the failure to the renderer so the UI can inform the user.
        // NOTE: The `failed` event only fires on macOS starting in Electron 42
        // (UNNotification migration). On Electron 40 (current), this code path
        // is macOS-inert — it still fires on Windows. Once the project upgrades
        // past Electron 42, this will activate for unsigned macOS builds too.
        if (!win.isDestroyed()) {
          win.webContents.send(IPC.NotificationFailed, {
            error: typeof error === 'string' ? error : String(error),
            platform: process.platform,
          });
        }
      });
      notification.on('click', () => {
        release();
        if (!win.isDestroyed()) {
          win.show();
          win.focus();
          win.webContents.send(IPC.NotificationClicked, { taskIds: args.taskIds });
        }
      });
      notification.on('close', release);
      notification.show();
      logDebug('notification', 'show invoked', ctx);
      // On Linux, notifications may not auto-dismiss. Close after 30 seconds
      // to prevent accumulation in the notification tray.
      if (process.platform === 'linux') {
        setTimeout(() => {
          notification.close();
          release();
        }, 30_000);
      }
      return { ok: true, reason: 'show_invoked' };
    } catch (err) {
      logWarn('notification', 'show request failed', { err: errMessage(err) });
      return { ok: false, reason: 'error', err: errMessage(err) };
    }
  });

  // --- Window management ---
  ipcMain.handle(IPC.WindowIsFocused, () => win.isFocused());
  ipcMain.handle(IPC.WindowIsMaximized, () => win.isMaximized());
  ipcMain.handle(IPC.WindowMinimize, () => win.minimize());
  ipcMain.handle(IPC.WindowToggleMaximize, () => {
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.handle(IPC.WindowClose, () => win.close());
  ipcMain.handle(IPC.WindowForceClose, () => win.destroy());
  ipcMain.handle(IPC.WindowHide, () => win.hide());
  ipcMain.handle(IPC.WindowGetPosition, () => {
    const [x, y] = win.getPosition();
    return { x, y };
  });
  ipcMain.handle(IPC.WindowGetSize, () => {
    const [width, height] = win.getSize();
    return { width, height };
  });

  // --- Dialog ---
  ipcMain.handle(IPC.DialogConfirm, async (_e, args) => {
    const result = await dialog.showMessageBox(win, {
      type: args.kind === 'warning' ? 'warning' : 'question',
      title: args.title || 'Confirm',
      message: args.message,
      buttons: [args.okLabel || 'OK', args.cancelLabel || 'Cancel'],
      defaultId: 0,
      cancelId: 1,
    });
    return result.response === 0;
  });

  ipcMain.handle(IPC.DialogChoice, async (_e, args) => {
    const result = await dialog.showMessageBox(win, {
      type: args.kind === 'warning' ? 'warning' : 'question',
      title: args.title || 'Confirm',
      message: args.message,
      buttons: args.buttons,
      defaultId: args.defaultId ?? 0,
      cancelId: args.cancelId ?? args.buttons.length - 1,
    });
    return result.response;
  });

  // Since Electron 43 a dialog without defaultPath always opens in Downloads, so the
  // OS no longer restores the last-used folder; remember it ourselves.
  // shortcut: per-session only — persist it if users miss it across restarts.
  let lastDialogDir: string | undefined;
  ipcMain.handle(IPC.DialogOpen, async (_e, args) => {
    const properties: Array<'openDirectory' | 'openFile' | 'multiSelections'> = [];
    if (args?.directory) properties.push('openDirectory');
    else properties.push('openFile');
    if (args?.multiple) properties.push('multiSelections');
    // The formats the document workspace renders; see isDocument in documents/setup.ts.
    const filters = args?.documents
      ? [{ name: 'Documents', extensions: ['md', 'markdown', 'html', 'htm'] }]
      : undefined;
    const result = await dialog.showOpenDialog(win, {
      properties,
      defaultPath: lastDialogDir,
      filters,
    });
    if (result.canceled) return null;
    if (result.filePaths[0]) lastDialogDir = path.dirname(result.filePaths[0]);
    return args?.multiple ? result.filePaths : (result.filePaths[0] ?? null);
  });

  // --- Shell/Opener ---
  ipcMain.handle(IPC.ShellReveal, (_e, args) => {
    assertString(args.filePath, 'filePath');
    const filePath = expandHome(args.filePath);
    validatePath(filePath, 'filePath');
    shell.showItemInFolder(filePath);
  });

  ipcMain.handle(IPC.ShellOpenFile, async (_e, args) => {
    validatePath(args.worktreePath, 'worktreePath');
    validateRelativePath(args.filePath, 'filePath');
    const absolute = path.join(args.worktreePath, args.filePath);
    // Only the configured editor can jump to a line; the OS default app cannot.
    const line = args.line;
    const jump = Number.isInteger(line) && line > 0;
    // The default app would run a script instead of showing it, so a script
    // opens in the editor even without a line, and nowhere when there is none.
    const executable = await opensAsProgram(absolute);
    if ((jump || executable) && args.editorCommand) {
      const cmd = validateEditorCommand(args.editorCommand);
      // An editor set to `open`, `xdg-open` or a shell would run it all the same.
      const target = await editorTarget(cmd, absolute);
      if ('refused' in target) return target.refused;
      try {
        await spawnDetached(cmd, jump ? editorLineArgs(cmd, target.path, line) : [target.path]);
        return '';
      } catch (err) {
        logWarn('shell', 'Editor launch failed', {
          fallback: executable ? 'none' : 'default app',
          error: errMessage(err),
        });
      }
    }
    const target = await defaultAppTarget(absolute);
    return 'refused' in target ? target.refused : shell.openPath(target.path);
  });

  ipcMain.handle(IPC.ShellOpenExternal, async (_e, args) => {
    await openExternalHttpUrl(args.url);
  });

  ipcMain.handle(IPC.ShellOpenInEditor, async (_e, args) => {
    assertString(args.worktreePath, 'worktreePath');
    const target = expandHome(args.worktreePath);
    validatePath(target, 'worktreePath');
    const cmd = validateEditorCommand(args.editorCommand);
    // A macOS app bundle is a folder, which `open` would launch.
    const opened = await editorTarget(cmd, target);
    if ('refused' in opened) throw new Error(opened.refused);
    return spawnDetached(cmd, [opened.path]);
  });

  // --- Mobile task-creation bridge (paired phones) ---
  // The remote HTTP server runs in main, but task orchestration (worktree +
  // agent spawn + prompt) lives in the renderer. So a paired phone's request
  // round-trips: main → webContents.send → renderer runs its normal createTask
  // → renderer replies via Remote_RendererReply. Reusing the renderer path means
  // mobile-created tasks also appear on the desktop as first-class tasks.
  const pendingRemoteRequests = new Map<
    string,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >();

  /** The folder a phone may read a task's images from, as the renderer knows it. */
  async function taskFolder(taskId: string): Promise<string> {
    const { folder } = await callRenderer<{ folder: unknown }>(IPC.Remote_GetTaskFolderRequest, {
      taskId,
    });
    if (typeof folder !== 'string' || !folder) throw new Error('Task has no folder');
    return folder;
  }

  function callRenderer<T>(
    channel: IPC,
    payload: Record<string, unknown>,
    timeoutMs = 120_000,
  ): Promise<T> {
    const reqId = crypto.randomUUID();
    return new Promise<T>((resolve, reject) => {
      if (win.isDestroyed()) {
        reject(new Error('Desktop app is not available'));
        return;
      }
      // Generous timeout: creating a task builds a git worktree and symlinks
      // gitignored dirs (e.g. node_modules), which can take a while on large
      // repos. Too short a timeout would report failure to the phone after the
      // task was actually created, inviting a duplicate on retry.
      const timer = setTimeout(() => {
        pendingRemoteRequests.delete(reqId);
        reject(new Error('Desktop app did not respond'));
      }, timeoutMs);
      pendingRemoteRequests.set(reqId, { resolve: resolve as (v: unknown) => void, reject, timer });
      win.webContents.send(channel, { reqId, ...payload });
    });
  }

  ipcMain.handle(
    IPC.Remote_RendererReply,
    (_e, args: { reqId: string; ok: boolean; data?: unknown; error?: string }) => {
      const pending = pendingRemoteRequests.get(args.reqId);
      if (!pending) return;
      clearTimeout(pending.timer);
      pendingRemoteRequests.delete(args.reqId);
      if (args.ok) pending.resolve(args.data);
      else pending.reject(new Error(args.error ?? 'Task creation failed'));
    },
  );

  // The renderer owns tasks, so it says which project a task belongs to.
  const resolveTaskProject = (taskId: string) =>
    callRenderer<unknown>(IPC.MCP_MemoryContextRequest, { taskId });
  const agentMemory = createAgentMemoryOps({
    root: getUserDataDir,
    resolveTask: resolveTaskProject,
    onChanged: notifyMemoryChanged,
  });
  const agentLibrary = createAgentLibraryOps({
    root: getUserDataDir,
    resolveTask: resolveTaskProject,
  });
  const mobileTaskBridge = {
    readMemory: agentMemory.readMemory,
    proposeMemory: agentMemory.proposeMemory,
    searchLibrary: agentLibrary.searchLibrary,
    readLibrary: agentLibrary.readLibrary,
    readReasoning: (taskId: string) =>
      callRenderer<ReasoningDocument>(IPC.MCP_ReadReasoningRequest, { taskId }),
    updateReasoning: (taskId: string, update: ReasoningUpdate) =>
      callRenderer<ReasoningDocument>(IPC.MCP_UpdateReasoningRequest, { taskId, update }),
    readMindMap: (taskId: string) =>
      callRenderer<MindMapDocument>(IPC.MCP_ReadMindMapRequest, { taskId }),
    updateMindMap: (taskId: string, update: MindMapUpdate) =>
      callRenderer<MindMapDocument>(IPC.MCP_UpdateMindMapRequest, { taskId, update }),
    openCanvas: (taskId: string, request: CanvasRequest) =>
      callRenderer<{ ok: boolean }>(IPC.MCP_OpenCanvasRequest, { taskId, ...request }).then(
        () => {},
      ),
    publishTour: (taskId: string, payload: AgentTourPayload) =>
      callRenderer<{ ok: boolean }>(IPC.MCP_PublishTourRequest, { taskId, payload }),
    publishConfidence: (taskId: string, payload: ConfidencePayload) =>
      callRenderer<{ ok: boolean }>(IPC.MCP_PublishConfidenceRequest, { taskId, payload }),
    listCards: (taskId: string) => callRenderer<unknown>(IPC.MCP_ListCardsRequest, { taskId }),
    publishCard: (taskId: string, request: CardPublishRequest) =>
      callRenderer<{ ok: boolean }>(IPC.MCP_PublishCardRequest, { taskId, ...request }),
    readCardConfig: (taskId: string) =>
      callRenderer<unknown>(IPC.MCP_ReadCardConfigRequest, { taskId }),
    changeCardConfig: (taskId: string, change: CardConfigChange) =>
      callRenderer<unknown>(IPC.MCP_ChangeCardConfigRequest, { taskId, change }),
    publishPrDraft: (taskId: string, draft: PrDraft) =>
      callRenderer<{ ok: boolean }>(IPC.MCP_PublishPrDraftRequest, { taskId, draft }),
    publishFinishItems: (taskId: string, items: string[]) =>
      callRenderer<{ ok: boolean }>(IPC.MCP_PublishFinishItemsRequest, { taskId, items }),
    changeTaskSuggestions: (taskId: string, request: TaskSuggestionRequest) =>
      callRenderer<TaskSuggestionResult>(IPC.MCP_TaskSuggestionRequest, { taskId, request }),
    offerVisualization: (taskId: string, offer: VisualizationOffer) =>
      callRenderer<VisualizationOfferResult>(IPC.MCP_VisualizationOfferRequest, { taskId, offer }),
    requestFinish: (taskId: string, input: FinishRequestInput) =>
      callRenderer<FinishRequestResult>(IPC.MCP_FinishRequest, { taskId, input }),
    flagDecision: (taskId: string, input: DecisionFlagInput) =>
      callRenderer<{ ok: true; message: string }>(IPC.MCP_FlagDecisionRequest, { taskId, input }),
    proposeSchedule: (taskId: string, input: ScheduleProposalInput) =>
      callRenderer<ScheduleProposalResult>(IPC.MCP_ProposeScheduleRequest, { taskId, input }),
    consult: consultBridge(consults),
    publishGitHubList: (taskId: string, list: GitHubCustomList) =>
      callRenderer<{ ok: boolean }>(IPC.MCP_PublishGitHubListRequest, { taskId, list }),
    getProjects: () => callRenderer<RemoteProject[]>(IPC.Remote_GetProjectsRequest, {}),
    getAgentChoices: () => callRenderer<RemoteAgentChoice[]>(IPC.Remote_GetAgentsRequest, {}),
    createTaskFromMobile: (req: MobileTaskRequest) =>
      callRenderer<{ taskId: string }>(IPC.Remote_CreateTaskRequest, req),
    getTaskNotes: (taskId: string) =>
      callRenderer<{ notes: string }>(IPC.Remote_GetNotesRequest, { taskId }).then((r) => r.notes),
    setTaskNotes: (taskId: string, notes: string) =>
      callRenderer<{ ok: boolean }>(IPC.Remote_SetNotesRequest, { taskId, notes }).then(() => {}),
    closeTaskFromMobile: (taskId: string, force: boolean) =>
      callRenderer<RemoteCloseResult>(IPC.Remote_CloseTaskRequest, { taskId, force }),
    getTaskDiff: (taskId: string) =>
      callRenderer<RemoteTaskDiff>(IPC.Remote_GetDiffRequest, { taskId }),
    getTaskImage: async (taskId: string, filePath: string) => {
      const folder = await taskFolder(taskId);
      return readTaskImage(folder, filePath).catch((err: unknown) => {
        throw new Error(taskImageError(err));
      });
    },
    getTaskFile: async (taskId: string, filePath: string) => {
      const folder = await taskFolder(taskId);
      return readTaskFile(folder, filePath).catch((err: unknown) => {
        throw new Error(taskImageError(err, 'Could not read the file'));
      });
    },
    listTaskImages: async (taskId: string) => {
      const folder = await taskFolder(taskId);
      return listTaskImages(folder).catch((err: unknown) => {
        throw new Error(taskImageError(err, 'Could not read the task folder'));
      });
    },
    getMergeReadiness: (taskId: string) =>
      callRenderer<RemoteMergeReadiness>(IPC.Remote_GetMergeReadinessRequest, { taskId }),
    getFixCiPrompt: (taskId: string) =>
      callRenderer<{ prompt: string | null }>(IPC.Remote_GetFixCiPromptRequest, { taskId }).then(
        (r) => r.prompt,
      ),
    sendFixCiPrompt: (taskId: string, prompt: string) =>
      callRenderer<{ ok: boolean }>(IPC.Remote_SendFixCiPromptRequest, { taskId, prompt }).then(
        () => {},
      ),
    getCloudHandoff: (taskId: string) =>
      callRenderer<RemoteCloudHandoff>(IPC.Remote_GetCloudHandoffRequest, { taskId }),
    startCloudHandoff: (req: { taskId: string; prompt: string; push: boolean; commit: boolean }) =>
      // The commit and push run the repository's hooks, which can take minutes; a timeout
      // while they still run would invite a retry that starts a second session.
      callRenderer<{ ok: boolean }>(IPC.Remote_StartCloudHandoffRequest, req, 15 * 60_000).then(
        () => {},
      ),
    mergeTaskFromMobile: (req: {
      taskId: string;
      squash: boolean;
      cleanup: boolean;
      setAside: boolean;
    }) => callRenderer<RemoteMergeResult>(IPC.Remote_MergeTaskRequest, req),
    getTaskAttention: (taskId: string): RemoteAttentionState => taskAttention.get(taskId) ?? 'idle',
    getTaskContext: (taskId: string) => taskContext.get(taskId),
    getCollapsedTaskIds: (): string[] => {
      const result: string[] = [];
      for (const [taskId, ctx] of taskContext.entries()) {
        if (ctx.collapsed) result.push(taskId);
      }
      return result;
    },
    getSuspendedTaskIds: (): string[] => [...suspendedTasks],
    getProjectChatTaskIds: (): string[] => [...taskContext.keys()].filter(isKanbanAgentTaskId),
    sendToProjectChatFromMobile: (req: RemoteProjectChatMessage) =>
      callRenderer<RemoteProjectChatSendResult>(IPC.Remote_SendProjectChatRequest, { ...req }),
  };

  const remoteServerOptions = (): Omit<
    Parameters<typeof startRemoteServer>[0],
    'port' | 'host'
  > => {
    const thisDir = path.dirname(fileURLToPath(import.meta.url));
    return {
      staticDir: path.join(thisDir, '..', '..', 'dist-remote'),
      getTaskName: (taskId: string) => taskNames.get(taskId) ?? taskId,
      getAgentStatus: (agentId: string) => ({
        status: getAgentMeta(agentId) ? ('running' as const) : ('exited' as const),
        exitCode: null,
        lastLine: '',
      }),
      getCoordinator: () => mcp.coordinator(),
      callSessionTool: (caller, name, params) => delegation.callTool(caller, name, params),
      isOrchestrationEnabled: () => delegation.isOrchestrationEnabled(),
      chats: { list: listTaskChats, find: findAgentChat, onChange: onAgentChatsChanged },
      ...mobileTaskBridge,
    };
  };
  const VALID_ATTENTION: ReadonlySet<RemoteAttentionState> = new Set([
    'idle',
    'active',
    'shell_busy',
    'needs_input',
    'error',
    'ready',
    'review',
  ]);
  const VALID_CI: ReadonlySet<RemoteCiStatus> = new Set(['pending', 'failure', 'success']);
  const VALID_LANE: ReadonlySet<RemoteBoardLane> = new Set(REMOTE_BOARD_LANES);

  // Renderer pushes the full per-task attention snapshot whenever it changes.
  // We replace the cache and re-broadcast the agent list so connected phones
  // update immediately (attention changes don't fire PTY spawn/exit events).
  ipcMain.handle(
    IPC.Remote_UpdateTaskStatus,
    (
      _e,
      args: {
        statuses?: Record<string, string>;
        contexts?: Record<
          string,
          {
            projectName?: unknown;
            projectColor?: unknown;
            projectIcon?: unknown;
            agentName?: unknown;
            lastLine?: unknown;
            taskName?: unknown;
            collapsed?: unknown;
            suspended?: unknown;
            ci?: unknown;
            lane?: unknown;
            pr?: unknown;
            waiting?: unknown;
            waitReason?: unknown;
            threads?: unknown;
          }
        >;
      },
    ) => {
      const statuses = args?.statuses;
      if (!statuses || typeof statuses !== 'object') return;
      taskAttention.clear();
      taskContext.clear();
      suspendedTasks.clear();
      if (args.contexts && typeof args.contexts === 'object') {
        for (const [taskId, context] of Object.entries(args.contexts)) {
          if (!context || typeof context !== 'object') continue;
          const taskName =
            typeof context.taskName === 'string' ? context.taskName.slice(0, 200) : undefined;
          if (taskName) taskNames.set(taskId, taskName);
          if (context.suspended === true) suspendedTasks.add(taskId);
          taskContext.set(taskId, {
            taskName,
            collapsed: Boolean(context.collapsed),
            projectName:
              typeof context.projectName === 'string' ? context.projectName.slice(0, 200) : '',
            projectColor:
              typeof context.projectColor === 'string' ? context.projectColor.slice(0, 200) : '',
            projectIcon:
              typeof context.projectIcon === 'string' ? context.projectIcon.slice(0, 64) : '',
            agentName: typeof context.agentName === 'string' ? context.agentName.slice(0, 200) : '',
            lastLine: typeof context.lastLine === 'string' ? context.lastLine.slice(0, 300) : '',
            ci: VALID_CI.has(context.ci as RemoteCiStatus)
              ? (context.ci as RemoteCiStatus)
              : undefined,
            lane: VALID_LANE.has(context.lane as RemoteBoardLane)
              ? (context.lane as RemoteBoardLane)
              : undefined,
            pr: sanitizeRemotePr(context.pr),
            ...(typeof context.waiting === 'number' &&
              Number.isInteger(context.waiting) &&
              context.waiting > 0 && {
                waiting: Math.min(context.waiting, 99),
                ...(typeof context.waitReason === 'string' &&
                  context.waitReason && { waitReason: context.waitReason.slice(0, 200) }),
              }),
            threads: sanitizeRemoteThreads(context.threads),
          });
        }
      }
      for (const [taskId, value] of Object.entries(statuses)) {
        if (typeof taskId === 'string' && VALID_ATTENTION.has(value as RemoteAttentionState)) {
          taskAttention.set(taskId, value as RemoteAttentionState);
        }
      }
      // Only bother rebroadcasting when a phone could be listening.
      if (transport.current()) notifyAgentListChanged();
    },
  );

  ipcMain.handle(IPC.GeneratePairingPin, () => {
    const server = transport.current();
    if (!server) throw new Error('Remote server is not running');
    return server.generatePairingPin();
  });

  ipcMain.handle(IPC.RevokePairedPhone, (_e, args: { id?: unknown }) => {
    if (typeof args?.id !== 'string') throw new Error('Invalid phone');
    return transport.current()?.revokePairedDevice(args.id) ?? false;
  });

  // --- Remote access ---
  ipcMain.handle(IPC.StartRemoteServer, (_e, args: { port?: number }) =>
    transport.startRemoteAccess(args.port),
  );

  ipcMain.handle(IPC.StopRemoteServer, () => transport.stopRemoteAccess());

  ipcMain.handle(IPC.GetRemoteStatus, () => {
    const server = transport.current();
    if (!server || server.bindHost === '127.0.0.1') {
      return { enabled: false, connectedClients: 0, pairedPhones: [] };
    }
    return {
      enabled: true,
      connectedClients: server.connectedClients(),
      shownAgentIds: server.shownAgentIds(),
      pairedPhones: server.listPairedDevices(),
      url: server.url,
      wifiUrl: server.wifiUrl,
      tailscaleUrl: server.tailscaleUrl,
      port: server.port,
    };
  });

  ipcMain.handle(IPC.GetTailscaleState, () => readTailscaleState());

  // --- MCP server management ---

  // Register coordination IPC handlers lazily for ordinary tasks or legacy restoration.
  function registerCoordinatorHandlers(): void {
    if (coordinatorHandlersRegistered) return;
    coordinatorHandlersRegistered = true;

    // NOTE: StartMCPServer is registered eagerly (below, outside this function) so the
    // renderer can call it during restore before ensureCoordinator() completes.

    ipcMain.handle(
      IPC.MCP_ControlChanged,
      (_e, args: { taskId: string; controlledBy: 'coordinator' | 'human' }) => {
        assertString(args.taskId, 'taskId');
        if (args.controlledBy !== 'coordinator' && args.controlledBy !== 'human') {
          throw new Error(`Invalid controlledBy: ${String(args.controlledBy)}`);
        }
        const coordinator = mcp.coordinator();
        if (!coordinator) throw new Error('Task coordination is not initialized');

        coordinator.setTaskControl(args.taskId, args.controlledBy);
      },
    );

    ipcMain.handle(
      IPC.MCP_CoordinatorRegistered,
      (
        _e,
        args: {
          coordinatorTaskId: string;
          projectId: string;
          coordinatorBranch?: string;
          worktreePath?: string;
          verifyCommand?: string;
        },
      ) => {
        assertString(args.coordinatorTaskId, 'coordinatorTaskId');
        assertString(args.projectId, 'projectId');
        if (args.coordinatorBranch !== undefined) {
          validateBranchName(args.coordinatorBranch, 'coordinatorBranch');
        }
        validateOptionalVerifyCommand(args.verifyCommand);
        mcp.coordinator()?.registerCoordinator(args.coordinatorTaskId, args.projectId, {
          branchName: args.coordinatorBranch,
          worktreePath: args.worktreePath,
          verifyCommand: args.verifyCommand,
        });
      },
    );

    ipcMain.handle(
      IPC.MCP_CoordinatorDeregistered,
      async (_e, args: { coordinatorTaskId: string }) => {
        // Validate before the ID is joined into a temp path below (traversal).
        validateUUID(args.coordinatorTaskId, 'coordinatorTaskId');
        mcp.coordinator()?.deregisterCoordinator(args.coordinatorTaskId);
        // Clean up the host-temp MCP config file written by StartMCPServer (non-Docker only).
        removeCoordinatorTempConfig(
          path.join(app.getPath('temp'), `parallel-code-mcp-${args.coordinatorTaskId}.json`),
        );
        // Stop the remote server when the last coordinator exits if:
        // - MCP started the server and user hasn't separately requested manual access, OR
        // - the user explicitly requested stop while coordinator was active (pendingStop)
        await transport.stopIfIdle();
      },
    );

    // Autofire miss threshold reached — renderer already cleared the staged notification locally.
    // Ack the batch on the backend and mark affected sub-tasks as needsReview.
    ipcMain.handle(
      IPC.MCP_CoordinatorNotificationDropAck,
      (_e, args: { coordinatorTaskId: string; batchId: string }) => {
        assertString(args.coordinatorTaskId, 'coordinatorTaskId');
        assertString(args.batchId, 'batchId');
        mcp.coordinator()?.dropNotification(args.coordinatorTaskId, args.batchId);
      },
    );

    ipcMain.handle(IPC.MCP_CoordinatedTaskPromptDelivered, (_e, args: { taskId: string }) => {
      assertString(args.taskId, 'taskId');
      mcp.coordinator()?.markPromptDelivered(args.taskId);
    });

    ipcMain.handle(
      IPC.MCP_CoordinatorNotificationAck,
      (_e, args: { coordinatorTaskId: string; batchId: string }) => {
        assertString(args.coordinatorTaskId, 'coordinatorTaskId');
        assertString(args.batchId, 'batchId');
        mcp.coordinator()?.ackNotification(args.coordinatorTaskId, args.batchId);
      },
    );

    ipcMain.handle(
      IPC.MCP_CoordinatorRestageAfterUserSend,
      (_e, args: { coordinatorTaskId: string }) => {
        assertString(args.coordinatorTaskId, 'coordinatorTaskId');
        mcp.coordinator()?.rescheduleRestageTimer(args.coordinatorTaskId);
      },
    );

    ipcMain.handle(IPC.MCP_TaskLandingReviewCleared, (_e, args: { taskId: string }) => {
      assertString(args.taskId, 'taskId');
      mcp.coordinator()?.markTaskReviewed(args.taskId);
    });

    ipcMain.handle(
      IPC.MCP_CoordinatedTaskClosed,
      (_e, args: { taskId: string; coordinatorTaskId: string }) => {
        assertString(args.taskId, 'taskId');
        assertString(args.coordinatorTaskId, 'coordinatorTaskId');
        mcp.coordinator()?.removeCoordinatedTask(args.taskId);
      },
    );

    ipcMain.handle(
      IPC.MCP_HydrateCoordinatedTask,
      (
        _e,
        args: {
          id: string;
          name: string;
          projectId: string;
          projectRoot: string;
          branchName: string;
          baseBranch?: string;
          integrationPolicy?: 'review' | 'automatic';
          worktreePath: string;
          coordinatorTaskId: string;
          controlledBy?: 'coordinator' | 'human';
          agentId?: string;
          completion?: import('../shared/completion-report.js').CompletionRecord;
          reviewRevision?: number;
          signalDoneAt?: string;
          signalDoneConsumed?: boolean;
          closeSuggestion?: import('../shared/close-suggestion.js').CloseSuggestion;
          archived?: boolean;
          verification?: import('../mcp/types.js').SubtaskVerification;
          landingState?: import('../mcp/types.js').LandingState;
          landingReason?: string;
          landingSummary?: string;
          landedMetadata?: import('../mcp/types.js').LandedMetadata;
          mcpConfigPath?: string;
          agentCommand?: string;
          preambleFileExistedBefore?: boolean;
          initialPrompt?: string;
        },
      ) => {
        assertString(args.id, 'id');
        validateUUID(args.id, 'id');
        assertString(args.name, 'name');
        assertString(args.projectId, 'projectId');
        validatePath(args.projectRoot, 'projectRoot');
        assertString(args.branchName, 'branchName');
        sharedValidateBranchName(args.branchName, 'branchName');
        if (args.baseBranch !== undefined) sharedValidateBranchName(args.baseBranch, 'baseBranch');
        validatePath(args.worktreePath, 'worktreePath');
        assertString(args.coordinatorTaskId, 'coordinatorTaskId');
        validateUUID(args.coordinatorTaskId, 'coordinatorTaskId');
        const coordinator = mcp.coordinator();
        if (!coordinator) throw new Error('Task coordination is not initialized');
        // Startup authority restore fails for a task whose worktree was removed
        // (e.g. an interrupted merge); name that instead of the generic authority error.
        if (!fs.existsSync(args.worktreePath))
          throw new Error(
            `Task worktree is missing (${args.worktreePath}). Close the task to remove it.`,
          );
        const authority = delegation.getTask(args.id);
        if (
          !authority ||
          authority.parentTaskId !== args.coordinatorTaskId ||
          authority.projectId !== args.projectId ||
          authority.projectRoot !== fs.realpathSync(args.projectRoot) ||
          authority.worktreePath !== fs.realpathSync(args.worktreePath) ||
          authority.branchName !== args.branchName ||
          authority.integrationPolicy !== args.integrationPolicy ||
          !delegation.capabilities(args.id)
        )
          throw new Error('Task authority was not validated. Restore the task before starting it.');
        if (args.agentCommand !== undefined) assertString(args.agentCommand, 'agentCommand');
        if (args.initialPrompt !== undefined) assertString(args.initialPrompt, 'initialPrompt');
        const result = coordinator.hydrateTask({
          id: args.id,
          name: args.name,
          projectId: args.projectId,
          projectRoot: args.projectRoot,
          branchName: args.branchName,
          baseBranch: args.baseBranch,
          integrationPolicy: args.integrationPolicy,
          worktreePath: args.worktreePath,
          agentId: args.agentId ?? crypto.randomUUID(),
          coordinatorTaskId: args.coordinatorTaskId,
          controlledBy: args.controlledBy,
          completion: args.completion,
          reviewRevision: args.reviewRevision,
          signalDoneAt: args.signalDoneAt,
          signalDoneConsumed: args.signalDoneConsumed,
          closeSuggestion: args.closeSuggestion,
          archived: args.archived === true,
          verification: args.verification,
          landingState: args.landingState,
          landingReason: args.landingReason,
          landingSummary: args.landingSummary,
          landedMetadata: args.landedMetadata,
          mcpConfigPath: args.mcpConfigPath,
          agentCommand: args.agentCommand,
          preambleFileExistedBefore: args.preambleFileExistedBefore,
          initialPrompt: args.initialPrompt,
        });
        // The renderer marks the child ready from this result, after storing its launch args.
        return result;
      },
    );
  }

  // StartMCPServer registered eagerly (not inside registerCoordinatorHandlers) so the
  // renderer can call it during app-restore before ensureCoordinator() resolves.
  ipcMain.handle(
    IPC.StartMCPServer,
    async (
      _e,
      args: {
        coordinatorTaskId: string;
        projectId: string;
        projectRoot: string;
        coordinatorBranch?: string;
        worktreePath?: string;
        skipPermissions?: boolean;
        propagateSkipPermissions?: boolean;
        agentCommand?: string;
        agentArgs?: string[];
        agentSkipArgs?: string[];
        agentEnvFile?: string;
        dockerContainerName?: string;
        dockerImage?: string;
        maxConcurrentTasks?: number;
        verifyCommand?: string;
      },
    ) => {
      validateStartMCPServerArgs(args as unknown as Record<string, unknown>);

      // Fail fast on malformed .mcp.json BEFORE any coordinator state mutations.
      // Only the read/parse happens here; the merge step (which needs mcpConfig) runs later.
      const mcpJsonDir = selectMcpJsonDir(args.worktreePath, args.projectRoot);
      const mcpJsonFile = selectMcpJsonFile(args.agentCommand);
      let worktreeMcpPath: string | undefined;
      let mcpFileExistedBefore = false;
      let existingMcpContent: Record<string, unknown> = {};
      // Outside Docker every agent but agy gets the config by launch flag, and Codex always does.
      const agentNeedsMcpJson =
        Boolean(args.dockerContainerName) && !isCodexCommand(args.agentCommand ?? 'claude');
      if (
        mcpJsonDir &&
        (mcpJsonFile !== '.mcp.json' || shouldWriteMcpJson(mcpJsonDir, agentNeedsMcpJson))
      ) {
        // Before the read: a linked `.agents` would put the token in another checkout.
        if (mcpJsonFile === ANTIGRAVITY_MCP_CONFIG) prepareAntigravityConfigDir(mcpJsonDir);
        worktreeMcpPath = path.join(mcpJsonDir, mcpJsonFile);
        mcpFileExistedBefore = fs.existsSync(worktreeMcpPath);
        if (mcpFileExistedBefore) {
          let rawContent: string;
          try {
            rawContent = fs.readFileSync(worktreeMcpPath, 'utf-8');
          } catch (e) {
            throw new Error(`Failed to read ${worktreeMcpPath}: ${String(e)}`);
          }
          let parsed: unknown;
          try {
            parsed = JSON.parse(rawContent);
          } catch {
            throw new Error(
              `${worktreeMcpPath} contains invalid JSON — fix or remove it before starting the coordinator`,
            );
          }
          // `null` or an array parses, but the merge below needs an object.
          if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
            throw new Error(
              `${worktreeMcpPath} must hold a JSON object — fix or remove it before starting the coordinator`,
            );
          }
          existingMcpContent = parsed as Record<string, unknown>;
        }
      }

      await mcp.ensureCoordinator();
      const coordinator = mcp.coordinator();
      if (!coordinator) return;

      // Set coordinator's default project + coordinator task ID, and register this coordinator
      // so create_task / list_tasks know about it. Idempotent — safe to call on restore.
      coordinator.setDefaultProject(args.projectId, args.projectRoot, args.coordinatorTaskId);
      coordinator.registerCoordinator(args.coordinatorTaskId, args.projectId, {
        branchName: args.coordinatorBranch,
        worktreePath: args.worktreePath,
        skipPermissions: Boolean(args.skipPermissions && args.propagateSkipPermissions),
        maxConcurrentTasks: args.maxConcurrentTasks,
        verifyCommand: args.verifyCommand,
      });

      await transport.ensureForMcp(!!args.dockerContainerName);
      const server = transport.current();
      if (!server) throw new Error('MCP transport unavailable.');

      const hostServerPath = hostMcpServerPath();
      // Warn only: the agent CLI spawns this file later, so a missing bundle would
      // otherwise surface as an opaque "MCP server failed to start" in the agent.
      if (!fs.existsSync(hostServerPath))
        logWarn(
          'mcp',
          `MCP server bundle not found at ${hostServerPath}; agent MCP tools will fail`,
        );

      // In Docker mode the server is copied into the worktree so the container can reach it.
      // Compute the destination path now (pure, no side effects) so we can build mcpConfig
      // and mergedMcpJson before committing any Docker filesystem writes.
      const dockerMcpServerPath = args.dockerContainerName
        ? getDockerMcpServerDestPath(args.worktreePath, args.projectRoot)
        : undefined;
      const mcpServerPath = dockerMcpServerPath ?? hostServerPath;

      const serverUrl = getMCPRemoteServerUrl(server.port, args.dockerContainerName);

      // Build mcpConfig and mergedMcpJson (pure computation — no filesystem or state side effects).
      // Doing this before any Docker copy or coordinator mutation ensures that if .mcp.json
      // merge logic ever grows fallible, Docker residue is never left behind.
      const mcpConfig = buildCoordinatorMCPConfig({
        mcpServerPath,
        serverUrl,
        token: server.coordinatorTokenFor(args.coordinatorTaskId),
        coordinatorTaskId: args.coordinatorTaskId,
        skipPermissions: args.skipPermissions,
        propagateSkipPermissions: args.propagateSkipPermissions,
      });

      const configJson = JSON.stringify(mcpConfig, null, 2);

      // Merge mcpConfig into the pre-validated existingMcpContent (parsed above,
      // before any coordinator state was mutated).
      // Capture the previous parallel-code entry so deregistration can restore it instead of
      // unconditionally deleting it (which would remove a user-owned entry).
      const existingServers =
        (existingMcpContent.mcpServers as Record<string, unknown> | undefined) ?? {};
      const previousMcpParallelCode: unknown = existingServers['parallel-code'];
      let mergedMcpJson: string | undefined;
      if (mcpJsonDir && worktreeMcpPath) {
        existingMcpContent.mcpServers = { ...existingServers, ...mcpConfig.mcpServers };
        mergedMcpJson = JSON.stringify(existingMcpContent, null, 2);
      }

      // All pure computation done. Now commit side effects: coordinator state mutations,
      // Docker filesystem writes, MCP config file writes.
      if (dockerMcpServerPath) {
        // All pure computation (mcpConfig, mergedMcpJson) is done above.
        copyMcpServerIntoMount(hostServerPath, dockerMcpServerPath);
        coordinator.setDockerContainerName(args.coordinatorTaskId, args.dockerContainerName ?? '');
        coordinator.setDockerImage(args.coordinatorTaskId, args.dockerImage ?? null);
        console.warn('[MCP] Docker mode: copied MCP server to', dockerMcpServerPath);
        // Keep .parallel-code/ out of git status in the sub-task worktree.
        // Use .git/info/exclude (local-only, never committed) to avoid dirtying
        // a tracked .gitignore file on every Docker coordinator startup.
        appendGitInfoExcludeBlock(
          args.worktreePath ?? args.projectRoot,
          '.parallel-code/',
          '# Parallel Code Docker MCP dir\n.parallel-code/\n',
          (err) => console.warn('[MCP] Could not git-exclude .parallel-code/:', err),
        );
      } else {
        coordinator.setDockerContainerName(args.coordinatorTaskId, null);
      }

      coordinator.setMCPServerInfo(
        args.coordinatorTaskId,
        serverUrl,
        server.coordinatorTokenFor(args.coordinatorTaskId),
        server.subtaskToken,
        mcpServerPath,
      );
      coordinator.setCoordinatorSpawnDefaults(args.coordinatorTaskId, {
        command: args.agentCommand ?? 'claude',
        args: args.agentArgs ?? [],
        skipArgs: args.agentSkipArgs ?? [],
      });
      coordinator.setCoordinatorAgentEnvFile(args.coordinatorTaskId, args.agentEnvFile);

      // In docker mode the coordinator agent auto-discovers .mcp.json in the project root.
      // No host-temp configPath needed.
      let configPath: string | undefined;
      if (!args.dockerContainerName) {
        configPath = path.join(
          app.getPath('temp'),
          `parallel-code-mcp-${args.coordinatorTaskId}.json`,
        );
        atomicWriteFileSync(configPath, configJson, { mode: 0o600 });
      }

      // Write .mcp.json for auto-discovery. Read before writing — merge only the
      // parallel-code key so we don't destroy user-defined entries. Track whether
      // we created the file so deregisterCoordinator can clean up correctly.
      if (mcpJsonDir && worktreeMcpPath && mergedMcpJson !== undefined) {
        atomicWriteFileSync(worktreeMcpPath, mergedMcpJson, { mode: 0o600 });
        const writtenMcpParallelCode: unknown = mcpConfig.mcpServers['parallel-code'];
        coordinator.setMcpJsonInfo(
          args.coordinatorTaskId,
          worktreeMcpPath,
          !mcpFileExistedBefore,
          previousMcpParallelCode,
          writtenMcpParallelCode,
        );

        // Append to .git/info/exclude (local-only gitignore, not committed)
        if (mcpJsonFile === '.mcp.json')
          appendGitInfoExcludeBlock(
            mcpJsonDir,
            '.mcp.json',
            '# Parallel Code MCP config (contains ephemeral token)\n.mcp.json\n',
            (err) => console.warn('[MCP] Could not git-exclude .mcp.json:', err),
          );

        console.warn('[MCP] MCP config written to:', worktreeMcpPath);

        const staleWarning = detectStaleDockerMCPUrl(serverUrl, args.dockerContainerName);
        if (staleWarning) {
          logWarn('mcp', staleWarning);
          if (!win.isDestroyed()) {
            win.webContents.send(IPC.MCP_StaleUrlWarning, { message: staleWarning });
          }
        }
      }

      if (configPath) {
        lastMcpConfigPath = configPath;
        console.warn('[MCP] Config written to:', configPath);
      }
      const mcpLaunchArgs = buildCoordinatorLaunchArgs(
        args.agentCommand ?? 'claude',
        configPath,
        mcpConfig,
      );
      console.warn('[MCP] Server path:', mcpServerPath);
      console.warn('[MCP] Remote URL:', redactServerUrl(serverUrl));

      return {
        configPath,
        mcpLaunchArgs,
        serverUrl,
        port: server.port,
      };
    },
  );

  ipcMain.handle(IPC.StopMCPServer, async () => {
    // The MCP server process is spawned by the agent CLI via launch args,
    // not by us. This handler is a no-op but kept for API completeness.
  });

  ipcMain.handle(IPC.GetMCPStatus, () => {
    // The MCP server process is spawned by the agent CLI via launch args,
    // not by us. We report whether the remote HTTP server that the MCP
    // server connects to is running — if it's up, MCP tools should work.
    const server = transport.current();
    return {
      // A phone-only remote server is not MCP: require an active coordinator too.
      running: server !== null && mcp.coordinator()?.hasActiveCoordinator() === true,
      port: server?.port ?? null,
      // TODO: Surface this from the coordinator map if the UI needs it.
      coordinatorTaskId: null,
      mcpConfigPath: lastMcpConfigPath ?? null,
    };
  });

  ipcMain.handle(IPC.GetMCPLogs, () => getMCPLogs());

  ipcMain.handle(IPC.GetClaudeUsage, (_e, args: unknown) => {
    // A poll or click also asks a live chat for a new report, so usage spent
    // elsewhere shows while chats sit idle; it arrives as ClaudeUsageChanged.
    const reread =
      typeof args === 'object' && args !== null && (args as { reread?: unknown }).reread === true;
    if (!reread) requestClaudeUsageReport();
    return fetchClaudeUsage();
  });
  ipcMain.handle(IPC.GetCodexUsage, () => fetchCodexUsage());
  ipcMain.handle(IPC.GetResourceUsage, () => getResourceSnapshot());
  ipcMain.handle(IPC.CheckKeepCommitTimes, () => commitTimesUnsupported());

  // --- Forward window events to renderer ---
  win.on('focus', () => {
    if (!win.isDestroyed()) win.webContents.send(IPC.WindowFocus);
  });
  win.on('blur', () => {
    if (!win.isDestroyed()) win.webContents.send(IPC.WindowBlur);
  });
  // backgroundThrottling is off (see main.ts), which per Electron's docs also
  // affects the renderer's Page Visibility API — so forward the real signal.
  const forwardVisibility = (visible: boolean) => () => {
    if (!win.isDestroyed()) win.webContents.send(IPC.WindowVisibilityChanged, visible);
  };
  win.on('hide', forwardVisibility(false));
  win.on('minimize', forwardVisibility(false));
  win.on('show', forwardVisibility(true));
  win.on('restore', forwardVisibility(true));
  win.on('resize', createThrottledForwarder(win, IPC.WindowResized, 100));
  win.on('move', createThrottledForwarder(win, IPC.WindowMoved, 100));
  // Fallback timer that force-destroys the window if the renderer never
  // responds to a close request (e.g. it crashed). Cleared once the renderer
  // acks that it is handling the close interactively (showing a dialog), so a
  // user deliberating over that dialog isn't force-quit out from under it.
  let forceCloseTimer: ReturnType<typeof setTimeout> | undefined;
  const clearForceCloseTimer = (): void => {
    if (forceCloseTimer) {
      clearTimeout(forceCloseTimer);
      forceCloseTimer = undefined;
    }
  };
  ipcMain.handle(IPC.WindowCloseHandling, clearForceCloseTimer);

  win.on('close', (e) => {
    e.preventDefault();
    if (!win.isDestroyed()) {
      win.webContents.send(IPC.WindowCloseRequested);
      // Fallback: force-close if renderer doesn't respond within 5 seconds.
      // Cleared by WindowCloseHandling if the renderer takes over the close
      // interactively. If the renderer calls WindowForceClose first,
      // win.isDestroyed() will be true and this is a no-op.
      clearForceCloseTimer();
      forceCloseTimer = setTimeout(() => {
        if (!win.isDestroyed()) win.destroy();
      }, 5_000);
    }
  });

  win.on('closed', clearForceCloseTimer);
}
