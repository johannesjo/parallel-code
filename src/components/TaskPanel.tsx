import { DelegationPanel } from './DelegationPanel';
import { DetachFromParentButton } from './DetachFromParentButton';
import { canUsePeerComposer, usePeerComposer } from '../store/delegation';
import {
  Show,
  createSignal,
  createEffect,
  createMemo,
  lazy,
  on,
  onMount,
  onCleanup,
  batch,
  untrack,
} from 'solid-js';
import {
  store,
  retryCloseTask,
  activateTaskFromPointer,
  setActiveTask,
  uncollapseTask,
  setActiveAgent,
  clearInitialPrompt,
  clearPrefillPrompt,
  getProject,
  cleansUpOnMerge,
  setTaskFocusedPanel,
  recordTaskFocusedPanel,
  clearPendingAction,
  showNotification,
  setTaskSplitMode,
  setTaskSideCollapsed,
  isSideColumnPanel,
  isTaskCanvasVisible,
  referenceTourCard,
  openCanvasDocument,
  enabledCards,
  setDocTourCards,
  setAgentTourFocus,
  isTaskPromptInputShown,
  isTaskSectionCollapsed,
  type TaskPanelSection,
  runsInDocker,
} from '../store/store';
import { openThread } from '../store/agent-threads';
import { markFeatureHintSeen } from '../store/onboarding';
import { registerTaskTerminal } from '../lib/task-terminal-host';
import { BorrowedTerminalNotice } from './BorrowedTerminalNotice';
import { useFocusRegistration } from '../lib/focus-registration';
import {
  isSoloTaskColumn,
  isTaskColumnHighlighted,
  scheduleTaskFocus,
} from '../store/focused-panel';
import { taskNeedsUser } from '../store/sidebar-attention';
import { ResizablePanel, type PanelChild } from './ResizablePanel';
import {
  CANVAS_DEFAULT_WIDTH,
  CANVAS_MIN_WIDTH,
  COLLAPSED_SECTION_MIN_HEIGHT,
  notesFilesZoneFloor,
  SUPPORT_PANE_MIN_HEIGHT,
} from '../lib/layout-sizes';
import type { EditableTextHandle } from './EditableText';
import { PromptInput, type PromptInputHandle } from './PromptInput';
import { CloseTaskDialog } from './CloseTaskDialog';
import { FinishDialog, type FinishAction } from './FinishDialog';
import { PullRequestDialog } from './PullRequestDialog';
import { DiffViewerDialog } from './DiffViewerDialog';
import type { ChangesLink } from './file-link-menu';
import { PlanViewerDialog } from './PlanViewerDialog';
import { EditProjectDialog } from './EditProjectDialog';
import { DialogsHiddenContext } from '../lib/dialog-stack';
import { TaskTitleBar } from './TaskTitleBar';
import { TaskActions } from './TaskActions';
import { hasShellToolbar } from '../store/shell-toolbar';
import { TaskBranchInfoBar } from './TaskBranchInfoBar';
import { createHeaderOneRow } from '../lib/create-header-fit';
import { TaskAttentionBadges, TaskRoutineBadges } from './TaskHeaderBadges';
import { TaskBranchAdoptionBanner } from './TaskBranchAdoptionBanner';
import { ConsultStrip } from './ConsultStrip';
import { TaskSuperProductivityBanner } from './TaskSuperProductivityBanner';
import { CardsAbovePrompt } from './CardsAbovePrompt';
import { TaskSuggestionCards } from './TaskSuggestionCards';
import { VisualizationOfferCard } from './VisualizationOfferCard';
import { FinishRequestCard } from './FinishRequestCard';
import { TaskNotesBody, notesMinHeight, TOUR_FOOTER_HEIGHT } from './TaskNotesBody';
import { TaskChangedFilesSection } from './TaskChangedFilesSection';
import { isCommitHashSelection, type CommitSelection } from './CommitNavBar';
import { TaskShellSection, shellSectionMinHeight } from './TaskShellSection';
import { TaskCanvasPanel } from './TaskCanvasPanel';
import { CardLine, type CardLineHandle } from './cards/CardLine';
import { revealCard } from './cards/flash';
import { CardsPane } from './cards/CardsPane';
import { PinRow } from './cards/PinRow';
import { showsInPinRowOn } from '../lib/card-display';
import { TaskAITerminal } from './TaskAITerminal';
import { isAgentChat } from '../store/agent-chat';
import { TaskClosingOverlay } from './TaskClosingOverlay';
import { invoke } from '../lib/ipc';
import { isWindowVisible } from '../lib/windowVisibility';
import { errMessage } from '../lib/log';
import { IPC } from '../../electron/ipc/channels';
import type { DocumentSnapshot } from '../documents/types';
import { SubTaskStrip } from './SubTaskStrip';
import { theme } from '../lib/theme';
import { isMac } from '../lib/platform';
import { ChevronRightSmallIcon } from './icons';
import type { Task } from '../store/types';
import type { ChangedFile, CommitInfo } from '../ipc/types';
import type { TranscriptMarks } from '../investigation/transcript';
import { isLandedTaskState } from '../store/landing';
import { shouldPollTaskCommits } from './task-commit-polling';
import {
  ACTIVE_TASK_SETTLE_MS,
  createHeldFlag,
  createSettledFlag,
  NEEDS_USER_HOLD_MS,
} from '../lib/settled-flag';
import { devQualityFindingProvider } from './dev-quality-finding-fixture';
import { createEslintQualityFindingProvider } from '../lib/eslint-quality-findings';
import { createChangeTour } from '../lib/create-change-tour';
import { taskRequest } from '../lib/task-plan';
import {
  createUnderstandingTour,
  documentTourKind,
  planTourSubject,
  tourInputSubject,
  type UnderstandingTourInput,
} from '../lib/create-understanding-tour';
import { parseAgentTour } from '../lib/understanding-tour';
import { isTourFilePath, parseTourFile } from '../lib/tour-file';
import { UnderstandingTourDialog } from './UnderstandingTourDialog';
import { openTourRef } from './understanding/open-ref';
import { createTaskDocTour } from '../documents/tour/create-task-doc-tour';
import { createAgentTourPage } from '../documents/tour/create-agent-tour-page';
import { getTaskDiffBaseBranch } from '../lib/load-task-diff';
import { createPrInOneClick, oneClickPrStep } from './one-click-pr';

// Lazy: the document viewer and its styles only load once a task asks for a document tour.
const TaskTourDialog = lazy(() =>
  import('../documents/tour/TaskTourDialog').then((m) => ({ default: m.TaskTourDialog })),
);
// Lazy: d3 and the graph editors only load once a task opens one of these tabs.
const TaskMindMap = lazy(() => import('./TaskMindMap').then((m) => ({ default: m.TaskMindMap })));
const TaskReasoningGraphHost = lazy(() =>
  import('./TaskReasoningGraphHost').then((m) => ({ default: m.TaskReasoningGraphHost })),
);

interface TaskPanelProps {
  task: Task;
  isActive: boolean;
}

// Panels that auto-grow to their content share one ceiling so a long body
// can't take over the column: never taller than the panel's own px cap, and
// never taller than 33vh. User drag pins intentionally bypass this.
// Applied only in the split column with shells (elsewhere changed files absorb), where it
// also stays within a share of the column so the shells keep room.
const CHANGED_FILES_PANEL_AUTO_MAX = 'min(300px, 33vh, 20%)';
const NOTES_PANEL_AUTO_MAX = 'min(400px, 33vh)';
const CARDS_PANEL_AUTO_MAX = '45%';
const NOTES_SPLIT_DEFAULT = 'min(240px, 25vh, 15%)';
// A user-collapsed notes/changed-files section shows only its heading row, at
// the shared COLLAPSED_SECTION_MIN_HEIGHT floor (32px covers both the default
// looks' 30px border-box heading and the parallel-code look's 32px one). The
// collapsed shell floor (35px toolbar) comes from `shellSectionMinHeight`
// itself. The horizontal notes-split never renders collapsed children — it
// only mounts when both sides are expanded — so it needs no width-floor variant.
// The split side column's shells take only what the panes above leave, so with
// shells cards, changed files and notes together start at most ~60% of it
// (more only on a short column, where their minimum heights take over).
const CARDS_PANEL_AUTO_MAX_WITH_SHELLS = 'min(25%, 300px)';
// Last agent-tour revision shown per task. Collapsing and expanding a task
// remounts its panel, which must not reopen a tour the user already dismissed.
const shownAgentTourRevisions = new WeakMap<Task, number>();

/**
 * One task's column. A notification or review can switch tasks under an open
 * dialog; every dialog the panel builds (its own, the terminal's, the canvas's)
 * then hides, keeping its state, until the task is active again.
 */
export function TaskPanel(props: TaskPanelProps) {
  const dialogsHidden = () => !props.isActive;
  return (
    <DialogsHiddenContext.Provider value={dialogsHidden}>
      <TaskPanelBody {...props} />
    </DialogsHiddenContext.Provider>
  );
}

function TaskPanelBody(props: TaskPanelProps) {
  const autoSendChildUpdates = () => props.task.autoSendChildUpdates ?? props.task.coordinatorMode;
  const eslintQualityFindingProvider = createEslintQualityFindingProvider(
    () => props.task.worktreePath,
  );
  // Git checks wait until the task stays active; UI and focus react at once.
  const isSettledActive = createSettledFlag(() => props.isActive, ACTIVE_TASK_SETTLE_MS);
  // Alt+Arrow also scrolls tiles past; only one that stays in view polls commits.
  const shouldPollCommits = createSettledFlag(() => {
    const single = isSoloTaskColumn();
    return shouldPollTaskCommits(
      single,
      props.isActive,
      single ? undefined : store.taskViewportVisibility[props.task.id],
    );
  }, ACTIVE_TASK_SETTLE_MS);
  const needsUser = createHeldFlag(() => taskNeedsUser(props.task.id), NEEDS_USER_HOLD_MS);
  const [showCloseConfirm, setShowCloseConfirm] = createSignal(false);
  const [planFullscreen, setPlanFullscreen] = createSignal(false);

  // Countdown clock for staged coordinator notifications shown while auto mode is active.
  const [nowMs, setNowMs] = createSignal(Date.now());
  createEffect(() => {
    const n = props.task.stagedNotification;
    const hasActiveCountdown = Boolean(autoSendChildUpdates() && n && !n.userEdited);
    if (!hasActiveCountdown) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1_000);
    onCleanup(() => clearInterval(id));
  });
  const stagedCountdown = () => {
    const n = props.task.stagedNotification;
    if (!n || n.userEdited) return null;
    if (props.task.promptDraftActive) return 'Waiting for your draft';
    if (props.task.terminalInputPending) return 'Waiting for terminal input';
    if ((props.task.userActivityHoldUntil ?? 0) > nowMs()) return 'Waiting for idle';
    const remaining = Math.ceil((n.autoFireAt - nowMs()) / 1_000);
    return remaining > 0 ? `Auto-sending in ${remaining}s` : 'Sending when ready…';
  };

  // null while the finish dialog is closed; otherwise the option it shows.
  const [finishAction, setFinishAction] = createSignal<FinishAction | null>(null);
  const [openPrUrl, setOpenPrUrl] = createSignal<string | null>(null);
  const [pushSuccess, setPushSuccess] = createSignal(false);
  const [pushing, setPushing] = createSignal(false);
  const isLandedTask = () => isLandedTaskState(props.task.landingState);
  const canFinish = () => props.task.gitIsolation === 'worktree' && !isLandedTask();
  // A running push is what the reopened dialog should show, whatever opened it.
  const [finishCloses, setFinishCloses] = createSignal(false);
  const openFinish = (action: FinishAction, closeAfter = false) => {
    // Already open: a new seed would reset what the user set in it, e.g. via a review notice.
    if (!canFinish() || finishAction() !== null) return;
    batch(() => {
      setFinishCloses(closeAfter);
      setFinishAction(pushing() ? 'push' : action);
    });
  };
  // Not beside an open Finish, where the form may hold a PR being written, nor
  // during its push, which would race; Finish then shows the push instead.
  const createPr = () => {
    if (canFinish() && finishAction() === null && !pushing()) {
      void createPrInOneClick(props.task.id);
    } else openFinish('create-pr');
  };
  let pushSuccessTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(pushSuccessTimer));
  const [diffScrollTarget, setDiffScrollTarget] = createSignal<string | null>(null);
  const [diffScrollLine, setDiffScrollLine] = createSignal<number | undefined>();
  const [commitList, setCommitList] = createSignal<CommitInfo[]>([]);
  const [selectedCommit, setSelectedCommit] = createSignal<CommitSelection>(null);
  const tour = createChangeTour();
  // Tours generate in the background, so the entry button plus a notification
  // are the only cues that one finished.
  const understanding = createUnderstandingTour({
    onReady: (subject) => showNotification(`Tour ready: ${subject}`),
    onError: (message) => showNotification(`Tour failed: ${message}`, { tone: 'error' }),
  });
  const [understandingOpen, setUnderstandingOpen] = createSignal(false);
  // A plan or document is toured on its own page; the cards above keep the
  // tours that have no page to play on: an agent's (which can also play on a
  // page of its own cards), a code file's, a saved one.
  const docTour = createTaskDocTour({
    taskName: () => props.task.name,
    worktreePath: () => props.task.worktreePath,
    notify: showNotification,
  });
  const tourBranchName = () =>
    store.taskGitStatus[props.task.id]?.current_branch ?? props.task.branchName;
  const diffBaseBranch = () =>
    getTaskDiffBaseBranch(props.task.gitIsolation, props.task.baseBranch);
  const [startTour, setStartTour] = createSignal(false);
  const generateTour = () =>
    void tour.generateForTask({
      taskName: props.task.name,
      worktreePath: props.task.worktreePath,
      projectRoot: getProject(props.task.projectId)?.path,
      branchName: tourBranchName(),
      baseBranch: diffBaseBranch(),
      selectedCommit: selectedCommit(),
      request: taskRequest(props.task),
      plan: props.task.planContent,
      dockerMode: props.task.dockerMode,
    });
  // A task without agents has no turns for cards to read. The card line is a
  // fixed one-line row shown before any card is filled too, so the header's
  // height follows the settings, never the values. The split view shows the
  // cards as a pane instead (see `cardsChild`), unless its side column is hidden.
  const cardsOn = () =>
    props.task.agentIds.length > 0 && enabledCards(props.task.projectId).length > 0;
  const showCardLine = () => cardsOn() && !sideShown();
  // Pins are settings, so the pin row never comes and goes with values; the one
  // exception is Confidence, whose pins wait for a rating, so a row holding only
  // them appears once, when the first rating arrives.
  const showPinRow = () =>
    cardsOn() && enabledCards(props.task.projectId).some(showsInPinRowOn(props.task));
  // A pinned value opens its card: in the popover in the stacked view, in the pane in the split view.
  const openCard = (cardId: string) =>
    showCardLine() ? cardLineHandle?.openCard(cardId) : revealCard(panelRef, cardId);

  const finishTour = () => {
    const basis = tour.basis();
    return basis && { ...basis, stops: tour.stops().length };
  };
  const taskActions = () => (
    <TaskActions
      task={props.task}
      onFinish={() => openFinish('merge')}
      onCreatePr={createPr}
      pushing={pushing()}
      pushSuccess={pushSuccess()}
      tour={finishTour()}
    />
  );

  const openOrGenerateTour = () => {
    markFeatureHintSeen('change-tour');
    if (tour.stops().length === 0) return generateTour();
    // Also opened from the card popover, outside the column's click capture;
    // a background task's dialogs stay hidden.
    if (!props.isActive) setActiveTask(props.task.id);
    setFinishAction(null);
    setStartTour(true);
    setDiffScrollTarget('__tour__');
  };
  const tourIdentity = createMemo(() =>
    JSON.stringify([
      props.task.id,
      props.task.projectId,
      props.task.worktreePath,
      props.task.branchName,
      diffBaseBranch(),
      tourBranchName(),
      selectedCommit(),
    ]),
  );
  createEffect(() => {
    void tourIdentity();
    tour.reset();
    setStartTour(false);
  });
  // Understanding tours describe the plan or a file, not a diff, so browsing
  // commits must not discard them: identity is narrower than tourIdentity.
  const understandingIdentity = createMemo(() =>
    JSON.stringify([props.task.id, props.task.projectId, props.task.worktreePath]),
  );
  // `on`, so that only a change of identity resets: resetting reads the tours' own state.
  createEffect(
    on(understandingIdentity, () => {
      understanding.reset();
      setUnderstandingOpen(false);
      docTour.reset();
    }),
  );
  /**
   * Shows the tour the agent published through the tour_publish MCP tool. Card
   * validation lives in the renderer, so a malformed publish is reported here
   * rather than reaching the viewer.
   */
  const showAgentTour = () => {
    const payload = props.task.agentTour?.payload;
    if (!payload) return;
    try {
      understanding.publish({
        subject: payload.subject,
        tour: parseAgentTour(payload),
        context: payload.context ?? '',
        worktreePath: props.task.worktreePath,
      });
      setUnderstandingOpen(true);
    } catch (error: unknown) {
      showNotification(`Tour rejected: ${errMessage(error)}`, { tone: 'error' });
    }
  };
  /**
   * Start or open: a finished tour opens, the one being generated cancels, and
   * anything else starts generation in the background without opening a dialog.
   */
  const startOrOpenTour = (input: UnderstandingTourInput) => {
    const subject = tourInputSubject(input);
    if (understanding.isLoading(input.kind, subject)) {
      understanding.cancel();
      return;
    }
    if (understanding.open(input)) {
      setUnderstandingOpen(true);
      return;
    }
    void understanding.generate(input);
  };
  const openInSidePanel = (path: string) => {
    const taskId = props.task.id;
    openCanvasDocument(taskId, path);
    // The clicked agent pane selects itself as the click bubbles; reveal the panel after.
    queueMicrotask(() => {
      if (store.activeTaskId === taskId) setTaskFocusedPanel(taskId, 'canvas');
    });
  };
  /**
   * The entry button: reopens the cached tour, or publishes it again when the
   * cache was cleared. A published tour is never generated.
   */
  const openAgentTour = () => {
    const payload = props.task.agentTour?.payload;
    if (!payload) return;
    const opened = understanding.open({
      kind: 'agent',
      taskName: props.task.name,
      worktreePath: props.task.worktreePath,
      subject: payload.subject,
    });
    if (opened) setUnderstandingOpen(true);
    else showAgentTour();
  };
  // Every publish opens the viewer, including a second publish of the same subject.
  // Revision 0 is a tour restored at startup; it opens from its button only.
  createEffect(
    on(
      () => props.task.agentTour?.revision,
      (revision) => {
        if (revision === undefined || revision === 0) {
          shownAgentTourRevisions.delete(props.task);
          return;
        }
        if (shownAgentTourRevisions.get(props.task) === revision) return;
        shownAgentTourRevisions.set(props.task, revision);
        showAgentTour();
      },
    ),
  );
  const openPlanTour = () =>
    docTour.request({
      kind: 'plan',
      subject: planTourSubject(props.task),
      content: props.task.planContent ?? '',
    });
  const openFileTour = (filePath: string) =>
    startOrOpenTour({
      kind: 'file',
      taskName: props.task.name,
      worktreePath: props.task.worktreePath,
      filePath,
    });
  /**
   * Reopens a tour saved in the worktree, with every answer in it, and reads
   * the text it explains so follow-ups still have their context.
   */
  const openSavedTour = async (path: string) => {
    const { worktreePath, name: taskName } = props.task;
    const read = (documentPath: string) =>
      invoke<DocumentSnapshot>(IPC.ReadDocument, { projectRoot: worktreePath, documentPath });
    const snapshot = await read(path);
    if (snapshot.missing) throw new Error('the file is not in the worktree');
    const file = parseTourFile(snapshot.content);
    let sourceText: string | undefined;
    if (file.source && (file.kind === 'plan' || file.kind === 'document')) {
      const source = await read(file.source).catch(() => undefined);
      if (source && !source.missing) sourceText = source.content;
    }
    await understanding.restore({
      file,
      text: snapshot.content,
      savedPath: path,
      worktreePath,
      taskName,
      sourceText,
    });
    setUnderstandingOpen(true);
  };
  /**
   * A document open on the canvas is read fresh, so an edited file gets a new
   * tour. The task's own plan takes the plan tour with the same text the notes
   * button sends, so switching between the two never regenerates it. A saved
   * tour opens as itself, with no provider call.
   */
  const openDocumentTour = (path: string) => {
    if (isTourFilePath(path)) {
      openSavedTour(path).catch((error: unknown) =>
        showNotification(`Could not open ${path}: ${errMessage(error)}`, { tone: 'error' }),
      );
      return;
    }
    const kind = documentTourKind(props.task, path);
    if (kind === 'plan' && props.task.planContent) {
      openPlanTour();
      return;
    }
    const taskId = props.task.id;
    void invoke<DocumentSnapshot>(IPC.ReadDocument, {
      projectRoot: props.task.worktreePath,
      documentPath: path,
    })
      .then((snapshot) => {
        if (snapshot.missing) throw new Error('the file is not in the worktree');
        // The panel may show another task by now, whose tour this file is not.
        if (untrack(() => props.task.id) !== taskId) return;
        docTour.request({ kind, subject: path, content: snapshot.content });
      })
      .catch((error: unknown) =>
        showNotification(`Could not read ${path}: ${errMessage(error)}`, { tone: 'error' }),
      );
  };
  const [editingProjectId, setEditingProjectId] = createSignal<string | null>(null);
  const [editingChecks, setEditingChecks] = createSignal(false);
  // Per-agent scrollback markers; jumping also brings the terminal into focus.
  const [transcriptMarks, setTranscriptMarks] = createSignal<ReadonlyMap<string, TranscriptMarks>>(
    new Map(),
  );
  function handleTranscriptMarks(agentId: string, api: TranscriptMarks | undefined) {
    setTranscriptMarks((prev) => {
      const next = new Map(prev);
      if (!api) next.delete(agentId);
      else
        next.set(agentId, {
          mark: api.mark,
          jump: (key) => {
            const ok = api.jump(key);
            if (ok) setTaskFocusedPanel(props.task.id, 'ai-terminal');
            return ok;
          },
        });
      return next;
    });
  }
  let panelRef!: HTMLDivElement;
  // The area left of the canvas column: what the split-mode threshold measures.
  let mainRef!: HTMLDivElement;
  let headerStackRef: HTMLDivElement | undefined;
  let promptRef: HTMLTextAreaElement | undefined;
  let titleEditHandle: EditableTextHandle | undefined;
  let cardLineHandle: CardLineHandle | undefined;
  let promptHandle: PromptInputHandle | undefined;

  const isGitUnavailable = () => props.task.gitIsolation === 'none' || isLandedTask();
  // Per-task section collapse (persisted under panelUserSize; see ui.ts). Read
  // reactively so the PanelChild getters below and the section components stay
  // in sync across both layout trees.
  const sectionCollapsed = (section: TaskPanelSection) =>
    isTaskSectionCollapsed(props.task.id, section);
  const notesCollapsed = () => sectionCollapsed('notes');
  const changedFilesCollapsed = () => sectionCollapsed('changed-files');
  const shellCollapsed = () => sectionCollapsed('shell-section');
  // The notes-files zone shows nothing but headers when notes is collapsed and
  // the changed files are not rendered beside it (both collapsed, or no git).
  const notesFilesZoneCollapsed = () =>
    notesCollapsed() && (changedFilesCollapsed() || isGitUnavailable());
  // Vertical floor of the notes/files zone: floors add when the zone stacks a
  // collapsed header above an expanded pane, so every state but both-expanded
  // sums what its panes still need (see notesFilesZoneFloor). A collapsed pane
  // contributes only its header row (its body is display:none); an expanded
  // changed-files pane cannot shrink below the support floor (only its list
  // scrolls), so a short column never clips it.
  const notesFilesZoneMinHeight = () =>
    notesFilesZoneFloor({
      notesCollapsed: notesCollapsed(),
      filesCollapsed: changedFilesCollapsed(),
      gitUnavailable: isGitUnavailable(),
      expandedNotesFloor: notesMinHeight(props.task),
    });
  const [changedFiles, setChangedFiles] = createSignal<ChangedFile[]>([]);
  const changedFileCount = () => changedFiles().length;
  const openChangedFile = (path: string, line?: number) => {
    setStartTour(false);
    setDiffScrollLine(line);
    setDiffScrollTarget(path);
  };
  /** File links to a listed file open its diff, in the selection the list shows. */
  const changesLink = (): ChangesLink | undefined =>
    isGitUnavailable()
      ? undefined
      : {
          has: (path) => changedFiles().some((file) => file.path === path),
          open: openChangedFile,
        };
  // Card links open where the task's terminal links do.
  const cardLinkPlaces = {
    get changes() {
      return changesLink();
    },
    openInSidePanel,
  };
  /**
   * An agent's finished tour can also play on a page of its own cards; a saved
   * tour stays a record, read as cards.
   */
  const agentTourFocusable = () =>
    understanding.kind() === 'agent' &&
    !understanding.fromFile() &&
    !understanding.loading() &&
    understanding.tour() !== null;
  /** One tour in two views: open, it plays on its page while that was the reader's last choice. */
  const agentTourFocus = () => understandingOpen() && store.agentTourFocus && agentTourFocusable();
  /** The diff opens behind the tour, so the tour steps aside; reopening keeps the reader's place. */
  const tourChangesLink = (stepAside: () => void): ChangesLink | undefined => {
    const link = changesLink();
    return (
      link && {
        has: link.has,
        open: (path, line) => {
          stepAside();
          link.open(path, line);
        },
      }
    );
  };
  const agentTourPage = createAgentTourPage({
    controller: understanding,
    shown: agentTourFocus,
    onClose: () => setUnderstandingOpen(false),
    openRef: (ref) =>
      openTourRef(ref, {
        changes: tourChangesLink(() => setUnderstandingOpen(false)),
        worktreePath: props.task.worktreePath,
      }),
  });
  // Two-column layout kicks in once the main column is wide enough, whether
  // the task fills the window in focus mode or is a widened tile.
  // Hysteresis: enter at >=860, leave at <810. A single threshold flickers
  // when the user drags the window edge across it, repeatedly reparenting the
  // terminal inside the left column. In focus mode with a graph tab primary
  // the main column is about a third of the tile, so the split stays off by design.
  const SPLIT_ENTER_WIDTH = 860;
  const SPLIT_EXIT_WIDTH = 810;
  const [panelWidth, setPanelWidth] = createSignal(0);
  const [useSplit, setUseSplit] = createSignal(false);
  // The user can hide the split layout's side column; the setting is global.
  const sideShown = () => useSplit() && !store.taskSideCollapsed;
  const sideHidden = () => useSplit() && store.taskSideCollapsed;
  createEffect(() => {
    const w = panelWidth();
    const focused = document.activeElement;
    const ownsFocus = focused instanceof HTMLElement && mainRef?.contains(focused);
    let changed = false;
    setUseSplit((prev) => {
      const next = prev ? w >= SPLIT_EXIT_WIDTH : w >= SPLIT_ENTER_WIDTH;
      changed = next !== prev;
      return next;
    });
    // Window resizing can move the supporting column while a prompt is being typed.
    // Reparenting preserves the element but Chromium drops its native focus.
    if (changed && ownsFocus) {
      queueMicrotask(() =>
        untrack(() => {
          if (props.isActive && focused.isConnected && document.activeElement === document.body) {
            focused.focus({ preventScroll: true });
          }
        }),
      );
    }
  });

  // Mirror split state into the store so keyboard navigation (focus.ts)
  // can build the correct grid for this task.
  createEffect(() => {
    setTaskSplitMode(props.task.id, useSplit());
  });
  onCleanup(() => setTaskSplitMode(props.task.id, false));

  // Focus moving to a pane of the hidden side column, such as a new shell or
  // a keyboard jump to the notes, brings the column back.
  createEffect(
    on(
      () => store.focusedPanel[props.task.id],
      (panel) => {
        if (panel && sideHidden() && isSideColumnPanel(panel)) {
          setTaskSideCollapsed(false);
        }
      },
      { defer: true },
    ),
  );
  // Focus can't stay in a pane that leaves the layout. The setting is global,
  // so each task reconciles its own focus, whichever task's pill hid the
  // column, and also when it widens into the split with the column hidden.
  createEffect(
    on(sideHidden, (hidden) => {
      if (!hidden) return;
      const panel = store.focusedPanel[props.task.id];
      if (!panel || !isSideColumnPanel(panel)) return;
      // Move keyboard focus only when this task holds it: a click on the pill
      // (inside the task), or focus dropped to the page because its pane just
      // left the layout. Focus elsewhere, such as the sidebar, stays put.
      const active = document.activeElement;
      const holdsFocus =
        !active ||
        active === document.body ||
        (active instanceof Node && mainRef?.contains(active));
      if (props.isActive && holdsFocus) {
        setTaskFocusedPanel(props.task.id, 'ai-terminal');
      } else {
        recordTaskFocusedPanel(props.task.id, 'ai-terminal');
      }
    }),
  );
  const toggleSideColumn = () => setTaskSideCollapsed(!store.taskSideCollapsed);

  const editingProject = () => {
    const id = editingProjectId();
    return id ? (getProject(id) ?? null) : null;
  };

  // Capture, so a button that keeps its click to itself (Detach, Finish) or a
  // context menu still brings its task forward before it opens a dialog a
  // background task would hide. The card line and pins opt out: the switch's
  // focus effects would pull focus off the card they open. So do links to
  // another task, which would mark this one read on the way.
  const activateOnClick = (event: MouseEvent) => {
    if (event.target instanceof Element && event.target.closest('[data-keeps-task-in-background]'))
      return;
    activateTaskFromPointer(props.task.id);
  };
  onMount(() => {
    panelRef.addEventListener('click', activateOnClick, true);
    panelRef.addEventListener('contextmenu', activateOnClick, true);
    onCleanup(() => {
      panelRef.removeEventListener('click', activateOnClick, true);
      panelRef.removeEventListener('contextmenu', activateOnClick, true);
    });
  });

  // Focus registration for this task's panels
  onMount(() => {
    const id = props.task.id;
    useFocusRegistration(`${id}:title`, () => titleEditHandle?.startEdit());
    useFocusRegistration(`${id}:prompt`, () => promptRef?.focus());

    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0;
      setPanelWidth(w);
    });
    ro.observe(mainRef);
    setPanelWidth(mainRef.clientWidth);
    onCleanup(() => ro.disconnect());
  });

  // Respond to focus panel changes from store
  createEffect(() => {
    if (!props.isActive) return;
    const panel = store.focusedPanel[props.task.id];
    if (panel) {
      scheduleTaskFocus(props.task.id, panel);
    }
  });

  // Auto-focus prompt when task first becomes active
  let autoFocusTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => {
    if (autoFocusTimer !== undefined) clearTimeout(autoFocusTimer);
  });
  createEffect(() => {
    if (props.isActive && !store.focusedPanel[props.task.id]) {
      const id = props.task.id;
      if (autoFocusTimer !== undefined) clearTimeout(autoFocusTimer);
      autoFocusTimer = setTimeout(() => {
        autoFocusTimer = undefined;
        // A click on a link to another task activates this one on its way there,
        // and one on a menu button activates it as the menu takes focus.
        if (
          props.isActive &&
          !store.focusedPanel[id] &&
          !panelRef.contains(document.activeElement) &&
          !document.activeElement?.closest('[role="menu"]')
        ) {
          if (isTaskPromptInputShown(props.task) && !isAgentChat(props.task, firstAgentId())) {
            promptRef?.focus();
          } else {
            setTaskFocusedPanel(id, 'ai-terminal');
          }
        }
      }, 0);
    }
  });

  // React to pendingAction from keyboard shortcuts
  createEffect(() => {
    const action = store.pendingAction;
    if (!action || action.taskId !== props.task.id) return;
    clearPendingAction();
    switch (action.type) {
      case 'close':
        setShowCloseConfirm(true);
        break;
      case 'finish':
        openFinish('merge', action.closeAfter);
        break;
      case 'create-pr':
        createPr();
        break;
      case 'write-pr':
        // A running one-click create would race the form's own push and create.
        if (oneClickPrStep(props.task.id)) showNotification('A pull request is being created…');
        else openFinish('create-pr');
        break;
    }
  });

  // Poll for branch commits for visible worktree-isolated and direct-mode tasks.
  // This includes inactive columns in the tiled layout, while hidden and offscreen
  // panels restart with an immediate refresh when they become visible again. For
  // direct mode, request recent commits since there are no branch-specific commits
  // when working on main.
  createEffect(() => {
    const worktreePath = props.task.worktreePath;
    const baseBranch = props.task.baseBranch;
    const isolation = props.task.gitIsolation;
    if (isLandedTask()) return;
    if (isolation !== 'worktree' && isolation !== 'direct') return;
    if (!shouldPollCommits()) return;
    let cancelled = false;

    async function fetchCommits() {
      try {
        const result = await invoke<CommitInfo[]>(IPC.GetBranchCommits, {
          worktreePath,
          baseBranch,
          ...(isolation === 'direct' ? { recentFallback: 50 } : {}),
        });
        if (cancelled) return;
        batch(() => {
          setCommitList((previous) =>
            previous.length === result.length &&
            previous.every(
              (commit, index) =>
                commit.hash === result[index].hash && commit.message === result[index].message,
            )
              ? previous
              : result,
          );
          // Reset selection if the selected commit no longer exists. The
          // sentinel "uncommitted" selection is not a hash, so it is preserved.
          const sel = selectedCommit();
          if (isCommitHashSelection(sel) && !result.some((c) => c.hash === sel)) {
            setSelectedCommit(null);
          }
        });
      } catch {
        /* worktree may not exist yet */
      }
    }

    void fetchCommits();
    // UI-only: skip ticks while the window is hidden (next tick catches up).
    const timer = setInterval(() => {
      if (isWindowVisible()) void fetchCommits();
    }, 5000);
    onCleanup(() => {
      cancelled = true;
      clearInterval(timer);
    });
  });

  const firstAgentId = () => props.task.agentIds[0] ?? '';

  const selectedAgentId = () => {
    const active = store.activeAgentId;
    if (props.isActive && active && props.task.agentIds.includes(active)) return active;
    if (props.task.selectedAgentId && props.task.agentIds.includes(props.task.selectedAgentId)) {
      return props.task.selectedAgentId;
    }
    return props.task.agentIds[0] ?? '';
  };

  // Heavy components are created once and reused in both stack and split
  // layouts. Solid owns their reactive scope under TaskPanel (not under the
  // <Show> branch), so when the user crosses the split threshold the DOM is
  // reparented instead of destroyed+recreated. That avoids the expensive
  // xterm.js teardown/reinit and scrollback replay on every layout flip.
  // The agent's cards sit under its terminal, or above the prompt box of its chat.
  const [cardsPlace, setCardsPlace] = createSignal<HTMLElement>();
  let aiTerminalNode: HTMLDivElement | undefined;
  let aiTerminalHome: HTMLDivElement | undefined;
  // The document workspace can borrow the terminal node; the slot is where it
  // goes back to, and shows a notice while it is away.
  onMount(() => {
    if (!aiTerminalNode || !aiTerminalHome) return;
    onCleanup(registerTaskTerminal(props.task.id, aiTerminalNode, aiTerminalHome));
  });
  const aiTerminalEl = (
    <div
      ref={aiTerminalNode}
      style={{ height: '100%', display: 'flex', 'flex-direction': 'column' }}
    >
      <div style={{ position: 'relative', flex: '1', 'min-height': '0' }}>
        <TaskAITerminal
          onReview={
            props.task.gitIsolation === 'none'
              ? undefined
              : (path, line) => {
                  batch(() => {
                    setSelectedCommit(null);
                    openChangedFile(path ?? '', line);
                  });
                }
          }
          onOpenTour={openAgentTour}
          onOpenInSidePanel={openInSidePanel}
          changes={changesLink()}
          task={props.task}
          isActive={props.isActive}
          selectedAgentId={selectedAgentId()}
          onSelectAgent={setActiveAgent}
          promptHandle={promptHandle}
          onTranscriptMarksReady={handleTranscriptMarks}
          onCardsPlace={setCardsPlace}
        />
      </div>
      <CardsAbovePrompt chatPlace={cardsPlace()}>
        <TaskSuggestionCards task={props.task} />
        <VisualizationOfferCard task={props.task} />
        <FinishRequestCard task={props.task} />
      </CardsAbovePrompt>
    </div>
  );
  const aiTerminalSlot = (
    <div ref={aiTerminalHome} style={{ height: '100%' }}>
      {aiTerminalEl}
      <BorrowedTerminalNotice taskId={props.task.id} />
    </div>
  );
  const shellSectionEl = (
    <TaskShellSection
      task={props.task}
      isActive={props.isActive}
      onOpenInSidePanel={openInSidePanel}
      changes={changesLink()}
    />
  );
  const canvasVisible = () => isTaskCanvasVisible(props.task);
  const mindMapActive = () => props.task.canvasActiveTab === 'mindmap';
  const graphActive = () => mindMapActive() || props.task.canvasActiveTab === 'reasoning';
  // A focused tile is the whole window, so a graph tab gets about two thirds
  // of it. The layout keeps its own pins, leaving the tiling canvas width alone.
  const graphPrimary = () =>
    store.focusMode &&
    props.isActive &&
    !store.showNewTaskPanel &&
    canvasVisible() &&
    graphActive();
  // Graph hosts mount on first use and then stay, so switching tabs keeps
  // their held state.
  const canvasMounted = (kind: 'mindmap' | 'reasoning') => {
    const [mounted, setMounted] = createSignal(false);
    createEffect(() => {
      if (props.task.canvasTabs?.some((tab) => tab.kind === kind)) setMounted(true);
    });
    return mounted;
  };
  const mindMapMounted = canvasMounted('mindmap');
  const reasoningMounted = canvasMounted('reasoning');
  const mindMapEl = createMemo(() =>
    mindMapMounted() ? (
      <TaskMindMap
        task={props.task}
        visible={mindMapActive() && canvasVisible() && (!store.focusMode || props.isActive)}
        wide={graphPrimary()}
      />
    ) : undefined,
  );
  const reasoningGraphEl = createMemo(() =>
    reasoningMounted() ? (
      <TaskReasoningGraphHost
        taskId={props.task.id}
        transcriptMarks={(agentId) => transcriptMarks().get(agentId)}
        visible={
          canvasVisible() &&
          props.task.canvasActiveTab === 'reasoning' &&
          (!store.focusMode || props.isActive)
        }
        wide={graphPrimary()}
      />
    ) : undefined,
  );
  const canvasEl = (
    <TaskCanvasPanel
      task={props.task}
      agentId={firstAgentId()}
      isActive={props.isActive}
      reasoning={reasoningGraphEl()}
      mindmap={mindMapEl()}
      understanding={docTour.tour.controller}
      onTakeTour={openDocumentTour}
    />
  );
  // A task without notes shows only the notes pane's action bar in the side
  // column, and the changed files get the height. Once open the editor stays,
  // so typing or clearing a note never moves the panes around it.
  const [notesOpen, setNotesOpen] = createSignal(false);
  createEffect(() => {
    if (props.task.notes?.trim()) setNotesOpen(true);
  });
  // Without git the notes are what fills the column; see `rightColChild`.
  // (Not the user's section collapse, `notesCollapsed` above.)
  const notesEditorClosed = () => useSplit() && !isGitUnavailable() && !notesOpen();
  const notesBodyEl = (
    <TaskNotesBody
      task={props.task}
      agentId={firstAgentId()}
      onPlanFullscreen={() => setPlanFullscreen(true)}
      understanding={understanding}
      planTour={docTour.tour.controller}
      onPlanTour={openPlanTour}
      onAgentTour={openAgentTour}
      collapsed={notesEditorClosed()}
      onOpenChange={setNotesOpen}
    />
  );
  const changedFilesEl = (
    <TaskChangedFilesSection
      task={props.task}
      isActive={isSettledActive()}
      isShown={shouldPollCommits()}
      commitList={commitList()}
      selectedCommit={selectedCommit()}
      onCommitNavigate={setSelectedCommit}
      onDiffFileClick={openChangedFile}
      tour={tour}
      onTourClick={openOrGenerateTour}
      tourDisabled={changedFileCount() === 0}
      onFilesChange={setChangedFiles}
      onUnderstandClick={(file) => openFileTour(file.path)}
      understanding={understanding}
    />
  );
  // Prompt wrapper carries its own intrinsic height so the flex-first panel
  // tree sizes it to 72 px by default and lets a user-drag pin override.
  const promptBoxShown = () =>
    !isAgentChat(props.task, firstAgentId()) &&
    (isTaskPromptInputShown(props.task) || autoSendChildUpdates());
  const promptInputEl = (
    <div
      onClick={() => setTaskFocusedPanel(props.task.id, 'prompt')}
      style={{
        height: '100%',
        'min-height': '72px',
      }}
    >
      <PromptInput
        taskId={props.task.id}
        taskName={props.task.name}
        agentId={firstAgentId()}
        coordinatedBy={props.task.coordinatedBy}
        autoSendChildUpdates={autoSendChildUpdates()}
        controlledBy={props.task.controlledBy}
        stagedNotification={props.task.stagedNotification}
        nowMs={nowMs}
        initialPrompt={props.task.initialPrompt}
        prefillPrompt={props.task.prefillPrompt}
        onSend={() => {
          if (props.task.initialPrompt) clearInitialPrompt(props.task.id);
        }}
        onPrefillConsumed={() => clearPrefillPrompt(props.task.id)}
        ref={(el) => (promptRef = el)}
        handle={(h) => (promptHandle = h)}
      />
    </div>
  );

  // PanelChild wrappers. Flex-first layout means each child declares only
  // what it needs (id, minSize for drag floor); the tree picks one child per
  // ResizablePanel to be the flex absorber via `absorberIds`.

  // With no terminals open — or while the user collapsed the section — the
  // shell section is just its 35 px toolbar. Mark it noPin when empty and
  // collapsed while user-collapsed, so dragging an adjacent handle can't pin
  // it past content size and leave a visible band of empty space above the
  // AI terminal — while its dragged size survives the collapse (see
  // PanelChild.collapsed).
  const shellSectionChild: PanelChild = {
    id: 'shell-section',
    resizeLabel: 'Resize shell panel',
    // Never shorter than the section, or the cell clips the shells' bottom edge.
    get minSize() {
      return shellSectionMinHeight(props.task);
    },
    noPin: () => props.task.shellAgentIds.length === 0,
    collapsed: () => shellCollapsed(),
    content: () => shellSectionEl,
  };

  const aiTerminalChild: PanelChild = {
    id: 'ai-terminal',
    minSize: 80,
    content: () => aiTerminalSlot,
  };

  const promptInputChild: PanelChild = {
    id: 'prompt',
    resizeLabel: 'Resize prompt input',
    minSize: 54,
    content: () => promptInputEl,
  };

  // Notes and changed-files children. minSize is a min-height in the vertical
  // split-right tree but a min-width in the stack-mode inner horizontal split.
  // The horizontal split only mounts while both sides are expanded (any
  // collapse stacks them as a plain column instead), so a collapsed cell never
  // needs a horizontal variant: the collapsed-section header floor applies
  // vertically and the expanded floors clamp the split's widths exactly as on
  // main.
  // In the split-right vertical tree, shell absorbs; without shells changed
  // files do. In the horizontal split both children absorb (50/50 default).
  const notesChild: PanelChild = {
    id: 'notes',
    resizeLabel: 'Resize notes panel',
    // Never shorter than the pane itself, or the cell clips its bottom edge;
    // collapsed it is only the heading row.
    get minSize() {
      if (notesCollapsed()) return COLLAPSED_SECTION_MIN_HEIGHT;
      return notesEditorClosed() ? TOUR_FOOTER_HEIGHT : notesMinHeight(props.task);
    },
    maxAutoSize: NOTES_PANEL_AUTO_MAX,
    // In the split column the shells absorb all free height, so content-sized
    // notes would leave the first terminal nearly the whole column. Give
    // notes a modest start instead; ignored where notes absorb (stack mode).
    // Collapsed notes stay content-sized so no blank band opens around it,
    // and a collapsed shell section sizes notes like the empty-shell state.
    get defaultSize() {
      if (notesCollapsed() || notesEditorClosed()) return undefined;
      return props.task.shellAgentIds.length > 0 && !shellCollapsed()
        ? NOTES_SPLIT_DEFAULT
        : undefined;
    },
    // Action bar only: the cell is as tall as the bar, whatever was dragged before.
    noPin: notesEditorClosed,
    collapsed: () => notesCollapsed(),
    content: () => notesBodyEl,
  };

  const changedFilesChild: PanelChild = {
    id: 'changed-files',
    resizeLabel: 'Resize changed files panel',
    get minSize() {
      return changedFilesCollapsed() ? COLLAPSED_SECTION_MIN_HEIGHT : SUPPORT_PANE_MIN_HEIGHT;
    },
    collapsed: () => changedFilesCollapsed(),
    maxAutoSize: CHANGED_FILES_PANEL_AUTO_MAX,
    content: () => changedFilesEl,
  };

  // Split mode only: the cards pane above the changed files,
  // as tall as they need up to the cap, then scrolling.
  const cardsChild: PanelChild = {
    id: 'cards',
    resizeLabel: 'Resize cards panel',
    minSize: 80,
    get maxAutoSize() {
      // Cards show only in the split column; a collapsed shell section caps
      // them like the empty-shell state.
      return props.task.shellAgentIds.length > 0 && !shellCollapsed()
        ? CARDS_PANEL_AUTO_MAX_WITH_SHELLS
        : CARDS_PANEL_AUTO_MAX;
    },
    content: () => <CardsPane task={props.task} linkPlaces={cardLinkPlaces} />,
  };

  // Stack-mode row containing notes (absorbs horizontally) and changed files.
  // Keep the floor scoped to what the zone's panes still render (collapse-aware
  // via notesFilesZoneMinHeight) and the flex share steady while typing or
  // receiving files, so the supporting panes stay visible without resizing the
  // terminal underneath.
  const notesAndFilesChild: PanelChild = {
    id: 'notes-files',
    get minSize() {
      return notesFilesZoneMinHeight();
    },
    absorberWeight: 0.35,
    // Headers alone are content-sized, like the empty-shell state, so a stale
    // pin can't hold blank space for the whole zone; the pin itself survives
    // the collapse and returns on expand.
    collapsed: () => notesFilesZoneCollapsed(),
    content: () => (
      <div style={{ height: '100%', 'min-height': `${notesFilesZoneMinHeight()}px` }}>
        {isGitUnavailable() ? (
          notesBodyEl
        ) : !notesCollapsed() && !changedFilesCollapsed() ? (
          <ResizablePanel
            direction="horizontal"
            persistKey={`task:${props.task.id}:notes-split`}
            absorberIds={['notes', 'changed-files']}
            children={[notesChild, changedFilesChild]}
          />
        ) : (
          // Any collapsed side stacks the sections as a plain full-width
          // column — the one-row header sits above the expanded sibling, which
          // fills the rest — so no nested split is kept alive while a header
          // cannot flex, and the split's width clamps never leak onto a
          // collapsed cell.
          <div style={{ height: '100%', display: 'flex', 'flex-direction': 'column' }}>
            {notesBodyEl}
            {changedFilesEl}
          </div>
        )}
      </div>
    ),
  };

  // The split-right column's sole absorber: shells when open, else the changed
  // files (or notes without git) — skipping user-collapsed sections, since a
  // collapsed cell must never hold the flex role. Notes reduced to its action
  // bar cannot absorb either: it would stretch a blank cell above the toolbar.
  // If nothing can absorb: naming a non-child id leaves every cell
  // content-sized instead of the last-child default stretching the toolbar.
  const splitRightAbsorberId = (): string => {
    if (props.task.shellAgentIds.length > 0 && !shellCollapsed()) return 'shell-section';
    if (!isGitUnavailable() && !changedFilesCollapsed()) return 'changed-files';
    if (!notesCollapsed() && !notesEditorClosed()) return 'notes';
    return 'none';
  };

  // Split-mode columns, created once so hiding the side column keeps the
  // terminal column mounted.
  const leftColChild: PanelChild = {
    id: 'left-col',
    minSize: 420,
    content: () => (
      <ResizablePanel
        direction="vertical"
        persistKey={`task:${props.task.id}:split-left`}
        absorberIds={['ai-terminal']}
        children={[aiTerminalChild, ...(promptBoxShown() ? [promptInputChild] : [])]}
      />
    ),
  };

  const rightColChild: PanelChild = {
    id: 'right-col',
    resizeLabel: 'Resize side panel',
    minSize: 360,
    defaultSize: 420,
    content: () => (
      <ResizablePanel
        direction="vertical"
        class="task-side-stack"
        persistKey={`task:${props.task.id}:split-right`}
        // An empty shell is just its toolbar, so without shells the changed
        // files (or notes, without git) take the free height instead of
        // leaving it blank below a capped pane. A user-collapsed section is
        // skipped the same way.
        absorberIds={[splitRightAbsorberId()]}
        // Vertical pins don't shrink, so pinned or dragged panels can
        // outgrow the column; scroll keeps them and their handles reachable.
        style={{
          height: '100%',
          'max-height': '100%',
          overflow: 'auto',
        }}
        children={[
          ...(cardsOn() ? [cardsChild] : []),
          ...(isGitUnavailable() ? [] : [changedFilesChild]),
          notesChild,
          shellSectionChild,
        ]}
      />
    ),
  };

  // The task body left of the canvas. Created once so toggling the canvas
  // column reparents it instead of remounting the terminal.
  const mainEl = (
    <div
      ref={mainRef}
      style={{ height: '100%', 'min-height': '0', display: 'flex', 'flex-direction': 'column' }}
    >
      <div
        class="task-main-body"
        classList={{ 'side-collapsed': sideHidden() }}
        style={{ flex: '1', 'min-height': '0' }}
      >
        {/* Layout flips swap containers; the terminal, composer, notes, and canvas stay mounted. */}
        <Show
          when={useSplit()}
          fallback={
            <ResizablePanel
              direction="vertical"
              persistKey={`task:${props.task.id}`}
              // While the whole notes-files zone is collapsed it can't absorb
              // either; the AI terminal takes the free height alone.
              absorberIds={
                notesFilesZoneCollapsed() ? ['ai-terminal'] : ['notes-files', 'ai-terminal']
              }
              children={[
                notesAndFilesChild,
                // An empty toolbar row is left out; the branch bar opens a terminal.
                ...(hasShellToolbar(props.task) ? [shellSectionChild] : []),
                aiTerminalChild,
                ...(promptBoxShown() ? [promptInputChild] : []),
              ]}
            />
          }
        >
          <ResizablePanel
            direction="horizontal"
            class="task-split-cols"
            persistKey={`task:${props.task.id}:split-cols`}
            absorberIds={['left-col']}
            children={[leftColChild, ...(store.taskSideCollapsed ? [] : [rightColChild])]}
          />
          {/* On the boundary it moves, like the board side panel's tab. */}
          <button
            type="button"
            class="edge-tab task-side-toggle"
            classList={{ collapsed: store.taskSideCollapsed }}
            title={store.taskSideCollapsed ? 'Show side panel' : 'Hide side panel'}
            aria-label={store.taskSideCollapsed ? 'Show side panel' : 'Hide side panel'}
            aria-expanded={!store.taskSideCollapsed}
            onClick={toggleSideColumn}
          >
            {/* Points the way the column goes: out to the right, or back in. */}
            <ChevronRightSmallIcon
              size={10}
              style={{ transform: store.taskSideCollapsed ? 'scaleX(-1)' : undefined }}
            />
          </button>
        </Show>
      </div>
    </div>
  );
  // Created once: the header moves the bar between its own row and the title
  // row as the column's width allows, without remounting it.
  const headerOneRow = createHeaderOneRow(
    () => headerStackRef,
    () => `${props.task.name}\n${props.task.savedInitialPrompt ?? ''}`,
  );
  const branchBarEl = (
    <TaskBranchInfoBar
      task={props.task}
      inline={headerOneRow()}
      onEditProject={(id) => setEditingProjectId(id)}
      onOpenPullRequest={setOpenPrUrl}
      onFinish={canFinish() ? () => openFinish('merge') : undefined}
      attention={
        <TaskAttentionBadges
          task={props.task}
          onFinish={canFinish() ? () => openFinish('merge') : undefined}
        />
      }
      trailing={<TaskRoutineBadges task={props.task} />}
    />
  );
  const mainChild: PanelChild = {
    id: 'main',
    // The canvas needs a usable neighbor; a lone body must fit a 300px task tile.
    get minSize() {
      return canvasVisible() ? 360 : 0;
    },
    content: () => mainEl,
  };
  const canvasChild: PanelChild = {
    id: 'canvas',
    resizeLabel: 'Resize canvas panel',
    minSize: CANVAS_MIN_WIDTH,
    defaultSize: CANVAS_DEFAULT_WIDTH,
    absorberWeight: 2,
    content: () => canvasEl,
  };

  return (
    <div
      ref={panelRef}
      class="task-column"
      classList={{
        active: isTaskColumnHighlighted(props.task.id) && !isSoloTaskColumn(),
        solo: isSoloTaskColumn(),
        'needs-user': needsUser(),
        'focus-mode': store.focusMode,
      }}
      style={{
        display: 'flex',
        'flex-direction': 'column',
        height: '100%',
        background: theme.taskContainerBg,
        'border-radius': 'var(--radius-lg)',
        border: `1px solid ${theme.border}`,
        'border-left': `3px solid ${getProject(props.task.projectId)?.color ?? theme.border}`,
        overflow: 'clip',
        position: 'relative',
      }}
      onClick={() => {
        activateTaskFromPointer(props.task.id);
      }}
    >
      <TaskClosingOverlay
        closingStatus={props.task.closingStatus}
        closingError={props.task.closingError}
        onRetry={() => retryCloseTask(props.task.id)}
      />
      {/* The title sits above the collaboration banners so they never push it
          to a different height across tasks. */}
      <div
        ref={headerStackRef}
        class="task-header-stack"
        style={{
          // The card line is a fixed 28px, the pin row 24px; a wide column
          // has the 28px branch bar inside the title row.
          flex: `0 0 ${(showCardLine() ? 94 : 66) + (showPinRow() ? 24 : 0) - (headerOneRow() ? 28 : 0)}px`,
          display: 'flex',
          'flex-direction': 'column',
          overflow: 'hidden',
        }}
      >
        {/* Title + branch bars live outside <Show> so they don't remount on layout flips. */}
        {/* 38px fits the title bar's single 30px row and its 8px vertical
            padding. The stack total above is this plus the 28px branch bar,
            and the 28px card line when it shows. */}
        <div style={{ flex: '0 0 38px', overflow: 'hidden' }}>
          <TaskTitleBar
            task={props.task}
            isActive={isTaskColumnHighlighted(props.task.id)}
            onClose={() => setShowCloseConfirm(true)}
            taskActions={showCardLine() ? undefined : taskActions()}
            actionsPinned={pushing() || pushSuccess()}
            oneRow={headerOneRow()}
            onTitleEditRef={(h) => (titleEditHandle = h)}
          />
        </div>
        {/* The stacked view has no side column for the cards pane. Finish and
            Later sit at the end of the card line, leaving the title its width. */}
        <Show when={showCardLine()}>
          <div
            class="task-card-row"
            data-active={isTaskColumnHighlighted(props.task.id)}
            data-actions-pinned={pushing() || pushSuccess()}
            style={{ flex: '0 0 28px', overflow: 'hidden' }}
          >
            <CardLine
              task={props.task}
              linkPlaces={cardLinkPlaces}
              onHandle={(handle) => (cardLineHandle = handle)}
              onWalkThrough={openOrGenerateTour}
              walkThroughDisabled={changedFileCount() === 0}
            />
            <div class="task-card-row-actions">{taskActions()}</div>
          </div>
        </Show>
        <Show when={showPinRow()}>
          <div style={{ flex: '0 0 24px', overflow: 'hidden' }}>
            <PinRow task={props.task} onOpenCard={openCard} />
          </div>
        </Show>
        {/* The branch bar's own row. In a wide column the bar sits in the title
            row's slot instead and this row closes. */}
        <div
          class="task-branch-row"
          style={{
            flex: '0 0 28px',
            overflow: 'hidden',
            display: headerOneRow() ? 'none' : undefined,
          }}
        >
          {branchBarEl}
        </div>
      </div>
      <Show
        when={
          !!props.task.coordinatedBy ||
          (!!autoSendChildUpdates() && !!props.task.stagedNotification)
        }
      >
        <div
          style={{
            background: theme.bgElevated,
            'border-bottom': `1px solid ${theme.border}`,
            'font-size': '12px',
            color: theme.fgMuted,
          }}
        >
          <div
            style={{
              padding: '6px 12px',
              display: 'flex',
              'align-items': 'center',
              'justify-content': 'space-between',
              gap: '12px',
            }}
          >
            <Show
              when={props.task.coordinatedBy ? store.tasks[props.task.coordinatedBy] : undefined}
              fallback={
                <span>{props.task.coordinatedBy ? 'Subtask' : 'Automatic subtask updates'}</span>
              }
            >
              {(parent) => (
                <span style={{ display: 'flex', gap: '6px', 'min-width': '0' }}>
                  <button
                    class="delegation-button delegation-parent-link"
                    data-keeps-task-in-background
                    title={`${parent().collapsed ? 'Resume and open parent' : 'Parent task'}: ${parent().name}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      const { id, collapsed } = parent();
                      // openThread activates it, where the current view can show it.
                      if (collapsed) uncollapseTask(id, { activate: false });
                      openThread(id);
                    }}
                  >
                    {parent().collapsed ? 'Resume and open parent' : 'Parent task'}: {parent().name}
                  </button>
                  <DetachFromParentButton taskId={props.task.id} parentName={parent().name} />
                </span>
              )}
            </Show>
            <Show
              when={!!props.task.stagedNotification && !props.task.stagedNotification.userEdited}
            >
              <span style={{ color: theme.accentLabel, 'font-size': '11px', 'flex-shrink': '0' }}>
                {stagedCountdown()}
              </span>
            </Show>
          </div>
          <Show when={!!props.task.stagedNotification && !props.task.stagedNotification.userEdited}>
            <div
              style={{
                'border-top': `1px solid ${theme.border}`,
                padding: '6px 12px',
                background: `color-mix(in srgb, ${theme.accent} 7%, transparent)`,
              }}
            >
              <div
                style={{
                  'white-space': 'pre-wrap',
                  'word-break': 'break-word',
                  'max-height': '80px',
                  overflow: 'hidden',
                  color: theme.fg,
                  'font-size': '11px',
                  opacity: '0.85',
                }}
              >
                {props.task.stagedNotification?.text}
              </div>
            </div>
          </Show>
        </div>
        <Show when={props.task.coordinatorMode && props.task.dockerMode && isMac}>
          <div
            style={{
              'border-bottom': `1px solid ${theme.border}`,
              background: `color-mix(in srgb, ${theme.warning} 8%, transparent)`,
              padding: '4px 12px',
              'font-size': '11px',
              color: theme.warning,
            }}
          >
            MCP server bound to all interfaces (macOS + Docker) — port reachable on local network
          </div>
        </Show>
      </Show>
      <Show when={props.task.coordinatorMode || props.task.delegationParent}>
        <SubTaskStrip coordinatorTaskId={props.task.id} />
      </Show>
      <DelegationPanel
        task={props.task}
        canUseComposer={(message) =>
          canUsePeerComposer(
            props.task,
            message,
            promptHandle,
            isTaskPromptInputShown(props.task) && !isAgentChat(props.task, firstAgentId()),
          )
        }
        onUseComposer={(message) =>
          usePeerComposer(
            props.task,
            message,
            promptHandle,
            isTaskPromptInputShown(props.task) && !isAgentChat(props.task, firstAgentId()),
          )
        }
      />
      <TaskBranchAdoptionBanner task={props.task} />
      <ConsultStrip taskId={props.task.id} />
      <TaskSuperProductivityBanner taskId={props.task.id} />
      <div style={{ flex: '1', 'min-height': '0' }}>
        <ResizablePanel
          direction="horizontal"
          persistKey={`task:${props.task.id}:${graphPrimary() ? 'canvas-cols-graph' : 'canvas-cols'}`}
          absorberIds={graphPrimary() ? ['main', 'canvas'] : ['main']}
          children={canvasVisible() ? [mainChild, canvasChild] : [mainChild]}
        />
      </div>
      <CloseTaskDialog
        open={showCloseConfirm()}
        task={props.task}
        onDone={() => setShowCloseConfirm(false)}
      />
      <Show when={props.task.gitIsolation !== 'none' && !isLandedTask()}>
        <FinishDialog
          open={finishAction() !== null}
          task={props.task}
          initialCreatePr={finishAction() === 'create-pr'}
          initialCleanup={
            props.task.externalWorktree
              ? false
              : finishCloses() || cleansUpOnMerge(props.task.projectId)
          }
          tour={tour}
          onTourClick={openOrGenerateTour}
          onRegenerateTour={() => {
            tour.reset();
            generateTour();
          }}
          onOpenPullRequest={(url) => {
            setFinishAction(null);
            setOpenPrUrl(url);
          }}
          onCloseTask={() => {
            setFinishAction(null);
            setShowCloseConfirm(true);
          }}
          onPushStart={() => {
            setPushing(true);
            setPushSuccess(false);
            clearTimeout(pushSuccessTimer);
          }}
          onPushDone={(success, keepOpen) => {
            // A background task's open dialog is hidden too.
            const wasHidden = finishAction() === null || !props.isActive;
            setPushing(false);
            if (success) {
              setPushSuccess(true);
              pushSuccessTimer = setTimeout(() => setPushSuccess(false), 3000);
              if (!keepOpen) setFinishAction(null);
            }
            // A failed push keeps the dialog open so its error stays readable.
            if (!wasHidden) return;
            if (success) showNotification('Push completed');
            else showNotification('Push failed', { tone: 'error' });
          }}
          onDiffFileClick={(file) => {
            // Finish reviews the cumulative change, regardless of the last browsed commit.
            batch(() => {
              setSelectedCommit(null);
              setStartTour(false);
              setDiffScrollTarget(file.path);
            });
          }}
          onConfigureChecks={() => {
            setFinishAction(null);
            setEditingChecks(true);
            setEditingProjectId(props.task.projectId);
          }}
          onClose={() => setFinishAction(null)}
        />
      </Show>
      <Show when={openPrUrl()}>
        {(url) => (
          <PullRequestDialog
            open
            task={props.task}
            prUrl={url()}
            onClose={() => setOpenPrUrl(null)}
          />
        )}
      </Show>
      <Show when={props.task.gitIsolation !== 'none'}>
        <DiffViewerDialog
          tour={tour}
          startTour={startTour()}
          scrollToFile={diffScrollTarget()}
          scrollToLine={diffScrollLine()}
          taskName={props.task.name}
          worktreePath={props.task.worktreePath}
          coverageReportPath={getProject(props.task.projectId)?.coverageReportPath}
          projectRoot={getProject(props.task.projectId)?.path}
          branchName={props.task.branchName}
          baseBranch={diffBaseBranch()}
          onClose={() => {
            setDiffScrollTarget(null);
            setDiffScrollLine(undefined);
            setStartTour(false);
          }}
          taskId={props.task.id}
          agentId={selectedAgentId()}
          commitList={commitList()}
          selectedCommit={selectedCommit()}
          onCommitNavigate={(selection) => {
            setStartTour(false);
            setSelectedCommit(selection);
          }}
          gitIsolation={props.task.gitIsolation}
          findingProvider={
            devQualityFindingProvider ??
            // Linting runs the worktree's ESLint and its config on the host. A Docker
            // task's agent writes both, so like its checks this never runs unasked.
            (runsInDocker(props.task) ? undefined : eslintQualityFindingProvider)
          }
        />
      </Show>
      <EditProjectDialog
        project={editingProject()}
        focusChecks={editingChecks()}
        onClose={() => {
          setEditingProjectId(null);
          setEditingChecks(false);
        }}
      />
      <PlanViewerDialog
        open={planFullscreen()}
        onClose={() => setPlanFullscreen(false)}
        planContent={props.task.planContent ?? ''}
        planFileName={props.task.planFileName ?? 'plan.md'}
        taskId={props.task.id}
        agentId={props.task.agentIds[0]}
        worktreePath={props.task.worktreePath}
        onTakeTour={openPlanTour}
      />
      {/* Above the plan viewer and a fullscreen canvas, so a tour started from either stacks on top.
          A clicked notification or an agent's tour can change the task under a tour, and a tour
          covers the whole window, so it shows only while its task is active and keeps its place. */}
      <UnderstandingTourDialog
        tour={understanding}
        open={understandingOpen() && !agentTourFocus() && props.isActive}
        onClose={() => setUnderstandingOpen(false)}
        worktreePath={props.task.worktreePath}
        onReference={(reference) => {
          // The prompt sits behind the tour, so the tour steps aside for it;
          // reopening keeps the reader's place.
          setUnderstandingOpen(false);
          referenceTourCard(props.task.id, reference);
        }}
        onOpenFile={(path) => {
          // The file opens on the canvas behind the tour, so the tour steps aside.
          setUnderstandingOpen(false);
          openCanvasDocument(props.task.id, path);
        }}
        changes={tourChangesLink(() => setUnderstandingOpen(false))}
        focusView={
          agentTourFocusable()
            ? { stage: 'its own page', open: () => setAgentTourFocus(true) }
            : undefined
        }
        zIndex={1450}
      />
      <Show when={agentTourPage.toured() && props.isActive}>
        <TaskTourDialog
          host={agentTourPage}
          onCardView={() => setAgentTourFocus(false)}
          zIndex={1450}
        />
      </Show>
      {/* One tour, two views: switching keeps its cards, answers and place. */}
      <Show when={docTour.toured()}>
        <Show
          when={store.docTourCards}
          fallback={
            <Show when={props.isActive}>
              <TaskTourDialog
                host={docTour}
                onImprove={(request) => {
                  // The prompt lies behind the plan viewer too, when the tour was started in it.
                  setPlanFullscreen(false);
                  referenceTourCard(props.task.id, request);
                }}
                onCardView={() => setDocTourCards(true)}
                zIndex={1450}
                projectRoot={props.task.worktreePath}
              />
            </Show>
          }
        >
          {/* Closed, not unmounted, while away: the cards keep the reader's notes. */}
          <UnderstandingTourDialog
            tour={docTour.tour.controller}
            open={docTour.tour.active() && props.isActive}
            onClose={() => docTour.tour.stop()}
            worktreePath={props.task.worktreePath}
            onReference={(reference) => {
              docTour.tour.stop();
              setPlanFullscreen(false);
              referenceTourCard(props.task.id, reference);
            }}
            onOpenFile={(path) => {
              docTour.tour.stop();
              setPlanFullscreen(false);
              openCanvasDocument(props.task.id, path);
            }}
            changes={tourChangesLink(() => docTour.tour.stop())}
            focusView={{ stage: 'the text', open: () => setDocTourCards(false) }}
            noRework
            zIndex={1450}
          />
        </Show>
      </Show>
    </div>
  );
}
