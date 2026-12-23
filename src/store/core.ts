import { createStore } from 'solid-js/store';
import { DEFAULT_TERMINAL_FONT } from '../lib/fonts';
import { defaultCards, linksCard } from '../lib/app-facts';
import { getLocalDateKey } from '../lib/date';
import { defaultPresetForTone } from '../lib/look';
import {
  DEFAULT_BRIEF_MODEL,
  DEFAULT_TASK_NAME_MODEL,
} from '../../electron/shared/task-name-model';
import { DEFAULT_REVIEW_MODEL } from '../lib/task-review';
import { DEFAULT_INDEPENDENT_TASKS_PER_CREATOR } from '../lib/coordinator-limits';
import {
  DEFAULT_KEEP_WARM_INTERVAL_MINUTES,
  DEFAULT_KEEP_WARM_MAX_HOURS,
} from './keep-warm-policy';
import { SP_FOCUS_SETTLE_MS } from '../../electron/shared/super-productivity';
import type { AppStore, UsageState } from './types';

const EMPTY_USAGE: UsageState = {
  fiveHour: null,
  sevenDay: null,
  creditUsage: null,
  fetchedAt: null,
  status: 'idle',
  error: null,
};

export const [store, setStore] = createStore<AppStore>({
  projects: [],
  lastProjectId: null,
  lastTeleportProjectId: null,
  lastAgentId: null,
  taskOrder: [],
  collapsedTaskOrder: [],
  tasks: {},
  terminals: {},
  agents: {},
  activeTaskId: null,
  activeAgentId: null,
  availableAgents: [],
  customAgents: [],
  agentEnvFiles: {},
  showNewTaskPanel: false,
  newTaskPanelFocused: false,
  sidebarVisible: true,
  panelUserSize: {},
  globalScale: 1,
  taskGitStatus: {},
  taskViewportVisibility: {},
  focusedPanel: {},
  sidebarFocused: false,
  sidebarFocusedProjectId: null,
  sidebarFocusedTaskId: null,
  placeholderFocused: false,
  boardFocused: false,
  placeholderFocusedButton: 'add-task',
  showHelpDialog: false,
  showSettingsDialog: false,
  settingsTabRequest: null,
  pendingAction: null,
  notification: null,
  notificationBusy: false,
  notificationTone: null,
  completedTaskDate: getLocalDateKey(),
  completedTaskCount: 0,
  countedMergedPrs: [],
  mergedLinesAdded: 0,
  mergedLinesRemoved: 0,
  terminalFont: DEFAULT_TERMINAL_FONT,
  terminalScreenReaderMode: false,
  themePreset: defaultPresetForTone('dark'),
  appearanceMode: 'dark',
  lightThemePreset: defaultPresetForTone('light'),
  lightThemeCustomId: null,
  darkThemePreset: defaultPresetForTone('dark'),
  darkThemeCustomId: null,
  showPromptInput: true,
  shellLayoutOverride: null,
  fontSmoothing: true,
  windowState: null,
  autoTrustFolders: false,
  showPlans: true,
  kanbanHideDetails: false,
  docTourCards: false,
  agentTourFocus: false,
  modelTaskNames: false,
  autoBabysit: false,
  taskNameModel: DEFAULT_TASK_NAME_MODEL,
  taskSideCollapsed: false,
  briefModel: DEFAULT_BRIEF_MODEL,
  showCards: true,
  // A new install starts with the free cards on; restore adds them switched off for existing ones.
  cardDefinitions: [...defaultCards(true), linksCard()],
  cardsOfferPending: false,
  reviewGuidance: '',
  showSidebarTips: true,
  showSidebarProgress: true,
  showUsageAsUsed: false,
  sidebarNeedsInputFirst: true,
  taskProjectFilter: null,
  projectsCollapsed: false,
  desktopNotificationsEnabled: false,
  keepCommitTimes: false,
  inactiveColumnOpacity: 0.9,
  editorCommand: '',
  dockerImage: 'parallel-code-agent:latest',
  dockerAvailable: false,
  shareDockerAgentAuth: false,
  consultEnabled: false,
  askCodeProvider: 'claude',
  askCodeModel: 'sonnet',
  askCodeEffort: {},
  newTaskDropUrl: null,
  newTaskPrefillPrompt: null,
  missingProjectIds: {},
  remoteAccess: {
    enabled: false,
    token: null,
    port: 7777,
    url: null,
    wifiUrl: null,
    tailscaleUrl: null,
    connectedClients: 0,
    pairedPhones: [],
  },
  autoStartRemoteAccess: false,
  githubIssuesProjectId: null,
  libraryProjectId: null,
  githubIssuesLabel: null,
  kanbanProjectId: null,
  showVisualizations: false,
  vizSidePanel: false,
  visualizations: [],
  activeVisualizationId: null,
  thinkingSpace: null,
  keybindingPreset: 'default',
  keybindingOverridesByPreset: {},
  keybindingMigrationDismissed: false,
  featureHintsEnabled: true,
  seenFeatureHints: [],
  superProductivityGrouping: 'off',
  superProductivityPickBlock: false,
  superProductivityUnplannedTag: undefined,
  superProductivityCategoryTags: [],
  superProductivityMinFocusMs: SP_FOCUS_SETTLE_MS,
  taskIdeas: [],
  lastIdeaProjectId: null,
  focusMode: false,
  boardView: false,
  boardPeek: false,
  boardSidePanelLeft: false,
  taskSplitMode: {},
  taskShellAutoLayout: {},
  verboseLogging: false,
  mcpOrchestrationEnabled: true,
  allowCrossProjectReads: false,
  documentWorkspacesEnabled: false,
  voiceToursEnabled: true,
  voiceSpeed: 1,
  documentFullWidth: false,
  activeDocumentProjectId: null,
  coordinatorNotificationDelayMs: 60_000,
  keepWarmEnabled: false,
  keepWarmIntervalMinutes: DEFAULT_KEEP_WARM_INTERVAL_MINUTES,
  keepWarmMaxHours: DEFAULT_KEEP_WARM_MAX_HOURS,
  maxIndependentTasksPerCreator: DEFAULT_INDEPENDENT_TASKS_PER_CREATOR,
  coordinatorControlHintDismissed: false,
  preferUiMode: false,
  disableClaudeUiMode: false,
  showChatToolCalls: false,
  defaultSkipPermissions: false,
  defaultPropagateSkipPermissions: false,
  canvasOwnershipBadges: true,
  finishReview: true,
  resumeAgentsOnLaunch: true,
  reviewModel: DEFAULT_REVIEW_MODEL,
  customThemes: {},
  activeCustomThemeId: null,
  mcpStatus: { running: false, port: null, coordinatorTaskId: null, mcpConfigPath: null },
  usage: { claude: { ...EMPTY_USAGE }, codex: { ...EMPTY_USAGE } },
});

type CleanupPanelStore = Pick<
  AppStore,
  | 'focusedPanel'
  | 'panelUserSize'
  | 'taskOrder'
  | 'collapsedTaskOrder'
  | 'taskSplitMode'
  | 'taskShellAutoLayout'
>;

/** Remove panelUserSize, focusedPanel, and taskOrder entries for a given ID.
 *  Call inside a `produce` callback. Returns the index the item had in taskOrder.
 *
 *  Panel entries live under three key shapes for a given task/terminal:
 *    - `${id}` / `${id}:*`                     (legacy / bare-id tree)
 *    - `task:${id}` / `task:${id}:*`           (TaskPanel nested trees)
 *    - `tiling:${id}`                          (TilingLayout horizontal strip)
 *  All three are scrubbed so closed items don't leak persistent state. */
export function cleanupPanelEntries(s: CleanupPanelStore, id: string): number {
  const idx = s.taskOrder.indexOf(id);
  delete s.focusedPanel[id];
  delete s.taskSplitMode[id];
  delete s.taskShellAutoLayout[id];
  const prefixes = [id, `task:${id}`, `tiling:${id}`];
  for (const key of Object.keys(s.panelUserSize)) {
    if (prefixes.some((p) => key === p || key.startsWith(`${p}:`))) {
      delete s.panelUserSize[key];
    }
  }
  s.taskOrder = s.taskOrder.filter((x) => x !== id);
  s.collapsedTaskOrder = s.collapsedTaskOrder.filter((x) => x !== id);
  return idx;
}
