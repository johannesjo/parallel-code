import '../documents/tour/doc-tour.css';
import { createEffect, createSignal, on, onCleanup, onMount, type JSX } from 'solid-js';
import { EDGE } from '../documents/tour/create-tour-frame';
import {
  BALLOON_GAP,
  SPOT_PAD,
  chooseSide,
  leaderOf,
  placeBalloon,
  px,
  spotOf,
  type BalloonSide,
  type Box,
  type Leader,
  type Point,
  type Size,
} from '../documents/tour/placement';
import { TourSpotlight } from '../documents/tour/TourSpotlight';
import { createAnchorEffect } from '../lib/floating';

const CARD_WIDTH = 372;
/** What the diff leaves free on its right, so the card fits beside any line it explains. */
export const FOCUS_CARD_ROOM = CARD_WIDTH + BALLOON_GAP + SPOT_PAD + EDGE * 2;

/** A stop's lines, on the side of the diff they are numbered on. */
export interface FocusLines {
  filePath: string;
  line: number;
  endLine?: number;
  side: 'old' | 'new';
}

interface FocusFrame {
  pane: Box;
  spot: Box | null;
  side: BalloonSide;
  at: Point;
  leader: Leader | null;
}

/** The box around a stop's lines as the diff shows them now; null when it shows none of them. */
export function linesBox(scroller: HTMLElement, lines: FocusLines): Box | null {
  const last = lines.endLine ?? lines.line;
  const key = lines.side === 'old' ? 'oldLine' : 'newLine';
  const inStop = [
    ...scroller.querySelectorAll<HTMLElement>(
      `[data-file-path="${CSS.escape(lines.filePath)}"][data-${lines.side}-line]`,
    ),
  ].filter((el) => {
    const number = Number(el.dataset[key]);
    return number >= lines.line && number <= last;
  });
  const first = inStop[0]?.getBoundingClientRect();
  const end = inStop[inStop.length - 1]?.getBoundingClientRect();
  if (!first || !end) return null;
  return { left: first.left, top: first.top, right: first.right, bottom: end.bottom };
}

/**
 * Spotlight, card and leader line for a stop's lines in the diff pane: the
 * card beside the lines while they are in the pane, else waiting in its corner.
 */
export function focusFrame(pane: Box, lines: Box | null, card: Size): FocusFrame {
  const live = lines && spotOf(lines);
  const spot = live && live.bottom > pane.top && live.top < pane.bottom ? live : null;
  const area = {
    left: pane.left + EDGE,
    top: pane.top + EDGE,
    right: pane.right - EDGE,
    bottom: pane.bottom - EDGE,
  };
  const side = chooseSide(spot, card, area);
  const at = placeBalloon(spot, card, area, side);
  const box = { left: at.x, top: at.y, right: at.x + card.width, bottom: at.y + card.height };
  return { pane, spot, side, at, leader: spot ? leaderOf(box, spot, side) : null };
}

/**
 * The change tour over the diff: the rest of the diff dimmed, the stop's lines
 * lit, and the tour's card floating beside them. The diff stays scrollable and
 * clickable under it.
 */
export function ChangeTourFocus(props: {
  /** The diff pane the tour dims, card room included. */
  pane: HTMLElement;
  scroller: () => HTMLElement | undefined;
  lines: FocusLines | undefined;
  children: JSX.Element;
}) {
  let card: HTMLDivElement | undefined;
  const [frame, setFrame] = createSignal<FocusFrame>();

  function place(): void {
    const scroller = props.scroller();
    if (!card) return;
    // shortcut: finds the lines again on every scroll, as the doc tour does — keep
    // them per stop (re-found once the diff re-renders) if long diffs stutter.
    const lines = scroller && props.lines ? linesBox(scroller, props.lines) : null;
    const size = { width: card.offsetWidth, height: card.offsetHeight };
    setFrame(focusFrame(props.pane.getBoundingClientRect(), lines, size));
  }

  createAnchorEffect(() => true, place);
  onMount(() => {
    const observer = new ResizeObserver(() => place());
    if (card) observer.observe(card);
    observer.observe(props.pane);
    // The dialog slides in under a transform, which moves this fixed layer with it.
    window.addEventListener('animationend', place, true);
    onCleanup(() => {
      observer.disconnect();
      window.removeEventListener('animationend', place, true);
    });
  });
  // A new stop's lines render, and the diff scrolls to them, a frame or two later.
  createEffect(
    on(
      () => props.lines,
      () => {
        let settle = requestAnimationFrame(() => {
          settle = requestAnimationFrame(place);
        });
        onCleanup(() => cancelAnimationFrame(settle));
      },
    ),
  );

  return (
    <div class="doc-tour">
      <TourSpotlight frame={frame()} />
      <div
        ref={card}
        class="change-tour-balloon"
        data-side={frame()?.side ?? 'docked'}
        style={{
          width: px(CARD_WIDTH),
          // Unplaced it is out of sight, not hidden, so it can be measured.
          opacity: frame() ? undefined : '0',
          transform: `translate(${px(frame()?.at.x ?? 0)}, ${px(frame()?.at.y ?? 0)})`,
          'max-height': px(
            Math.max(200, (frame()?.pane.bottom ?? 0) - (frame()?.pane.top ?? 0) - EDGE * 2),
          ),
        }}
      >
        {props.children}
      </div>
    </div>
  );
}
