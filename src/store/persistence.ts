import { sanitizeWorktreeIncludes, sanitizeWorktreeScript } from '../lib/worktree-includes';
import { sanitizeExtraFolders } from '../lib/extra-folders';
import { sanitizeRunCommands } from '../lib/run-commands';
import { restoreSchedules } from '../lib/schedules';
import { restoreProjectChatSettings } from '../lib/project-chat';
import { restoreProjectChatModels } from '../lib/project-chat-models';
import { restoreProjectChatOutbox, restoreStagedReports } from '../lib/project-chat-outbox';
import { isPortBase } from '../lib/task-ports';
import { isClaudeSessionId } from '../lib/claude-session-url';
import { parseCompletionRecord } from '../../electron/shared/completion-report';
import { parseCloseSuggestion } from '../../electron/shared/close-suggestion';
import { persistedCheckSuite, restoredCheckSuite } from '../lib/check-suite-storage';
import { appFactCard, defaultCards, linksCard } from '../lib/app-facts';
import { CARD_LIMITS, persistCardDefinitions, restoreCardDefinitions } from '../lib/cards';
import { restoreTaskAgentPlan } from '../lib/task-plan';
import { restoredQueuedPrompt, restorePlanHandoff } from '../lib/plan-handoff';
import { restoreReviewChecks } from '../lib/review-checks';
import { restoreRatedTaskCards } from '../lib/confidence-card';
import { restoreTaskVisit } from '../lib/task-visit';
import { restoreTaskFinishItems } from '../lib/finish-items';
import { restoreTaskSuggestions } from '../../electron/shared/task-suggestion';
import { restoreFinishRequest } from '../../electron/shared/finish-request';
import { restoreFinishedTurn } from '../lib/finished-turn';
import { restoreReviewDismissed } from '../lib/review-summary';
import type { PrBabysit } from '../lib/pr-babysit';
import type { PrFollowUp } from '../lib/pr-feedback';
import { parseProjectChecks } from '../../electron/shared/check-settings';
import { delegationRequest, taskAuthorityInput } from './delegation';
import { restoreCanvasTaskLinks } from '../lib/canvas-task-links';
import { parseVoiceSpeed } from '../../electron/shared/voice';
import { restoreMindMap } from '../graph/model';
import { batch } from 'solid-js';
import { produce } from 'solid-js/store';
import { invoke } from '../lib/ipc';
import { sanitizeProjectIcon } from '../lib/project-icon';
import { IPC } from '../../electron/ipc/channels';
import { isChatPermissionMode, restoreChatSessions } from '../../electron/shared/agent-chat-types';
import { reopenClaudeChatInTerminal } from './agent-chat';
import { isSessionId } from '../../electron/shared/session-record';
import {
  defaultAskCodeModel,
  isAskCodeEffort,
  isAskCodeModel,
  type AskCodeProvider,
} from '../../electron/shared/ask-code-models';
import { store, setStore } from './core';
import { startRemoteAccess } from './remote';
import { effectiveAgentId } from './agent-select';
import {
  delegationPolicy,
  randomPastelColor,
  sortProjects,
  syncProjectAgentEnv,
  syncProjectWorktreeSettings,
} from './projects';
import { sanitizeEnvVars } from '../../electron/shared/env-vars';
import { markAgentSpawned } from './taskStatus';
import { isAgentSuspended, SUSPENDED_SIGNAL } from './agent-suspend';
import {
  clampCoordinatorConcurrentTasks,
  clampIndependentTasksPerCreator,
  DEFAULT_INDEPENDENT_TASKS_PER_CREATOR,
} from '../lib/coordinator-limits';
import { MAX_PROMPT_HISTORY } from '../lib/prompt-history';
import { isFeatureHintId } from '../lib/feature-hints';
import { isShellLayoutMode } from '../lib/shellLayout';
import { normalizeReasoningProfile } from '../investigation/profiles';
import { restoreReasoningWorkspaces } from '../investigation/editing';
import {
  isValidSpId,
  SP_FOCUS_SETTLE_MS,
  SP_MIN_FOCUS_CHOICES_MS,
} from '../../electron/shared/super-productivity';
import {
  isSpGrouping,
  type SpPlacement,
  type SpTag,
} from '../../electron/shared/super-productivity-blocks';
import { parseAgentTourPayload } from '../../electron/shared/agent-tour';
import {
  DEFAULT_BRIEF_MODEL,
  DEFAULT_TASK_NAME_MODEL,
  isBriefModelId,
  isTaskNameModelId,
} from '../../electron/shared/task-name-model';

/** A map that fails validation is kept aside rather than crashing load or being overwritten
 *  by the next save; the user is told once. */
function restoreTaskMindMap(
  pt: PersistedTask,
  unreadable: string[],
): Pick<Task, 'mindMap' | 'mindMapUnreadable'> {
  if (pt.mindMap === undefined || pt.mindMap === null) return {};
  const document = restoreMindMap(pt.mindMap);
  if (document) return { mindMap: document };
  unreadable.push(pt.name || 'a task');
  return { mindMapUnreadable: pt.mindMap };
}

/** Revision 0 marks a restored tour: its button comes back, but the viewer stays closed. */
function restoreAgentTour(value: unknown): Task['agentTour'] {
  if (value === undefined || value === null) return undefined;
  try {
    return { revision: 0, payload: parseAgentTourPayload(value) };
  } catch (error) {
    logWarn('persistence', 'Dropped an unreadable agent tour', { error: errMessage(error) });
    return undefined;
  }
}

// Hand-edited state files may hold anything; the IPC layer rejects non-integers.
function restoredMaxConcurrentTasks(value: unknown): number | undefined {
  return typeof value === 'number' ? clampCoordinatorConcurrentTasks(value) : undefined;
}
import { getLocalDateKey } from '../lib/date';
import type {
  AppStore,
  Agent,
  Task,
  PersistedState,
  PersistedTask,
  SuperProductivityLink,
  PersistedWindowState,
  Project,
  VerifyPassRecord,
  TaskIdea,
} from './types';
import type { AgentDef } from '../ipc/types';
import { inferDockerSource } from '../lib/docker';
import { dockerSubTaskFields } from './docker-task';
import { holdsForeignCode } from './task-prs';
import { DEFAULT_TERMINAL_FONT } from '../lib/fonts';
import { DEFAULT_INACTIVE_COLUMN_OPACITY, defaultPresetForTone, isLookPreset } from '../lib/look';
import { validateCustomTheme, parseThemeCss, themeToCss } from '../lib/custom-theme';
import type { CustomTheme } from '../lib/custom-theme';
import { syncTerminalCounter } from './terminals';
import { restoreVisualizations } from './visualizations';
import { showNotification } from './notification';
import { errMessage, warn as logWarn } from '../lib/log';
import { canvasTabKey } from '../lib/canvas-tabs';
import { restoreReviewModel } from '../lib/task-review';
import {
  hiddenAgentTaskIds,
  isHiddenAgentTaskId,
  isProjectPageAgentTaskId,
} from '../documents/task-id';

/** Reasoning levels per provider, each one the CLI accepts; anything else is dropped. */
function loadAskCodeEffort(value: unknown): Partial<Record<AskCodeProvider, string>> {
  if (typeof value !== 'object' || value === null) return {};
  const raw = value as Record<string, unknown>;
  const efforts: Partial<Record<AskCodeProvider, string>> = {};
  for (const provider of ['claude', 'codex'] as const) {
    const effort = raw[provider];
    if (isAskCodeEffort(provider, effort)) efforts[provider] = effort;
  }
  return efforts;
}

function restoredCodexHandoff(value: unknown): Task['codexChatHandoff'] {
  if (!value || typeof value !== 'object') return;
  const session = value as Record<string, unknown>;
  if (
    typeof session.threadId !== 'string' ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(session.threadId)
  )
    return;
  return {
    threadId: session.threadId,
    model: typeof session.model === 'string' ? session.model : undefined,
    reasoningEffort:
      typeof session.reasoningEffort === 'string' ? session.reasoningEffort : undefined,
  };
}

const RESTORED_AGENT_SPAWN_STAGGER_MS = 1_000;

export async function loadCustomThemes(): Promise<boolean> {
  let files: { id: string; css: string }[];
  try {
    files = await invoke<{ id: string; css: string }[]>(IPC.LoadCustomThemes);
  } catch {
    // IPC failure — don't touch store and signal failure so caller skips sanitization.
    return false;
  }
  const loaded: Record<string, CustomTheme> = {};
  for (const { id, css } of files) {
    try {
      const validated = parseThemeCss(css);
      loaded[id] = { ...validated, id };
    } catch (e) {
      console.warn(
        `[themes] Skipping malformed theme file "${id}":`,
        e instanceof Error ? e.message : e,
      );
    }
  }
  setStore('customThemes', loaded);
  return true;
}

/** Enrich an agent def with resume/skip-permissions args from fresh defaults. */
function enrichAgentDef(agentDef: AgentDef | null | undefined, availableAgents: AgentDef[]): void {
  if (!agentDef) return;
  // The profile is a file on disk and these end up as arguments to a spawned CLI.
  const extra: unknown = agentDef.extra_args;
  if (!Array.isArray(extra) || !extra.every((arg) => typeof arg === 'string' && arg)) {
    delete agentDef.extra_args;
  }
  const fresh = availableAgents.find((a) => a.id === agentDef.id);
  if (fresh) {
    if (!agentDef.resume_args) agentDef.resume_args = fresh.resume_args;
    if (!agentDef.skip_permissions_args)
      agentDef.skip_permissions_args = fresh.skip_permissions_args;
  }
  if (agentDef.id === 'codex' && agentDef.skip_permissions_args?.includes('--full-auto')) {
    agentDef.skip_permissions_args = ['--dangerously-bypass-approvals-and-sandbox'];
  }
}

/** What decides which restored agents wait instead of starting. */
interface LaunchSuspension {
  liveAgentIds: Set<string>;
  shownTaskIds: Set<string>;
}

/**
 * With "Resume agents on launch" off, restored agents wait for the user. Null
 * means every agent starts: the setting is on, or the main process could not
 * say which agents still have a process. Suspending one of those would give it
 * a second process on Resume, so not knowing falls back to starting them all.
 */
async function launchSuspension(raw: LegacyPersistedState): Promise<LaunchSuspension | null> {
  if (raw.resumeAgentsOnLaunch !== false) return null;
  try {
    const live = await invoke<unknown>(IPC.ListRunningAgentIds);
    if (!Array.isArray(live)) throw new Error('unexpected reply');
    return {
      liveAgentIds: new Set(live.filter((id): id is string => typeof id === 'string')),
      shownTaskIds: new Set(raw.taskOrder),
    };
  } catch (error) {
    logWarn('persistence', 'Could not list running agents; resuming all of them', {
      error: errMessage(error),
    });
    return null;
  }
}

function restoresSuspended(
  pt: PersistedTask,
  agentId: string,
  suspension: LaunchSuspension | null,
): boolean {
  if (!suspension) return false;
  // A child that never spawns stays `exited` for its coordinator, which then
  // treats it as dead, so both sides of a delegation start as before.
  if (pt.coordinatorMode || pt.coordinatedBy) return false;
  // Hidden agent tasks (document workspaces) start when their pane first opens.
  if (!suspension.shownTaskIds.has(pt.id)) return false;
  // A process that outlived the renderer is reattached, which starts nothing.
  return !suspension.liveAgentIds.has(agentId);
}

/**
 * The task on screen is the one the user most likely came back for, so its
 * agents start whatever the setting says. This runs once launch has settled
 * which task that is: the saved one may be gone, and focus mode then opens another.
 */
function startActiveTaskAgents(s: AppStore): string[] {
  const task = s.activeTaskId ? s.tasks[s.activeTaskId] : undefined;
  const started = (task?.agentIds ?? []).filter((id) => isAgentSuspended(s.agents[id]));
  for (const id of started) {
    s.agents[id].status = 'running';
    s.agents[id].signal = null;
  }
  return started;
}

function persistedAgentDefs(pt: PersistedTask, availableAgents: AgentDef[]): AgentDef[] {
  const defs =
    pt.agentDefs && pt.agentDefs.length > 0 ? pt.agentDefs : pt.agentDef ? [pt.agentDef] : [];
  for (const def of defs) enrichAgentDef(def, availableAgents);
  return defs;
}

function restoredAgentIds(pt: PersistedTask, count: number, used: Set<string>): string[] {
  const persistedIds = Array.isArray(pt.agentIds) ? pt.agentIds : [];
  return Array.from({ length: count }, (_, i) => {
    const persistedId = persistedIds[i];
    if (persistedId && !used.has(persistedId)) {
      used.add(persistedId);
      return persistedId;
    }
    const id = crypto.randomUUID();
    used.add(id);
    return id;
  });
}

/** A collapsed coordinated child keeps its pane IDs; see Task.savedAgentIds. */
function restoredSavedAgentIds(pt: PersistedTask, count: number): string[] | undefined {
  const ids = pt.agentIds;
  if (!pt.coordinatedBy || !Array.isArray(ids) || ids.length !== count) return undefined;
  return ids.every((id) => typeof id === 'string' && id.length > 0) ? [...ids] : undefined;
}

function restoredPromptedAgentIds(pt: PersistedTask, agentIds: string[]): string[] | undefined {
  if (!Array.isArray(pt.promptedAgentIds)) return undefined;
  const valid = pt.promptedAgentIds.filter(
    (id): id is string => typeof id === 'string' && agentIds.includes(id),
  );
  return valid.length > 0 ? valid : undefined;
}

/**
 * Session ids for the panes that actually came back.
 *
 * `restoredAgentIds` mints a replacement when a persisted agent id is missing
 * or already taken, and an entry left keyed to the old id would attach that
 * session to whichever pane later reused it. Dropping those costs the pane its
 * exact resume and returns it to the positional default — the safe direction.
 */
function restoredAgentSessionIds(
  pt: PersistedTask,
  agentIds: string[],
): Record<string, string> | undefined {
  const raw: unknown = pt.agentSessionIds;
  if (typeof raw !== 'object' || raw === null) return undefined;
  const restored: Record<string, string> = {};
  for (const agentId of agentIds) {
    // Shape-checked, not merely non-empty: the profile is a file on disk and
    // these ids end up as arguments to a spawned CLI.
    const sessionId = (raw as Record<string, unknown>)[agentId];
    if (isSessionId(sessionId)) restored[agentId] = sessionId;
  }
  return Object.keys(restored).length > 0 ? restored : undefined;
}

function validPromptedAgentIndexes(value: unknown): number[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const valid = value.filter(
    (index): index is number => Number.isInteger(index) && index >= 0 && index < 100,
  );
  return valid.length > 0 ? valid : undefined;
}

function restoredPromptHistory(value: unknown): Task['promptHistory'] {
  if (!Array.isArray(value)) return undefined;
  // Drop the malformed entries before capping, so junk at the tail of an old save cannot
  // push out prompts the user can still read.
  const entries = value.flatMap((entry: unknown) => {
    if (!entry || typeof entry !== 'object' || !('text' in entry)) return [];
    if (typeof entry.text !== 'string' || !entry.text.trim()) return [];
    return [
      {
        text: entry.text,
        sentAt:
          'sentAt' in entry && typeof entry.sentAt === 'number' && Number.isFinite(entry.sentAt)
            ? entry.sentAt
            : undefined,
        agentId:
          'agentId' in entry && typeof entry.agentId === 'string' ? entry.agentId : undefined,
      },
    ];
  });
  return entries.slice(-MAX_PROMPT_HISTORY);
}

function validAgentId(value: unknown, agentIds: string[]): string | undefined {
  return typeof value === 'string' && agentIds.includes(value) ? value : undefined;
}

function validAgentIndex(value: unknown): number | undefined {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) < 100
    ? (value as number)
    : undefined;
}

/** Branch names restored from JSON: only non-empty strings. `exclude` drops a
 *  value that would be nonsensical (e.g. an adopted-from equal to the branch
 *  itself, which would render an "adopted 'X' (was 'X')" banner). */
/** The canvas tabs of a persisted task; a pre-tabs `canvasPath` becomes one tab. */
function restoredCanvas(pt: PersistedTask): Pick<Task, 'canvasTabs' | 'canvasActiveTab'> {
  const tabs = Array.isArray(pt.canvasTabs)
    ? pt.canvasTabs.filter(
        (t) =>
          t?.kind === 'mindmap' ||
          t?.kind === 'reasoning' ||
          (t?.kind === 'markdown' && typeof t.path === 'string') ||
          (t?.kind === 'browser' && t.path === 'preview'),
      )
    : typeof pt.canvasPath === 'string'
      ? [{ kind: 'markdown' as const, path: pt.canvasPath }]
      : [];
  if (tabs.length === 0) return {};
  const keys = tabs.map(canvasTabKey);
  const active = keys.includes(pt.canvasActiveTab ?? '') ? pt.canvasActiveTab : keys[0];
  return { canvasTabs: tabs, canvasActiveTab: active };
}

function restoreSuperProductivityLink(value: unknown): SuperProductivityLink | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { taskId, syncedTitle, groupTaskId, isPlannedBlock, offToday } = value as Record<
    string,
    unknown
  >;
  if (!isValidSpId(taskId) || typeof syncedTitle !== 'string') return undefined;
  return {
    taskId,
    syncedTitle,
    ...(isValidSpId(groupTaskId) ? { groupTaskId } : {}),
    ...(isValidSpId(groupTaskId) && isPlannedBlock === true ? { isPlannedBlock } : {}),
    ...(typeof offToday === 'boolean' ? { offToday } : {}),
  };
}

function restoreSpPlacement(value: unknown): SpPlacement | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { blockId, categoryTagId } = value as Record<string, unknown>;
  return {
    ...(isValidSpId(blockId) ? { blockId } : {}),
    ...(isValidSpId(categoryTagId) ? { categoryTagId } : {}),
  };
}

function restoreSpTag(value: unknown): SpTag | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { id, title } = value as Record<string, unknown>;
  return isValidSpId(id) && typeof title === 'string' ? { id, title } : undefined;
}

function validBranch(value: unknown, exclude?: string): string | undefined {
  return typeof value === 'string' && value.length > 0 && value !== exclude ? value : undefined;
}

function restoredCount(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 0;
}

function restoredPrBabysit(value: unknown): PrBabysit | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { attempts, lastSentSha, stalled } = value as Record<string, unknown>;
  return {
    attempts: restoredCount(attempts),
    ...(typeof lastSentSha === 'string' && lastSentSha ? { lastSentSha } : {}),
    ...(stalled === true ? { stalled } : {}),
  };
}

function restoredStringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const list = value.filter((item): item is string => typeof item === 'string' && item !== '');
  return list.length > 0 ? list : undefined;
}

function restoredPrFollowUp(value: unknown): PrFollowUp | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { sentFeedback, rounds, readyHeads, gaveUpHeads } = value as Record<string, unknown>;
  return {
    sentFeedback: restoredStringList(sentFeedback) ?? [],
    rounds: restoredCount(rounds),
    ...(typeof readyHeads === 'string' && readyHeads ? { readyHeads } : {}),
    ...(typeof gaveUpHeads === 'string' && gaveUpHeads ? { gaveUpHeads } : {}),
  };
}

function isTaskIdea(value: unknown): value is TaskIdea {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === 'string' &&
    typeof v.text === 'string' &&
    v.text.trim() !== '' &&
    (v.projectId === null || typeof v.projectId === 'string') &&
    typeof v.createdAt === 'number'
  );
}

function restoreTaskIdeas(value: unknown): TaskIdea[] {
  return Array.isArray(value) ? value.filter(isTaskIdea) : [];
}

function restoredSnoozedUntil(value: unknown): number | undefined {
  return typeof value === 'number' &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= 8_640_000_000_000_000
    ? value
    : undefined;
}

/**
 * Serialize a Task to its persisted shape. The caller supplies agentDefs
 * because active and collapsed tasks source them differently (live store
 * agents vs. saved defs), and passes collapsed=true for collapsed entries.
 */
function toPersistedTask(task: Task, agentDefs: AgentDef[], collapsed?: boolean): PersistedTask {
  return {
    id: task.id,
    name: task.name,
    nameIsAutoGenerated: task.nameIsAutoGenerated,
    projectId: task.projectId,
    branchName: task.branchName,
    worktreePath: task.worktreePath,
    notes: task.notes,
    promptDraft: task.promptDraft,
    lastPrompt: task.lastPrompt,
    promptHistory: task.promptHistory,
    promptedAgentIds: task.promptedAgentIds,
    initialPrompt: task.initialPrompt,
    shellCount: task.shellAgentIds.length,
    agentDef: agentDefs[0] ?? null,
    agentDefs: agentDefs.length > 1 ? agentDefs : undefined,
    agentIds: task.agentIds.length > 0 ? [...task.agentIds] : task.savedAgentIds,
    agentSessionIds: task.agentSessionIds,
    selectedAgentId: task.selectedAgentId,
    aiTerminalLayout: task.aiTerminalLayout,
    mainAgentView: task.mainAgentView,
    codexChatThreadId: task.codexChatThreadId,
    codexChatHandoff: task.codexChatHandoff,
    claudeChatSessionId: task.claudeChatSessionId,
    chatSessions: task.chatSessions,
    chatPermissionMode: task.chatPermissionMode,
    gitIsolation: task.gitIsolation,
    baseBranch: task.baseBranch,
    externalWorktree: task.externalWorktree,
    keptAfterMerge: task.keptAfterMerge,
    skipPermissions: task.skipPermissions,
    extraFolders: task.extraFolders,
    codexAutoReview: task.codexAutoReview,
    dockerMode: task.dockerMode,
    dockerSource: task.dockerSource,
    dockerImage: task.dockerImage,
    dockerSubTask: task.dockerSubTask,
    githubUrl: task.githubUrl,
    foreignCode: task.foreignCode,
    prUrl: task.prUrl,
    cloudSessionId: task.cloudSessionId,
    superProductivity: task.superProductivity,
    superProductivityPlacement: task.superProductivityPlacement,
    savedInitialPrompt: task.savedInitialPrompt,
    savedSelectedAgentIndex: task.savedSelectedAgentIndex,
    savedAgentSessionIds: task.savedAgentSessionIds,
    savedPromptedAgentIndexes: task.savedPromptedAgentIndexes,
    worktreeSuspended: task.worktreeSuspended,
    planFileName: task.planFileName,
    canvasTabs: task.canvasTabs,
    canvasActiveTab: task.canvasActiveTab,
    browserUrl: task.browserUrl,
    portBase: task.portBase,
    canvasTaskLinks: task.canvasTaskLinks,
    mindMap: task.mindMap ?? task.mindMapUnreadable,
    agentTour: task.agentTour?.payload,
    reasoningProfile: task.reasoningProfile,
    reasoningWorkspaces: task.reasoningWorkspaces,
    branchAdoptedFrom: task.branchAdoptedFrom,
    branchOfferDismissed: task.branchOfferDismissed,
    snoozedUntil: task.snoozedUntil,
    snoozedUntilCi: task.snoozedUntilCi,
    snoozedUntilTaskId: task.snoozedUntilTaskId,
    prBabysit: task.prBabysit,
    prFollowUp: task.prFollowUp,
    autoBabysatPrs: task.autoBabysatPrs,
    ...(collapsed ? { collapsed: true } : {}),
    delegationParent: task.delegationParent,
    delegationPaused: task.delegationPaused,
    coordinatorMessagesHeld: task.coordinatorMessagesHeld,
    integrationPolicy: task.integrationPolicy,
    coordinatorMode: task.coordinatorMode,
    autoMergeChildren: task.autoMergeChildren,
    autoSendChildUpdates: task.autoSendChildUpdates,
    propagateSkipPermissions: task.propagateSkipPermissions,
    maxConcurrentTasks: task.maxConcurrentTasks,
    coordinatedBy: task.coordinatedBy,
    createdByTaskId: task.createdByTaskId,
    handedToTaskId: task.handedToTaskId,
    scheduleId: task.scheduleId,
    controlledBy: task.controlledBy,
    mcpConfigPath: task.mcpConfigPath,
    preambleFileExistedBefore: task.preambleFileExistedBefore,
    completion: task.completion,
    reviewRevision: task.reviewRevision,
    signalDoneReceived: task.signalDoneReceived,
    signalDoneAt: task.signalDoneAt,
    signalDoneConsumed: task.signalDoneConsumed,
    closeSuggestion: task.closeSuggestion,
    needsReview: task.needsReview,
    verification: task.verification,
    verificationRun: task.verificationRun,
    lastVerifyPass: task.lastVerifyPass,
    evidence: persistedCheckSuite(task.evidence),
    cards: task.cards,
    agentPlan: task.agentPlan,
    planHandoff: task.planHandoff,
    lastVisit: task.lastVisit,
    finishItems: task.finishItems,
    finishRequest: task.finishRequest,
    finishedTurn: task.finishedTurn,
    taskSuggestions: task.taskSuggestions,
    reviewDismissed: task.reviewDismissed,
    reviewModel: task.reviewModel,
    landingState: task.landingState,
    landingReason: task.landingReason,
    landingSummary: task.landingSummary,
    landedMetadata: task.landedMetadata,
  };
}

/** A run that was still in flight when the app quit has no process behind it
 *  anymore, so it must not be restored as `running`. */
function restoredVerificationRun(
  run: PersistedTask['verificationRun'],
): PersistedTask['verificationRun'] {
  if (!run || run.status === 'running') return undefined;
  return run;
}

function restoredVerifyPass(value: unknown): VerifyPassRecord | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { command, headSha, finishedAt } = value as Record<string, unknown>;
  if (typeof command !== 'string' || typeof headSha !== 'string' || typeof finishedAt !== 'string')
    return undefined;
  return { command, headSha, finishedAt };
}

// The renderer can receive input while startup IPC waits for the login shell.
// Never serialize its initial empty store over a session we have not restored.
let stateLoaded = false;

/** Whether the saved state was restored, or none existed; false after an unreadable one. */
export function isStateLoaded(): boolean {
  return stateLoaded;
}

export async function saveState(): Promise<void> {
  if (!stateLoaded) return;

  const persisted: PersistedState = {
    projects: store.projects.map((p) => ({ ...p })),
    lastProjectId: store.lastProjectId,
    lastTeleportProjectId: store.lastTeleportProjectId,
    lastAgentId: store.lastAgentId,
    taskOrder: [...store.taskOrder],
    collapsedTaskOrder: [...store.collapsedTaskOrder],
    tasks: {},
    activeTaskId: store.activeTaskId,
    sidebarVisible: store.sidebarVisible,
    sidebarInNarrowWindow: store.sidebarInNarrowWindow,
    panelUserSize: { ...store.panelUserSize },
    panelUserSizeMigratedV2: true,
    globalScale: store.globalScale,
    completedTaskDate: store.completedTaskDate,
    completedTaskCount: store.completedTaskCount,
    countedMergedPrs: store.countedMergedPrs,
    mergedLinesAdded: store.mergedLinesAdded,
    mergedLinesRemoved: store.mergedLinesRemoved,
    terminalFont: store.terminalFont,
    terminalScreenReaderMode: store.terminalScreenReaderMode || undefined,
    themePreset: store.themePreset,
    showPromptInput: store.showPromptInput,
    shellLayoutOverride: store.shellLayoutOverride ?? undefined,
    fontSmoothing: store.fontSmoothing,
    windowState: store.windowState ? { ...store.windowState } : undefined,
    autoTrustFolders: store.autoTrustFolders,
    showPlans: store.showPlans,
    kanbanHideDetails: store.kanbanHideDetails || undefined,
    docTourCards: store.docTourCards || undefined,
    agentTourFocus: store.agentTourFocus || undefined,
    modelTaskNames: store.modelTaskNames,
    autoBabysit: store.autoBabysit || undefined,
    taskNameModel: store.taskNameModel,
    taskSideCollapsed: store.taskSideCollapsed || undefined,
    briefModel: store.briefModel,
    showCards: store.showCards ? undefined : false,
    cards: persistCardDefinitions(store.cardDefinitions),
    cardsOfferPending: store.cardsOfferPending || undefined,
    // Restore adds the Links card when this is missing, so every save after it says it was.
    linksCardAdded: true,
    reviewGuidance: store.reviewGuidance.trim() || undefined,
    showSidebarProgress: store.showSidebarProgress,
    showUsageAsUsed: store.showUsageAsUsed || undefined,
    sidebarNeedsInputFirst: store.sidebarNeedsInputFirst,
    documentsCollapsed: store.documentsCollapsed,
    sidebarHidesIdleProjects: store.sidebarHidesIdleProjects || undefined,
    desktopNotificationsEnabled: store.desktopNotificationsEnabled,
    keepCommitTimes: store.keepCommitTimes,
    inactiveColumnOpacity: store.inactiveColumnOpacity,
    // Restore raises a 60% saved without this, so every save after it says it did.
    inactiveColumnOpacityRaised: true,
    editorCommand: store.editorCommand || undefined,
    dockerImage: store.dockerImage !== 'parallel-code-agent:latest' ? store.dockerImage : undefined,
    askCodeProvider: store.askCodeProvider !== 'claude' ? store.askCodeProvider : undefined,
    askCodeModel:
      store.askCodeProvider === 'minimax' ||
      store.askCodeModel !== defaultAskCodeModel(store.askCodeProvider)
        ? store.askCodeModel
        : undefined,
    askCodeEffort:
      Object.keys(store.askCodeEffort).length > 0 ? { ...store.askCodeEffort } : undefined,
    customAgents: store.customAgents.length > 0 ? [...store.customAgents] : undefined,
    agentEnvFiles:
      Object.keys(store.agentEnvFiles).length > 0 ? { ...store.agentEnvFiles } : undefined,
    keybindingMigrationDismissed: store.keybindingMigrationDismissed || undefined,
    // Always stored: a missing value marks an install that predates the tips.
    featureHintsEnabled: store.featureHintsEnabled,
    seenFeatureHints: store.seenFeatureHints.length > 0 ? [...store.seenFeatureHints] : undefined,
    superProductivityGrouping:
      store.superProductivityGrouping !== 'off' ? store.superProductivityGrouping : undefined,
    superProductivityPickBlock: store.superProductivityPickBlock || undefined,
    superProductivityUnplannedTag: store.superProductivityUnplannedTag,
    superProductivityCategoryTags:
      store.superProductivityCategoryTags.length > 0
        ? [...store.superProductivityCategoryTags]
        : undefined,
    superProductivityMinFocusMs:
      store.superProductivityMinFocusMs !== SP_FOCUS_SETTLE_MS
        ? store.superProductivityMinFocusMs
        : undefined,
    taskIdeas:
      store.taskIdeas.length > 0 ? store.taskIdeas.map((idea) => ({ ...idea })) : undefined,
    lastIdeaProjectId: store.lastIdeaProjectId ?? undefined,
    visualizations:
      store.visualizations.length > 0
        ? store.visualizations.map((page) => ({ ...page }))
        : undefined,
    activeVisualizationId: store.activeVisualizationId ?? undefined,
    focusMode: store.focusMode || undefined,
    tilesEnabled: store.tilesChosen ? store.tilesEnabled : undefined,
    boardView: store.boardView || undefined,
    boardSidePanelLeft: store.boardSidePanelLeft || undefined,
    verboseLogging: store.verboseLogging || undefined,
    coordinatorNotificationDelayMs:
      store.coordinatorNotificationDelayMs !== 60_000
        ? store.coordinatorNotificationDelayMs
        : undefined,
    maxIndependentTasksPerCreator:
      store.maxIndependentTasksPerCreator !== DEFAULT_INDEPENDENT_TASKS_PER_CREATOR
        ? store.maxIndependentTasksPerCreator
        : undefined,
    shareDockerAgentAuth: store.shareDockerAgentAuth || undefined,
    consultEnabled: store.consultEnabled || undefined,
    activeCustomThemeId: store.activeCustomThemeId ?? undefined,
    appearanceMode: store.appearanceMode !== 'dark' ? store.appearanceMode : undefined,
    lightThemePreset: store.lightThemePreset,
    lightThemeCustomId: store.lightThemeCustomId ?? undefined,
    darkThemePreset: store.darkThemePreset,
    darkThemeCustomId: store.darkThemeCustomId ?? undefined,
    mcpOrchestrationEnabled: store.mcpOrchestrationEnabled,
    allowCrossProjectReads: store.allowCrossProjectReads || undefined,
    allowCrossProjectTasks: store.allowCrossProjectTasks || undefined,
    documentWorkspacesEnabled: store.documentWorkspacesEnabled || undefined,
    voiceToursEnabled: store.voiceToursEnabled,
    voiceSpeed: store.voiceSpeed === 1 ? undefined : store.voiceSpeed,
    documentFullWidth: store.documentFullWidth || undefined,
    coordinatorControlHintDismissed: store.coordinatorControlHintDismissed || undefined,
    preferUiMode: store.preferUiMode || undefined,
    disableClaudeUiMode: store.disableClaudeUiMode || undefined,
    showChatToolCalls: store.showChatToolCalls || undefined,
    defaultSkipPermissions: store.defaultSkipPermissions || undefined,
    defaultPropagateSkipPermissions: store.defaultPropagateSkipPermissions || undefined,
    // Default on: only an explicit opt-out is stored.
    canvasOwnershipBadges: store.canvasOwnershipBadges ? undefined : false,
    finishReview: store.finishReview ? undefined : false,
    resumeAgentsOnLaunch: store.resumeAgentsOnLaunch ? undefined : false,
    reviewModel: store.reviewModel,
    autoStartRemoteAccess: store.autoStartRemoteAccess || undefined,
  };

  const hiddenTaskIds = hiddenAgentTaskIds(store.projects);
  for (const taskId of new Set([...store.taskOrder, ...hiddenTaskIds])) {
    const task = store.tasks[taskId];
    if (!task) continue;

    const agentDefs = task.agentIds
      .map((id) => store.agents[id]?.def)
      .filter((def): def is AgentDef => Boolean(def));

    persisted.tasks[taskId] = toPersistedTask(task, agentDefs);
  }

  for (const taskId of store.collapsedTaskOrder) {
    const task = store.tasks[taskId];
    if (!task) continue;

    const agentDefs =
      task.savedAgentDefs && task.savedAgentDefs.length > 0
        ? task.savedAgentDefs
        : task.savedAgentDef
          ? [task.savedAgentDef]
          : task.agentIds
              .map((id) => store.agents[id]?.def)
              .filter((def): def is AgentDef => Boolean(def));

    persisted.tasks[taskId] = toPersistedTask(task, agentDefs, true);
  }

  for (const id of store.taskOrder) {
    const terminal = store.terminals[id];
    if (!terminal) continue;
    if (!persisted.terminals) persisted.terminals = {};
    persisted.terminals[id] = { id: terminal.id, name: terminal.name };
  }

  await invoke(IPC.SaveAppState, { json: JSON.stringify(persisted) }).catch((e: unknown) => {
    console.warn('Failed to save state:', e);
    notifySaveFailure(e);
  });
}

/** Don't nag on every autosave tick while the cause (full disk, permissions) persists. */
const SAVE_FAILURE_NOTIFY_INTERVAL_MS = 60_000;
let lastSaveFailureNotifiedAt = 0;

/** A failed state write means tasks, projects, and settings are silently no
 *  longer persisting — the user needs to know before they quit. */
function notifySaveFailure(err: unknown): void {
  const now = Date.now();
  if (now - lastSaveFailureNotifiedAt < SAVE_FAILURE_NOTIFY_INTERVAL_MS) return;
  lastSaveFailureNotifiedAt = now;
  showNotification(`Couldn't save app state: ${errMessage(err)}`, { tone: 'error' });
}

/** 20_000 px is ~10× the largest plausible monitor axis and big enough to let
 *  a user pin a panel anywhere reasonable; anything larger points at a
 *  corrupted / hand-edited state file and we drop the record. */
const MAX_PANEL_PX = 20_000;

function isStringNumberRecord(v: unknown): v is Record<string, number> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  return Object.values(v as Record<string, unknown>).every(
    (val) => typeof val === 'number' && Number.isFinite(val) && val >= 0 && val <= MAX_PANEL_PX,
  );
}

/** Resolve the incoming panelUserSize table and apply the v2 migration.
 *
 * Accepts either the new `panelUserSize` field or the legacy `panelSizes`
 * fallback. When the v2 migration flag is absent (pre-v2 / in-progress v2
 * builds), every `task:*` entry is dropped because v1 stored flex-weights
 * mixed with pixels under those keys — re-interpreting them as pixel pins
 * produces visibly broken layouts. `tiling:*` and `sidebar:*` pins were
 * always real pixels, so they pass through untouched.
 */
export function resolveIncomingPanelUserSize(
  rawPanelUserSize: unknown,
  rawPanelSizes: unknown,
  migratedV2: unknown,
): Record<string, number> {
  const incoming = isStringNumberRecord(rawPanelUserSize)
    ? rawPanelUserSize
    : isStringNumberRecord(rawPanelSizes)
      ? rawPanelSizes
      : {};
  if (migratedV2 === true) return incoming;
  return Object.fromEntries(Object.entries(incoming).filter(([k]) => !k.startsWith('task:')));
}

function parsePersistedWindowState(v: unknown): PersistedWindowState | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;

  const raw = v as Record<string, unknown>;
  const x = raw.x;
  const y = raw.y;
  const width = raw.width;
  const height = raw.height;
  const maximized = raw.maximized;

  if (
    typeof x !== 'number' ||
    !Number.isFinite(x) ||
    typeof y !== 'number' ||
    !Number.isFinite(y) ||
    typeof width !== 'number' ||
    !Number.isFinite(width) ||
    width <= 0 ||
    typeof height !== 'number' ||
    !Number.isFinite(height) ||
    height <= 0 ||
    typeof maximized !== 'boolean'
  ) {
    return null;
  }

  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
    maximized,
  };
}

interface LegacyPersistedState {
  projectRoot?: string;
  projects?: Project[];
  lastProjectId?: string | null;
  lastTeleportProjectId?: string | null;
  lastAgentId?: string | null;
  taskOrder: string[];
  collapsedTaskOrder?: string[];
  tasks: Record<string, PersistedTask & { projectId?: string }>;
  activeTaskId: string | null;
  sidebarVisible: boolean;
  // Fields that may be present in newer state files (validated at runtime)
  sidebarInNarrowWindow?: unknown;
  panelUserSize?: unknown;
  panelUserSizeMigratedV2?: unknown;
  /** Legacy field name — accepted on load as pins, never written on save. */
  panelSizes?: unknown;
  globalScale?: unknown;
  completedTaskDate?: unknown;
  completedTaskCount?: unknown;
  countedMergedPrs?: unknown;
  mergedLinesAdded?: unknown;
  mergedLinesRemoved?: unknown;
  terminalFont?: unknown;
  terminalScreenReaderMode?: unknown;
  themePreset?: unknown;
  showPromptInput?: unknown;
  shellLayoutOverride?: unknown;
  fontSmoothing?: unknown;
  windowState?: unknown;
  autoTrustFolders?: unknown;
  showPlans?: unknown;
  kanbanHideDetails?: unknown;
  docTourCards?: unknown;
  agentTourFocus?: unknown;
  modelTaskNames?: unknown;
  autoBabysit?: unknown;
  taskNameModel?: unknown;
  taskSideCollapsed?: unknown;
  briefModel?: unknown;
  showCards?: unknown;
  cards?: unknown;
  cardsOfferPending?: unknown;
  linksCardAdded?: unknown;
  reviewGuidance?: unknown;
  showSidebarProgress?: unknown;
  showUsageAsUsed?: unknown;
  sidebarNeedsInputFirst?: unknown;
  documentsCollapsed?: unknown;
  sidebarHidesIdleProjects?: unknown;
  desktopNotificationsEnabled?: unknown;
  keepCommitTimes?: unknown;
  inactiveColumnOpacity?: unknown;
  inactiveColumnOpacityRaised?: unknown;
  editorCommand?: unknown;
  dockerImage?: unknown;
  askCodeProvider?: unknown;
  askCodeModel?: unknown;
  askCodeEffort?: unknown;
  minimaxApiKey?: unknown;
  customAgents?: unknown;
  agentEnvFiles?: unknown;
  terminals?: unknown;
  keybindingMigrationDismissed?: unknown;
  featureHintsEnabled?: unknown;
  /** Before blocks, grouping was on or off; on meant by project. */
  superProductivityGroupTasks?: unknown;
  superProductivityGrouping?: unknown;
  superProductivityPickBlock?: unknown;
  superProductivityUnplannedTag?: unknown;
  superProductivityCategoryTags?: unknown;
  superProductivityMinFocusMs?: unknown;
  seenFeatureHints?: unknown;
  taskIdeas?: unknown;
  lastIdeaProjectId?: unknown;
  visualizations?: unknown;
  activeVisualizationId?: unknown;
  focusMode?: unknown;
  tilesEnabled?: unknown;
  boardView?: unknown;
  boardSidePanelLeft?: unknown;
  verboseLogging?: unknown;
  coordinatorNotificationDelayMs?: unknown;
  maxIndependentTasksPerCreator?: unknown;
  shareDockerAgentAuth?: unknown;
  consultEnabled?: unknown;
  customThemes?: unknown;
  activeCustomThemeId?: unknown;
  appearanceMode?: unknown;
  lightThemePreset?: unknown;
  lightThemeCustomId?: unknown;
  darkThemePreset?: unknown;
  darkThemeCustomId?: unknown;
  mcpOrchestrationEnabled?: unknown;
  allowCrossProjectReads?: unknown;
  allowCrossProjectTasks?: unknown;
  documentWorkspacesEnabled?: unknown;
  voiceToursEnabled?: unknown;
  voiceSpeed?: unknown;
  taskContext?: unknown;
  documentFullWidth?: unknown;
  coordinatorControlHintDismissed?: unknown;
  preferUiMode?: unknown;
  disableClaudeUiMode?: unknown;
  showChatToolCalls?: unknown;
  defaultSkipPermissions?: unknown;
  defaultPropagateSkipPermissions?: unknown;
  canvasOwnershipBadges?: unknown;
  finishReview?: unknown;
  resumeAgentsOnLaunch?: unknown;
  reviewModel?: unknown;
  autoStartRemoteAccess?: unknown;
}

/** An unsent draft stays visible even when the prompt box is turned off. */
function revealingDraft<T extends { promptDraft?: string }>(
  restored: T,
): T & { promptInputRevealed?: true } {
  return restored.promptDraft?.trim() ? { ...restored, promptInputRevealed: true } : restored;
}

/** An id saved with a task that the main process checks again: kept only when well formed. */
function restoredTaskRef(value: unknown): string | undefined {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value) ? value : undefined;
}

export async function loadState(): Promise<void> {
  stateLoaded = false;
  const json = await invoke<string | null>(IPC.LoadAppState);
  if (!json) {
    // A new install has no shortcuts to migrate.
    setStore('keybindingMigrationDismissed', true);
    // New installs start on the board; its empty state shows the first-run steps.
    setStore('boardView', true);
    await delegationRequest({ action: 'orchestrationSetting', enabled: true });
    stateLoaded = true;
    return;
  }

  let raw: LegacyPersistedState;
  try {
    raw = JSON.parse(json);
  } catch {
    console.warn('Failed to parse persisted state');
    return;
  }

  // Validate essential structure
  if (
    !raw ||
    typeof raw !== 'object' ||
    !Array.isArray(raw.taskOrder) ||
    typeof raw.tasks !== 'object'
  ) {
    console.warn('Invalid persisted state structure, skipping load');
    return;
  }

  // Migrate from old format if needed
  let projects: Project[] = raw.projects ?? [];
  let lastProjectId: string | null = raw.lastProjectId ?? null;
  const lastAgentId: string | null = raw.lastAgentId ?? null;

  // Assign colors to projects that don't have one (backward compat)
  // Also migrate defaultDirectMode -> defaultGitIsolation
  for (const p of projects) {
    if (!p.color) p.color = randomPastelColor();
    p.icon = sanitizeProjectIcon(p.icon);
    p.allowPeerAccess = p.allowPeerAccess === true;
    if (typeof p.coverageReportPath === 'string') {
      const trimmed = p.coverageReportPath.trim();
      p.coverageReportPath = trimmed ? trimmed : undefined;
    } else {
      p.coverageReportPath = undefined;
    }
    p.tasksCollapsed = typeof p.tasksCollapsed === 'boolean' ? p.tasksCollapsed : undefined;
    p.restingTasksShown = p.restingTasksShown === true ? true : undefined;
    p.favorite = p.favorite === true ? true : undefined;
    p.quickEditSource = typeof p.quickEditSource === 'string' ? p.quickEditSource : undefined;
    p.quickEditTransient = p.quickEditTransient === true ? true : undefined;
    p.quickEditOpenedAt = Number.isFinite(p.quickEditOpenedAt) ? p.quickEditOpenedAt : undefined;
    p.evidenceChecks = parseProjectChecks(p.evidenceChecks);
    p.schedules = restoreSchedules(p.schedules);
    p.projectChat = restoreProjectChatSettings(p.projectChat);
    p.babysitSince = Number.isFinite(p.babysitSince) ? p.babysitSince : undefined;
    p.projectChatModels = restoreProjectChatModels(p.projectChatModels);
    p.projectChatOutbox = restoreProjectChatOutbox(p.projectChatOutbox);
    p.projectChatReports = restoreStagedReports(p.projectChatReports);
    // Drop a malformed visit as a whole. A partial baseline would announce old tasks as new.
    const visit = p.projectChatVisit;
    if (
      !Array.isArray(visit) ||
      !visit.every(
        (entry) =>
          entry &&
          typeof entry.id === 'string' &&
          typeof entry.result === 'string' &&
          [entry.event, entry.head].every((v) => v === undefined || typeof v === 'string') &&
          (entry.ci === undefined ||
            (entry.ci &&
              typeof entry.ci === 'object' &&
              !Array.isArray(entry.ci) &&
              Object.values(entry.ci).every((v) => typeof v === 'string'))),
      )
    )
      p.projectChatVisit = undefined;
    // A task closed since is skipped when shown; see projectThreadId.
    p.projectChatThreadTaskId =
      typeof p.projectChatThreadTaskId === 'string' ? p.projectChatThreadTaskId : undefined;
    // A task closed since is skipped when used; see documentTaskFor.
    p.documentTaskId = typeof p.documentTaskId === 'string' ? p.documentTaskId : undefined;
    p.agentEnv = sanitizeEnvVars(p.agentEnv);
    p.worktreeSetupScript = sanitizeWorktreeScript(p.worktreeSetupScript);
    p.worktreeTeardownScript = sanitizeWorktreeScript(p.worktreeTeardownScript);
    p.worktreeSuspendScript = sanitizeWorktreeScript(p.worktreeSuspendScript);
    p.worktreeResumeScript = sanitizeWorktreeScript(p.worktreeResumeScript);
    p.worktreeIncludes = sanitizeWorktreeIncludes(p.worktreeIncludes);
    p.extraFolders = sanitizeExtraFolders(p.extraFolders);
    if (!Array.isArray(p.foreignBranches)) p.foreignBranches = undefined;
    p.runCommands = sanitizeRunCommands(p.runCommands);
    // Background evidence builds and the evidence review model are gone; drop
    // their old settings. Check suggestions use the review model instead.
    delete (p as unknown as Record<string, unknown>).evidenceAutoBuild;
    delete (p as unknown as Record<string, unknown>).evidenceModel;
    p.verifyAutoRun = p.verifyAutoRun === false ? false : undefined;
    // Removed: merging without a click now needs the user's approval in the chat.
    delete (p as unknown as Record<string, unknown>).autoMergeOnVerify;
    p.reviewChecks = restoreReviewChecks(p.reviewChecks);
    p.superProductivityProjectId = isValidSpId(p.superProductivityProjectId)
      ? p.superProductivityProjectId
      : undefined;
    p.superProductivityGroupTaskId = isValidSpId(p.superProductivityGroupTaskId)
      ? p.superProductivityGroupTaskId
      : undefined;
    p.superProductivityPickBlock = p.superProductivityPickBlock === false ? false : undefined;
    // Migrate defaultDirectMode -> defaultGitIsolation
    const legacy = p as Project & {
      defaultDirectMode?: boolean;
      allowAgentTaskCreation?: boolean;
    };
    // Task creation now follows the global MCP setting, independently of old project consent.
    delete legacy.allowAgentTaskCreation;
    if (legacy.defaultDirectMode !== undefined && p.defaultGitIsolation === undefined) {
      p.defaultGitIsolation = legacy.defaultDirectMode ? 'direct' : undefined;
      delete (legacy as unknown as Record<string, unknown>).defaultDirectMode;
    }
  }

  if (projects.length === 0 && raw.projectRoot) {
    const segments = raw.projectRoot.split('/');
    const name = segments[segments.length - 1] || raw.projectRoot;
    const id = crypto.randomUUID();
    projects = [{ id, name, path: raw.projectRoot, color: randomPastelColor() }];
    lastProjectId = id;

    // Assign this project to all existing tasks
    for (const taskId of raw.taskOrder) {
      const pt = raw.tasks[taskId];
      if (pt && !pt.projectId) {
        pt.projectId = id;
      }
    }
  }

  // Apply the global gate before authority registration or terminal restoration.
  // A failure must abort startup so autosave cannot replace the unrestored session.
  try {
    await delegationRequest({
      action: 'orchestrationSetting',
      enabled: raw.mcpOrchestrationEnabled !== false,
    });
  } catch (error) {
    showNotification(
      `Could not restore MCP settings. Restart the app to retry: ${errMessage(error)}`,
      {
        tone: 'error',
      },
    );
    throw error;
  }
  // Off in the main process until acknowledged, so a failure only keeps cross-project reads off.
  await delegationRequest({
    action: 'crossProjectReadSetting',
    enabled: raw.allowCrossProjectReads === true,
  }).catch((error: unknown) => console.warn('Could not restore cross-project reads:', error));
  await delegationRequest({
    action: 'crossProjectTaskSetting',
    enabled: raw.allowCrossProjectTasks === true,
  }).catch((error: unknown) => console.warn('Could not restore cross-project tasks:', error));

  // Restore acknowledged authority before store insertion can mount and spawn terminals.
  for (const project of projects) {
    await delegationRequest({
      action: 'projectPolicy',
      policy: delegationPolicy(project),
    }).catch((error: unknown) => console.warn('Could not restore project permissions:', error));
    // Before store insertion too: terminals spawn as soon as their tasks mount.
    await syncProjectAgentEnv(project.id, project.agentEnv);
    await syncProjectWorktreeSettings(project.id, project);
  }
  const detachedRestores: string[] = [];
  for (const task of Object.values(raw.tasks)) {
    const legacy = task as PersistedTask & { directMode?: boolean };
    task.gitIsolation = legacy.gitIsolation ?? (legacy.directMode ? 'direct' : 'worktree');
    if (!task.coordinatedBy) continue;
    const coordinator = raw.tasks[task.coordinatedBy];
    if (coordinator) {
      // Saved before sub-tasks carried their coordinator's container settings.
      if (task.dockerMode !== true) Object.assign(task, dockerSubTaskFields(coordinator));
      if (holdsForeignCode(coordinator)) task.foreignCode = true;
      continue;
    }
    detachedRestores.push(task.name);
    task.coordinatedBy = undefined;
    task.controlledBy = undefined;
    task.mcpConfigPath = undefined;
    task.integrationPolicy = undefined;
    task.delegationPaused = true;
  }
  // Cleaned before registering, as the store restore does: the main process
  // refuses a malformed creator outright, which would cost the task its tools.
  for (const task of Object.values(raw.tasks)) {
    task.createdByTaskId = restoredTaskRef(task.createdByTaskId);
    task.handedToTaskId = restoredTaskRef(task.handedToTaskId);
    task.scheduleId = restoredTaskRef(task.scheduleId);
  }
  const authorityErrors = new Map<string, string>();
  const authorityTasks = Object.values(raw.tasks).sort(
    (a, b) => Number(!!a.coordinatedBy) - Number(!!b.coordinatedBy),
  );
  for (const task of authorityTasks) {
    const project = projects.find((p) => p.id === task.projectId);
    // Page agents register so they can create independent tasks; document agents cannot.
    if (
      !project ||
      project.kind === 'document' ||
      (isHiddenAgentTaskId(task.id) && !isProjectPageAgentTaskId(task.id))
    )
      continue;
    const agent = task.agentDefs?.[0] ?? task.agentDef ?? undefined;
    try {
      await delegationRequest({
        action: 'register',
        task: taskAuthorityInput(
          task,
          project,
          agent,
          agent &&
            raw.agentEnvFiles &&
            typeof raw.agentEnvFiles === 'object' &&
            typeof (raw.agentEnvFiles as Record<string, unknown>)[agent.id] === 'string'
            ? (raw.agentEnvFiles as Record<string, string>)[agent.id]
            : undefined,
        ),
      });
    } catch (error) {
      authorityErrors.set(task.id, errMessage(error));
    }
  }

  const suspension = await launchSuspension(raw);
  const restoredRunningAgentIds: string[] = [];
  const unreadableMindMaps: string[] = [];
  const usedRestoredAgentIds = new Set<string>();
  const today = getLocalDateKey();

  setStore(
    produce((s) => {
      s.projects = projects;
      sortProjects(s.projects);
      s.lastProjectId = lastProjectId;
      s.lastTeleportProjectId = raw.lastTeleportProjectId ?? null;
      s.lastAgentId = lastAgentId;
      s.taskOrder = raw.taskOrder;
      s.activeTaskId = raw.activeTaskId;
      s.sidebarVisible = raw.sidebarVisible;
      s.sidebarInNarrowWindow = raw.sidebarInNarrowWindow === true;
      s.panelUserSize = resolveIncomingPanelUserSize(
        raw.panelUserSize,
        raw.panelSizes,
        raw.panelUserSizeMigratedV2,
      );
      s.globalScale = typeof raw.globalScale === 'number' ? raw.globalScale : 1;
      const completedTaskDate =
        typeof raw.completedTaskDate === 'string' ? raw.completedTaskDate : today;
      const completedTaskCountRaw = raw.completedTaskCount;
      const completedTaskCount =
        typeof completedTaskCountRaw === 'number' && Number.isFinite(completedTaskCountRaw)
          ? Math.max(0, Math.floor(completedTaskCountRaw))
          : 0;
      s.countedMergedPrs =
        completedTaskDate === today && Array.isArray(raw.countedMergedPrs)
          ? raw.countedMergedPrs.filter((value): value is string => typeof value === 'string')
          : [];
      if (completedTaskDate === today) {
        s.completedTaskDate = completedTaskDate;
        s.completedTaskCount = completedTaskCount;
      } else {
        s.completedTaskDate = today;
        s.completedTaskCount = 0;
      }
      const mergedLinesAddedRaw = raw.mergedLinesAdded;
      const mergedLinesRemovedRaw = raw.mergedLinesRemoved;
      s.mergedLinesAdded =
        typeof mergedLinesAddedRaw === 'number' && Number.isFinite(mergedLinesAddedRaw)
          ? Math.max(0, Math.floor(mergedLinesAddedRaw))
          : 0;
      s.mergedLinesRemoved =
        typeof mergedLinesRemovedRaw === 'number' && Number.isFinite(mergedLinesRemovedRaw)
          ? Math.max(0, Math.floor(mergedLinesRemovedRaw))
          : 0;
      s.terminalFont =
        typeof raw.terminalFont === 'string' && raw.terminalFont.trim()
          ? raw.terminalFont
          : DEFAULT_TERMINAL_FONT;
      s.terminalScreenReaderMode =
        typeof raw.terminalScreenReaderMode === 'boolean' ? raw.terminalScreenReaderMode : false;
      s.themePreset = isLookPreset(raw.themePreset) ? raw.themePreset : 'minimal';
      s.showPromptInput = typeof raw.showPromptInput === 'boolean' ? raw.showPromptInput : true;
      s.shellLayoutOverride = isShellLayoutMode(raw.shellLayoutOverride)
        ? raw.shellLayoutOverride
        : null;
      s.fontSmoothing = typeof raw.fontSmoothing === 'boolean' ? raw.fontSmoothing : true;
      s.windowState = parsePersistedWindowState(raw.windowState);
      s.autoTrustFolders = typeof raw.autoTrustFolders === 'boolean' ? raw.autoTrustFolders : false;
      s.showPlans = typeof raw.showPlans === 'boolean' ? raw.showPlans : true;
      s.kanbanHideDetails = raw.kanbanHideDetails === true;
      s.docTourCards = raw.docTourCards === true;
      s.agentTourFocus = raw.agentTourFocus === true;
      s.modelTaskNames = raw.modelTaskNames === true;
      s.autoBabysit = raw.autoBabysit === true;
      s.taskNameModel = isTaskNameModelId(raw.taskNameModel)
        ? raw.taskNameModel
        : DEFAULT_TASK_NAME_MODEL;
      s.taskSideCollapsed = raw.taskSideCollapsed === true;
      // The default AI model used to follow the naming model, with Claude upgraded to Sonnet.
      s.briefModel = isBriefModelId(raw.briefModel)
        ? raw.briefModel
        : raw.taskNameModel === 'luna'
          ? 'luna'
          : DEFAULT_BRIEF_MODEL;
      s.showCards = raw.showCards !== false;
      // Settings without cards are from before them: the free cards start off, offered once.
      s.cardDefinitions = Array.isArray(raw.cards)
        ? restoreCardDefinitions(raw.cards)
        : defaultCards(false);
      s.cardsOfferPending = raw.cardsOfferPending === true || !Array.isArray(raw.cards);
      // Task context, since removed, became the Plan card: whoever had it on gets the card.
      if (
        raw.taskContext === true &&
        !s.cardDefinitions.some((card) => card.id === 'plan') &&
        s.cardDefinitions.length < CARD_LIMITS.cards
      )
        s.cardDefinitions.push(appFactCard('plan', true));
      // The Links card came later: every install gets it once, on, hidden until it has links.
      if (
        raw.linksCardAdded !== true &&
        // A user's own card named Links holds the id; adding a second would overwrite its values.
        !s.cardDefinitions.some(
          (card) =>
            card.id === 'links' || (card.source.kind === 'app' && card.source.fact === 'links'),
        ) &&
        s.cardDefinitions.length < CARD_LIMITS.cards
      )
        s.cardDefinitions.push(linksCard());
      // Its predecessor confidencePrompt was an instruction to the task's agent, so it is not carried over.
      s.reviewGuidance =
        typeof raw.reviewGuidance === 'string' ? raw.reviewGuidance.slice(0, 4_000) : '';
      s.showSidebarProgress =
        typeof raw.showSidebarProgress === 'boolean' ? raw.showSidebarProgress : true;
      s.showUsageAsUsed = raw.showUsageAsUsed === true;
      s.sidebarNeedsInputFirst =
        typeof raw.sidebarNeedsInputFirst === 'boolean' ? raw.sidebarNeedsInputFirst : true;
      s.documentsCollapsed =
        typeof raw.documentsCollapsed === 'boolean' ? raw.documentsCollapsed : false;
      s.sidebarHidesIdleProjects = raw.sidebarHidesIdleProjects === true;
      s.desktopNotificationsEnabled =
        typeof raw.desktopNotificationsEnabled === 'boolean'
          ? raw.desktopNotificationsEnabled
          : false;
      s.keepCommitTimes = raw.keepCommitTimes === true;
      const rawOpacity = raw.inactiveColumnOpacity;
      s.inactiveColumnOpacity =
        typeof rawOpacity === 'number' &&
        Number.isFinite(rawOpacity) &&
        rawOpacity >= 0.1 &&
        rawOpacity <= 1.0
          ? Math.round(rawOpacity * 100) / 100
          : DEFAULT_INACTIVE_COLUMN_OPACITY;
      // 60% used to be the default and left text too faint to read. It is raised once, as a
      // saved one was seldom chosen; whoever picks it again keeps it.
      if (s.inactiveColumnOpacity === 0.6 && raw.inactiveColumnOpacityRaised !== true)
        s.inactiveColumnOpacity = DEFAULT_INACTIVE_COLUMN_OPACITY;

      const rawEditorCommand = raw.editorCommand;
      s.editorCommand = typeof rawEditorCommand === 'string' ? rawEditorCommand.trim() : '';

      s.tilesChosen = typeof raw.tilesEnabled === 'boolean';
      s.tilesEnabled = raw.tilesEnabled !== false;
      s.focusMode = raw.focusMode === true || !s.tilesEnabled;
      s.boardView = raw.boardView === true;
      s.boardSidePanelLeft = raw.boardSidePanelLeft === true;

      s.verboseLogging = typeof raw.verboseLogging === 'boolean' ? raw.verboseLogging : false;

      const rawDelay = raw.coordinatorNotificationDelayMs;
      s.coordinatorNotificationDelayMs =
        typeof rawDelay === 'number' &&
        Number.isFinite(rawDelay) &&
        rawDelay >= 5_000 &&
        rawDelay <= 300_000
          ? Math.round(rawDelay)
          : 60_000;

      const rawIndependentLimit = raw.maxIndependentTasksPerCreator;
      s.maxIndependentTasksPerCreator = clampIndependentTasksPerCreator(
        typeof rawIndependentLimit === 'number' ? rawIndependentLimit : Number.NaN,
      );

      s.shareDockerAgentAuth = raw.shareDockerAgentAuth === true;
      s.consultEnabled = raw.consultEnabled === true;

      if (typeof raw.activeCustomThemeId === 'string') {
        s.activeCustomThemeId = raw.activeCustomThemeId;
      }

      // Restore appearance mode and per-mode theme preferences
      const savedMode = raw.appearanceMode;
      s.appearanceMode =
        savedMode === 'light' || savedMode === 'dark' || savedMode === 'system'
          ? savedMode
          : 'dark';
      // Older saves omitted the Islands Dark slot. Preserve that preference;
      // new saves write the slot explicitly so future defaults can change safely.
      s.darkThemePreset = isLookPreset(raw.darkThemePreset)
        ? raw.darkThemePreset
        : raw.darkThemePreset === undefined && savedMode
          ? 'islands-dark'
          : defaultPresetForTone('dark');
      // Saves before Obsidian Light omitted the slot when it held the old
      // Islands Light default, so a missing slot keeps Islands Light. Only
      // fresh installs (no saved state) start on defaultPresetForTone('light').
      s.lightThemePreset = isLookPreset(raw.lightThemePreset)
        ? raw.lightThemePreset
        : 'islands-light';
      s.darkThemeCustomId =
        typeof raw.darkThemeCustomId === 'string' ? raw.darkThemeCustomId : null;
      s.lightThemeCustomId =
        typeof raw.lightThemeCustomId === 'string' ? raw.lightThemeCustomId : null;

      // Backward compat: if no appearanceMode was persisted, mirror the loaded
      // themePreset (and any active custom theme) into the appropriate slot.
      if (!savedMode) {
        const migratedCustomId =
          typeof raw.activeCustomThemeId === 'string' ? raw.activeCustomThemeId : null;
        if (isLookPreset(raw.themePreset) && raw.themePreset === 'islands-light') {
          s.appearanceMode = 'light';
          s.lightThemePreset = raw.themePreset;
          s.lightThemeCustomId = migratedCustomId;
        } else {
          s.appearanceMode = 'dark';
          if (isLookPreset(raw.themePreset)) s.darkThemePreset = raw.themePreset;
          s.darkThemeCustomId = migratedCustomId;
        }
      }

      s.mcpOrchestrationEnabled = raw.mcpOrchestrationEnabled !== false;
      s.allowCrossProjectReads = raw.allowCrossProjectReads === true;
      s.allowCrossProjectTasks = raw.allowCrossProjectTasks === true;
      s.documentWorkspacesEnabled = raw.documentWorkspacesEnabled === true;
      // On by default since leaving Experimental; only an explicit off is kept.
      s.voiceToursEnabled = raw.voiceToursEnabled !== false;
      s.voiceSpeed = parseVoiceSpeed(raw.voiceSpeed);
      s.documentFullWidth = raw.documentFullWidth === true;

      s.coordinatorControlHintDismissed = raw.coordinatorControlHintDismissed === true;

      s.preferUiMode = raw.preferUiMode === true;
      s.disableClaudeUiMode = raw.disableClaudeUiMode === true;
      s.showChatToolCalls = raw.showChatToolCalls === true;
      s.defaultSkipPermissions = raw.defaultSkipPermissions === true;
      s.defaultPropagateSkipPermissions = raw.defaultPropagateSkipPermissions === true;
      s.canvasOwnershipBadges = raw.canvasOwnershipBadges !== false;
      s.finishReview = raw.finishReview !== false;
      s.resumeAgentsOnLaunch = raw.resumeAgentsOnLaunch !== false;
      s.reviewModel = restoreReviewModel(raw.reviewModel);

      s.autoStartRemoteAccess = raw.autoStartRemoteAccess === true;

      const rawDockerImage = raw.dockerImage;
      s.dockerImage =
        typeof rawDockerImage === 'string' && rawDockerImage.trim()
          ? rawDockerImage.trim()
          : 'parallel-code-agent:latest';

      const provider: AskCodeProvider =
        raw.askCodeProvider === 'minimax' || raw.askCodeProvider === 'codex'
          ? raw.askCodeProvider
          : 'claude';
      s.askCodeProvider = provider;
      const savedModel = raw.askCodeModel;
      s.askCodeModel = isAskCodeModel(provider, savedModel)
        ? savedModel
        : provider === 'minimax'
          ? 'MiniMax-M2.7' // Older saves omitted the previous default; do not switch it silently.
          : defaultAskCodeModel(provider);
      s.askCodeEffort = loadAskCodeEffort(raw.askCodeEffort);

      // Restore custom agents
      if (Array.isArray(raw.customAgents)) {
        s.customAgents = raw.customAgents.filter(
          (a: unknown): a is AgentDef =>
            typeof a === 'object' &&
            a !== null &&
            typeof (a as AgentDef).id === 'string' &&
            typeof (a as AgentDef).name === 'string' &&
            typeof (a as AgentDef).command === 'string',
        );
      }

      if (raw.agentEnvFiles && typeof raw.agentEnvFiles === 'object') {
        s.agentEnvFiles = Object.fromEntries(
          Object.entries(raw.agentEnvFiles as Record<string, unknown>).filter(
            (entry): entry is [string, string] => typeof entry[1] === 'string' && !!entry[1].trim(),
          ),
        );
      }

      if (typeof raw.keybindingMigrationDismissed === 'boolean') {
        s.keybindingMigrationDismissed = raw.keybindingMigrationDismissed;
      }

      // Users who set the app up before feature tips existed already found
      // their way around; they can turn the tips on in Settings.
      s.featureHintsEnabled = raw.featureHintsEnabled === true;
      s.seenFeatureHints = Array.isArray(raw.seenFeatureHints)
        ? raw.seenFeatureHints.filter(isFeatureHintId)
        : [];
      s.superProductivityGrouping = isSpGrouping(raw.superProductivityGrouping)
        ? raw.superProductivityGrouping
        : raw.superProductivityGroupTasks === true
          ? 'project'
          : 'off';
      s.superProductivityPickBlock = raw.superProductivityPickBlock === true;
      s.superProductivityUnplannedTag = restoreSpTag(raw.superProductivityUnplannedTag);
      s.superProductivityCategoryTags = Array.isArray(raw.superProductivityCategoryTags)
        ? raw.superProductivityCategoryTags.flatMap((tag) => restoreSpTag(tag) ?? [])
        : [];
      const rawMinFocus = raw.superProductivityMinFocusMs;
      s.superProductivityMinFocusMs =
        typeof rawMinFocus === 'number' && SP_MIN_FOCUS_CHOICES_MS.includes(rawMinFocus)
          ? rawMinFocus
          : SP_FOCUS_SETTLE_MS;
      s.taskIdeas = restoreTaskIdeas(raw.taskIdeas);
      s.lastIdeaProjectId =
        typeof raw.lastIdeaProjectId === 'string' ? raw.lastIdeaProjectId : null;
      s.visualizations = restoreVisualizations(raw.visualizations);
      s.activeVisualizationId =
        typeof raw.activeVisualizationId === 'string' ? raw.activeVisualizationId : null;

      // Make custom agents findable during task restoration
      for (const ca of s.customAgents) {
        if (!s.availableAgents.some((a) => a.id === ca.id)) {
          s.availableAgents.push(ca);
        }
      }

      const hiddenTaskIds = hiddenAgentTaskIds(projects);
      for (const taskId of new Set([...raw.taskOrder, ...hiddenTaskIds])) {
        const pt = raw.tasks[taskId];
        if (!pt) continue;

        const agentDefs = persistedAgentDefs(pt, s.availableAgents);
        const agentIds = restoredAgentIds(pt, agentDefs.length, usedRestoredAgentIds);

        const shellAgentIds: string[] = [];
        for (let i = 0; i < pt.shellCount; i++) {
          shellAgentIds.push(crypto.randomUUID());
        }

        const legacy = pt as PersistedTask & { directMode?: boolean };
        const task: Task = {
          id: pt.id,
          name: pt.name,
          nameIsAutoGenerated:
            pt.nameIsAutoGenerated === true
              ? true
              : pt.nameIsAutoGenerated === false
                ? false
                : undefined,
          projectId: pt.projectId ?? '',
          branchName: pt.branchName,
          worktreePath: hiddenTaskIds.includes(taskId)
            ? (projects.find((project) => project.id === pt.projectId)?.path ?? pt.worktreePath)
            : pt.worktreePath,
          agentIds,
          agentSessionIds: restoredAgentSessionIds(pt, agentIds),
          selectedAgentId: validAgentId(pt.selectedAgentId, agentIds) ?? agentIds[0],
          aiTerminalLayout: pt.aiTerminalLayout === 'tabs' ? 'tabs' : undefined,
          mainAgentView: pt.mainAgentView === 'chat' ? 'chat' : undefined,
          codexChatThreadId:
            typeof pt.codexChatThreadId === 'string' ? pt.codexChatThreadId : undefined,
          codexChatHandoff: restoredCodexHandoff(pt.codexChatHandoff),
          chatPermissionMode: isChatPermissionMode(pt.chatPermissionMode)
            ? pt.chatPermissionMode
            : undefined,
          chatSessions: restoreChatSessions(pt.chatSessions),
          claudeChatSessionId:
            typeof pt.claudeChatSessionId === 'string' ? pt.claudeChatSessionId : undefined,
          shellAgentIds,
          snoozedUntil: restoredSnoozedUntil(pt.snoozedUntil),
          snoozedUntilCi: pt.snoozedUntilCi === true ? true : undefined,
          snoozedUntilTaskId:
            typeof pt.snoozedUntilTaskId === 'string' ? pt.snoozedUntilTaskId : undefined,
          prBabysit: restoredPrBabysit(pt.prBabysit),
          prFollowUp: restoredPrFollowUp(pt.prFollowUp),
          autoBabysatPrs: restoredStringList(pt.autoBabysatPrs),
          notes: pt.notes,
          ...revealingDraft(
            restoredQueuedPrompt({
              initialPrompt: pt.initialPrompt,
              promptDraft: pt.promptDraft,
              planHandoff: restorePlanHandoff(pt.planHandoff),
              firstPaneSessionId: restoredAgentSessionIds(pt, agentIds)?.[agentIds[0]],
            }),
          ),
          browserUrl: typeof pt.browserUrl === 'string' ? pt.browserUrl : undefined,
          portBase: isPortBase(pt.portBase) ? pt.portBase : undefined,
          lastPrompt: pt.lastPrompt,
          promptHistory: restoredPromptHistory(pt.promptHistory),
          promptedAgentIds: restoredPromptedAgentIds(pt, agentIds),
          gitIsolation: legacy.gitIsolation ?? (legacy.directMode ? 'direct' : 'worktree'),
          baseBranch: legacy.baseBranch || undefined,
          externalWorktree: pt.externalWorktree,
          keptAfterMerge: pt.keptAfterMerge === true ? true : undefined,
          skipPermissions: pt.skipPermissions === true,
          extraFolders: sanitizeExtraFolders(pt.extraFolders),
          codexAutoReview: typeof pt.codexAutoReview === 'boolean' ? pt.codexAutoReview : undefined,
          dockerMode: pt.dockerMode === true ? true : undefined,
          dockerSource:
            pt.dockerMode === true
              ? (pt.dockerSource ??
                inferDockerSource(typeof pt.dockerImage === 'string' ? pt.dockerImage : undefined))
              : undefined,
          dockerImage: typeof pt.dockerImage === 'string' ? pt.dockerImage : undefined,
          dockerSubTask: pt.dockerMode === true && pt.dockerSubTask === true ? true : undefined,
          githubUrl: pt.githubUrl,
          foreignCode: pt.foreignCode === true ? true : undefined,
          prUrl: pt.prUrl,
          cloudSessionId: isClaudeSessionId(pt.cloudSessionId) ? pt.cloudSessionId : undefined,
          superProductivity: restoreSuperProductivityLink(pt.superProductivity),
          superProductivityPlacement: restoreSpPlacement(pt.superProductivityPlacement),
          savedInitialPrompt: pt.savedInitialPrompt,
          savedSelectedAgentIndex: validAgentIndex(pt.savedSelectedAgentIndex),
          savedPromptedAgentIndexes: validPromptedAgentIndexes(pt.savedPromptedAgentIndexes),
          planFileName: pt.planFileName,
          ...restoredCanvas(pt),
          ...restoreTaskMindMap(pt, unreadableMindMaps),
          agentTour: restoreAgentTour(pt.agentTour),
          reasoningProfile: normalizeReasoningProfile(pt.reasoningProfile),
          canvasTaskLinks: restoreCanvasTaskLinks(pt.canvasTaskLinks),
          reasoningWorkspaces: restoreReasoningWorkspaces(pt.reasoningWorkspaces),
          branchAdoptedFrom: validBranch(pt.branchAdoptedFrom, pt.branchName),
          branchOfferDismissed: validBranch(pt.branchOfferDismissed),
          delegationParent: pt.delegationParent === true,
          delegationPaused: pt.delegationPaused === true,
          coordinatorMessagesHeld: pt.coordinatorMessagesHeld === true,
          integrationPolicy:
            pt.integrationPolicy === 'review'
              ? 'review'
              : pt.integrationPolicy === 'automatic'
                ? 'automatic'
                : undefined,
          coordinatorMode: pt.coordinatorMode,
          autoMergeChildren: pt.autoMergeChildren,
          autoSendChildUpdates: pt.autoSendChildUpdates,
          propagateSkipPermissions: pt.propagateSkipPermissions,
          maxConcurrentTasks: restoredMaxConcurrentTasks(pt.maxConcurrentTasks),
          coordinatedBy: pt.coordinatedBy,
          createdByTaskId: restoredTaskRef(pt.createdByTaskId),
          handedToTaskId: restoredTaskRef(pt.handedToTaskId),
          scheduleId: restoredTaskRef(pt.scheduleId),
          controlledBy:
            pt.controlledBy ?? (pt.coordinatorMode || pt.coordinatedBy ? 'coordinator' : undefined),
          // Defer TerminalView spawn until StartMCPServer/hydrateTask complete —
          // the config file has a stale token from the previous session until then.
          mcpStartupStatus:
            pt.coordinatorMode || pt.coordinatedBy ? ('pending' as const) : undefined,
          mcpConfigPath: pt.mcpConfigPath,
          // Without it, cleanup deletes an instruction file that was empty before the rules went in.
          preambleFileExistedBefore: pt.preambleFileExistedBefore === true || undefined,
          completion: parseCompletionRecord(pt.completion),
          reviewRevision:
            Number.isSafeInteger(pt.reviewRevision) && (pt.reviewRevision ?? -1) >= 0
              ? pt.reviewRevision
              : undefined,
          signalDoneReceived: pt.signalDoneReceived,
          signalDoneAt: pt.signalDoneAt,
          signalDoneConsumed: pt.signalDoneConsumed,
          closeSuggestion: parseCloseSuggestion(pt.closeSuggestion),
          needsReview: pt.needsReview,
          verification: pt.verification,
          verificationRun: restoredVerificationRun(pt.verificationRun),
          lastVerifyPass: restoredVerifyPass(pt.lastVerifyPass),
          lastVisit: restoreTaskVisit(pt.lastVisit),
          evidence: restoredCheckSuite(pt.evidence),
          cards: restoreRatedTaskCards(pt.cards, pt.confidence),
          agentPlan: restoreTaskAgentPlan(pt.agentPlan),
          planHandoff: restorePlanHandoff(pt.planHandoff),
          finishItems: restoreTaskFinishItems(pt.finishItems),
          finishRequest: restoreFinishRequest(pt.finishRequest),
          finishedTurn: restoreFinishedTurn(pt.finishedTurn),
          taskSuggestions: restoreTaskSuggestions(pt.taskSuggestions),
          reviewDismissed: restoreReviewDismissed(pt.reviewDismissed),
          reviewModel:
            pt.reviewModel === undefined ? undefined : restoreReviewModel(pt.reviewModel),
          landingState: pt.landingState,
          landingReason: pt.landingReason,
          landingSummary: pt.landingSummary,
          landedMetadata: pt.landedMetadata,
        };
        reopenClaudeChatInTerminal(task, agentDefs[0]?.id, s.disableClaudeUiMode);

        s.tasks[taskId] = task;

        for (let i = 0; i < agentDefs.length; i++) {
          const agentId = agentIds[i];
          const agentDef = agentDefs[i];
          const suspended = restoresSuspended(pt, agentId, suspension);
          const agent: Agent = {
            id: agentId,
            taskId,
            def: agentDef,
            resumed: true,
            status: suspended ? 'exited' : 'running',
            exitCode: null,
            signal: suspended ? SUSPENDED_SIGNAL : null,
            lastOutput: [],
            generation: 0,
            spawnDelayMs:
              agentDefs.length > 1 && i > 0 ? i * RESTORED_AGENT_SPAWN_STAGGER_MS : undefined,
            attachExisting: true,
          };
          s.agents[agentId] = agent;
          if (!suspended) restoredRunningAgentIds.push(agentId);
        }
      }

      // Restore terminals
      const rawTerminals = (raw.terminals ?? {}) as Record<string, { id: string; name: string }>;
      for (const termId of raw.taskOrder) {
        const pt = rawTerminals[termId];
        if (!pt) continue;
        const agentId = crypto.randomUUID();
        s.terminals[termId] = { id: pt.id, name: pt.name, agentId };
      }

      // Remove orphaned entries from taskOrder
      s.taskOrder = s.taskOrder.filter((id) => s.tasks[id] || s.terminals[id]);

      // Restore collapsed tasks
      const collapsedOrder = raw.collapsedTaskOrder ?? [];
      for (const taskId of collapsedOrder) {
        const pt = raw.tasks[taskId];
        if (!pt || !pt.collapsed) continue;

        const agentDefs = persistedAgentDefs(pt, s.availableAgents);

        const legacyCollapsed = pt as PersistedTask & { directMode?: boolean };
        const task: Task = {
          id: pt.id,
          name: pt.name,
          nameIsAutoGenerated:
            pt.nameIsAutoGenerated === true
              ? true
              : pt.nameIsAutoGenerated === false
                ? false
                : undefined,
          projectId: pt.projectId ?? '',
          branchName: pt.branchName,
          worktreePath: pt.worktreePath,
          agentIds: [],
          selectedAgentId: undefined,
          aiTerminalLayout: pt.aiTerminalLayout === 'tabs' ? 'tabs' : undefined,
          mainAgentView: pt.mainAgentView === 'chat' ? 'chat' : undefined,
          codexChatThreadId:
            typeof pt.codexChatThreadId === 'string' ? pt.codexChatThreadId : undefined,
          codexChatHandoff: restoredCodexHandoff(pt.codexChatHandoff),
          chatPermissionMode: isChatPermissionMode(pt.chatPermissionMode)
            ? pt.chatPermissionMode
            : undefined,
          chatSessions: restoreChatSessions(pt.chatSessions),
          claudeChatSessionId:
            typeof pt.claudeChatSessionId === 'string' ? pt.claudeChatSessionId : undefined,
          shellAgentIds: [],
          notes: pt.notes,
          // Collapsed tasks have no pane, so a queued plan is never kept.
          ...revealingDraft(
            restoredQueuedPrompt({
              initialPrompt: pt.initialPrompt,
              promptDraft: pt.promptDraft,
              planHandoff: restorePlanHandoff(pt.planHandoff),
              firstPaneSessionId: undefined,
            }),
          ),
          browserUrl: typeof pt.browserUrl === 'string' ? pt.browserUrl : undefined,
          portBase: isPortBase(pt.portBase) ? pt.portBase : undefined,
          lastPrompt: pt.lastPrompt,
          promptHistory: restoredPromptHistory(pt.promptHistory),
          promptedAgentIds: restoredPromptedAgentIds(pt, []),
          gitIsolation:
            legacyCollapsed.gitIsolation ?? (legacyCollapsed.directMode ? 'direct' : 'worktree'),
          baseBranch: legacyCollapsed.baseBranch || undefined,
          externalWorktree: pt.externalWorktree,
          keptAfterMerge: pt.keptAfterMerge === true ? true : undefined,
          skipPermissions: pt.skipPermissions === true,
          extraFolders: sanitizeExtraFolders(pt.extraFolders),
          codexAutoReview: typeof pt.codexAutoReview === 'boolean' ? pt.codexAutoReview : undefined,
          dockerMode: pt.dockerMode === true ? true : undefined,
          dockerSource:
            pt.dockerMode === true
              ? (pt.dockerSource ??
                inferDockerSource(typeof pt.dockerImage === 'string' ? pt.dockerImage : undefined))
              : undefined,
          dockerImage: typeof pt.dockerImage === 'string' ? pt.dockerImage : undefined,
          dockerSubTask: pt.dockerMode === true && pt.dockerSubTask === true ? true : undefined,
          githubUrl: pt.githubUrl,
          foreignCode: pt.foreignCode === true ? true : undefined,
          prUrl: pt.prUrl,
          cloudSessionId: isClaudeSessionId(pt.cloudSessionId) ? pt.cloudSessionId : undefined,
          superProductivity: restoreSuperProductivityLink(pt.superProductivity),
          superProductivityPlacement: restoreSpPlacement(pt.superProductivityPlacement),
          savedInitialPrompt: pt.savedInitialPrompt,
          savedSelectedAgentIndex: validAgentIndex(pt.savedSelectedAgentIndex),
          savedPromptedAgentIndexes: validPromptedAgentIndexes(pt.savedPromptedAgentIndexes),
          worktreeSuspended: pt.worktreeSuspended === true || undefined,
          planFileName: pt.planFileName,
          ...restoredCanvas(pt),
          ...restoreTaskMindMap(pt, unreadableMindMaps),
          agentTour: restoreAgentTour(pt.agentTour),
          reasoningProfile: normalizeReasoningProfile(pt.reasoningProfile),
          canvasTaskLinks: restoreCanvasTaskLinks(pt.canvasTaskLinks),
          reasoningWorkspaces: restoreReasoningWorkspaces(pt.reasoningWorkspaces),
          branchAdoptedFrom: validBranch(pt.branchAdoptedFrom, pt.branchName),
          branchOfferDismissed: validBranch(pt.branchOfferDismissed),
          collapsed: true,
          snoozedUntil: restoredSnoozedUntil(pt.snoozedUntil),
          // A collapsed task keeps its PR: babysitting picks up where it left off.
          prBabysit: restoredPrBabysit(pt.prBabysit),
          prFollowUp: restoredPrFollowUp(pt.prFollowUp),
          autoBabysatPrs: restoredStringList(pt.autoBabysatPrs),
          savedAgentSessionIds: Array.isArray(pt.savedAgentSessionIds)
            ? agentDefs.map((_, index) => {
                const id = pt.savedAgentSessionIds?.[index];
                return isSessionId(id) ? id : null;
              })
            : undefined,
          savedAgentIds: restoredSavedAgentIds(pt, agentDefs.length),
          savedAgentDef: agentDefs[0],
          savedAgentDefs: agentDefs.length > 0 ? agentDefs : undefined,
          delegationParent: pt.delegationParent === true,
          delegationPaused: pt.delegationPaused === true,
          coordinatorMessagesHeld: pt.coordinatorMessagesHeld === true,
          integrationPolicy:
            pt.integrationPolicy === 'review'
              ? 'review'
              : pt.integrationPolicy === 'automatic'
                ? 'automatic'
                : undefined,
          coordinatorMode: pt.coordinatorMode,
          autoMergeChildren: pt.autoMergeChildren,
          autoSendChildUpdates: pt.autoSendChildUpdates,
          propagateSkipPermissions: pt.propagateSkipPermissions,
          maxConcurrentTasks: restoredMaxConcurrentTasks(pt.maxConcurrentTasks),
          coordinatedBy: pt.coordinatedBy,
          createdByTaskId: restoredTaskRef(pt.createdByTaskId),
          handedToTaskId: restoredTaskRef(pt.handedToTaskId),
          scheduleId: restoredTaskRef(pt.scheduleId),
          controlledBy:
            pt.controlledBy ?? (pt.coordinatorMode || pt.coordinatedBy ? 'coordinator' : undefined),
          mcpStartupStatus:
            pt.coordinatorMode || pt.coordinatedBy ? ('pending' as const) : undefined,
          mcpConfigPath: pt.mcpConfigPath,
          // Without it, cleanup deletes an instruction file that was empty before the rules went in.
          preambleFileExistedBefore: pt.preambleFileExistedBefore === true || undefined,
          completion: parseCompletionRecord(pt.completion),
          reviewRevision:
            Number.isSafeInteger(pt.reviewRevision) && (pt.reviewRevision ?? -1) >= 0
              ? pt.reviewRevision
              : undefined,
          signalDoneReceived: pt.signalDoneReceived,
          signalDoneAt: pt.signalDoneAt,
          signalDoneConsumed: pt.signalDoneConsumed,
          closeSuggestion: parseCloseSuggestion(pt.closeSuggestion),
          needsReview: pt.needsReview,
          verification: pt.verification,
          verificationRun: restoredVerificationRun(pt.verificationRun),
          lastVerifyPass: restoredVerifyPass(pt.lastVerifyPass),
          lastVisit: restoreTaskVisit(pt.lastVisit),
          evidence: restoredCheckSuite(pt.evidence),
          cards: restoreRatedTaskCards(pt.cards, pt.confidence),
          agentPlan: restoreTaskAgentPlan(pt.agentPlan),
          planHandoff: restorePlanHandoff(pt.planHandoff),
          finishItems: restoreTaskFinishItems(pt.finishItems),
          finishRequest: restoreFinishRequest(pt.finishRequest),
          finishedTurn: restoreFinishedTurn(pt.finishedTurn),
          taskSuggestions: restoreTaskSuggestions(pt.taskSuggestions),
          reviewDismissed: restoreReviewDismissed(pt.reviewDismissed),
          reviewModel:
            pt.reviewModel === undefined ? undefined : restoreReviewModel(pt.reviewModel),
          landingState: pt.landingState,
          landingReason: pt.landingReason,
          landingSummary: pt.landingSummary,
          landedMetadata: pt.landedMetadata,
        };

        s.tasks[taskId] = task;
      }
      s.collapsedTaskOrder = collapsedOrder.filter((id) => s.tasks[id]);

      // Defensive: ensure no task appears in both arrays (corrupted state)
      const activeSet = new Set(s.taskOrder);
      s.collapsedTaskOrder = s.collapsedTaskOrder.filter((id) => !activeSet.has(id));

      // Only listed panels can be active before a document workspace opens.
      // Otherwise focus mode hides every coding task after a restart.
      const activeValid =
        s.activeTaskId !== null &&
        s.taskOrder.includes(s.activeTaskId) &&
        (s.tasks[s.activeTaskId] !== undefined || s.terminals[s.activeTaskId] !== undefined);
      if (!activeValid) s.activeTaskId = null;
      if (s.focusMode && s.activeTaskId === null) {
        s.activeTaskId = s.taskOrder[0] ?? null;
        if (s.activeTaskId === null) s.focusMode = !s.tilesEnabled;
      }

      restoredRunningAgentIds.push(...startActiveTaskAgents(s));

      // Set activeAgentId from the active task
      if (s.activeTaskId && s.tasks[s.activeTaskId]) {
        const task = s.tasks[s.activeTaskId];
        s.activeAgentId = effectiveAgentId(task);
      }
    }),
  );

  if (detachedRestores.length > 0) {
    showNotification(
      `Restored ${detachedRestores.join(', ')} as independent tasks because their parent is missing. Work is preserved; child launches are paused.`,
      { tone: 'error' },
    );
  }
  for (const [taskId, error] of authorityErrors) {
    if (store.tasks[taskId])
      showNotification(`Delegation unavailable for ${store.tasks[taskId].name}: ${error}`, {
        tone: 'error',
      });
  }

  // Restored agents are considered running; reflect that immediately in task status dots.
  // One batch, so views reading every task's status update once, not once per agent.
  batch(() => {
    for (const agentId of restoredRunningAgentIds) markAgentSpawned(agentId);
  });

  syncTerminalCounter();

  // Await migration of any customThemes found in state.json to individual CSS files.
  // Runs after the produce block so it can be properly awaited. loadCustomThemes() in
  // App.tsx runs after loadState() returns, so the files will exist before the load.
  if (raw.customThemes && typeof raw.customThemes === 'object') {
    const migrations: Promise<unknown>[] = [];
    for (const [id, entry] of Object.entries(raw.customThemes as Record<string, unknown>)) {
      try {
        const validated = validateCustomTheme(entry);
        const css = themeToCss(
          validated.name,
          validated.description ?? '',
          validated.terminalBackground,
          validated.vars,
        );
        migrations.push(invoke(IPC.SaveCustomTheme, { id, css }));
      } catch {
        // skip malformed entries
      }
    }
    if (migrations.length > 0) await Promise.allSettled(migrations);
  }

  // Auto-start the remote (Connect phone) server so a phone can connect without
  // opening the modal first. Best-effort — a failure (e.g. coordinator active)
  // must not block app startup.
  if (store.autoStartRemoteAccess) {
    startRemoteAccess().catch((e) => console.warn('Failed to auto-start remote access:', e));
  }
  if (unreadableMindMaps.length) {
    logWarn('persistence', 'Kept unreadable mind maps aside', { tasks: unreadableMindMaps });
    showNotification(
      `The saved mind map of ${unreadableMindMaps.join(', ')} could not be read; it is kept on disk but cannot be shown.`,
      { tone: 'error' },
    );
  }
  stateLoaded = true;
}
