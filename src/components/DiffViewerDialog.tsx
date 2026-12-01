import {
  Show,
  createSignal,
  createMemo,
  createEffect,
  createUniqueId,
  onCleanup,
  untrack,
  type JSX,
} from 'solid-js';
import { Dialog } from './Dialog';
import { errMessage } from '../lib/log';
import { loadTaskDiff } from '../lib/load-task-diff';
import { revealCitedContext } from '../lib/diff-context-gaps';
import { invoke } from '../lib/ipc';
import { IPC } from '../../electron/ipc/channels';
import { createDialogScroll } from '../lib/dialog-scroll';
import {
  createDiffIdentity,
  createRequestGenerationGuard,
  createReviewIdentity,
} from '../lib/diff-review-lifecycle';
import { theme } from '../lib/theme';
import { sf } from '../lib/fontScale';
import { parseUnifiedDiff } from '../lib/unified-diff-parser';
import { countSearchMatches } from '../lib/diff-collapse';
import { type QualityFindingProvider } from '../lib/quality-findings';
import { windowChromeTopInset } from '../lib/platform';
import { ScrollingDiffView } from './ScrollingDiffView';
import { CommitNavBar, type CommitSelection } from './CommitNavBar';
import {
  ReviewCommentsButton,
  ReviewFindingsRefreshButton,
  ReviewSidebarPanel,
} from './ReviewSidebarPanel';
import { ReviewProvider, useReview } from './ReviewProvider';
import { ChangedFilesList } from './ChangedFilesList';
import { CloseIcon } from './icons';
import type { FileDiff } from '../lib/unified-diff-parser';
import type { ReviewAnnotation } from './review-types';
import type { CommitInfo } from '../ipc/types';
import type { GitIsolationMode } from '../store/types';
import { ChangeTour } from './ChangeTour';
import { createChangeTour, type ChangeTourController } from '../lib/create-change-tour';
import type { TourLocation } from '../lib/change-tour';
import type { TourRef } from '../lib/understanding-tour';
import { store, updateTaskNotes } from '../store/store';

/** Pause after the last keystroke before the diff search re-highlights. */
const SEARCH_DEBOUNCE_MS = 150;

interface DiffViewerDialogProps {
  tour?: ChangeTourController;
  startTour?: boolean;
  /**
   * Which file to auto-scroll to (the one the user clicked). Null = closed;
   * '' = open on all changes with no file focused.
   */
  scrollToFile: string | null;
  scrollToLine?: number;
  scrollToSide?: 'old' | 'new';
  closeLabel?: string;
  /** Visible task title shown while reviewing changes. */
  taskName?: string;
  worktreePath: string;
  onClose: () => void;
  /** Optional coverage artifact path relative to the repo root. */
  coverageReportPath?: string;
  /** Project root for branch-based fallback when worktree doesn't exist */
  projectRoot?: string;
  /** Branch name for branch-based fallback when worktree doesn't exist */
  branchName?: string | null;
  /** Base branch for diff comparison (e.g. 'main', 'develop'). Undefined = auto-detect. */
  baseBranch?: string;
  taskId?: string;
  agentId?: string;
  /** List of commits on this branch (oldest first) for commit navigation */
  commitList?: CommitInfo[];
  /** Current selection: null = all changes, sentinel = uncommitted-only, hash = single commit */
  selectedCommit?: CommitSelection;
  /** Callback to navigate to a different selection */
  onCommitNavigate?: (selection: CommitSelection) => void;
  /** Git isolation mode — CommitNavBar is only shown for worktree-isolated tasks */
  gitIsolation?: GitIsolationMode;
  /** Optional structured-finding source. Providers capture their own repository context. */
  findingProvider?: QualityFindingProvider;
  /**
   * Another tour played beside the diff in the change tour's place, such as an
   * agent's: its card, and the places the card on screen is about, of which
   * the first the diff has is brought up.
   */
  focusTour?: {
    refs: () => TourRef[];
    /** `show` brings a place up in the diff; false when the diff lacks its file. */
    card: (show: (ref: TourRef) => boolean) => JSX.Element;
  };
}

/** Compile review annotations into a prompt string for the agent. */
export function compileDiffReview(annotations: ReviewAnnotation[]): string {
  const lines = ['Code review feedback for your changes:\n'];
  for (const a of annotations) {
    lines.push(`## ${a.filePath} (lines ${a.startLine}-${a.endLine})`);
    lines.push('```');
    lines.push(a.selectedText);
    lines.push('```');
    lines.push(a.comment);
    lines.push('');
  }
  return lines.join('\n');
}

export function DiffViewerDialog(props: DiffViewerDialogProps) {
  const tour = untrack(() => props.tour) ?? createChangeTour();
  const titleId = createUniqueId();
  const reviewIdentity = () =>
    createReviewIdentity({
      taskId: props.taskId,
      worktreePath: props.worktreePath,
      projectRoot: props.projectRoot,
      branchName: props.branchName,
    });
  return (
    <ReviewProvider
      taskId={props.taskId}
      agentId={props.agentId}
      findingProvider={props.findingProvider}
      reviewIdentity={reviewIdentity()}
      open={props.scrollToFile !== null}
      compilePrompt={compileDiffReview}
      onSubmitted={props.onClose}
    >
      <Dialog
        open={props.scrollToFile !== null}
        onClose={props.onClose}
        width="100vw"
        labelledBy={titleId}
        panelStyle={{
          height: '100vh',
          'max-height': 'none',
          'max-width': 'none',
          'border-radius': '0',
          border: 'none',
          overflow: 'hidden',
          padding: '0',
          gap: '0',
        }}
      >
        <h2 id={titleId} class="dialog-sr-only">
          Diff viewer for {props.taskName ?? 'task'}: {props.scrollToFile || 'all changes'}
        </h2>
        <Show when={props.scrollToFile !== null}>
          <DiffViewerContent
            tour={tour}
            startTour={props.startTour}
            scrollToFile={props.scrollToFile}
            scrollToLine={props.scrollToLine}
            scrollToSide={props.scrollToSide}
            closeLabel={props.closeLabel}
            taskName={props.taskName}
            worktreePath={props.worktreePath}
            onClose={props.onClose}
            coverageReportPath={props.coverageReportPath}
            projectRoot={props.projectRoot}
            branchName={props.branchName}
            baseBranch={props.baseBranch}
            taskId={props.taskId}
            agentId={props.agentId}
            commitList={props.commitList}
            selectedCommit={props.selectedCommit}
            onCommitNavigate={props.onCommitNavigate}
            gitIsolation={props.gitIsolation}
            findingProvider={props.findingProvider}
            focusTour={props.focusTour}
          />
        </Show>
      </Dialog>
    </ReviewProvider>
  );
}

/** Inner content rendered inside ReviewProvider so it can call useReview(). */
function DiffViewerContent(props: DiffViewerDialogProps & { tour: ChangeTourController }) {
  const review = useReview();
  const task = () => (props.taskId ? store.tasks[props.taskId] : undefined);
  const headerPaddingTop = `${windowChromeTopInset + 12}px`;

  const [parsedFiles, setParsedFiles] = createSignal<FileDiff[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal('');
  // The box echoes each keystroke; the query that highlights every rendered
  // diff line (an innerHTML rewrite per line) waits for typing to pause.
  const [searchInput, setSearchInput] = createSignal('');
  const [searchQuery, setSearchQuery] = createSignal('');
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  const updateSearch = (value: string, delay = SEARCH_DEBOUNCE_MS) => {
    setSearchInput(value);
    clearTimeout(searchTimer);
    if (delay === 0) setSearchQuery(value);
    else searchTimer = setTimeout(() => setSearchQuery(value), delay);
  };
  onCleanup(() => clearTimeout(searchTimer));
  const [activeFilePath, setActiveFilePath] = createSignal<string | null>(null);
  const [tourOpen, setTourOpen] = createSignal(false);
  /** A tour's card sits above the file list: the change tour's, or one handed in. */
  const tourBeside = () => tourOpen() || props.focusTour !== undefined;
  const [showAllChanges, setShowAllChanges] = createSignal(false);
  const stepFiles = createMemo(
    () =>
      new Set(
        props.tour.stops()[props.tour.step()]?.locations.map((location) => location.filePath) ?? [],
      ),
  );
  // While a reworked tour generates there is no step, so every file stays in view.
  const visibleFiles = createMemo(() =>
    tourOpen() && !showAllChanges() && stepFiles().size > 0
      ? parsedFiles().filter((file) => stepFiles().has(file.path))
      : parsedFiles(),
  );

  function navigateTour(location: TourLocation) {
    const { filePath } = location;
    setActiveFilePath(filePath);
    const file = parsedFiles().find((entry) => entry.path === filePath);
    review.setScrollTarget({
      filePath,
      startLine: location.line,
      ...(location.endLine !== undefined && { endLine: location.endLine }),
      side: file?.status === 'D' ? 'old' : 'new',
    });
  }

  /** Brings a place another tour points at up in the diff; false when the diff lacks its file. */
  function showRef(ref: TourRef): boolean {
    if (!parsedFiles().some((file) => file.path === ref.filePath)) return false;
    if (ref.line !== undefined) navigateTour({ ...ref, line: ref.line });
    else setActiveFilePath(ref.filePath);
    return true;
  }

  // The same places handed again, as when an answer lands under the card, keep the reader's pick.
  const focusRefs = createMemo(() => props.focusTour?.refs(), undefined, { equals: sameRefs });
  // Each card of the other tour brings up the first of its places the diff has.
  createEffect(() => {
    const refs = focusRefs();
    if (refs && !loading()) untrack(() => refs.some(showRef));
  });

  // Findings can point outside the current step. Reveal their file rather than
  // leaving the review sidebar's navigation aimed at a hidden diff.
  createEffect(() => {
    const target = review.scrollTarget();
    untrack(() => {
      if (tourOpen() && target && !stepFiles().has(target.filePath)) setShowAllChanges(true);
    });
  });

  const fetchGeneration = createRequestGenerationGuard();
  let searchInputRef: HTMLInputElement | undefined;
  let diffScrollRef: HTMLDivElement | undefined;
  let containerRef: HTMLDivElement | undefined;

  createDialogScroll(
    () => diffScrollRef,
    () => props.scrollToFile !== null,
  );

  // Ctrl+F / Cmd+F handler to focus the search input
  createEffect(() => {
    if (props.scrollToFile === null) return;
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'f') {
        e.preventDefault();
        searchInputRef?.focus();
      }
    };
    document.addEventListener('keydown', handler);
    onCleanup(() => document.removeEventListener('keydown', handler));
  });

  createEffect(() => {
    setActiveFilePath(props.scrollToFile);
  });

  createEffect(() => {
    const scrollTarget = props.scrollToFile;
    const scrollLine = props.scrollToLine;
    const scrollSide = props.scrollToSide;
    // Access selectedCommit before the early return so the effect tracks it
    // even when the dialog is closed — ensures we re-run on reopen.
    const selection = props.selectedCommit;
    const startTour = props.startTour;
    const tour = props.tour;
    // Only `null` means closed. An empty target opens the viewer on the whole
    // diff with no file to focus, which is how chat's "Review changes" enters.
    if (scrollTarget === null) return;

    const worktreePath = props.worktreePath;
    const projectRoot = props.projectRoot;
    const branchName = props.branchName;
    const baseBranch = props.baseBranch;
    const reviewIdentity = createReviewIdentity({
      taskId: props.taskId,
      worktreePath,
      projectRoot,
      branchName,
    });
    const thisGen = fetchGeneration.begin();

    onCleanup(() => {
      fetchGeneration.invalidate();
      review.suspendDiffLoad();
    });

    review.beginDiffLoad();
    updateSearch('', 0);
    setShowAllChanges(false);
    setLoading(true);
    setError('');
    setParsedFiles([]);

    // Keep the tour's explanations aligned with its captured diff, even if work
    // continued during generation. Ordinary file clicks still load current changes.
    const tourDiff = untrack(() =>
      startTour && tour.stops().length > 0 ? tour.sourceDiff() : null,
    );
    const diffPromise =
      tourDiff !== null
        ? Promise.resolve(tourDiff)
        : loadTaskDiff({
            worktreePath,
            projectRoot,
            branchName,
            baseBranch,
            selectedCommit: selection,
          }).then(({ rawDiff }) => rawDiff);

    diffPromise
      .then(async (rawDiff) => {
        if (!fetchGeneration.isCurrent(thisGen)) return;
        const newFiles = parseUnifiedDiff(rawDiff);
        const cited =
          scrollLine && scrollSide !== 'old' && !selection && !startTour
            ? newFiles.find((file) => file.path === scrollTarget)
            : undefined;
        if (cited && scrollLine) {
          await revealCitedContext(cited, scrollLine, () =>
            invoke<string>(IPC.ReadDiffSource, { worktreePath, filePath: cited.path }).catch(
              () => '',
            ),
          );
        }
        const diffIdentity = await createDiffIdentity(reviewIdentity, rawDiff);
        if (!fetchGeneration.isCurrent(thisGen)) return;
        setParsedFiles(newFiles);
        untrack(() => {
          // Browsing another diff scope must not cancel an independent tour.
          if (startTour) tour.reconcile(rawDiff);
          setTourOpen(!!startTour && tour.stops().length > 0);
        });
        review.completeDiffLoad(diffIdentity, newFiles);
        if (scrollTarget && scrollLine) {
          review.setScrollTarget({
            filePath: scrollTarget,
            startLine: scrollLine,
            side:
              scrollSide ??
              (newFiles.find((file) => file.path === scrollTarget)?.status === 'D' ? 'old' : 'new'),
          });
        }
      })
      .catch((err) => {
        if (!fetchGeneration.isCurrent(thisGen)) return;
        setError(errMessage(err));
      })
      .finally(() => {
        if (fetchGeneration.isCurrent(thisGen)) setLoading(false);
      });
  });

  const totalAdded = () =>
    parsedFiles().reduce(
      (sum, f) =>
        sum + f.hunks.reduce((s, h) => s + h.lines.filter((l) => l.type === 'add').length, 0),
      0,
    );

  const totalRemoved = () =>
    parsedFiles().reduce(
      (sum, f) =>
        sum + f.hunks.reduce((s, h) => s + h.lines.filter((l) => l.type === 'remove').length, 0),
      0,
    );

  const countMatches = () => countSearchMatches(visibleFiles(), searchQuery());

  return (
    <div ref={containerRef} style={{ display: 'flex', 'flex-direction': 'column', height: '100%' }}>
      {/* Header */}
      <div
        style={{
          display: 'flex',
          'align-items': 'center',
          gap: '10px',
          padding: `${headerPaddingTop} 20px 12px`,
          'border-bottom': `1px solid ${theme.border}`,
          'flex-shrink': '0',
          'user-select': 'none',
        }}
      >
        <div
          style={{
            display: 'flex',
            'align-items': 'center',
            gap: '8px',
            'min-width': '180px',
            'max-width': '32vw',
            overflow: 'hidden',
            'flex-shrink': '1',
          }}
          title={props.taskName ?? 'Changes'}
        >
          <span
            style={{
              'font-size': sf(12),
              color: theme.fgMuted,
              'text-transform': 'uppercase',
              'letter-spacing': '0.06em',
              'flex-shrink': '0',
            }}
          >
            Changes
          </span>
          <span
            style={{
              'font-size': sf(14),
              color: theme.fg,
              'font-weight': '700',
              overflow: 'hidden',
              'text-overflow': 'ellipsis',
              'white-space': 'nowrap',
            }}
          >
            {props.taskName ?? 'Untitled task'}
          </span>
        </div>

        <Show
          when={
            props.worktreePath &&
            (props.gitIsolation === 'worktree' || props.gitIsolation === 'direct')
          }
        >
          <CommitNavBar
            commits={props.commitList ?? []}
            selectedCommitHash={props.selectedCommit ?? null}
            onNavigate={(hash) => props.onCommitNavigate?.(hash)}
            showMessage={true}
          />
          <span
            style={{
              width: '1px',
              height: '16px',
              background: theme.border,
              'flex-shrink': '0',
              margin: '0 4px',
            }}
          />
        </Show>

        <span
          style={{
            'font-size': sf(14),
            color: theme.fg,
            'font-weight': '600',
          }}
        >
          {parsedFiles().length} files changed
        </span>
        <span
          style={{
            'font-size': sf(13),
            color: theme.success,
            'font-family': "'JetBrains Mono', monospace",
          }}
        >
          +{totalAdded()}
        </span>
        <span
          style={{
            'font-size': sf(13),
            color: theme.error,
            'font-family': "'JetBrains Mono', monospace",
          }}
        >
          -{totalRemoved()}
        </span>

        <ReviewCommentsButton />
        <Show when={props.findingProvider}>
          <ReviewFindingsRefreshButton />
        </Show>

        <span style={{ flex: '1' }} />

        <input
          ref={searchInputRef}
          type="text"
          placeholder="Search..."
          value={searchInput()}
          onInput={(e) => updateSearch(e.currentTarget.value)}
          style={{
            background: 'color-mix(in srgb, var(--fg) 6%, transparent)',
            border: `1px solid ${theme.borderSubtle}`,
            'border-radius': 'var(--radius-xs)',
            color: theme.fg,
            'font-size': sf(13),
            'font-family': "'JetBrains Mono', monospace",
            padding: '3px 8px',
            width: '200px',
            outline: 'none',
          }}
        />
        <Show when={searchQuery().length > 0}>
          <span style={{ 'font-size': sf(12), color: theme.fgSubtle, 'white-space': 'nowrap' }}>
            {countMatches()} matches
          </span>
        </Show>

        <button
          onClick={() => props.onClose()}
          style={{
            background: 'transparent',
            border: 'none',
            color: theme.fgMuted,
            cursor: 'pointer',
            padding: '4px',
            display: 'flex',
            'align-items': 'center',
            'border-radius': 'var(--radius-xs)',
          }}
          title={props.closeLabel ?? 'Close'}
          aria-label={props.closeLabel ?? 'Close'}
        >
          <Show when={props.closeLabel} fallback={<CloseIcon />}>
            {props.closeLabel}
          </Show>
        </button>
      </div>

      {/* Body */}
      <div style={{ flex: '1', overflow: 'hidden', display: 'flex' }}>
        <aside
          class="diff-viewer-sidebar"
          style={{
            width: tourBeside() ? '380px' : '300px',
            'min-width': '240px',
            'max-width': tourBeside() ? '40vw' : '34vw',
            display: 'flex',
            'flex-direction': 'column',
            background: theme.taskContainerBg,
            'overflow-y': 'auto',
            'border-right': `1px solid ${theme.border}`,
            'flex-shrink': '0',
          }}
        >
          <Show when={tourOpen() && !loading() && !error()}>
            <ChangeTour
              tour={props.tour}
              worktreePath={props.worktreePath}
              onNavigate={navigateTour}
              onFinish={() => {
                props.tour.navigate(0);
                props.onClose();
              }}
            />
          </Show>
          {/* Kept through reloads and a failed load: rebuilt, it would drop what the reader
              was doing in it, and its way back to the cards would go with it. */}
          <Show when={props.focusTour}>{(tour) => tour().card(showRef)}</Show>
          <div
            style={{
              padding: '8px 10px',
              'font-size': sf(11),
              'font-weight': '600',
              color: theme.fgMuted,
              'text-transform': 'uppercase',
              'letter-spacing': '0.05em',
              'border-bottom': `1px solid ${theme.border}`,
              'flex-shrink': '0',
              display: 'flex',
              'align-items': 'center',
              gap: '6px',
              'user-select': 'none',
            }}
          >
            Changed Files
          </div>
          <Show when={tourOpen()}>
            <div
              style={{
                padding: '8px 10px',
                'flex-shrink': '0',
                'font-size': sf(12),
                color: theme.fgMuted,
              }}
            >
              <p style={{ margin: '0 0 8px' }}>
                Showing {visibleFiles().length} of {parsedFiles().length} changed files
                {showAllChanges() ? '' : ' for this step'}
              </p>
              <button
                class="review-control"
                onClick={() => {
                  const showAll = !showAllChanges();
                  setShowAllChanges(showAll);
                  if (!showAll) {
                    const location = props.tour.stops()[props.tour.step()]?.locations[0];
                    if (location) navigateTour(location);
                  }
                }}
              >
                {showAllChanges() ? 'Show step files' : 'Show all changes'}
              </button>
            </div>
          </Show>
          <div style={{ flex: '1', 'min-height': '100px', overflow: 'hidden' }}>
            <ChangedFilesList
              worktreePath={props.worktreePath}
              filesOverride={
                props.startTour || tourOpen()
                  ? visibleFiles().map((file) => ({
                      path: file.path,
                      status: file.status,
                      committed: false,
                      lines_added: file.hunks.reduce(
                        (sum, hunk) =>
                          sum + hunk.lines.filter((line) => line.type === 'add').length,
                        0,
                      ),
                      lines_removed: file.hunks.reduce(
                        (sum, hunk) =>
                          sum + hunk.lines.filter((line) => line.type === 'remove').length,
                        0,
                      ),
                    }))
                  : undefined
              }
              baseBranch={props.baseBranch}
              isActive={props.scrollToFile !== null}
              panelFocused={false}
              coverageReportPath={props.coverageReportPath}
              projectRoot={props.projectRoot}
              branchName={props.branchName}
              selectedCommit={props.selectedCommit}
              activeFilePath={activeFilePath()}
              onFileClick={(file) => setActiveFilePath(file.path)}
            />
          </div>
          <Show when={task()}>
            {(currentTask) => (
              <textarea
                class="diff-task-notes"
                aria-label="Task notes"
                placeholder="Add a note…"
                value={currentTask().notes}
                onInput={(e) => updateTaskNotes(currentTask().id, e.currentTarget.value)}
                style={{
                  width: 'calc(100% - 16px)',
                  height: '140px',
                  'max-height': '25vh',
                  background: currentTask().notes?.trim() ? theme.taskPanelBg : theme.bgInput,
                  padding: '8px 10px',
                  'flex-shrink': '0',
                  color: theme.fg,
                  'font-size': sf(12),
                  'font-family': "'JetBrains Mono', monospace",
                  resize: 'none',
                }}
              />
            )}
          </Show>
        </aside>

        <div style={{ flex: '1', overflow: 'hidden' }}>
          <Show when={loading()}>
            <div
              style={{
                padding: '40px',
                'text-align': 'center',
                color: theme.fgMuted,
                'font-size': sf(14),
              }}
            >
              Loading diffs...
            </div>
          </Show>

          <Show when={error()}>
            <div
              style={{
                padding: '40px',
                'text-align': 'center',
                color: theme.error,
                'font-size': sf(14),
              }}
            >
              {error()}
            </div>
          </Show>

          <Show when={!loading() && !error()}>
            <ScrollingDiffView
              files={visibleFiles()}
              allowContextExpansion={!tourOpen()}
              scrollToPath={activeFilePath()}
              worktreePath={props.worktreePath}
              baseBranch={props.baseBranch}
              searchQuery={searchQuery()}
              scrollToAnnotation={review.scrollTarget()}
              onScrollRef={(el) => {
                diffScrollRef = el;
              }}
            />
          </Show>
        </div>

        <ReviewSidebarPanel />
      </div>
    </div>
  );
}

function sameRefs(a: TourRef[] | undefined, b: TourRef[] | undefined): boolean {
  if (!a || !b) return a === b;
  return (
    a.length === b.length &&
    a.every(
      (ref, i) =>
        ref.filePath === b[i]?.filePath && ref.line === b[i]?.line && ref.endLine === b[i]?.endLine,
    )
  );
}
