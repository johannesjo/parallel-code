import { For, createEffect, createMemo, createSignal, on, onCleanup, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import type { BlockChange, BlockRange, DocumentBlock } from './markdown-blocks';

/** A whole HTML page ready to show: its body markup with blocks marked, and its CSS. */
export interface PageRender {
  stylesheet: string;
  html: string;
}

interface PageBlocksProps {
  html: string;
  blocks: DocumentBlock[];
  /** Scope root of the page's CSS; the viewer's stylesheet targets it. */
  pageKey: string;
  selectable?: boolean;
  selected: BlockRange | null;
  changes?: BlockChange[];
  scope?: BlockRange | null;
  blockMarker?: (index: number) => JSX.Element;
  /** Which blocks have a marker; only those get an anchor. */
  hasMarker?: (index: number) => boolean;
  onSelectPassage: (index: number, e: MouseEvent | KeyboardEvent) => void;
}

/** Where a block's marker is rendered: a hook appended inside the block. */
interface MarkerAnchor {
  index: number;
  el: HTMLDivElement;
}

function inRange(range: BlockRange | null | undefined, index: number): boolean {
  return !!range && index >= range.start && index <= range.end;
}

/**
 * Renders a page's markup as one piece so its own layout and stylesheet hold,
 * and works on the blocks marked inside it by hand: marks are classes on the
 * page's elements, § buttons are appended to headings, and annotation markers
 * go into anchors appended inside their block. Every one of those is out of
 * the page's flow, so nothing the app adds moves the page's own elements. The
 * hover toolbar is the viewer's, floating over the window, since a page's
 * elements may clip their overflow.
 */
export function PageBlocks(props: PageBlocksProps) {
  const [body, setBody] = createSignal<HTMLDivElement>();
  const [anchors, setAnchors] = createSignal<MarkerAnchor[]>([]);

  const blockElement = (index: number) =>
    body()?.querySelector<HTMLElement>(`[data-block-index="${index}"]`) ?? null;

  // Every effect depends on `props.html` so it runs again once new markup is in place.
  createEffect(
    on([() => props.html, () => props.selected, () => props.changes, () => props.scope], () => {
      const root = body();
      if (!root) return;
      for (const el of root.querySelectorAll<HTMLElement>('[data-block-index]')) {
        const index = Number(el.dataset.blockIndex);
        const change = props.changes?.[index] ?? 'same';
        el.dataset.change = change;
        el.classList.toggle('is-selected', inRange(props.selected, index));
        el.classList.toggle('is-changed', change === 'changed');
        el.classList.toggle('is-added', change === 'added');
        el.classList.toggle('is-removed', change === 'removed');
        el.classList.toggle('is-scope', inRange(props.scope, index) && change === 'same');
      }
    }),
  );

  createEffect(() => {
    if (!props.html || !props.selectable) return;
    const buttons: HTMLButtonElement[] = [];
    for (const block of props.blocks) {
      const el = blockElement(block.index);
      if (
        !el ||
        el.closest(
          'a, button, input, select, textarea, summary, label, audio, video, [contenteditable], [role="button"], [role="link"]',
        )
      )
        continue;
      if (
        !el.matches(
          'p, div, span, section, article, aside, blockquote, pre, figure, h1, h2, h3, h4, h5, h6, header, footer, nav, main, address, hgroup, center, form, fieldset',
        )
      ) {
        // Lists, tables and replaced elements cannot host a margin button.
        // Keep their semantics and children; only Enter on the block itself picks it.
        const tabIndex = el.getAttribute('tabindex');
        const shortcuts = el.getAttribute('aria-keyshortcuts');
        el.tabIndex = 0;
        el.setAttribute('aria-keyshortcuts', [shortcuts, 'Enter'].filter(Boolean).join(' '));
        const select = (e: KeyboardEvent) => {
          if (
            e.target !== el ||
            e.key !== 'Enter' ||
            e.repeat ||
            e.altKey ||
            e.ctrlKey ||
            e.metaKey ||
            e.shiftKey
          )
            return;
          e.preventDefault();
          props.onSelectPassage(block.index, e);
        };
        el.addEventListener('keydown', select);
        onCleanup(() => {
          el.removeEventListener('keydown', select);
          if (tabIndex === null) el.removeAttribute('tabindex');
          else el.setAttribute('tabindex', tabIndex);
          if (shortcuts === null) el.removeAttribute('aria-keyshortcuts');
          else el.setAttribute('aria-keyshortcuts', shortcuts);
        });
        continue;
      }
      const button = document.createElement('button');
      button.type = 'button';
      button.className = block.headingLevel ? 'docws-section-btn' : 'docws-passage-btn';
      button.title = block.headingLevel ? 'Select this section' : 'Select this passage';
      button.setAttribute(
        'aria-label',
        block.headingLevel
          ? `Select section ${block.headingText}`
          : `Select passage ${block.index + 1}`,
      );
      if (block.headingLevel) button.textContent = '§';
      button.onclick = (e) => props.onSelectPassage(block.index, e);
      el.append(button);
      buttons.push(button);
    }
    onCleanup(() => buttons.forEach((button) => button.remove()));
  });

  // Which blocks carry a marker. The notes themselves change far more often
  // than this set, and rebuilding the anchors on every edit would tear down
  // the popover being edited; the markers inside the anchors update on their own.
  const marked = createMemo(
    () => {
      const wants = props.hasMarker;
      if (!wants) return [];
      return props.blocks.filter((block) => wants(block.index)).map((block) => block.index);
    },
    [] as number[],
    { equals: (a, b) => a.length === b.length && a.every((index, i) => index === b[i]) },
  );

  createEffect(() => {
    const indices = marked();
    if (!props.html || !body() || indices.length === 0) {
      setAnchors([]);
      return;
    }
    const created: MarkerAnchor[] = [];
    for (const index of indices) {
      const el = blockElement(index);
      if (!el) continue;
      const anchor = document.createElement('div');
      anchor.className = 'docws-marker-anchor';
      el.append(anchor);
      created.push({ index, el: anchor });
    }
    setAnchors(created);
    onCleanup(() => created.forEach((a) => a.el.remove()));
  });

  return (
    <>
      {/* The page's CSS reaches the body but never this frame around it. */}
      <div class="docws-page-frame">
        <div
          class="docws-page-body"
          data-page={props.pageKey}
          ref={setBody}
          // eslint-disable-next-line solid/no-innerhtml -- page markup is DOMPurify-sanitized HTML from a local file
          innerHTML={props.html}
        />
      </div>
      <For each={anchors()}>
        {(anchor) => <Portal mount={anchor.el}>{props.blockMarker?.(anchor.index)}</Portal>}
      </For>
    </>
  );
}
