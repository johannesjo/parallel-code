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
import { blockRangeText, nearestHeading } from './markdown-blocks';
import { PageBlocks, type PageRender } from './PageBlocks';
import type { DocumentSelection } from './store';
import { renderMermaidIn } from '../lib/mermaid';
import { findAnchorTarget, resolveDocumentLink } from './links';
import { readImageFile, watchLocalImages } from './local-images';
import { BlockActions, type BlockActionKind } from './BlockActions';
import { createHeldSignal } from '../lib/floating';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { errMessage, warn } from '../lib/log';

interface DocumentViewerProps {
  /** Portalled controls must follow their owning panel’s visibility. */
  floatingUiVisible?: boolean;
  blocks: DocumentBlock[];
  /** Reports text selections and offers the passage actions on them. */
  selectable?: boolean;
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
  /** A passage action was used: pick the passage and open the comment or question box. */
  onAction?: (action: BlockActionKind, index: number, range?: BlockRange) => void;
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
const CONTROLS = 'a, button, input, textarea, .docws-marker, .docws-marker-pop, .docws-bubble';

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

/** How long a page's bar outlasts the pointer leaving its block: the beat to reach the bar. */
const TOOLBAR_HOLD_MS = 100;

function blockIndexOf(node: Node | null, container: HTMLElement): number | null {
  const el = node instanceof Element ? node : node?.parentElement;
  const block = el?.closest<HTMLElement>('[data-block-index]');
  return block && container.contains(block) ? Number(block.dataset.blockIndex) : null;
}

export function DocumentViewer(props: DocumentViewerProps) {
  let containerRef: HTMLDivElement | undefined;
  const [picked, setPicked] = createSignal<{ index: number; range: Range }>();

  const selected = createMemo(() => {
    const s = props.selection;
    if (!s) return null;
    return { start: Math.min(s.start, s.end), end: Math.max(s.start, s.end) };
  });

  // A page offers the actions on the block under the pointer too: the page is
  // read, not edited, so there is no editor bar to follow the pointer.
  const hovered = createHeldSignal<number>(TOOLBAR_HOLD_MS);
  // Where the pointer last was: a block's index, beside the hovered block, or
  // elsewhere. Acting on changes only keeps a pending clear from restarting.
  let zone: number | 'beside' | 'away' | undefined;
  /** The bar stands in the margin beside its block: crossing it, level with the block, keeps it. */
  const besideHovered = (y: number) => {
    const index = hovered.value();
    if (index === null) return false;
    const block = containerRef?.querySelector(`[data-block-index="${index}"]`);
    if (!block) return false;
    const { top, bottom } = block.getBoundingClientRect();
    return y >= top && y <= bottom;
  };
  function trackHover(e: MouseEvent) {
    // A drag is making a selection, whose own bar comes when it ends.
    if (!props.page || !props.selectable || e.buttons || !containerRef) return;
    // On the bar, its own enter and leave hold it: past a block shorter than
    // itself, the pointer is no longer level with the block.
    if (e.target instanceof Element && e.target.closest('.docws-block-actions')) return;
    const index = blockIndexOf(e.target instanceof Node ? e.target : null, containerRef);
    const next = index ?? (besideHovered(e.clientY) ? 'beside' : 'away');
    if (next === zone) return;
    zone = next;
    if (typeof next === 'number') hovered.set(next);
    else if (next === 'beside') hovered.hold();
    else hovered.clear();
  }
  const leaveHover = () => {
    zone = undefined;
    hovered.clear();
  };
  // The actions belong to the selected passage, comment open or not, and stay
  // until used or dismissed; without one, to a page's block under the pointer.
  const toolbarIndex = () => {
    const range = selected();
    if (!range) return hovered.value();
    // Keep actions at the moving end of a native selection.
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
    return index === null
      ? null
      : (containerRef?.querySelector<HTMLElement>(`[data-block-index="${index}"]`) ?? null);
  };
  const isPage = () => !!props.page;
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
    onCleanup(watchLocalImages(containerRef, { projectRoot, documentPath, read: readImageFile }));
  });

  function emitRange(range: BlockRange | null) {
    if (!props.onSelect) return;
    if (!range || props.blocks.length === 0) {
      props.onSelect(null);
      return;
    }
    props.onSelect(selectionFromRange(props.blocks, range));
  }

  // A native text selection scopes the passage actions.
  function handleSelectionEnd(e: MouseEvent | KeyboardEvent) {
    if (!props.selectable || (props.composerOpen && props.selection) || !containerRef) return;
    if ((e.target as HTMLElement | null)?.closest(CONTROLS)) return;
    const native = window.getSelection();
    if (!native || native.isCollapsed || native.rangeCount === 0) return;
    const range = native.getRangeAt(0);
    const start = blockIndexOf(range.startContainer, containerRef);
    let end = blockIndexOf(range.endContainer, containerRef);
    if (start === null && end === null) return;
    // A triple click can end inside the first text node of the following
    // block. Count it only if the range actually includes some of its text.
    if (start !== null && end !== null && end > start) {
      const last = containerRef.querySelector(`[data-block-index="${end}"]`);
      if (last) {
        const prefix = range.cloneRange();
        prefix.setStart(last, 0);
        if (!prefix.toString().trim()) end--;
      }
    }
    // Scope whole blocks consistently for both short and multi-block selections.
    // Leave the native range intact so copying still works.
    const focus = blockIndexOf(native.focusNode, containerRef);
    setPicked(focus === null ? undefined : { index: focus, range });
    emitRange({ start: start ?? end ?? 0, end: end ?? start ?? 0 });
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
        'docws-hover-actions': isPage() && !!props.selectable && !!props.onAction,
        'docws-hunk-gutter': hasHunkToggles(),
      }}
      onMouseUp={handleSelectionEnd}
      onMouseOver={trackHover}
      onMouseMove={trackHover}
      onMouseLeave={leaveHover}
      onKeyUp={(e) => {
        if (SELECTION_KEYS.has(e.key)) handleSelectionEnd(e);
      }}
      onClick={handleClick}
    >
      <Show when={props.selectable && props.onAction}>
        <BlockActions
          floatingUiVisible={props.floatingUiVisible}
          anchor={toolbarBlock}
          selectionRect={() => {
            const range = picked()?.range;
            if (range && !range.collapsed && containerRef?.contains(range.commonAncestorContainer))
              return range.getBoundingClientRect();
          }}
          inMargin={isPage()}
          onAction={(kind) => {
            const index = toolbarIndex();
            if (index === null) return;
            props.onAction?.(kind, index, toolbarSelection());
          }}
          keepsComposer={() => !!props.composerOpen && !!toolbarSelection()}
          onPointer={(inside) => (inside ? hovered.hold() : leaveHover())}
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
              selected={selected()}
              changes={props.changes}
              scope={props.scope}
              blockMarker={props.blockMarker}
              hasMarker={props.hasMarker}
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
                {/* eslint-disable-next-line solid/no-innerhtml -- block HTML is DOMPurify-sanitized markdown from a local file */}
                <div innerHTML={block.html} />
              </div>
            </>
          );
        }}
      </For>
    </div>
  );
}
