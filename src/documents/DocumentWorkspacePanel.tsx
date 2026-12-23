import './documents.css';
import {
  For,
  Show,
  batch,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  onMount,
} from 'solid-js';
import { Portal } from 'solid-js/web';
import { EditorView, keymap } from '@codemirror/view';
import { Prec } from '@codemirror/state';
import { store } from '../store/core';
import { getProject, updateProject } from '../store/projects';
import {
  activeDocumentPath,
  dismissUndo,
  documentStore,
  goBackDocument,
  openDocumentFile,
  openQuickEdit,
  previousDocumentPath,
  refreshDocumentSnapshot,
  setDocumentComposerDraft,
  relocateSelection,
  setDocumentSelection,
  undoDeleteDocumentAnnotation,
  type ComposerMode,
  inlineReview,
} from './store';
import {
  focusAnnotation,
  isRailOpen,
  resetWorkspaceUi,
  setRailTab,
  workspaceUi,
} from './workspace-ui';
import { activateDocumentAgentTask, ensureDocumentAgentTask } from './agent-task';
import { documentAgentTaskId } from './task-id';
import { setActiveTask } from '../store/navigation';
import {
  getTaskFocusedPanel,
  isSoloTaskColumn,
  isTaskColumnHighlighted,
  triggerFocus,
} from '../store/focused-panel';
import { taskNeedsUser } from '../store/sidebar-attention';
import { createHeldFlag, NEEDS_USER_HOLD_MS } from '../lib/settled-flag';
import { findAnchorTarget, headingSlug, resolveDocumentLink } from './links';
import { normalizeLineEndings } from '../lib/canvas-blocks';
import { liveMedia } from '../lib/live-markdown-media';
import { relocateAnchor } from './annotation-anchor';
import { lastSelectedPos, selectionBarBox } from './selection-bar-box';
import { isHtmlDocument } from './html-document';
import { HTML_PAGE_PATH, LivePage, runsScripts } from './LivePage';
import { createLocalImageReader, imageRoot } from './local-images';
import { joinFolderPath } from '../lib/path';
import type { DocumentAnnotation } from './types';
import { AnnotationBubble } from './AnnotationBubble';
import { AnnotationMarker } from './AnnotationMarker';
import { CommentNumberPreview, createNumberHover } from './CommentNumberPreview';
import { EditProjectDialog } from '../components/EditProjectDialog';
import type { Project } from '../store/types';
import { CompareDialog } from './CompareDialog';
import { DocumentViewer, releasesSelection, selectionFromRange } from './DocumentViewer';
import { VersionDetail } from './VersionDetail';
import { leaveVersion, refreshHistory, selectedVersion } from './history-selection';
import { DocumentHeaderActions, type PaneControls } from './DocumentHeader';
import { RunComposer } from './RunComposer';
import { AskComposer } from './AskComposer';
import { QuickEditSyncWarning } from './QuickEditSyncWarning';
import {
  clearCommentPlacement,
  commentNumber,
  openComments,
  publishCommentPlacement,
} from './comment-list';
import { RightPanel } from './RightPanel';
import { createCodeFolder } from './tour/create-code-folder';
import { createDocTour, type DocTour } from './tour/create-doc-tour';
import { DocTourLayer } from './tour/DocTourLayer';
import { TourRoute } from './tour/TourRoute';
import { AttentionLine } from './AttentionLine';
import { InlineReview } from './InlineReview';
import { FilesPopover } from './FilesPopover';
import { CandidateOutputDialog } from './CandidateOutputDialog';
import { MarkdownEditor } from './MarkdownEditor';
import { afterSavingMarkdown, flushMarkdownEditor, takeEditOnOpen } from './markdown-editing';
import type { CanvasEditorApi } from '../components/TaskCanvasEditor';
import {
  commentMarks,
  commentMarkStart,
  lightCommentMark,
  placeCommentMarks,
  renumberCommentMarks,
} from './comment-marks';
import { openLinksOnModifierClick } from './editor-links';
import { blockRangeForLines, pickedExcerpt, waitUntil } from './editor-passage';
import { columnShift } from './column-shift';
import { BlockActions, type BlockActionKind } from './BlockActions';
import { HtmlSourcePane } from './HtmlSourcePane';
import { LiveSelectionActions } from './LiveSelectionActions';
import type { PageSelection } from '../components/page-selection';
import {
  isUnplacedSelection,
  pageSelectionRange,
  unplacedSelection,
} from './page-selection-blocks';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { errMessage, warn } from '../lib/log';
import { isMac } from '../lib/platform';
import { ResizablePanel, type PanelChild } from '../components/ResizablePanel';
import { createRenderedBlocks } from './use-blocks';
import { UndoIcon } from '../components/icons';
import { isTerminalPaneOnScreen } from '../lib/terminalPaneVisibility';
import { DialogsHiddenContext, topDialog } from '../lib/dialog-stack';
import { isMarkdownPath } from '../lib/canvas-tabs';
import { showNotification } from '../store/notification';
import { prefersMotion } from '../lib/reducedMotion';

/** Space between the picked passage and the composer, and from the column's edges. */
const COMPOSER_GAP = 8;

/** The composer a block action opens: Ask writes a question for a one-shot answer. */
const composerModeFor = (action: BlockActionKind | 'proposals'): ComposerMode =>
  action === 'ask' ? 'question' : action;

function DocumentPane(props: {
  project: Project;
  toolbarSlot: HTMLElement | undefined;
  zoom: number;
  /** Lends the header's menu what only this pane can do; withdrawn when it goes. */
  registerControls: (controls: PaneControls | undefined) => void;
  /** Where the focus lands when a control it had focused is gone. */
  focusMenu: () => void;
}) {
  // Floating controls live under document.body, outside the tile's visibility/inert boundary.
  const onScreen = () => {
    const taskId = documentAgentTaskId(props.project.id);
    return isTerminalPaneOnScreen({
      taskId,
      // In focus mode a new-task draft takes the pane's place.
      activeTaskId: store.showNewTaskPanel ? null : store.activeTaskId,
      focusMode: store.focusMode,
      viewportVisibility: store.taskViewportVisibility[taskId],
    });
  };
  // The editor, the running page or the markup can stand in for the read view;
  // its floating controls then wait, or they would anchor to text no one sees.
  const readViewHidden = () => editorShown() || readsLivePage() || sourceShown();
  const floatingUiVisible = () => !readViewHidden() && onScreen();
  let docRef: HTMLDivElement | undefined;
  let mainRef: HTMLDivElement | undefined;
  let scrollRef: HTMLDivElement | undefined;
  let layerRef: HTMLDivElement | undefined;
  // Where the composer sits when a passage is picked; null puts it at the foot.
  const [anchorTop, setAnchorTop] = createSignal<number | null>(null);
  const [composerSpace, setComposerSpace] = createSignal(560);
  // The prose scrolls in `scrollRef`; the reading position is held there
  // across a re-render, so an edit landing in the file leaves it alone.
  const blocks = createRenderedBlocks(
    () => documentStore.snapshot?.content ?? null,
    () => scrollRef,
  );
  const documentPath = () => activeDocumentPath() ?? props.project.documentPath ?? '';
  const selection = () => documentStore.selection;
  const range = createMemo(() => {
    const s = selection();
    // A passage the blocks do not hold (text a script drew) has no range.
    return s && !s.wholeDocument && !isUnplacedSelection(s)
      ? { start: s.startBlock, end: s.endBlock }
      : null;
  });
  // The composer is up while there is something for it to do: a picked
  // passage, or a task asked for on the whole document.
  const composerOpen = () => !!documentStore.composerDraft;

  // Relocate every bubble on the current version; the ones that cannot be
  // placed are shown as detached rather than attached to the wrong passage.
  const placed = createMemo(() => {
    const all = blocks.blocks();
    const byBlock = new Map<number, DocumentAnnotation[]>();
    const detached: DocumentAnnotation[] = [];
    const located = new Map<string, { startBlock: number; endBlock: number }>();
    // In the order they were written: the sort below keeps it for comments on one passage.
    const written = [...documentStore.annotations].sort((a, b) =>
      a.createdAt.localeCompare(b.createdAt),
    );
    for (const a of written) {
      // Bubbles belong to one document each; the others' stay out of this one.
      if (a.anchor.path !== documentPath()) continue;
      // Resolved comments (kept by an older version) are settled; they stay hidden.
      if (a.resolved) continue;
      const loc = relocateAnchor(a.anchor, all);
      if (!loc) {
        detached.push(a);
        continue;
      }
      located.set(a.id, loc);
      const list = byBlock.get(loc.endBlock) ?? [];
      list.push(a);
      byBlock.set(loc.endBlock, list);
    }
    // Document order, for the numbers the margin and the panel share.
    const order = [...located.entries()]
      .sort(([, a], [, b]) => a.startBlock - b.startBlock || a.endBlock - b.endBlock)
      .map(([id]) => id);
    return { byBlock, detached, located, order };
  });
  createEffect(() => {
    const { order, detached } = placed();
    publishCommentPlacement(
      [...order, ...detached.map((a) => a.id)],
      new Set(detached.map((a) => a.id)),
    );
  });
  onCleanup(clearCommentPlacement);

  /**
   * A link to another file: open it, then land on its anchor. A quick edit's
   * copy holds its file alone, so a link from it opens the file it points at
   * as a document of its own, kept only once it holds work.
   */
  async function navigate(path: string, anchor?: string) {
    // A link to its own heading stays in this view, as in any document.
    const quick = props.project.quickEditSource !== undefined && path !== documentPath();
    const opening = quick
      ? openQuickEdit(joinFolderPath(imageRoot(props.project), path), {
          transient: true,
          taskId: props.project.documentTaskId,
        })
      : openDocumentFile(path);
    try {
      await opening;
    } catch (err) {
      showNotification(`Could not open ${path}: ${errMessage(err)}`, { tone: 'error' });
      return;
    }
    if (!anchor) return;
    // The blocks render after the snapshot arrives; give them a frame.
    requestAnimationFrame(() => {
      if (documentPath() !== path || !mainRef?.isConnected) return;
      if (editorShown()) goToHeading(anchor);
      else if (docRef) findAnchorTarget(docRef, anchor)?.scrollIntoView({ block: 'start' });
    });
  }

  // The undo offer expires on its own, counted from the latest delete.
  createEffect(
    on(
      () => documentStore.recentlyDeleted.at(-1),
      (deleted) => {
        if (!deleted) return;
        const timer = setTimeout(() => dismissUndo(), 10_000);
        onCleanup(() => clearTimeout(timer));
      },
    ),
  );

  function blockElement(index: number): HTMLElement | null {
    return docRef?.querySelector<HTMLElement>(`[data-block-index="${index}"]`) ?? null;
  }

  // Where a passage picked in the running page stands, as `passageEdges` reports it.
  let liveEdges: { top: number; bottom: number } | null = null;

  /** Where the picked passage stands on screen, in the editor or the read view. */
  function passageEdges(): { top: number; bottom: number } | null {
    const s = selection();
    if (!s || s.wholeDocument) return null;
    // A passage picked in the running page stands where the page reported it.
    if (liveEdges && readsLivePage()) return liveEdges;
    if (isUnplacedSelection(s)) return null;
    if (editorShown()) {
      const view = editorView();
      if (!view || s.endLine > view.state.doc.lines) return null;
      const first = view.coordsAtPos(view.state.doc.line(s.startLine).from);
      const last = view.coordsAtPos(view.state.doc.line(s.endLine).to);
      return first && last ? { top: first.top, bottom: last.bottom } : null;
    }
    const first = blockElement(s.startBlock);
    const last = blockElement(s.endBlock);
    return first && last
      ? { top: first.getBoundingClientRect().top, bottom: last.getBoundingClientRect().bottom }
      : null;
  }

  /**
   * Puts the composer right under the picked passage, above it when the foot
   * of the column is too close, and keeps it inside the column while the
   * prose scrolls under it. With nothing picked it rests at the foot.
   */
  function placeComposer() {
    if (!mainRef || !layerRef) return;
    const column = mainRef.getBoundingClientRect();
    const scroller = editorShown() ? editorView()?.scrollDOM : scrollRef;
    const minTop = (scroller?.getBoundingClientRect().top ?? column.top) - column.top;
    setComposerSpace(Math.max(0, column.height - minTop - 2 * COMPOSER_GAP));
    const edges = passageEdges();
    if (!edges) {
      setAnchorTop(null);
      return;
    }
    const height = layerRef.offsetHeight;
    const maxTop = column.height - height - COMPOSER_GAP;
    const below = edges.bottom - column.top + COMPOSER_GAP;
    const above = edges.top - column.top - height - COMPOSER_GAP;
    const top = below <= maxTop ? below : above >= minTop ? above : maxTop;
    setAnchorTop(Math.max(minTop + COMPOSER_GAP, Math.min(top, maxTop)));
  }

  // Bring the picked passage into view and hang the composer off it. The store
  // merges a new selection into the old object, so track the range itself.
  const selectedRange = () => {
    const s = selection();
    return s ? `${s.startBlock}-${s.endBlock}-${s.wholeDocument ? 'all' : ''}` : null;
  };
  createEffect(
    on([selectedRange, blocks.blocks, composerOpen], () => {
      const s = selection();
      // Placed now, before the first paint, so a new comment never shows where
      // the last one was; again once the passage has scrolled into view.
      placeComposer();
      // A comment or question opens on a passage just clicked, so it is in view; scrolling
      // it would move the prose under a double-click. The comment hangs above
      // the passage when there is no room below.
      const annotating = documentStore.composerDraft?.mode !== 'proposals';
      requestAnimationFrame(() => {
        if (composerOpen() && !annotating && s && !s.wholeDocument && !readViewHidden())
          blockElement(s.endBlock)?.scrollIntoView({
            block: 'nearest',
            behavior: prefersMotion() ? 'smooth' : 'instant',
          });
        placeComposer();
      });
    }),
  );

  // The composer follows the passage as the prose scrolls, as its own height
  // changes with the mode and the agents picked, and as the prose reflows
  // under it (a theme or width change moves the passage without a scroll).
  // The layer is created with the first snapshot, well after this mounts, so
  // both are observed from their own refs rather than here.
  const reflow = new ResizeObserver(() => placeComposer());
  onCleanup(() => reflow.disconnect());
  onMount(() => {
    if (mainRef) reflow.observe(mainRef);
    if (scrollRef) reflow.observe(scrollRef);
    // Scroll events do not bubble: caught on the way down, they cover the
    // read view's scroller and the editor's alike.
    mainRef?.addEventListener('scroll', placeComposer, { passive: true, capture: true });
    window.addEventListener('resize', placeComposer);
    onCleanup(() => {
      mainRef?.removeEventListener('scroll', placeComposer, { capture: true });
      window.removeEventListener('resize', placeComposer);
    });
  });

  // A whole HTML page renders inline as element blocks in its own style, so it
  // is worked on like any document.
  const isHtml = createMemo(() => isHtmlDocument(documentStore.snapshot?.content));
  const canEditMarkdown = () => isMarkdownPath(documentPath()) && !isHtml();
  // A page its scripts build shows only as the real page; comments and asks on it
  // work on the text the file holds.
  // The page server serves only .html/.htm files; any other stays inline.
  const isLivePage = () =>
    isHtml() &&
    HTML_PAGE_PATH.test(documentPath()) &&
    runsScripts(documentStore.snapshot?.content) &&
    !documentStore.snapshot?.missing;
  // A tour and a proposal's review mark passages, so they need the text the file holds.
  // An HTML document's markup shown in place of the page, from the header menu.
  const [viewSource, setViewSource] = createSignal(false);
  const sourceShown = () =>
    viewSource() &&
    isHtml() &&
    !tour.active() &&
    !inlineReview() &&
    typeof documentStore.snapshot?.content === 'string';
  const readsLivePage = () => isLivePage() && !tour.active() && !inlineReview() && !sourceShown();
  // Where the live editor puts its cursor; `seq` repeats a move to the same line.
  const [reveal, setReveal] = createSignal<{ line: number; seq: number } | undefined>();
  // A Markdown document is always its live editor. A tour and a proposal's
  // review mark passages of the rendered text, so they take its place meanwhile.
  const editorShown = () =>
    canEditMarkdown() &&
    !!documentStore.snapshot &&
    !documentStore.snapshot.missing &&
    !tour.active() &&
    !inlineReview();
  // File identity, rather than the changing snapshot, owns the editor and its undo history.
  const editorKey = createMemo(() => JSON.stringify([props.project.path, documentPath()]));
  createEffect(
    on(editorKey, () => {
      // A document just created opens ready for typing: the editor clamps the
      // line to the last one, below the starter heading.
      const created = takeEditOnOpen(props.project.path, documentPath());
      setReveal(created ? { line: Number.MAX_SAFE_INTEGER, seq: 1 } : undefined);
      setViewSource(false);
    }),
  );

  // A scripted page cannot safely receive the saved quote. Its rail entry
  // offers to show the matching markup in the existing source viewer.
  const sourcePassage = createMemo(() => {
    const id = workspaceUi.focusedAnnotationId;
    const loc = id && placed().located.get(id);
    if (!loc || !isHtml()) return;
    const start = blocks.blocks()[loc.startBlock]?.startOffset;
    const end = blocks.blocks()[loc.endBlock]?.endOffset;
    return start !== undefined && end !== undefined ? { start, end } : undefined;
  });
  createEffect(
    on(
      () => workspaceUi.focusedAnnotationId,
      (id) => {
        if (id && readsLivePage() && sourcePassage()) setViewSource(true);
      },
    ),
  );

  // Rendering and relocation can finish after the view switch or editor save.
  createEffect(() => {
    const id = workspaceUi.focusedAnnotationId;
    if (!id) return;
    if (editorShown()) {
      revealInEditor(id);
      return;
    }
    if (readViewHidden()) return;
    const loc = placed().located.get(id);
    const frame = requestAnimationFrame(() => {
      const target = loc
        ? blockElement(loc.endBlock)
        : docRef?.querySelector<HTMLElement>(`[data-annotation-id="${CSS.escape(id)}"]`);
      target?.scrollIntoView({ block: 'center' });
    });
    onCleanup(() => cancelAnimationFrame(frame));
  });

  function closeComposer() {
    setDocumentSelection(null);
    setDocumentComposerDraft(null);
    // The composer takes the focused textarea with it; the menu that reopens
    // it is the nearest place for focus to land. A click that closed it on
    // something focusable keeps that focus.
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (!active || active === document.body) props.focusMenu();
    });
  }

  /** Opens a composer mode, carrying over any text typed in the current one. */
  function openComposer(mode: ComposerMode) {
    setDocumentComposerDraft({
      ...documentStore.composerDraft,
      text: documentStore.composerDraft?.text ?? '',
      mode,
      passageRequired:
        mode === 'proposals' && (!!selection() || !!documentStore.composerDraft?.passageRequired),
    });
  }
  // A proposal's passage follows edits to the file to wherever they move it,
  // and is let go only once its text is gone. Pending editor edits are caught
  // up when the run is dispatched, which saves them and locates it again.
  createEffect(
    on(
      blocks.blocks,
      (all) => {
        const picked = selection();
        if (documentStore.composerDraft?.mode === 'proposals' && picked)
          setDocumentSelection(relocateSelection(picked, all));
      },
      { defer: true },
    ),
  );

  // Switching while a comment saves would post its text a second time.
  const noteSaving = () => documentStore.composerDraft?.noteSaveStatus === 'saving';

  // The tour plays on the document itself, so it yields to anything that
  // takes the document over: the editor, the composer, a review.
  const liveTour = createDocTour({
    projectName: () => props.project.name,
    projectPath: () => props.project.path,
    documentPath,
    source: () => {
      const snapshot = documentStore.snapshot;
      return snapshot && !snapshot.missing ? snapshot.content : null;
    },
    blocks: blocks.blocks,
    isHtml,
    blocked: () => composerOpen() || !!inlineReview(),
    keepsNotes: true,
    codeFolder: createCodeFolder(() => props.project),
  });
  // The tour reads the saved text, so what the reader has typed is saved first.
  const tour: DocTour = {
    ...liveTour,
    start: () => afterSavingMarkdown(liveTour.start),
    startAt: (nodeId) => afterSavingMarkdown(() => liveTour.startAt(nodeId)),
  };
  /** Hands what the tour turned up to a rewrite of the whole document, reviewed before it lands. */
  function improveFromTour(brief: string) {
    tour.stop();
    batch(() => {
      setDocumentSelection(null);
      setDocumentComposerDraft({ text: brief, mode: 'proposals' });
    });
  }
  onMount(() => {
    props.registerControls({
      tour,
      noteSaving,
      compare: () => {
        if (editorShown() && editorView()?.state.selection.main.empty === false)
          void fromEditorSelection('proposals');
        else if (readsLivePage() && liveSelection()) fromLiveSelection('proposals');
        else openComposer('proposals');
      },
      // A getter: the header reads it as the snapshot (and so `isHtml`) changes.
      get source() {
        return isHtml()
          ? { shown: sourceShown, toggle: () => setViewSource((on) => !on) }
          : undefined;
      },
    });
    onCleanup(() => props.registerControls(undefined));
  });
  // The balloon takes the focus with it when the tour ends; the menu that
  // started it is the nearest place for the focus to land.
  createEffect(
    on(
      tour.active,
      (active, was) => {
        if (!was || active) return;
        const focused = document.activeElement;
        if (!focused || focused === document.body) props.focusMenu();
      },
      { defer: true },
    ),
  );

  // Keyboard routes to what a click or the block toolbar does on a selected
  // passage: C comments, A asks.
  function passageKey(e: KeyboardEvent) {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.repeat) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('input, textarea, select, [contenteditable="true"], .cm-editor')) return;
    const key = e.key.toLowerCase();
    // The editor types these letters, and a comment being written owns the keyboard.
    if (editorShown() || composerOpen() || noteSaving()) return;
    if (!range()) return;
    if (!['c', 'a'].includes(key)) return;
    e.preventDefault();
    openComposer(key === 'a' ? 'question' : 'note');
  }

  // A click in the prose leaves the focus on the
  // workspace itself rather than in the page, so the keys are heard there.
  onMount(() => {
    const workspace = mainRef?.closest<HTMLElement>('.docws-workspace');
    if (!workspace) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.target === workspace) return passageKey(e);
      // A focused link, button or bubble in the page keeps its own keys.
      // The workspace around the page is focusable too; only the page's own count.
      const el = e.target instanceof Element ? e.target : null;
      const control = el?.closest('a[href], button, [tabindex]');
      if (el && scrollRef?.contains(el) && (!control || !scrollRef.contains(control)))
        passageKey(e);
    };
    workspace.addEventListener('keydown', onKey);
    onCleanup(() => workspace.removeEventListener('keydown', onKey));
  });

  // ---- The live editor: links, comment marks and the selection's Comment action ----
  const [editorApi, setEditorApi] = createSignal<CanvasEditorApi>();
  const editorView = () => editorApi()?.view();

  /** Cmd/Ctrl+click on a link in the text. */
  function openLink(href: string) {
    const link = resolveDocumentLink(href, documentPath());
    if (!link) return;
    if (link.kind === 'external') {
      const { url } = link;
      invoke(IPC.ShellOpenExternal, { url }).catch((err: unknown) => {
        warn('documents', `Could not open ${url}: ${errMessage(err)}`);
      });
    } else if (link.kind === 'anchor') {
      goToHeading(link.id);
    } else {
      void navigate(link.path, link.anchor);
    }
  }

  function goToHeading(id: string) {
    const view = editorView();
    if (!view) return;
    const { doc } = view.state;
    for (let n = 1; n <= doc.lines; n++) {
      const heading = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(doc.line(n).text);
      if (!heading || headingSlug(heading[1]) !== id.toLowerCase()) continue;
      const at = doc.line(n).from;
      view.dispatch({
        selection: { anchor: at },
        effects: EditorView.scrollIntoView(at, { y: 'start' }),
      });
      return;
    }
  }

  // Marks go where the rendered blocks put each comment, once those are rendered
  // from the text the editor holds (see placeCommentMarks).
  createEffect(() => {
    const view = editorView();
    const snapshot = documentStore.snapshot;
    if (!view || !snapshot || snapshot.missing || blocks.rendering()) return;
    if (typeof snapshot.content !== 'string') return;
    const all = blocks.blocks();
    const excerpts = new Map(documentStore.annotations.map((a) => [a.id, a.anchor.excerpt]));
    const comments = [...placed().located].flatMap(([id, loc]) => {
      const first = all[loc.startBlock];
      const last = all[loc.endBlock];
      if (!first || !last) return [];
      return [{ id, startLine: first.startLine, endLine: last.endLine, excerpt: excerpts.get(id) }];
    });
    view.dispatch({ effects: placeCommentMarks(snapshot.content, comments) });
  });
  // The numbers are the panel's, so they move with it.
  createEffect(() => {
    openComments()
      .map((a) => a.id)
      .join();
    editorView()?.dispatch({ effects: renumberCommentMarks });
  });
  function revealInEditor(id: string) {
    const view = editorView();
    if (!view) return;
    placed();
    const frame = requestAnimationFrame(() => {
      const at = commentMarkStart(view.state, id);
      if (at !== null) view.dispatch({ effects: EditorView.scrollIntoView(at, { y: 'nearest' }) });
    });
    onCleanup(() => cancelAnimationFrame(frame));
  }

  // A selection in the editor offers Comment beside it. The toolbar stands on a
  // hidden box that follows the selection; a click on the toolbar blurs the editor.
  const [selectionTick, setSelectionTick] = createSignal(0);
  const [toolbarHovered, setToolbarHovered] = createSignal(false);
  // A drag is still making the selection: the bar waits for the button to be
  // let go rather than chasing the pointer.
  const [dragging, setDragging] = createSignal(false);
  const press = (e: MouseEvent) =>
    setDragging(
      e.button === 0 && e.target instanceof Node && !!editorView()?.dom.contains(e.target),
    );
  const release = () => setDragging(false);
  // Dragging selected text away ends a press with no mouseup, as a macOS
  // ctrl-click's menu and leaving the window do; that blur listener is not
  // captured, so a control losing focus to the press is not taken for it.
  window.addEventListener('mousedown', press, true);
  window.addEventListener('mouseup', release, true);
  window.addEventListener('dragend', release, true);
  window.addEventListener('contextmenu', release, true);
  window.addEventListener('blur', release);
  onCleanup(() => {
    window.removeEventListener('mousedown', press, true);
    window.removeEventListener('mouseup', release, true);
    window.removeEventListener('dragend', release, true);
    window.removeEventListener('contextmenu', release, true);
    window.removeEventListener('blur', release);
  });
  let selectionBox: HTMLDivElement | undefined;
  const selectionAnchor = (): HTMLElement | null => {
    selectionTick();
    const view = editorView();
    if (!view || !selectionBox || !mainRef || !editorShown() || composerOpen()) return null;
    if (dragging() || !(view.hasFocus || toolbarHovered())) return null;
    const rect = selectionBarBox(view);
    if (!rect) return null;
    const visible = view.scrollDOM.getBoundingClientRect();
    if (rect.bottom < visible.top || rect.top > visible.bottom) return null;
    const column = mainRef.getBoundingClientRect();
    const box = selectionBox.style;
    box.left = `${rect.left - column.left}px`;
    box.top = `${rect.top - column.top}px`;
    box.width = `${Math.max(1, rect.right - rect.left)}px`;
    box.height = `${Math.max(1, rect.bottom - rect.top)}px`;
    return selectionBox;
  };

  // One save-then-anchor at a time: a second press during the wait would
  // anchor the same passage again.
  let anchoring = false;

  /** Capture the editor passage for Comment, Ask or Compare. */
  async function fromEditorSelection(action: BlockActionKind | 'proposals') {
    if (anchoring) return;
    anchoring = true;
    try {
      await anchorEditorSelection(action);
    } finally {
      anchoring = false;
    }
  }

  async function anchorEditorSelection(action: BlockActionKind | 'proposals') {
    const view = editorView();
    const api = editorApi();
    if (!view || !api || noteSaving()) return;
    const { from, to } = view.state.selection.main;
    if (from === to) return;
    const { doc } = view.state;
    const startLine = doc.lineAt(from).number;
    const endLine = doc.lineAt(lastSelectedPos(doc, from, to)).number;
    const typed = normalizeLineEndings(api.markdown());
    // A comment anchors to the saved text, so what was typed is saved first.
    if (!(await flushMarkdownEditor())) {
      showNotification('Could not save your edits. Save and select the passage again.', {
        tone: 'error',
      });
      return;
    }
    const ready = await waitUntil(
      () =>
        !blocks.rendering() &&
        normalizeLineEndings(documentStore.snapshot?.content ?? '') === typed,
      3000,
    );
    if (editorView() !== view || !editorShown() || !mainRef?.isConnected) return;
    const current = view.state.selection.main;
    const unchanged = current.from === from && current.to === to && view.state.doc === doc;
    const range =
      ready && unchanged ? blockRangeForLines(blocks.blocks(), startLine, endLine) : null;
    if (!range) {
      showNotification('The document changed meanwhile. Select the passage again.', {
        tone: 'error',
      });
      return;
    }
    const all = blocks.blocks();
    const passageFrom = doc.line(all[range.start].startLine).from;
    const excerpt = pickedExcerpt(doc.sliceString(from, to), from - passageFrom);
    batch(() => {
      setDocumentSelection({ ...selectionFromRange(all, range), ...(excerpt && { excerpt }) });
      openComposer(composerModeFor(action));
    });
  }

  // ---- The running page: a selection made in it, or the block under the pointer,
  // offers Comment and Ask beside it ----
  const [liveSelection, setLiveSelection] = createSignal<PageSelection | null>(null);
  const [liveHover, setLiveHover] = createSignal<PageSelection | null>(null);
  // The selection belongs to the page that reported it, and to reading it.
  createEffect(() => {
    const mode = documentStore.composerDraft?.mode;
    if (!readsLivePage() || (mode && mode !== 'proposals')) setLiveSelection(null);
  });
  createEffect(on(editorKey, () => setLiveSelection(null)));
  // A hovered block the file's blocks hold; text a script drew is offered only once selected.
  const placedLiveHover = createMemo(() => {
    const hover = liveHover();
    return hover && !blocks.rendering() && pageSelectionRange(blocks.blocks(), hover)
      ? hover
      : null;
  });
  createEffect(() => {
    if (!selection()) liveEdges = null;
  });

  /** Capture the running page passage, or the hovered block, for Comment, Ask or Compare. */
  function fromLiveSelection(
    action: BlockActionKind | 'proposals',
    picked: PageSelection | null = liveSelection(),
  ) {
    if (!picked || noteSaving()) return;
    const found = blocks.rendering() ? null : pageSelectionRange(blocks.blocks(), picked);
    liveEdges = { top: picked.rect.top, bottom: picked.rect.top + picked.rect.height };
    batch(() => {
      setDocumentSelection(
        found ? selectionFromRange(blocks.blocks(), found) : unplacedSelection(picked),
      );
      if (action !== 'proposals') {
        setLiveSelection(null);
        setLiveHover(null);
      }
      openComposer(composerModeFor(action));
    });
  }

  // The plain letters type in the editor, so its shortcuts take a modifier.
  const commentShortcut = isMac ? 'Meta+Alt+M' : 'Control+Alt+M';
  const askShortcut = isMac ? 'Meta+Alt+A' : 'Control+Alt+A';
  const numberHover = createNumberHover();
  // The text stays plain; a comment's passage is shaded while its number in the
  // text or its entry in the panel is pointed at, to show what it is about.
  createEffect(() => {
    const id = numberHover.value()?.id ?? workspaceUi.pointedCommentId;
    editorView()?.dispatch({ effects: lightCommentMark(id) });
  });
  const editorExtensions = [
    commentMarks({
      numberOf: commentNumber,
      onOpen: (id) => {
        setRailTab('comments');
        focusAnnotation(id);
        const row = mainRef
          ?.closest('.docws-workspace')
          ?.querySelector<HTMLElement>(
            `.docws-rail [data-comment-row="${CSS.escape(id)}"] :is(.docws-note-entry, textarea)`,
          );
        row?.focus({ preventScroll: true });
        row?.scrollIntoView({ block: 'nearest' });
      },
      onHover: (id, number) => (number ? numberHover.set({ id, number }) : numberHover.clear()),
    }),
    // eslint-disable-next-line solid/reactivity -- runs from a click, not while rendering
    openLinksOnModifierClick((href) => openLink(href)),
    EditorView.updateListener.of((update) => {
      if (!update.selectionSet && !update.docChanged && !update.focusChanged) return;
      // Layout is read after the update settles.
      requestAnimationFrame(() => setSelectionTick((n) => n + 1));
    }),
    Prec.highest(
      keymap.of([
        {
          key: 'Mod-Alt-m',
          run: () => {
            void fromEditorSelection('note');
            return true;
          },
        },
        {
          key: 'Mod-Alt-a',
          run: () => {
            void fromEditorSelection('ask');
            return true;
          },
        },
      ]),
    ),
  ];

  // Opening the side panel must not move the text: the column keeps its left
  // edge where it was, as far as it fits.
  function placeColumn() {
    if (!mainRef) return;
    const mainWidth = mainRef.clientWidth;
    const bodyWidth = mainRef.closest<HTMLElement>('.docws-body')?.clientWidth ?? mainWidth;
    const wholePane = store.documentFullWidth || isHtml();
    const shift = (column: number) =>
      `${columnShift({ bodyWidth, mainWidth, columnWidth: wholePane ? mainWidth : column })}px`;
    mainRef.style.setProperty('--docws-shift', shift(Math.min(800 * props.zoom, mainWidth)));
    mainRef.style.setProperty('--docws-shift-foot', shift(Math.min(800, mainWidth)));
    mainRef.style.setProperty('--docws-zoom', String(props.zoom));
  }
  createEffect(placeColumn);
  onMount(() => {
    const observer = new ResizeObserver(placeColumn);
    if (mainRef) {
      observer.observe(mainRef);
      const body = mainRef.closest('.docws-body');
      if (body) observer.observe(body);
    }
    onCleanup(() => observer.disconnect());
  });

  return (
    <div class="docws-main docws-doc-main" ref={mainRef}>
      {/* The document's actions join the workspace header, so there is one bar. */}
      <Show when={props.toolbarSlot}>
        {(slot) => (
          <Portal mount={slot()} ref={(el) => (el.className = 'docws-toolbar')}>
            {/* Comment and Ask live beside the passage, where a click or the
                block toolbar opens them; the bar keeps to the whole document. */}
            <span class="docws-toolbar-spacer" />
            <Show when={documentStore.recentlyDeleted.at(-1)}>
              <span class="docws-undo">
                Deleted a {documentStore.recentlyDeleted.at(-1)?.kind}.
                <button
                  type="button"
                  class="docws-btn docws-btn-sm"
                  onClick={() => void undoDeleteDocumentAnnotation()}
                >
                  <UndoIcon size={12} />
                  Undo
                </button>
              </span>
            </Show>
          </Portal>
        )}
      </Show>
      <Show when={documentStore.snapshot?.missing}>
        <div class="docws-older-banner">The document file is missing from the checkout.</div>
      </Show>
      <Show when={editorShown()}>
        <div class="docws-live-attention">
          <AttentionLine projectId={props.project.id} />
        </div>
      </Show>
      <Show when={canEditMarkdown() && documentStore.snapshot}>
        <Show keyed when={editorKey()}>
          {(_key) => (
            <div
              class="docws-editor-pane"
              classList={{
                'is-hidden': !editorShown(),
                'is-full-width': store.documentFullWidth,
              }}
              style={{ zoom: props.zoom }}
            >
              <MarkdownEditor
                projectRoot={props.project.path}
                documentPath={documentPath()}
                source={documentStore.snapshot?.content ?? ''}
                missing={documentStore.snapshot?.missing ?? false}
                reveal={reveal()}
                onRevealed={() => setReveal(undefined)}
                onSaved={refreshDocumentSnapshot}
                extensions={[
                  ...editorExtensions,
                  liveMedia(
                    createLocalImageReader({
                      projectRoot: imageRoot(props.project),
                      documentPath: documentPath(),
                    }),
                  ),
                ]}
                onApi={setEditorApi}
              />
            </div>
          )}
        </Show>
      </Show>
      <div class="docws-sel-anchor" ref={selectionBox} aria-hidden="true" />
      <Show when={editorShown()}>
        <BlockActions
          floatingUiVisible={onScreen()}
          anchor={selectionAnchor}
          viewport={() => editorView()?.scrollDOM}
          shortcuts={{ note: commentShortcut, ask: askShortcut }}
          onAction={(kind) => void fromEditorSelection(kind)}
          onPointer={setToolbarHovered}
        />
      </Show>
      <CommentNumberPreview hover={numberHover} visible={editorShown() && onScreen()} />
      <Show when={readsLivePage()}>
        <LiveSelectionActions
          selection={liveSelection}
          hover={placedLiveHover}
          container={() => mainRef}
          floatingUiVisible={onScreen() && !composerOpen()}
          onAction={fromLiveSelection}
        />
      </Show>
      {/* Kept mounted behind the editor so blocks, annotations and scroll
          position are there for the comment marks, the tour and a review. */}
      <div
        class="docws-scroll"
        ref={scrollRef}
        classList={{ 'is-hidden': readViewHidden() }}
        onMouseUp={(e) => {
          if (!composerOpen() && releasesSelection(e.target)) setDocumentSelection(null);
        }}
      >
        <div
          class="docws-doc"
          style={{ zoom: props.zoom }}
          ref={(el) => {
            docRef = el;
            reflow.observe(el);
          }}
          classList={{ 'is-page': isHtml(), 'is-full-width': store.documentFullWidth }}
        >
          <AttentionLine projectId={props.project.id} />
          <Show when={placed().detached.length > 0}>
            <div class="docws-detached-section">
              <div class="docws-rail-title">Detached comments</div>
              <div class="docws-empty" style={{ padding: '2px 0 6px' }}>
                Their passages are no longer in the document. Remove them, or keep them to send with
                the others.
              </div>
              <For each={placed().detached}>
                {(a) => <AnnotationBubble annotation={a} detached />}
              </For>
            </div>
          </Show>
          <Show when={inlineReview()}>
            {(review) => (
              <InlineReview
                run={review().run}
                candidate={review().candidate}
                projectRoot={imageRoot(props.project)}
              />
            )}
          </Show>
          <div class="docws-viewer-slot" hidden={!!inlineReview()}>
            <DocumentViewer
              blocks={blocks.blocks()}
              floatingUiVisible={floatingUiVisible()}
              selectable={!tour.active()}
              composerOpen={composerOpen()}
              selection={range()}
              onSelect={(passage) => {
                setDocumentSelection(passage);
                if (passage && documentStore.composerDraft?.mode === 'proposals')
                  openComposer('proposals');
              }}
              renderKey="main"
              page={blocks.page()}
              documentPath={documentPath()}
              projectRoot={imageRoot(props.project)}
              onNavigate={(path, anchor) => void navigate(path, anchor)}
              onAction={(action, index, selectedRange) => {
                // Mid-save, switching would post the same text twice.
                if (noteSaving()) return;
                // The same action over the open composer's passage is that
                // composer; a new draft would lose its id and save status.
                const mode = composerModeFor(action);
                if (selectedRange && documentStore.composerDraft?.mode === mode) return;
                batch(() => {
                  setDocumentSelection(
                    selectionFromRange(
                      blocks.blocks(),
                      selectedRange ?? { start: index, end: index },
                    ),
                  );
                  setDocumentComposerDraft({ text: documentStore.composerDraft?.text ?? '', mode });
                });
              }}
              hasMarker={(index) => (placed().byBlock.get(index)?.length ?? 0) > 0}
              blockMarker={(index) => {
                // Read where it is used: read here, a saved note would rebuild its
                // symbol and close the bubble it was edited in.
                const annotations = () => placed().byBlock.get(index) ?? [];
                return (
                  <Show when={annotations().length}>
                    <AnnotationMarker
                      annotations={annotations()}
                      floatingUiVisible={floatingUiVisible()}
                    />
                  </Show>
                );
              }}
            />
          </div>
          <Show
            when={
              blocks.blocks().length === 0 &&
              !blocks.rendering() &&
              documentStore.snapshot &&
              !documentStore.snapshot.missing
            }
          >
            <div class="docws-empty">The document is empty.</div>
          </Show>
        </div>
      </div>
      <Show when={sourceShown()}>
        <HtmlSourcePane source={documentStore.snapshot?.content ?? ''} passage={sourcePassage()} />
      </Show>
      {/* A page that runs scripts reads as itself; a tour or review swaps in the text layer above. */}
      <Show when={isLivePage()}>
        <Show when={readsLivePage()}>
          <div class="docws-live-attention">
            <AttentionLine projectId={props.project.id} />
          </div>
        </Show>
        <Show keyed when={editorKey()}>
          {(_key) => (
            <LivePage
              filePath={
                props.project.quickEditSource ?? joinFolderPath(props.project.path, documentPath())
              }
              content={documentStore.snapshot?.content ?? ''}
              quickEdit={!!props.project.quickEditSource}
              hidden={!readsLivePage()}
              onSelection={setLiveSelection}
              onHover={setLiveHover}
            />
          )}
        </Show>
      </Show>
      {/* Outside the scroller, so it stays at the foot of the column while the
          document scrolls, and its height is not the prose's to take. */}
      <QuickEditSyncWarning />
      {/* The composer floats over the prose instead of opening inside it, so
          the passage it is about stays where it was picked: right above the
          popover. It is only up while it has work to do: a task on the whole
          document rests at the foot of the column. */}
      <Show when={documentStore.snapshot && !documentStore.snapshot.missing && composerOpen()}>
        <div
          class="docws-composer-layer"
          ref={(el) => {
            layerRef = el;
            reflow.observe(el);
            onCleanup(() => {
              reflow.unobserve(el);
              if (layerRef === el) layerRef = undefined;
            });
          }}
          classList={{ 'is-anchored': anchorTop() !== null }}
          style={{
            '--docws-composer-space': `${composerSpace()}px`,
            ...(anchorTop() !== null ? { top: `${anchorTop()}px`, bottom: 'auto' } : {}),
          }}
        >
          <Show
            when={documentStore.composerDraft?.mode === 'question'}
            fallback={
              <RunComposer
                selection={selection()}
                blocks={blocks.blocks()}
                onClose={closeComposer}
              />
            }
          >
            <AskComposer selection={selection()} blocks={blocks.blocks()} onClose={closeComposer} />
          </Show>
        </div>
      </Show>
      {/* The layer floats above the app's dialogs, so it waits while one is open
          and is back on its stop when that closes. */}
      <Show when={tour.active() && floatingUiVisible() && topDialog() === null}>
        <DocTourLayer
          tour={tour}
          scroller={() => scrollRef}
          blockElement={blockElement}
          onImprove={improveFromTour}
        />
      </Show>
      <Show when={tour.route().length > 0 && floatingUiVisible() && topDialog() === null}>
        <TourRoute tour={tour} scroller={() => scrollRef} blockElement={blockElement} />
      </Show>
    </div>
  );
}

/** Document task surface in the main workspace, with its agent below the document. */
export function DocumentWorkspacePanel() {
  const project = createMemo<Project | undefined>(() =>
    store.activeDocumentProjectId ? getProject(store.activeDocumentProjectId) : undefined,
  );
  const taskId = () => {
    const p = project();
    return p ? documentAgentTaskId(p.id) : null;
  };
  const isActive = () => !!taskId() && store.activeTaskId === taskId();
  const isInBackground = () => !isActive();
  const needsUser = createHeldFlag(() => {
    const id = taskId();
    return id !== null && taskNeedsUser(id);
  }, NEEDS_USER_HOLD_MS);
  let preserveInteractionFocus = false;
  function activate() {
    const id = taskId();
    if (id && !isActive()) {
      preserveInteractionFocus = true;
      setActiveTask(id);
    }
  }
  let panelRef!: HTMLDivElement;
  const [wide, setWide] = createSignal(false);
  createEffect(
    on(
      () => (isActive() ? taskId() : null),
      (activeId) => {
        if (!activeId) {
          preserveInteractionFocus = false;
          return;
        }
        // Mouse/focus events already have a target; task shortcuts only change selection.
        if (preserveInteractionFocus) {
          preserveInteractionFocus = false;
          return;
        }
        const frame = requestAnimationFrame(() => {
          const id = taskId();
          if (!id || !isActive() || panelRef.contains(document.activeElement)) return;
          if (!railCollapsed() && workspaceUi.railTab === 'terminal')
            triggerFocus(`${id}:${getTaskFocusedPanel(id)}`);
          if (!panelRef.contains(document.activeElement)) panelRef.focus({ preventScroll: true });
        });
        onCleanup(() => cancelAnimationFrame(frame));
      },
    ),
  );
  onMount(() => {
    const observer = new ResizeObserver(([entry]) => setWide(entry.contentRect.width >= 800));
    observer.observe(panelRef);
    setWide(panelRef.clientWidth >= 800);
    onCleanup(() => observer.disconnect());
  });
  const [editing, setEditing] = createSignal<Project | null>(null);
  const railCollapsed = () => project()?.documentPanelCollapsed !== false;
  const [toolbarSlot, setToolbarSlot] = createSignal<HTMLElement>();
  const [paneControls, setPaneControls] = createSignal<PaneControls>();
  let menuTrigger: HTMLButtonElement | undefined;
  // The versions list is the History panel's; a version in the main area
  // goes with it, back to the document.
  createEffect(() => {
    if (documentStore.view === 'history' && !(isRailOpen() && workspaceUi.railTab === 'history'))
      leaveVersion();
  });
  const openPath = () => activeDocumentPath() ?? project()?.documentPath;
  const zoom = () => {
    const value = project()?.documentZoom;
    return typeof value === 'number' && Number.isFinite(value)
      ? Math.max(0.5, Math.min(2, value))
      : 1;
  };
  function setZoom(value: number) {
    const current = project();
    if (!current) return;
    updateProject(current.id, {
      documentZoom: Math.max(0.5, Math.min(2, Math.round(value * 10) / 10)),
    });
  }

  // Panel state is per workspace: a new project starts from the defaults.
  createEffect(
    on(
      () => project()?.id,
      () => resetWorkspaceUi(),
    ),
  );

  // Opening a workspace selects its agent task; selecting another panel leaves
  // it mounted. DocumentWorkspaceColumn restores the previous task on close.
  // The agent task is created once the installed agents are known, which may be
  // after the workspace opened.
  createEffect(
    on(
      () => [project()?.id, store.availableAgents] as const,
      ([id], previous) => {
        const p = project();
        if (!p) return;
        if (id !== previous?.[0] || isActive()) activateDocumentAgentTask(p);
        else ensureDocumentAgentTask(p);
      },
    ),
  );

  // Stable children keep the agent attached across stacked/wide layout changes
  // and while reading history. Each direction remembers its own split sizes.
  const panes: PanelChild[] = [
    {
      id: 'main',
      absorberWeight: 1.5,
      get minSize() {
        return wide() ? 320 : 120;
      },
      content: () => (
        <>
          <Show when={documentStore.view === 'document' && project()}>
            {(p) => (
              <DocumentPane
                project={p()}
                toolbarSlot={toolbarSlot()}
                zoom={zoom()}
                registerControls={setPaneControls}
                focusMenu={() => menuTrigger?.focus({ preventScroll: true })}
              />
            )}
          </Show>
          <Show when={selectedVersion()} keyed>
            {(entry) => (
              <div
                class="docws-main docws-version-main"
                tabIndex={-1}
                onKeyDown={(e) => {
                  if (e.key !== 'Escape' || e.defaultPrevented) return;
                  e.preventDefault();
                  leaveVersion();
                }}
              >
                <VersionDetail
                  entry={entry}
                  documentPath={openPath() ?? ''}
                  // Undoing saves a new version; the list shows it, the document returns.
                  onReverted={() => {
                    refreshHistory();
                    leaveVersion();
                  }}
                />
              </div>
            )}
          </Show>
        </>
      ),
    },
    {
      id: 'rail',
      resizeLabel: 'Resize side rail',
      get minSize() {
        return wide() ? 320 : 120;
      },
      defaultSize: 360,
      // Keyed: the panel's children read the project from cleanups, which
      // must not go through an accessor while the workspace is closing.
      content: () => (
        <Show when={project()} keyed>
          {(p) => <RightPanel project={p} visible={!railCollapsed()} />}
        </Show>
      ),
    },
  ];

  return (
    <div
      ref={panelRef}
      class="docws-workspace task-column"
      classList={{
        active: isTaskColumnHighlighted(taskId()) && !isSoloTaskColumn(),
        solo: isSoloTaskColumn(),
        'needs-user': needsUser(),
      }}
      role="region"
      tabIndex={-1}
      aria-label="Document workspace"
      onMouseDown={activate}
      onFocusIn={activate}
    >
      <div class="docws-header" data-tauri-drag-region aria-busy={documentStore.loading}>
        <div class="docws-navigation">
          <Show when={previousDocumentPath()}>
            {(previous) => (
              <button
                type="button"
                class="docws-btn docws-back"
                title={`Back to ${previous()}`}
                aria-label={`Back to ${previous()}`}
                onClick={() => void goBackDocument()}
              >
                ←
              </button>
            )}
          </Show>
          <FilesPopover
            projectRoot={project()?.path ?? ''}
            openPath={openPath()}
            recentPaths={project()?.documentRecentPaths ?? []}
          />
        </div>
        <div class="docws-header-tools" ref={setToolbarSlot} />
        {/* aria-busy is not announced; this live region says what the dimmed path shows. */}
        <span class="dialog-sr-only" role="status">
          {documentStore.loading ? 'Loading document…' : ''}
        </span>
        <DocumentHeaderActions
          project={project()}
          taskId={taskId()}
          isActive={isActive()}
          zoom={zoom()}
          setZoom={setZoom}
          controls={paneControls()}
          onProjectSettings={setEditing}
          menuRef={(el) => (menuTrigger = el)}
        />
      </div>
      <Show when={documentStore.error}>
        <div class="docws-banner docws-banner-error" role="alert">
          {documentStore.error}
        </div>
      </Show>
      <div class="docws-body">
        <ResizablePanel
          class={railCollapsed() ? 'docws-split is-rail-collapsed' : 'docws-split'}
          direction={wide() ? 'horizontal' : 'vertical'}
          persistKey={wide() ? 'docws' : 'docws:stack'}
          style={{ overflow: 'visible' }}
          absorberIds={wide() ? ['main'] : ['main', 'rail']}
          children={panes}
        />
      </div>
      {/* As a task's dialogs do, they wait, unseen, while another task is active. */}
      <DialogsHiddenContext.Provider value={isInBackground}>
        <EditProjectDialog project={editing()} onClose={() => setEditing(null)} />
        <CandidateOutputDialog />
        <CompareDialog />
      </DialogsHiddenContext.Provider>
    </div>
  );
}
