import { For, createEffect, createMemo, createSignal, on, onCleanup, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import type { BlockChange, BlockRange, DocumentBlock } from './markdown-blocks';
import { placeMarkerAnchor } from './marker-place';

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
  selected: BlockRange | null;
  changes?: BlockChange[];
  scope?: BlockRange | null;
  blockMarker?: (index: number) => JSX.Element;
  /** Which blocks have a marker; only those get an anchor. */
  hasMarker?: (index: number) => boolean;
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
 * page's elements and annotation markers
 * go into anchors appended inside their block. Every one of those is out of
 * the page's flow, so nothing the app adds moves the page's own elements. The
 * passage toolbar is the viewer's, floating over the window, since a page's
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
    const anchorOf = new Map<Element, HTMLDivElement>();
    for (const index of indices) {
      const el = blockElement(index);
      if (!el) continue;
      const anchor = document.createElement('div');
      anchor.className = 'docws-marker-anchor';
      el.append(anchor);
      created.push({ index, el: anchor });
      anchorOf.set(el, anchor);
    }
    setAnchors(created);
    // A block that changes size has rewrapped its lines, so its text may end
    // somewhere else; the first report comes once the block is laid out.
    const observer = new ResizeObserver((entries) => {
      for (const { target } of entries) {
        const anchor = anchorOf.get(target);
        if (anchor) placeMarkerAnchor(target, anchor);
      }
    });
    anchorOf.forEach((_, el) => observer.observe(el));
    onCleanup(() => {
      observer.disconnect();
      created.forEach((a) => a.el.remove());
    });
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
