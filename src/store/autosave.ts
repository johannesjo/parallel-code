import { createEffect } from 'solid-js';
import { store, saveState } from './store';
import { hiddenAgentTaskIds } from '../documents/task-id';
import { isOwnMessage, ownImages } from '../lib/project-chat-outbox';
import type { PersistedTask } from './types';

/**
 * Saved task fields the snapshot need not list: fixed when the task is made,
 * which adds its id to the snapshot; following its agent ids; watched by
 * typedTextSnapshot or activeTaskSnapshot; or read from older saves and never written.
 */
type TaskFieldsWatchedElsewhere =
  | 'id'
  | 'projectId'
  | 'worktreePath'
  | 'agentDef'
  | 'agentDefs'
  | 'notes'
  | 'promptDraft'
  | 'lastVisit'
  | 'canvasPath'
  | 'confidence';

/** Every other saved task field: the type fails to check if one is missing. */
type WatchedTaskFields = {
  [K in Exclude<keyof PersistedTask, TaskFieldsWatchedElsewhere>]-?: unknown;
};

function persistedTaskIds(): string[] {
  return [
    ...store.taskOrder,
    ...store.collapsedTaskOrder,
    ...hiddenAgentTaskIds(store.projects),
  ].filter((id) => store.tasks[id]);
}

/** Build a snapshot string of all persisted fields except typed text. Using
 *  JSON.stringify creates a single reactive dependency on the serialized form —
 *  the effect only re-runs when a persisted value actually changes, instead of
 *  on every individual field mutation (cursor moves, panel resizes, etc.).
 *  A setting saved but missing here is written only when something else
 *  changes; its coverage test lists every such setting, and WatchedTaskFields
 *  requires every saved task field. */
export function structuralSnapshot(): string {
  return JSON.stringify({
    // A waiting message's images never change under its id, so their number stands in for them.
    projects: store.projects.map((project) => ({
      ...project,
      projectChatOutbox: project.projectChatOutbox?.map((item) =>
        isOwnMessage(item) ? { ...item, images: ownImages(item).length } : item,
      ),
    })),
    lastProjectId: store.lastProjectId,
    lastTeleportProjectId: store.lastTeleportProjectId,
    lastAgentId: store.lastAgentId,
    taskOrder: store.taskOrder,
    collapsedTaskOrder: store.collapsedTaskOrder,
    sidebarVisible: store.sidebarVisible,
    sidebarInNarrowWindow: store.sidebarInNarrowWindow,
    globalScale: store.globalScale,
    completedTaskDate: store.completedTaskDate,
    completedTaskCount: store.completedTaskCount,
    countedMergedPrs: store.countedMergedPrs,
    mergedLinesAdded: store.mergedLinesAdded,
    mergedLinesRemoved: store.mergedLinesRemoved,
    terminalFont: store.terminalFont,
    terminalScreenReaderMode: store.terminalScreenReaderMode,
    themePreset: store.themePreset,
    windowState: store.windowState,
    autoTrustFolders: store.autoTrustFolders,
    showPlans: store.showPlans,
    kanbanHideDetails: store.kanbanHideDetails,
    docTourCards: store.docTourCards,
    agentTourFocus: store.agentTourFocus,
    preferUiMode: store.preferUiMode,
    disableClaudeUiMode: store.disableClaudeUiMode,
    showChatToolCalls: store.showChatToolCalls,
    defaultSkipPermissions: store.defaultSkipPermissions,
    defaultPropagateSkipPermissions: store.defaultPropagateSkipPermissions,
    canvasOwnershipBadges: store.canvasOwnershipBadges,
    finishReview: store.finishReview,
    resumeAgentsOnLaunch: store.resumeAgentsOnLaunch,
    reviewModel: store.reviewModel,
    modelTaskNames: store.modelTaskNames,
    autoBabysit: store.autoBabysit,
    taskNameModel: store.taskNameModel,
    taskSideCollapsed: store.taskSideCollapsed,
    briefModel: store.briefModel,
    showCards: store.showCards,
    cardDefinitions: store.cardDefinitions,
    cardsOfferPending: store.cardsOfferPending,
    reviewGuidance: store.reviewGuidance,
    showSidebarProgress: store.showSidebarProgress,
    showUsageAsUsed: store.showUsageAsUsed,
    sidebarNeedsInputFirst: store.sidebarNeedsInputFirst,
    documentsCollapsed: store.documentsCollapsed,
    sidebarHidesIdleProjects: store.sidebarHidesIdleProjects,
    desktopNotificationsEnabled: store.desktopNotificationsEnabled,
    keepCommitTimes: store.keepCommitTimes,
    inactiveColumnOpacity: store.inactiveColumnOpacity,
    editorCommand: store.editorCommand,
    customAgents: store.customAgents,
    agentEnvFiles: store.agentEnvFiles,
    askCodeEffort: store.askCodeEffort,
    focusMode: store.focusMode,
    tilesEnabled: store.tilesEnabled,
    tilesChosen: store.tilesChosen,
    boardView: store.boardView,
    boardSidePanelLeft: store.boardSidePanelLeft,
    coordinatorNotificationDelayMs: store.coordinatorNotificationDelayMs,
    maxIndependentTasksPerCreator: store.maxIndependentTasksPerCreator,
    mcpOrchestrationEnabled: store.mcpOrchestrationEnabled,
    allowCrossProjectReads: store.allowCrossProjectReads,
    allowCrossProjectTasks: store.allowCrossProjectTasks,
    documentWorkspacesEnabled: store.documentWorkspacesEnabled,
    voiceToursEnabled: store.voiceToursEnabled,
    voiceSpeed: store.voiceSpeed,
    coordinatorControlHintDismissed: store.coordinatorControlHintDismissed,
    featureHintsEnabled: store.featureHintsEnabled,
    seenFeatureHints: store.seenFeatureHints,
    superProductivityGrouping: store.superProductivityGrouping,
    superProductivityPickBlock: store.superProductivityPickBlock,
    superProductivityUnplannedTag: store.superProductivityUnplannedTag,
    superProductivityCategoryTags: store.superProductivityCategoryTags,
    superProductivityMinFocusMs: store.superProductivityMinFocusMs,
    taskIdeas: store.taskIdeas,
    // A page's text never changes under its id (saveVisualization), so the id stands in for it.
    visualizations: store.visualizations.map((page) => [page.id, page.name, page.grantedDigest]),
    activeVisualizationId: store.activeVisualizationId,
    lastIdeaProjectId: store.lastIdeaProjectId,
    autoStartRemoteAccess: store.autoStartRemoteAccess,
    shareDockerAgentAuth: store.shareDockerAgentAuth,
    consultEnabled: store.consultEnabled,
    appearanceMode: store.appearanceMode,
    lightThemePreset: store.lightThemePreset,
    lightThemeCustomId: store.lightThemeCustomId,
    darkThemePreset: store.darkThemePreset,
    darkThemeCustomId: store.darkThemeCustomId,
    activeCustomThemeId: store.activeCustomThemeId,
    showPromptInput: store.showPromptInput,
    shellLayoutOverride: store.shellLayoutOverride,
    fontSmoothing: store.fontSmoothing,
    verboseLogging: store.verboseLogging,
    dockerImage: store.dockerImage,
    askCodeProvider: store.askCodeProvider,
    askCodeModel: store.askCodeModel,
    keybindingMigrationDismissed: store.keybindingMigrationDismissed,
    documentFullWidth: store.documentFullWidth,
    tasks: Object.fromEntries(
      persistedTaskIds().map((id) => {
        const t = store.tasks[id];
        const fields: WatchedTaskFields = {
          browserUrl: t.browserUrl,
          portBase: t.portBase,
          mindMap: t.mindMap,
          agentTour: t.agentTour?.payload,
          reasoningWorkspaces: t.reasoningWorkspaces,
          lastPrompt: t.lastPrompt,
          promptHistory: t.promptHistory,
          name: t.name,
          gitIsolation: t.gitIsolation,
          baseBranch: t.baseBranch,
          branchName: t.branchName,
          branchAdoptedFrom: t.branchAdoptedFrom,
          branchOfferDismissed: t.branchOfferDismissed,
          externalWorktree: t.externalWorktree,
          keptAfterMerge: t.keptAfterMerge,
          savedInitialPrompt: t.savedInitialPrompt,
          collapsed: t.collapsed,
          snoozedUntil: t.snoozedUntil,
          snoozedUntilCi: t.snoozedUntilCi,
          snoozedUntilTaskId: t.snoozedUntilTaskId,
          prBabysit: t.prBabysit,
          prFollowUp: t.prFollowUp,
          autoBabysatPrs: t.autoBabysatPrs,
          agentSessionIds: t.agentSessionIds,
          savedAgentSessionIds: t.savedAgentSessionIds,
          coordinatedBy: t.coordinatedBy,
          coordinatorMode: t.coordinatorMode,
          autoMergeChildren: t.autoMergeChildren,
          autoSendChildUpdates: t.autoSendChildUpdates,
          propagateSkipPermissions: t.propagateSkipPermissions,
          maxConcurrentTasks: t.maxConcurrentTasks,
          delegationParent: t.delegationParent,
          delegationPaused: t.delegationPaused,
          coordinatorMessagesHeld: t.coordinatorMessagesHeld,
          integrationPolicy: t.integrationPolicy,
          mcpConfigPath: t.mcpConfigPath,
          preambleFileExistedBefore: t.preambleFileExistedBefore,
          completion: t.completion,
          reviewRevision: t.reviewRevision,
          signalDoneReceived: t.signalDoneReceived,
          signalDoneAt: t.signalDoneAt,
          signalDoneConsumed: t.signalDoneConsumed,
          closeSuggestion: t.closeSuggestion,
          needsReview: t.needsReview,
          verification: t.verification,
          verificationRun: t.verificationRun,
          evidence: t.evidence,
          cards: t.cards,
          agentPlan: t.agentPlan,
          finishItems: t.finishItems,
          finishRequest: t.finishRequest,
          finishedTurn: t.finishedTurn,
          taskSuggestions: t.taskSuggestions,
          reviewDismissed: t.reviewDismissed,
          reviewModel: t.reviewModel,
          landingState: t.landingState,
          landingReason: t.landingReason,
          landingSummary: t.landingSummary,
          landedMetadata: t.landedMetadata,
          controlledBy: t.controlledBy,
          superProductivity: t.superProductivity,
          superProductivityPlacement: t.superProductivityPlacement,
          // Switching between chat and terminal, or between agents and shells,
          // writes only these.
          mainAgentView: t.mainAgentView,
          selectedAgentId: t.selectedAgentId,
          shellCount: t.shellAgentIds.length,
          claudeChatSessionId: t.claudeChatSessionId,
          codexChatThreadId: t.codexChatThreadId,
          codexChatHandoff: t.codexChatHandoff,
          chatPermissionMode: t.chatPermissionMode,
          cloudSessionId: t.cloudSessionId,
          // Each changes on its own too: suspending a worktree, handing over a
          // plan, finding a PR, opening a canvas tab, flipping the agents to tabs.
          nameIsAutoGenerated: t.nameIsAutoGenerated,
          promptedAgentIds: t.promptedAgentIds,
          initialPrompt: t.initialPrompt,
          agentIds: t.agentIds.length > 0 ? t.agentIds : t.savedAgentIds,
          aiTerminalLayout: t.aiTerminalLayout,
          chatSessions: t.chatSessions,
          skipPermissions: t.skipPermissions,
          extraFolders: t.extraFolders,
          codexAutoReview: t.codexAutoReview,
          dockerMode: t.dockerMode,
          dockerSource: t.dockerSource,
          dockerImage: t.dockerImage,
          dockerSubTask: t.dockerSubTask,
          githubUrl: t.githubUrl,
          foreignCode: t.foreignCode,
          prUrl: t.prUrl,
          savedSelectedAgentIndex: t.savedSelectedAgentIndex,
          savedPromptedAgentIndexes: t.savedPromptedAgentIndexes,
          worktreeSuspended: t.worktreeSuspended,
          planFileName: t.planFileName,
          canvasTabs: t.canvasTabs,
          canvasActiveTab: t.canvasActiveTab,
          canvasTaskLinks: t.canvasTaskLinks,
          reasoningProfile: t.reasoningProfile,
          createdByTaskId: t.createdByTaskId,
          handedToTaskId: t.handedToTaskId,
          scheduleId: t.scheduleId,
          lastVerifyPass: t.lastVerifyPass,
          planHandoff: t.planHandoff,
        };
        return [id, fields];
      }),
    ),
    terminals: Object.fromEntries(
      store.taskOrder
        .filter((id) => store.terminals[id])
        .map((id) => [id, { name: store.terminals[id].name }]),
    ),
  });
}

/** Prompt drafts and notes change on every keystroke. Tracked apart from the
 *  structural snapshot so typing re-serializes only this text, not every
 *  task's canvases and prompt history. */
function typedTextSnapshot(): string {
  return JSON.stringify(
    persistedTaskIds().map((id) => [id, store.tasks[id].notes, store.tasks[id].promptDraft]),
  );
}

/** Tracked apart from the structural snapshot so switching tasks (Alt+Arrow
 *  can switch many times a second) doesn't re-serialize every task. A switch
 *  also stamps the visits of the tasks it leaves and opens. */
function activeTaskSnapshot(): string {
  return JSON.stringify([
    store.activeTaskId,
    persistedTaskIds().map((id) => [id, store.tasks[id].lastVisit]),
  ]);
}

/** Divider drags write a size on every mousemove; tracked apart from the
 *  structural snapshot so a drag doesn't re-serialize every task. */
function panelSizeSnapshot(): string {
  return JSON.stringify(store.panelUserSize);
}

/** Snapshot string of all persisted fields; changes whenever a save is due. */
export function persistedSnapshot(): string {
  return structuralSnapshot() + typedTextSnapshot() + activeTaskSnapshot() + panelSizeSnapshot();
}

/** Quiet period after the last change before a save is written. */
export const AUTOSAVE_DEBOUNCE_MS = 1000;
/** Upper bound on how long a save may be postponed by a continuous stream of
 *  changes (typing in the notes panel, for example). Without this the trailing
 *  debounce never fires while the user keeps typing, and a crash or force-quit
 *  loses the whole session. */
export const AUTOSAVE_MAX_WAIT_MS = 5000;

export function setupAutosave(): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // When the first unsaved change of the current burst happened.
  let pendingSince: number | undefined;

  const flush = () => {
    timer = undefined;
    pendingSince = undefined;
    void saveState();
  };

  const schedule = () => {
    const now = Date.now();
    pendingSince ??= now;
    if (timer !== undefined) clearTimeout(timer);
    // Trailing debounce, but never later than MAX_WAIT after the burst began.
    const delay = Math.max(
      0,
      Math.min(AUTOSAVE_DEBOUNCE_MS, pendingSince + AUTOSAVE_MAX_WAIT_MS - now),
    );
    timer = setTimeout(flush, delay);
  };

  const watch = (snapshot: () => string) => {
    let lastSnapshot: string | undefined;
    createEffect(() => {
      const next = snapshot();
      // Skip if nothing actually changed
      if (next === lastSnapshot) return;
      lastSnapshot = next;
      schedule();
    });
  };
  watch(structuralSnapshot);
  watch(typedTextSnapshot);
  watch(activeTaskSnapshot);
  watch(panelSizeSnapshot);
}
