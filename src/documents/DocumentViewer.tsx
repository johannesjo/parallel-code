import {
  For,
  Index,
  Show,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  type JSX,
} from 'solid-js';
import { scopePageCss } from './html-blocks';
import type { BlockChange, BlockRange, DocumentBlock } from './markdown-blocks';
import { blockRangeText, nearestHeading, sectionRange } from './markdown-blocks';
import { PageBlocks, type PageRender } from './PageBlocks';
import type { DocumentSelection } from './store';
import { renderMermaidIn } from '../lib/mermaid';
import { findAnchorTarget, resolveDocumentLink } from './links';
import { watchLocalImages } from './local-images';
import { BlockActions, type BlockActionKind } from './BlockActions';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { errMessage, warn } from '../lib/log';
import { createHeldSignal } from '../lib/floating';

/** How long the hover toolbar waits for the pointer to reach it from the block. */
const TOOLBAR_HOLD_MS = 100;

interface DocumentViewerProps {
  /** Portalled controls must follow their owning panel’s visibility. */
  floatingUiVisible?: boolean;
  blocks: DocumentBlock[];
  /** Reports text selections and offers the passage actions on them. */
  selectable?: boolean;
  /**
   * The reader's Edit mode: with `selectable`, every block also offers its actions on
   * hover and a margin handle. Without it the page reads clean, and only a
   * text selection brings the actions up.
   */
  annotate?: boolean;
  composerOpen?: boolean;
  selection?: BlockRange | null;
  onSelect?: (selection: DocumentSelection | null) => void;
  /** Per-block change marks for the compare view. */
  changes?: BlockChange[];
  /** Review-only filter; indices stay tied to the complete document. */
  visibleBlock?: (index: number) => boolean;
  /** Blocks inside the run's scope (compare view context). */
  scope?: BlockRange | null;
  /**
   * Compare view: the changes this block leads, each shown as an include
   * toggle in its margin. Declining one keeps the base's version of that
   * passage. A block carries more than one only when two removals meet on it.
   */
  hunkLeads?: (
    index: number,
  ) => readonly { id: number; accepted: boolean; label: string; outside?: boolean }[];
  onToggleHunk?: (id: number) => void;
  /** True for blocks of a declined change: shown, but not what will land. */
  declined?: (index: number) => boolean;
  /** Unique key for mermaid ids. */
  renderKey: string;
  /** Rendered inside the block with this index: its annotation marker. */
  blockMarker?: (index: number) => JSX.Element;
  /** Which blocks have a marker; a page anchors one inside those alone. */
  hasMarker?: (index: number) => boolean;
  /**
   * A whole HTML page's markup and stylesheet. When set, the page renders as
   * itself on a light canvas, with the blocks marked inside it, instead of as
   * the app's markdown theme.
   */
  page?: PageRender | null;
  /** Repo-relative path of the rendered document; relative links resolve against it. */
  documentPath?: string;
  /** Project folder; with `documentPath`, the document's own images load from it. */
  projectRoot?: string;
  /** A link to another file of the project was clicked. */
  onNavigate?: (path: string, anchor?: string) => void;
  /** A block's hover toolbar was used: pick the block and open the composer on `action`. */
  onAction?: (action: BlockActionKind, index: number, range?: BlockRange) => void;
  /** A block was double-clicked: edit its source. */
  onEditBlock?: (index: number) => void;
  /** The block being edited in place; `blockEditor` renders instead of it. */
  editingBlock?: number;
  blockEditor?: () => JSX.Element;
}

export function selectionFromRange(
  blocks: readonly DocumentBlock[],
  range: BlockRange,
): DocumentSelection {
  const start = Math.max(0, Math.min(range.start, range.end));
  const end = Math.min(blocks.length - 1, Math.max(range.start, range.end));
  return {
    startBlock: start,
    endBlock: end,
    startLine: blocks[start].startLine,
    endLine: blocks[end].endLine,
    quote: blockRangeText(blocks, start, end),
    heading: nearestHeading(blocks, start),
    wholeDocument: false,
  };
}

/**
 * The document's own controls: a click on one is never a click on the prose.
 * An open note is one of them even though it floats over the window: reading
 * or editing it must not let go of the passage being worked on.
 */
/** Keys that move or extend a text selection, as Shift+arrows do without the mouse. */
const SELECTION_KEYS = new Set([
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
  'PageUp',
  'PageDown',
]);
const CONTROLS =
  'a, button, input, textarea, .docws-marker, .docws-marker-pop, .docws-bubble, .docws-block-editor';
/** A click on these does its own thing in a page, so it never opens a comment. */
const CLICK_SKIP = `${CONTROLS}, select, summary, label, video, audio, [role="button"], [contenteditable]`;

/**
 * True for a mouse-up on the backdrop: the margins and the space below the
 * prose, where there is no block and no control. Clicking there lets the
 * picked passage go, the way clicking beside a dialog dismisses it. A drag
 * that merely ended out there keeps its range.
 */
export function releasesSelection(target: EventTarget | null): boolean {
  const el = target instanceof Element ? target : null;
  if (!el || el.closest(`[data-block-index], ${CONTROLS}`)) return false;
  const native = window.getSelection();
  return !native || native.isCollapsed;
}

function blockIndexOf(node: Node | null, container: HTMLElement): number | null {
  const el = node instanceof Element ? node : node?.parentElement;
  const block = el?.closest<HTMLElement>('[data-block-index]');
  return block && container.contains(block) ? Number(block.dataset.blockIndex) : null;
}

export function DocumentViewer(props: DocumentViewerProps) {
  let containerRef: HTMLDivElement | undefined;
  let toolbarRef: HTMLSpanElement | undefined;
  const [picked, setPicked] = createSignal<{ index: number; handle?: HTMLElement | SVGElement }>();

  const selected = createMemo(() => {
    const s = props.selection;
    if (!s) return null;
    return { start: Math.min(s.start, s.end), end: Math.max(s.start, s.end) };
  });

  // Keep actions on a selected passage until explicitly used or dismissed.
  const hovered = createHeldSignal<number>(TOOLBAR_HOLD_MS);
  // While a comment is open its passage stays picked, but the toolbar follows
  // the hover so other blocks keep their actions; using one closes the comment.
  const toolbarIndex = () => {
    const range = selected();
    if (props.annotate && (props.composerOpen || !range)) return hovered.value();
    // Reading, the actions belong to the selected passage alone, comment open or not.
    if (!range) return null;
    // Keep actions at the initiating handle or the moving end of a native selection.
    const index = picked()?.index;
    if (index !== undefined && index >= range.start && index <= range.end) return index;
    return range.end;
  };
  /** The selected passage, when the toolbar is on one of its blocks. */
  const toolbarSelection = () => {
    const index = toolbarIndex();
    const range = selected();
    return index !== null && range && index >= range.start && index <= range.end
      ? range
      : undefined;
  };
  const toolbarBlock = (): HTMLElement | null => {
    const index = toolbarIndex();
    // The block being edited has its own buttons, and the toolbar would cover them.
    return index === null || index === props.editingBlock
      ? null
      : (containerRef?.querySelector<HTMLElement>(`[data-block-index="${index}"]`) ?? null);
  };
  function trackHover(e: MouseEvent) {
    // Solid delivers delegated events from the portalled toolbar and popover
    // here too; they are in the body, not the document, and not a block.
    if (!containerRef?.contains(e.target as Node)) return;
    const index = blockIndexOf(e.target as Node, containerRef);
    if (index === null) hovered.clear();
    else hovered.set(index);
  }

  const isPage = () => !!props.page;
  const annotating = () => props.selectable === true && props.annotate === true;
  const pageKey = () => props.renderKey.replace(/["\\]/g, '');
  // Every viewer scopes the page's CSS to itself, so two versions of a page
  // side by side (base and candidate) cannot style each other.
  // The toggle gutter costs the prose 28px of indent, so it is opened only for
  // a column that is actually showing toggles — a base column, or a proposal
  // taken whole, keeps its full width.
  const hasHunkToggles = createMemo(() => {
    const leads = props.hunkLeads;
    if (!leads) return false;
    return props.blocks.some((_, i) => leads(i).length > 0);
  });

  const pageCss = createMemo(() =>
    props.page ? scopePageCss(props.page.stylesheet, `[data-page="${pageKey()}"]`) : '',
  );

  createEffect(
    on(
      () => props.blocks,
      () => {
        const key = props.renderKey;
        queueMicrotask(() => renderMermaidIn(containerRef, key));
      },
    ),
  );

  createEffect(() => {
    const projectRoot = props.projectRoot;
    const documentPath = props.documentPath;
    if (!containerRef || !projectRoot || !documentPath) return;
    const read = (filePath: string) => invoke<string>(IPC.ReadImageFile, { filePath });
    onCleanup(watchLocalImages(containerRef, { projectRoot, documentPath, read }));
  });

  function emitRange(range: BlockRange | null) {
    if (!props.onSelect) return;
    if (!range || props.blocks.length === 0) {
      props.onSelect(null);
      return;
    }
    props.onSelect(selectionFromRange(props.blocks, range));
  }

  // A native text selection and the margin handle both scope the passage actions.
  function handleSelectionEnd(e: MouseEvent | KeyboardEvent) {
    if (!props.selectable || (props.composerOpen && props.selection) || !containerRef) return;
    if ((e.target as HTMLElement | null)?.closest(CONTROLS)) return;
    const native = window.getSelection();
    if (!native || native.isCollapsed || native.rangeCount === 0) return;
    const range = native.getRangeAt(0);
    const start = blockIndexOf(range.startContainer, containerRef);
    const end = blockIndexOf(range.endContainer, containerRef);
    if (start === null && end === null) return;
    // Scope whole blocks consistently for both short and multi-block selections.
    // Leave the native range intact so copying still works.
    const focus = blockIndexOf(native.focusNode, containerRef);
    setPicked(focus === null ? undefined : { index: focus });
    emitRange({ start: start ?? end ?? 0, end: end ?? start ?? 0 });
  }

  function selectPassage(index: number, e: MouseEvent | KeyboardEvent) {
    e.stopPropagation();
    if (props.composerOpen && props.selection) return;
    const handle = e.currentTarget;
    if (handle instanceof HTMLElement || handle instanceof SVGElement) setPicked({ index, handle });
    const [start, end] = sectionRange(props.blocks, index);
    emitRange({ start, end });
  }

  function editOnSecondPress(e: MouseEvent) {
    if (!props.selectable || !props.onEditBlock || !containerRef) return;
    if (e.button !== 0 || e.detail !== 2 || e.shiftKey || e.ctrlKey) return;
    if ((e.target as Element | null)?.closest(CLICK_SKIP)) return;
    const index = blockIndexOf(e.target as Node, containerRef);
    if (index === null) return;
    e.preventDefault();
    props.onEditBlock(index);
  }

  // Links never navigate the app window: web links go to the browser, anchors
  // scroll, and other files of the project open in the workspace.
  function handleClick(e: MouseEvent) {
    const anchorEl = (e.target as HTMLElement | null)?.closest<HTMLAnchorElement>('a[href]');
    if (!anchorEl || !containerRef?.contains(anchorEl)) return;
    e.preventDefault();
    const link = resolveDocumentLink(anchorEl.getAttribute('href') ?? '', props.documentPath ?? '');
    if (!link) return;
    if (link.kind === 'external') {
      const { url } = link;
      invoke(IPC.ShellOpenExternal, { url }).catch((err: unknown) => {
        warn('documents', `Could not open ${url}: ${errMessage(err)}`);
      });
    } else if (link.kind === 'anchor') {
      findAnchorTarget(containerRef, link.id)?.scrollIntoView({ block: 'start' });
    } else {
      props.onNavigate?.(link.path, link.anchor);
    }
  }

  return (
    <div
      ref={(el) => {
        containerRef = el;
      }}
      class="docws-content"
      classList={{
        'plan-markdown': !isPage(),
        'plan-markdown-dialog': !isPage(),
        'docws-page': isPage(),
        'docws-selectable': annotating(),
        'docws-hunk-gutter': hasHunkToggles(),
      }}
      onMouseDown={editOnSecondPress}
      onKeyDown={(e) => {
        // The toolbar is portalled, so tab from the picked handle into its first action.
        if (e.key !== 'Tab' || !toolbarSelection()) return;
        const handle = picked()?.handle;
        const actions = toolbarRef?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
        const first = actions?.[0];
        const last = actions?.[actions.length - 1];
        if (!handle || !first) return;
        if (!e.shiftKey && e.target === handle) {
          e.preventDefault();
          first.focus();
        } else if (e.shiftKey && e.target === first) {
          e.preventDefault();
          handle.focus();
        } else if (!e.shiftKey && e.target === last) {
          // Not prevented: the browser's Tab then moves on from the handle.
          handle.focus();
        }
      }}
      onMouseUp={handleSelectionEnd}
      onKeyUp={(e) => {
        if (SELECTION_KEYS.has(e.key)) handleSelectionEnd(e);
      }}
      onClick={handleClick}
      onMouseOver={trackHover}
      onMouseLeave={() => hovered.clear()}
    >
      <Show when={props.selectable && props.onAction}>
        <BlockActions
          floatingUiVisible={props.floatingUiVisible}
          anchor={toolbarBlock}
          compact={!toolbarSelection()}
          ref={(el) => (toolbarRef = el)}
          alignLeft={isPage()}
          onAction={(kind) => {
            const index = toolbarIndex();
            if (index === null) return;
            props.onAction?.(kind, index, toolbarSelection());
          }}
          // One block at a time, as E: a selection across blocks has no single source to edit.
          onEdit={
            annotating() &&
            props.onEditBlock &&
            (toolbarSelection()?.start ?? 0) === (toolbarSelection()?.end ?? 0)
              ? () => {
                  const index = toolbarIndex();
                  if (index !== null) props.onEditBlock?.(index);
                }
              : undefined
          }
          keepsComposer={() => !!props.composerOpen && !!toolbarSelection()}
          onPointer={(inside) => (inside ? hovered.hold() : hovered.clear())}
        />
      </Show>
      <Show when={props.page}>
        {(page) => (
          <>
            <style>{pageCss()}</style>
            <PageBlocks
              html={page().html}
              blocks={props.blocks}
              pageKey={pageKey()}
              selectable={annotating()}
              selected={selected()}
              changes={props.changes}
              scope={props.scope}
              blockMarker={props.blockMarker}
              hasMarker={props.hasMarker}
              onSelectPassage={selectPassage}
            />
          </>
        )}
      </Show>
      <For each={isPage() ? [] : props.blocks}>
        {(block, i) => {
          const change = () => props.changes?.[i()] ?? 'same';
          const isSelected = () => {
            const s = selected();
            return !!s && i() >= s.start && i() <= s.end;
          };
          const inScope = () => {
            const s = props.scope;
            return !!s && i() >= s.start && i() <= s.end;
          };
          return (
            <>
              <div
                class="doc-block"
                data-block-index={i()}
                hidden={props.visibleBlock?.(i()) === false}
                data-change={change()}
                classList={{
                  'is-declined': props.declined?.(i()) === true,
                  'is-selected': isSelected(),
                  'is-changed': change() === 'changed',
                  'is-added': change() === 'added',
                  'is-removed': change() === 'removed',
                  'is-scope': inScope() && change() === 'same',
                }}
              >
                <Show when={annotating() && props.editingBlock !== i()}>
                  <button
                    type="button"
                    class={block.headingLevel ? 'docws-section-btn' : 'docws-passage-btn'}
                    title={block.headingLevel ? 'Select this section' : 'Select this passage'}
                    aria-label={
                      block.headingLevel
                        ? `Select section ${block.headingText}`
                        : `Select passage ${i() + 1}`
                    }
                    onClick={(e) => selectPassage(i(), e)}
                  >
                    {block.headingLevel ? '§' : ''}
                  </button>
                </Show>
                <Show when={props.hunkLeads?.(i())?.length}>
                  <span
                    class="docws-hunk-toggles"
                    classList={{ 'has-scope-note': props.hunkLeads?.(i())?.some((h) => h.outside) }}
                  >
                    <Index each={props.hunkLeads?.(i())}>
                      {(hunk) => (
                        <label class="docws-hunk-toggle" title={hunk().label}>
                          <input
                            type="checkbox"
                            checked={hunk().accepted}
                            aria-label={
                              hunk().outside
                                ? `${hunk().label}. Outside selected passage`
                                : hunk().label
                            }
                            onChange={() => props.onToggleHunk?.(hunk().id)}
                          />
                          <Show when={hunk().outside}>
                            <span class="docws-hunk-scope">Outside selected passage</span>
                          </Show>
                        </label>
                      )}
                    </Index>
                  </span>
                </Show>
                {/* The marker sits in the block's margin, out of the prose:
                  it is not part of the passage, so clicking it must not toggle
                  the selection and the highlight stops at the text. */}
                {props.blockMarker?.(i())}
                <Show
                  when={props.editingBlock === i() && props.blockEditor}
                  fallback={
                    // eslint-disable-next-line solid/no-innerhtml -- block HTML is DOMPurify-sanitized markdown from a local file
                    <div innerHTML={block.html} />
                  }
                >
                  {(editor) => editor()()}
                </Show>
              </div>
            </>
          );
        }}
      </For>
    </div>
  );
}
