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
  untrack,
} from 'solid-js';
import { Portal } from 'solid-js/web';
import { store } from '../store/core';
import { getProject, updateProject } from '../store/projects';
import {
  activeDocumentPath,
  closeDocumentWorkspace,
  closeDocumentReview,
  commitDocumentEdits,
  discardDocumentEdits,
  dismissUndo,
  documentStore,
  goBackDocument,
  openDocumentFile,
  previousDocumentPath,
  refreshDocumentSnapshot,
  setDocumentComposerDraft,
  setDocumentSelection,
  setDocumentView,
  setShowResolvedAnnotations,
  takeEditingOnOpen,
  undoDeleteDocumentAnnotation,
  type ComposerMode,
  inlineReview,
  toggleDocumentFocus,
  viewAfterDocumentFocus,
} from './store';
import { resetWorkspaceUi, workspaceUi } from './workspace-ui';
import {
  activateDocumentAgentTask,
  ensureDocumentAgentTask,
  releaseDocumentAgentTask,
} from './agent-task';
import { documentAgentTaskId } from './task-id';
import { setActiveTask } from '../store/navigation';
import {
  getTaskFocusedPanel,
  isSoloTaskColumn,
  isTaskColumnHighlighted,
  triggerFocus,
} from '../store/focused-panel';
import { findAnchorTarget } from './links';
import { relocateAnchor } from './annotation-anchor';
import { isHtmlDocument } from './html-document';
import { HTML_PAGE_PATH, LivePage, runsScripts } from './LivePage';
import { openComments, sendOpenComments, sendingComments } from './send-comments';
import { imageRoot } from './local-images';
import { joinFolderPath } from './add-project-plan';
import type { DocumentAnnotation } from './types';
import type { DocumentBlock } from './markdown-blocks';
import { AnnotationBubble } from './AnnotationBubble';
import { AnnotationMarker } from './AnnotationMarker';
import { EditProjectDialog } from '../components/EditProjectDialog';
import type { Project } from '../store/types';
import { CompareDialog } from './CompareDialog';
import { DocumentViewer, releasesSelection, selectionFromRange } from './DocumentViewer';
import { HistoryView } from './HistoryView';
import { RunComposer } from './RunComposer';
import { RightPanel } from './RightPanel';
import { createCodeFolder } from './tour/create-code-folder';
import { createDocTour } from './tour/create-doc-tour';
import { DocTourLayer } from './tour/DocTourLayer';
import { TourRoute } from './tour/TourRoute';
import { TourCodeCheck } from './tour/TourCodeCheck';
import { TourEffortSelect, TourModelSelect } from './tour/TourModelSelect';
import { AttentionLine } from './AttentionLine';
import { InlineReview } from './InlineReview';
import { ToolbarPopover } from './ToolbarPopover';
import { FilesPopover } from './FilesPopover';
import { QuickEditChip } from './QuickEditChip';
import { CandidateOutputDialog } from './CandidateOutputDialog';
import { BlockEditor } from './BlockEditor';
import {
  blockEditIn,
  endBlockEdit,
  restoreBlockEdit,
  setBlockEditDraft,
  startBlockEdit,
} from './block-edit-state';
import { MarkdownEditor } from './MarkdownEditor';
import { afterSavingMarkdown, readMarkdownDraft, takeEditOnOpen } from './markdown-editing';
import { ResizablePanel, type PanelChild } from '../components/ResizablePanel';
import { createRenderedBlocks } from './use-blocks';
import { ActionIcon } from './BlockActions';
import { Dialog } from '../components/Dialog';
import { openInEditor, revealItemInDir } from '../lib/shell';
import {
  CollapseAltIcon,
  DisclosureChevronIcon,
  DocumentIcon,
  EyeIcon,
  ExpandAltIcon,
  ExternalLinkIcon,
  FolderOpenIcon,
  HistoryIcon,
  KebabIcon,
  PencilIcon,
  SendIcon,
  GearIcon,
  GitGraphIcon,
  MinimizeBarIcon,
  PanelRightIcon,
  TourIcon,
  UndoIcon,
} from '../components/icons';
import { documentFocused } from '../store/project-pages';
import { setDocumentFullWidth, workspaceViewTransitionTypes } from '../store/ui';
import { isTerminalPaneOnScreen } from '../lib/terminalPaneVisibility';
import { topDialog } from '../lib/dialog-stack';
import { errMessage } from '../lib/log';
import { withViewTransition } from '../lib/viewTransition';
import { isMarkdownPath } from '../lib/canvas-tabs';
import { showNotification } from '../store/notification';
import { prefersMotion } from '../lib/reducedMotion';

/** Space between the picked passage and the composer, and from the column's edges. */
const COMPOSER_GAP = 8;

function DocumentPane(props: {
  project: Project;
  toolbarSlot: HTMLElement | undefined;
  zoom: number;
  /** Hands More the whole-document Rewrite, or null while the pane cannot take one. */
  onRewrite: (open: (() => void) | null) => void;
}) {
  // Floating controls live under document.body, outside the tile's visibility/inert boundary.
  const floatingUiVisible = () => {
    if (editingMarkdown()) return false;
    const taskId = documentAgentTaskId(props.project.id);
    return isTerminalPaneOnScreen({
      taskId,
      // In focus mode a new-task draft takes the pane's place.
      activeTaskId: store.showNewTaskPanel ? null : store.activeTaskId,
      focusMode: store.focusMode,
      viewportVisibility: store.taskViewportVisibility[taskId],
    });
  };
  let docRef: HTMLDivElement | undefined;
  let mainRef: HTMLDivElement | undefined;
  let scrollRef: HTMLDivElement | undefined;
  let layerRef: HTMLDivElement | undefined;
  let tourRef: HTMLButtonElement | undefined;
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
  const editableBlock = () => {
    const s = selection();
    if (!s || s.wholeDocument || s.startBlock !== s.endBlock || blocks.rendering()) return null;
    const block = blocks.blocks()[s.startBlock];
    return block?.startOffset !== undefined && block.endOffset !== undefined ? block : null;
  };
  const range = createMemo(() => {
    const s = selection();
    return s && !s.wholeDocument ? { start: s.startBlock, end: s.endBlock } : null;
  });
  // The composer is up while there is something for it to do: a picked
  // passage, or a task asked for on the whole document.
  const composerOpen = () => !!documentStore.composerDraft;

  /** Editing a block is annotating: the mode follows, so its handles stay once the editor closes. */
  function annotateBlock(block: DocumentBlock | null) {
    if (block) setAnnotate(true);
    editBlock(block);
  }

  /** Open the source editor on a block; only blocks that map back to the source qualify. */
  function editBlock(block: DocumentBlock | null) {
    const source = documentStore.snapshot?.content;
    // Mid-render the blocks belong to an older read of the file than the source.
    if (!block || source === undefined || blocks.rendering()) return;
    if (block.startOffset === undefined || block.endOffset === undefined) return;
    // An edit in progress is saved or cancelled first, not dropped.
    if (currentDraft() !== undefined) {
      showNotification('Save or cancel the block you are editing first.');
      return;
    }
    startBlockEdit({
      projectRoot: props.project.path,
      documentPath: documentPath(),
      source,
      block,
    });
  }

  // Markdown blocks are edited where they stand; a page's blocks live inside
  // its own markup, so they are edited in a dialog.
  // An editor opened on another document stays with it.
  const currentEdit = () => blockEditIn(props.project.path, documentPath())?.target ?? null;
  const currentDraft = () => blockEditIn(props.project.path, documentPath())?.draft;
  const inlineEdit = () => (blocks.page() ? null : currentEdit());
  // The file can change under an edit; the editor stays with its block where
  // that has moved (saving then reports the change rather than overwriting it).
  // -1 once the block is gone.
  const editingIndex = () => {
    const block = inlineEdit()?.block;
    if (!block) return undefined;
    // A block's trailing blank lines depend on what follows it.
    const same = (b: DocumentBlock | undefined) =>
      b?.raw.replace(/\n+$/, '') === block.raw.replace(/\n+$/, '');
    const all = blocks.blocks();
    return same(all[block.index]) ? block.index : all.findIndex(same);
  };
  // Rewritten or emptied, the document no longer has the block; rather than
  // stand in for another one, the edit moves to the dialog, its draft in reach
  // to be saved (and refused as stale) or cancelled.
  const editHasNoBlock = () =>
    !!documentStore.snapshot && !blocks.rendering() && editingIndex() === -1;
  // An untouched editor has nothing to keep; it goes the way of its block.
  createEffect(() => {
    const target = currentEdit();
    if (target && editHasNoBlock() && currentDraft() === undefined) endBlockEdit(target);
  });
  function blockSaved() {
    setDocumentSelection(null);
    void refreshDocumentSnapshot();
  }

  // Relocate every bubble on the current version; the ones that cannot be
  // placed are shown as detached rather than attached to the wrong passage.
  const placed = createMemo(() => {
    const all = blocks.blocks();
    const byBlock = new Map<number, DocumentAnnotation[]>();
    const detached: DocumentAnnotation[] = [];
    const located = new Map<string, { startBlock: number; endBlock: number }>();
    for (const a of documentStore.annotations) {
      // Bubbles belong to one document each; the others' stay out of this one.
      if (a.anchor.path !== documentPath()) continue;
      if (a.resolved && !documentStore.showResolved) continue;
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
    return { byBlock, detached, located };
  });

  /** A link to another file of the project: open it, then land on its anchor. */
  async function navigate(path: string, anchor?: string) {
    await openDocumentFile(path);
    if (!anchor) return;
    // The blocks render after the snapshot arrives; give them a frame.
    requestAnimationFrame(() => {
      if (docRef) findAnchorTarget(docRef, anchor)?.scrollIntoView({ block: 'start' });
    });
  }

  /** "Rewrite from this": select its passage and open the composer with its text. */
  function makeTask(annotation: DocumentAnnotation) {
    const all = blocks.blocks();
    const loc = placed().located.get(annotation.id) ?? relocateAnchor(annotation.anchor, all);
    if (!loc) return;
    const text = annotation.answer
      ? `${annotation.text}\n\nEarlier answer from ${annotation.answer.agentName}:\n${annotation.answer.text}`
      : annotation.text;
    // An open note draft would otherwise lend its mode and save this as a note.
    const mode = documentStore.composerDraft?.mode === 'task' ? 'task' : 'proposals';
    setDocumentComposerDraft({ text, annotationId: annotation.id, mode });
    setDocumentSelection({
      startBlock: loc.startBlock,
      endBlock: loc.endBlock,
      startLine: all[loc.startBlock].startLine,
      endLine: all[loc.endBlock].endLine,
      quote: all
        .slice(loc.startBlock, loc.endBlock + 1)
        .map((b) => b.raw.replace(/\n+$/, ''))
        .join('\n\n'),
      heading: annotation.anchor.heading,
      wholeDocument: false,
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

  /**
   * Puts the composer right under the picked passage, above it when the foot
   * of the column is too close, and keeps it inside the column while the
   * prose scrolls under it. With nothing picked it rests at the foot.
   */
  function placeComposer() {
    if (!mainRef || !layerRef) return;
    const column = mainRef.getBoundingClientRect();
    const minTop = (scrollRef?.getBoundingClientRect().top ?? column.top) - column.top;
    setComposerSpace(Math.max(0, column.height - minTop - 2 * COMPOSER_GAP));
    const s = selection();
    const last = s && !s.wholeDocument ? blockElement(s.endBlock) : null;
    const first = s && !s.wholeDocument ? blockElement(s.startBlock) : null;
    if (!last || !first) {
      setAnchorTop(null);
      return;
    }
    const height = layerRef.offsetHeight;
    const maxTop = column.height - height - COMPOSER_GAP;
    const below = last.getBoundingClientRect().bottom - column.top + COMPOSER_GAP;
    const above = first.getBoundingClientRect().top - column.top - height - COMPOSER_GAP;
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
      // A comment opens on a passage just clicked, so it is in view; scrolling
      // it would move the prose under a double-click. The comment hangs above
      // the passage when there is no room below.
      const comment = documentStore.composerDraft?.mode === 'note';
      requestAnimationFrame(() => {
        if (composerOpen() && !comment && s && !s.wholeDocument)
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
    scrollRef?.addEventListener('scroll', placeComposer, { passive: true });
    window.addEventListener('resize', placeComposer);
    onCleanup(() => {
      scrollRef?.removeEventListener('scroll', placeComposer);
      window.removeEventListener('resize', placeComposer);
    });
  });

  // A whole HTML page renders inline as element blocks in its own style, so it
  // is worked on like any document.
  const isHtml = createMemo(() => isHtmlDocument(documentStore.snapshot?.content));
  const canEditMarkdown = () => isMarkdownPath(documentPath()) && !isHtml();
  // A page its scripts build shows only as the real page; Edit works on the text the file holds.
  // The page server serves only .html/.htm files; any other stays inline.
  const isLivePage = () =>
    isHtml() &&
    HTML_PAGE_PATH.test(documentPath()) &&
    runsScripts(documentStore.snapshot?.content) &&
    !documentStore.snapshot?.missing;
  // A tour and a proposal's review mark passages, so they need the text the file holds.
  const readsLivePage = () => isLivePage() && !annotate() && !tour.active() && !inlineReview();
  const [markdownView, setMarkdownView] = createSignal<'preview' | 'edit'>('preview');
  const [editorOpened, setEditorOpened] = createSignal(false);
  // Where the live editor puts its cursor; `seq` repeats a move to the same line.
  const [reveal, setReveal] = createSignal<{ line: number; seq: number } | undefined>();
  const editingMarkdown = () => canEditMarkdown() && markdownView() === 'edit';
  // A document opens for reading: block outlines, hover actions and margin
  // handles wait for the Edit toggle, so a page with its own design reads as itself.
  const [annotate, setAnnotate] = createSignal(false);
  // File identity, rather than the changing snapshot, owns the editor and its undo history.
  const editorKey = createMemo(() => JSON.stringify([props.project.path, documentPath()]));
  createEffect(
    on(editorKey, () => {
      restoreBlockEdit(props.project.path, documentPath());
      const hasDraft = !!readMarkdownDraft(props.project.path, documentPath());
      // A document just created opens ready for typing: the editor clamps the
      // line to the last one, below the starter heading.
      const created = takeEditOnOpen(props.project.path, documentPath());
      setReveal(created ? { line: Number.MAX_SAFE_INTEGER, seq: 1 } : undefined);
      setEditorOpened(hasDraft || created);
      setMarkdownView(hasDraft || created ? 'edit' : 'preview');
      setAnnotate(takeEditingOnOpen(props.project.path, documentPath()));
    }),
  );

  // The inline review lives in the preview; the editor would hide it. The
  // store has already saved the draft before it opens the review.
  createEffect(
    on(
      () => !!inlineReview(),
      (open) => {
        if (open && editingMarkdown()) setMarkdownView('preview');
      },
    ),
  );

  // A Comments entry must reveal its passage, saving a Markdown draft first.
  createEffect(
    on(
      () => workspaceUi.focusedAnnotationId,
      (id) => {
        if (!id) return;
        afterSavingMarkdown(() => {
          if (workspaceUi.focusedAnnotationId !== id) return;
          setMarkdownView('preview');
        });
      },
    ),
  );

  // A comment's passage shows only in the text layer, not on the real page.
  createEffect(
    on(
      () => workspaceUi.focusedAnnotationId,
      (id) => {
        if (id && isLivePage()) setAnnotate(true);
      },
    ),
  );

  // Rendering and relocation can finish after the view switch or editor save.
  createEffect(() => {
    const id = workspaceUi.focusedAnnotationId;
    if (!id || editingMarkdown()) return;
    const loc = placed().located.get(id);
    const frame = requestAnimationFrame(() => {
      const target = loc
        ? blockElement(loc.endBlock)
        : docRef?.querySelector<HTMLElement>(`[data-annotation-id="${CSS.escape(id)}"]`);
      target?.scrollIntoView({ block: 'center' });
    });
    onCleanup(() => cancelAnimationFrame(frame));
  });

  /** Typing into the file: opens the live editor, at a block's first line when one is picked. */
  function startEditing() {
    closeDocumentReview();
    const s = selection();
    const line = s && !s.wholeDocument ? s.startLine : undefined;
    setEditorOpened(true);
    setMarkdownView('edit');
    if (line !== undefined) setReveal({ line, seq: (reveal()?.seq ?? 0) + 1 });
    else requestAnimationFrame(() => mainRef?.querySelector<HTMLElement>('.cm-content')?.focus());
  }

  /** Opens a composer mode, carrying over any text typed in the current one. */
  function openComposer(mode: ComposerMode) {
    setDocumentComposerDraft({
      ...documentStore.composerDraft,
      text: documentStore.composerDraft?.text ?? '',
      mode,
    });
  }
  // Switching while a comment saves would post its text a second time.
  const noteSaving = () => documentStore.composerDraft?.noteSaveStatus === 'saving';
  // Rewrite lives in More, outside this pane; a passage's own Rewrite stays beside it.
  createEffect(() => {
    const unavailable = noteSaving() || editingMarkdown();
    props.onRewrite(
      unavailable
        ? null
        : () => {
            // Opening More already took the focus from an open comment, whose blur
            // saved it; an unsent Ask or Rewrite still carries its text over.
            const draft = documentStore.composerDraft;
            setDocumentSelection(null);
            setDocumentComposerDraft({
              text: draft && draft.mode !== 'note' ? draft.text : '',
              mode: 'proposals',
            });
          },
    );
  });
  onCleanup(() => props.onRewrite(null));

  // The tour plays on the document itself, so it yields to anything that
  // takes the document over: the editor, the composer, a review.
  const tour = createDocTour({
    projectName: () => props.project.name,
    projectPath: () => props.project.path,
    documentPath,
    source: () => {
      const snapshot = documentStore.snapshot;
      return snapshot && !snapshot.missing ? snapshot.content : null;
    },
    blocks: blocks.blocks,
    isHtml,
    blocked: () => editingMarkdown() || composerOpen() || !!inlineReview() || !!currentEdit(),
    keepsNotes: true,
    codeFolder: createCodeFolder(() => props.project),
  });
  /** Hands what the tour turned up to a rewrite of the whole document, reviewed before it lands. */
  function improveFromTour(brief: string) {
    tour.stop();
    batch(() => {
      setDocumentSelection(null);
      setDocumentComposerDraft({ text: brief, mode: 'proposals' });
    });
  }
  // The balloon takes the focus with it when the tour ends; its button is the
  // nearest place for the focus to land.
  createEffect(
    on(
      tour.active,
      (active, was) => {
        if (!was || active) return;
        const focused = document.activeElement;
        if (!focused || focused === document.body) tourRef?.focus({ preventScroll: true });
      },
      { defer: true },
    ),
  );

  // Keyboard routes to what a click or the block toolbar does on a selected
  // passage: C comments, A asks, E edits its block.
  function passageKey(e: KeyboardEvent) {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.repeat) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('input, textarea, select, [contenteditable="true"], .cm-editor')) return;
    const key = e.key.toLowerCase();
    // While the Markdown source is edited the page, and whatever would open over it, is hidden.
    if (editingMarkdown() || composerOpen() || noteSaving()) return;
    // Without a passage, E is the way into (and out of) Edit from the keyboard, as the button.
    if (!range()) {
      // A review covers the reader, so the switch would flip unseen.
      if (key !== 'e' || tour.active() || inlineReview() || documentStore.snapshot?.missing) return;
      e.preventDefault();
      setAnnotate((on) => !on);
      return;
    }
    if (!['c', 'a', 'e'].includes(key)) return;
    e.preventDefault();
    if (key === 'e') annotateBlock(editableBlock());
    else openComposer(key === 'c' ? 'note' : 'question');
  }

  // A click in the prose, or a closed block editor, leaves the focus on the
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
      if (
        el &&
        scrollRef?.contains(el) &&
        (!control ||
          !scrollRef.contains(control) ||
          control.matches(
            '.docws-section-btn, .docws-passage-btn, [data-block-index][aria-keyshortcuts~="Enter"]',
          ))
      )
        passageKey(e);
    };
    workspace.addEventListener('keydown', onKey);
    onCleanup(() => workspace.removeEventListener('keydown', onKey));
  });

  // A selection already shows in the prose and its floating actions; source
  // line numbers mean nothing to a reader, so the bar names only the mode.
  const toolbarLabel = () =>
    editingMarkdown() ? 'Edit Markdown directly · autosaves when you pause' : '';

  return (
    <div class="docws-main docws-doc-main" ref={mainRef}>
      {/* The document's actions join the workspace header, so there is one bar. */}
      <Show when={props.toolbarSlot}>
        {(slot) => (
          <Portal mount={slot()} ref={(el) => (el.className = 'docws-toolbar')}>
            {/* Leads the bar: reading is the default, editing one press away.
                The source view has no passages to edit, so it hides there, keeping
                its place so Preview stays where Source was pressed. */}
            <button
              type="button"
              class="docws-btn docws-btn-sm docws-toolbar-task"
              style={{ visibility: editingMarkdown() ? 'hidden' : 'visible' }}
              aria-label="Edit"
              aria-pressed={annotate() && !tour.active()}
              aria-keyshortcuts="E"
              disabled={
                editingMarkdown() ||
                tour.active() ||
                !!inlineReview() ||
                !!documentStore.snapshot?.missing
              }
              title={
                annotate()
                  ? 'Back to reading (E)'
                  : isLivePage()
                    ? "Edit, comment on or ask about any passage; the page's scripts pause meanwhile (E)"
                    : 'Edit, comment on or ask about any passage (E, or double-click a passage)'
              }
              onClick={() => setAnnotate((on) => !on)}
            >
              <PencilIcon size={13} />
              <span class="docws-primary-label">Edit</span>
            </button>
            <Show
              when={canEditMarkdown() && documentStore.snapshot && !documentStore.snapshot.missing}
            >
              <button
                type="button"
                class="docws-btn docws-btn-sm docws-toolbar-task"
                aria-label={editingMarkdown() ? 'Preview' : 'Source'}
                title={editingMarkdown() ? 'Preview the document' : 'Edit the Markdown source'}
                onClick={() =>
                  editingMarkdown()
                    ? afterSavingMarkdown(() => setMarkdownView('preview'))
                    : startEditing()
                }
              >
                <Show when={editingMarkdown()} fallback={<DocumentIcon size={13} />}>
                  <EyeIcon size={13} />
                </Show>
                <span class="docws-primary-label">{editingMarkdown() ? 'Preview' : 'Source'}</span>
              </button>
            </Show>
            <div
              class="docws-tour-controls"
              style={{ visibility: editingMarkdown() ? 'hidden' : 'visible' }}
            >
              <button
                type="button"
                ref={tourRef}
                class="docws-btn docws-btn-sm docws-toolbar-task"
                aria-label="Tour"
                aria-pressed={tour.active()}
                disabled={!tour.active() && tour.unavailable() !== ''}
                title={
                  tour.active()
                    ? 'End the tour'
                    : tour.unavailable() || 'Walk through this document, one passage at a time'
                }
                onClick={() => (tour.active() ? tour.stop() : tour.start())}
              >
                <TourIcon size={13} />
                <span class="docws-secondary-label">Tour</span>
              </button>
              <ToolbarPopover label="Tour options" icon={<DisclosureChevronIcon size={11} />}>
                {() => (
                  <>
                    <TourModelSelect />
                    <TourEffortSelect />
                    <TourCodeCheck tour={tour} />
                  </>
                )}
              </ToolbarPopover>
            </div>
            <Show when={openComments().length > 0}>
              <button
                type="button"
                class="docws-btn docws-btn-sm docws-toolbar-task"
                style={{ visibility: editingMarkdown() ? 'hidden' : 'visible' }}
                aria-label={`Send ${openComments().length} open comments to the agent`}
                title="Send every open comment on this document to the agent in one message"
                disabled={sendingComments() || editingMarkdown()}
                onClick={() => void sendOpenComments(props.project)}
              >
                <SendIcon size={13} />
                <span class="docws-secondary-label">Send comments ({openComments().length})</span>
              </button>
            </Show>
            {/* Comment and Ask live beside the passage, where a click or the
                block toolbar opens them; the bar keeps to the whole document. */}
            <span class="docws-toolbar-label" title={toolbarLabel() || undefined}>
              {toolbarLabel()}
            </span>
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
      <Show when={canEditMarkdown() && editorOpened() && documentStore.snapshot}>
        <Show keyed when={editorKey()}>
          {(_key) => (
            <div
              class="docws-editor-pane"
              classList={{
                'is-hidden': !editingMarkdown(),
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
              />
            </div>
          )}
        </Show>
      </Show>
      {/* Kept mounted while the Markdown source is edited so blocks,
            annotations and scroll position survive the switch. */}
      <div
        class="docws-scroll"
        ref={scrollRef}
        classList={{ 'is-hidden': editingMarkdown() || readsLivePage() }}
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
                Their passages are no longer in the document. Resolve or delete them, or rewrite
                from them on a new selection.
              </div>
              <For each={placed().detached}>
                {(a) => <AnnotationBubble annotation={a} detached onMakeTask={makeTask} />}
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
          <div hidden={!!inlineReview()}>
            <DocumentViewer
              blocks={blocks.blocks()}
              floatingUiVisible={floatingUiVisible()}
              selectable={!tour.active()}
              annotate={annotate()}
              composerOpen={composerOpen()}
              selection={range()}
              onSelect={setDocumentSelection}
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
                if (selectedRange && documentStore.composerDraft?.mode === action) return;
                batch(() => {
                  setDocumentSelection(
                    selectionFromRange(
                      blocks.blocks(),
                      selectedRange ?? { start: index, end: index },
                    ),
                  );
                  setDocumentComposerDraft({
                    text: documentStore.composerDraft?.text ?? '',
                    mode: action,
                  });
                });
              }}
              onEditBlock={(index) => annotateBlock(blocks.blocks()[index] ?? null)}
              editingBlock={editingIndex()}
              blockEditor={() => (
                <Show keyed when={inlineEdit()}>
                  {(target) => (
                    <BlockEditor
                      target={target}
                      inline
                      draft={untrack(currentDraft)}
                      onDraft={(text) => setBlockEditDraft(target, text)}
                      onClose={() => {
                        endBlockEdit(target);
                        // The focus went with the editor; keep the keys in the workspace.
                        if (document.activeElement === document.body)
                          scrollRef
                            ?.closest<HTMLElement>('.docws-workspace')
                            ?.focus({ preventScroll: true });
                      }}
                      onSaved={blockSaved}
                    />
                  )}
                </Show>
              )}
              hasMarker={(index) => (placed().byBlock.get(index)?.length ?? 0) > 0}
              blockMarker={(index) => {
                const annotations = placed().byBlock.get(index);
                return (
                  <Show when={annotations?.length}>
                    <AnnotationMarker
                      annotations={annotations ?? []}
                      onMakeTask={makeTask}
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
      {/* A page that runs scripts reads as itself; Edit swaps in the text layer above. */}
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
            />
          )}
        </Show>
      </Show>
      {/* The composer floats over the prose instead of opening inside it, so
          the passage it is about stays where it was picked: right above the
          popover. It is only up while it has work to do: a task on the whole
          document rests at the foot of the column. */}
      <Show
        when={
          documentStore.snapshot &&
          !documentStore.snapshot.missing &&
          composerOpen() &&
          !editingMarkdown()
        }
      >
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
          <RunComposer
            selection={selection()}
            blocks={blocks.blocks()}
            onClose={() => {
              setDocumentSelection(null);
              setDocumentComposerDraft(null);
              // The composer takes the focused textarea with it; the workspace,
              // where the document's keys are heard, is the nearest place for focus
              // to land. A click that closed it on something focusable keeps that focus.
              requestAnimationFrame(() => {
                const active = document.activeElement;
                if (!active || active === document.body)
                  mainRef?.closest<HTMLElement>('.docws-workspace')?.focus({ preventScroll: true });
              });
            }}
          />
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
      <Show keyed when={blocks.page() || editHasNoBlock() ? currentEdit() : null}>
        {(target) => (
          <BlockEditor
            target={target}
            draft={untrack(currentDraft)}
            onDraft={(text) => setBlockEditDraft(target, text)}
            onClose={() => endBlockEdit(target)}
            onSaved={blockSaved}
          />
        )}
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
          if (!railCollapsed() && workspaceUi.railTab === 'agent')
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
  const [showEditActions, setShowEditActions] = createSignal(false);
  const quickEditProject = () => {
    const p = project();
    return p?.quickEditSource ? { ...p, quickEditSource: p.quickEditSource } : undefined;
  };
  const railCollapsed = () => project()?.documentPanelCollapsed !== false;
  const [toolbarSlot, setToolbarSlot] = createSignal<HTMLElement>();
  const [openRewrite, setOpenRewrite] = createSignal<(() => void) | null>(null);
  const [editAction, setEditAction] = createSignal<'commit' | 'discard' | null>(null);
  const snapshot = () => documentStore.snapshot;
  const editorCommand = () => store.editorCommand.trim();
  const openPath = () => activeDocumentPath() ?? project()?.documentPath;
  const resolvedCount = () =>
    documentStore.annotations.filter((a) => a.resolved && a.anchor.path === openPath()).length;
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

  const editorButtonLabel = () => {
    const documentPath = openPath() ?? 'document';
    return editorCommand()
      ? `Open ${documentPath} in ${editorCommand()}`
      : `Configure an editor command in Settings to open ${documentPath}`;
  };

  // Close when the project disappears (removed while open).
  createEffect(() => {
    if (store.activeDocumentProjectId && !project()) closeDocumentWorkspace();
  });

  // Panel state is per workspace: a new project starts from the defaults.
  createEffect(
    on(
      () => project()?.id,
      () => resetWorkspaceUi(),
    ),
  );

  // Opening a workspace selects its agent task; selecting another panel leaves
  // it mounted. On close, restore the previous task if the document still has
  // focus. The agent task is created once the installed
  // agents are known, which may be after the workspace opened.
  const previousActiveTask = store.activeTaskId;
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

  onCleanup(() => {
    if (documentStore.projectId) closeDocumentWorkspace();
    releaseDocumentAgentTask(previousActiveTask);
  });

  function openDocumentInEditor() {
    const currentProject = project();
    const command = editorCommand();
    const path = openPath();
    if (!currentProject || !path || !command) return;
    // A quick edit's copy is private; the editor gets the file the user knows.
    const documentPath =
      currentProject.quickEditSource ?? `${currentProject.path.replace(/\/$/, '')}/${path}`;
    openInEditor(command, documentPath).catch((err) =>
      showNotification(`Editor failed: ${errMessage(err)}`),
    );
  }

  /** The project folder, or a quick edit's original file, in the system file manager. */
  const folderTarget = () => project()?.quickEditSource ?? project()?.path ?? '';
  const folderLabel = () => {
    const source = project()?.quickEditSource;
    return source
      ? `Show ${source} in the file manager`
      : `Open the folder ${project()?.path ?? ''} in the file manager`;
  };
  function openProjectFolder() {
    if (!project()) return;
    revealItemInDir(folderTarget()).catch((err) =>
      showNotification(`Could not open folder: ${errMessage(err)}`),
    );
  }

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
                onRewrite={(open) => setOpenRewrite(() => open)}
              />
            )}
          </Show>
          <Show when={documentStore.view === 'history'}>
            <div class="docws-main" style={{ overflow: 'hidden' }}>
              <div class="docws-history-actions">
                <span
                  class="docws-head-chip"
                  title={`Current branch; latest version ${snapshot()?.headSha?.slice(0, 7) ?? 'none'}`}
                >
                  <GitGraphIcon size={12} />
                  {snapshot()?.headSha ? (snapshot()?.branch ?? 'detached') : 'No versions yet'}
                </span>
                {/* Reserved when clean so the buttons do not shift. */}
                <span style={{ visibility: snapshot()?.dirty ? 'visible' : 'hidden' }}>
                  Changed since last version
                </span>
                <button
                  type="button"
                  class="docws-btn docws-btn-sm"
                  disabled={!snapshot()?.dirty || !!editAction()}
                  title="Save all tracked file changes in this project as a version"
                  onClick={() => {
                    setEditAction('commit');
                    void commitDocumentEdits().finally(() => setEditAction(null));
                  }}
                >
                  Save version
                </button>
                <button
                  type="button"
                  class="docws-btn docws-btn-sm"
                  disabled={!snapshot()?.dirty || !!editAction()}
                  onClick={() => setShowEditActions(true)}
                >
                  Restore last version…
                </button>
              </div>
              <HistoryView />
            </div>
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
          <Show when={quickEditProject()}>{(quick) => <QuickEditChip project={quick()} />}</Show>
        </div>
        <div class="docws-header-tools" ref={setToolbarSlot} />
        {/* aria-busy is not announced; this live region says what the dimmed path shows. */}
        <span class="dialog-sr-only" role="status">
          {documentStore.loading ? 'Loading document…' : ''}
        </span>
        <div class="docws-header-actions">
          <button
            type="button"
            class="docws-btn docws-history-toggle"
            aria-label={documentStore.view === 'history' ? 'Back to document' : 'History'}
            title={documentStore.view === 'history' ? 'Back to document' : 'Document history'}
            onClick={() =>
              setDocumentView(documentStore.view === 'history' ? 'document' : 'history')
            }
          >
            <HistoryIcon size={14} />
            <span class="docws-secondary-label">
              {documentStore.view === 'history' ? 'Back to document' : 'History'}
            </span>
          </button>
          <ToolbarPopover label="More" icon={<KebabIcon size={16} />}>
            {(close) => (
              <>
                <Show when={documentStore.view === 'document'}>
                  <button
                    type="button"
                    title="Suggest changes to the whole document, for you to review"
                    disabled={!openRewrite()}
                    onClick={() => {
                      close();
                      openRewrite()?.();
                    }}
                  >
                    <ActionIcon kind="proposals" /> Rewrite whole document…
                  </button>
                  <div class="docws-zoom-row">
                    <span>Zoom</span>
                    <div class="docws-zoom" role="group" aria-label="Document zoom">
                      <button
                        type="button"
                        aria-label="Zoom out document"
                        disabled={zoom() <= 0.5}
                        onClick={() => setZoom(zoom() - 0.1)}
                      >
                        −
                      </button>
                      <button
                        type="button"
                        aria-label="Reset document zoom"
                        onClick={() => setZoom(1)}
                      >
                        {Math.round(zoom() * 100)}%
                      </button>
                      <button
                        type="button"
                        aria-label="Zoom in document"
                        disabled={zoom() >= 2}
                        onClick={() => setZoom(zoom() + 0.1)}
                      >
                        +
                      </button>
                    </div>
                  </div>
                  <Show when={!isHtmlDocument(snapshot()?.content)}>
                    <label class="docws-toggle">
                      <input
                        type="checkbox"
                        aria-label="Full width"
                        checked={store.documentFullWidth}
                        onChange={(e) => setDocumentFullWidth(e.currentTarget.checked)}
                      />
                      Full width
                    </label>
                  </Show>
                  <Show when={resolvedCount() > 0}>
                    <label class="docws-toggle" title="Resolved bubbles collapse to one line">
                      <input
                        type="checkbox"
                        checked={documentStore.showResolved}
                        onChange={(e) => setShowResolvedAnnotations(e.currentTarget.checked)}
                      />
                      Show resolved ({resolvedCount()})
                    </label>
                  </Show>
                </Show>
                {/* The visible text is the accessible name, so voice control can say it;
                    the title adds the path, or why the action is unavailable. */}
                <button
                  type="button"
                  title={editorButtonLabel()}
                  disabled={!editorCommand() || !openPath()}
                  onClick={() => {
                    close();
                    openDocumentInEditor();
                  }}
                >
                  <ExternalLinkIcon size={14} /> Open in external editor
                </button>
                <button
                  type="button"
                  title={folderLabel()}
                  disabled={!project()}
                  onClick={() => {
                    close();
                    openProjectFolder();
                  }}
                >
                  <FolderOpenIcon size={14} />{' '}
                  {project()?.quickEditSource ? 'Show file in folder' : 'Open project folder'}
                </button>
                <button
                  type="button"
                  title={project()?.name}
                  disabled={!project()}
                  onClick={() => {
                    close();
                    setEditing(project() ?? null);
                  }}
                >
                  <GearIcon size={14} /> Project settings
                </button>
              </>
            )}
          </ToolbarPopover>
          <button
            type="button"
            class="docws-btn docws-open-editor"
            aria-label={store.focusMode ? 'Exit focus mode' : 'Focus on this document'}
            title={store.focusMode ? 'Exit focus mode' : 'Focus on this document'}
            aria-pressed={store.focusMode && isActive()}
            onClick={() => {
              const id = taskId();
              if (!id) return;
              withViewTransition(
                () => toggleDocumentFocus(id),
                workspaceViewTransitionTypes(
                  documentFocused()
                    ? viewAfterDocumentFocus()
                    : store.focusMode
                      ? 'tiles'
                      : 'focus',
                ),
              );
            }}
          >
            {/* Unfocused shows the corners-in glyph (enter focus); focused shows corners-out. */}
            <Show when={store.focusMode} fallback={<CollapseAltIcon />}>
              <ExpandAltIcon />
            </Show>
          </button>
          <button
            type="button"
            class="docws-btn docws-open-editor"
            aria-label="Side panel"
            title={
              railCollapsed()
                ? 'Show the agent, runs and comments'
                : 'Hide the agent, runs and comments'
            }
            aria-pressed={!railCollapsed()}
            onClick={() => {
              const p = project();
              if (p) updateProject(p.id, { documentPanelCollapsed: !railCollapsed() });
            }}
          >
            <PanelRightIcon />
          </button>
          {/* Minimize, not close: the project stays in the sidebar (a kept quick edit
              under Files) and the workspace reopens from there, while an X on a task means closing it
              for good. Comment drafts survive; the view and an unsent Rewrite or
              Ask do not. */}
          <button
            type="button"
            class="docws-btn docws-open-editor"
            aria-label="Minimize document workspace"
            title={
              project()?.quickEditTransient
                ? 'Minimize'
                : project()?.quickEditSource
                  ? 'Minimize · reopen from Files under Workspace'
                  : 'Minimize · reopen from the sidebar'
            }
            onClick={() => closeDocumentWorkspace()}
          >
            <MinimizeBarIcon />
          </button>
        </div>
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
      <EditProjectDialog project={editing()} onClose={() => setEditing(null)} />
      <Dialog
        open={showEditActions()}
        width="440px"
        labelledBy="docws-uncommitted-title"
        describedBy="docws-uncommitted-description"
        onClose={() => {
          if (!editAction()) setShowEditActions(false);
        }}
      >
        <h2 id="docws-uncommitted-title" class="docws-dialog-title">
          Restore the last saved version?
        </h2>
        <p id="docws-uncommitted-description" class="docws-dialog-message">
          This replaces all tracked file changes in this project with the last saved version.
          Changes since that version will be lost. This cannot be undone.
          <Show when={project()?.quickEditSource}>
            {(source) => <> The original at {source()} is restored to that version too.</>}
          </Show>
        </p>
        <div class="docws-dialog-actions">
          <button
            type="button"
            class="docws-btn"
            disabled={!!editAction()}
            autofocus
            onClick={() => setShowEditActions(false)}
          >
            Cancel
          </button>
          <button
            type="button"
            class="docws-btn docws-btn-danger"
            disabled={!!editAction()}
            onClick={() => {
              setEditAction('discard');
              void discardDocumentEdits()
                .then((restored) => {
                  if (restored) setShowEditActions(false);
                })
                .finally(() => setEditAction(null));
            }}
          >
            <Show when={editAction() === 'discard'}>
              <span class="inline-spinner" aria-hidden="true" />
            </Show>
            Restore last version
          </button>
        </div>
      </Dialog>
      <CandidateOutputDialog />
      <CompareDialog />
    </div>
  );
}
