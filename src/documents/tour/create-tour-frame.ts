import { createEffect, createSignal, on, onCleanup, onMount, type Accessor } from 'solid-js';
import { createAnchorEffect } from '../../lib/floating';
import { prefersMotion } from '../../lib/reducedMotion';
import type { DocTour, Passage } from './create-doc-tour';
import { highlightPassage, passageBox, rangeOf } from './passage';
import {
  chooseSide,
  leaderOf,
  placeBalloon,
  scrollDuration,
  scrollTarget,
  spotOf,
  type BalloonSide,
  type Box,
  type Leader,
  type Point,
} from './placement';

/** Width of the route rail at the pane's right edge; the balloon keeps clear of it. */
export const RAIL_WIDTH = 36;
/** Air between the balloon and the edges of the pane. */
export const EDGE = 14;
/** A block up to this tall is lit whole around the words a stop quotes: about nine lines of prose. */
const ROOMY_BLOCK = 240;

/** Where everything on the tour layer sits right now, in viewport pixels. */
export interface TourFrame {
  /** The document pane: the only part of the window the tour dims. */
  pane: Box;
  /** The passage in the spotlight; null when there is none or it is scrolled out of the pane. */
  spot: Box | null;
  side: BalloonSide;
  at: Point;
  leader: Leader | null;
  /** The part of the document in view, as shares of its length. */
  view: { top: number; height: number };
}

/** The document pane on screen. Client size leaves out the pane's own scrollbar, which the rail sits beside. */
export function paneOf(scroller: HTMLElement): Box {
  const rect = scroller.getBoundingClientRect();
  return {
    left: rect.left,
    top: rect.top,
    right: rect.left + scroller.clientWidth,
    bottom: rect.top + scroller.clientHeight,
  };
}

export function viewOf(scroller: HTMLElement): TourFrame['view'] {
  const length = scroller.scrollHeight || 1;
  return { top: scroller.scrollTop / length, height: scroller.clientHeight / length };
}

export interface TourFrameOptions {
  tour: () => DocTour;
  scroller: () => HTMLElement | undefined;
  balloon: () => HTMLElement | undefined;
  blockElement: (index: number) => HTMLElement | null;
}

/**
 * Keeps the spotlight, the balloon and the leader line on the passage the tour
 * points at, and brings the document up to it. Lives as long as the layer that
 * creates it.
 */
export function createTourFrame(options: TourFrameOptions): {
  frame: Accessor<TourFrame | undefined>;
  travel: () => void;
} {
  const [frame, setFrame] = createSignal<TourFrame>();
  let quoted: { passage: Passage; range: Range | null } | undefined;
  let highlighted: Range | null = null;
  /** Scroll position a travel is heading for; undefined at rest. */
  let travelTo: number | undefined;
  /** Where the last travel left the page, or is taking it; the reader may have scrolled on since. */
  let parked: number | undefined;
  let run = 0;

  /** The quoted words on the page; found again when the viewer re-rendered them away. */
  function rangeFor(passage: Passage): Range | null {
    if (!passage.span) return null;
    const kept = quoted?.passage === passage ? quoted.range : null;
    if (kept?.startContainer.isConnected && kept.endContainer.isConnected) return kept;
    const range = rangeOf(passage.span, options.blockElement, options.tour().texts());
    quoted = { passage, range };
    return range;
  }

  function measureSpot(): Box | null {
    const passage = options.tour().target();
    const block = passage && options.blockElement(passage.block);
    const range = passage && block ? rangeFor(passage) : null;
    if (range !== highlighted) highlightPassage((highlighted = range));
    return block ? spotOf(passageBox(block, range, ROOMY_BLOCK)) : null;
  }

  function geometry() {
    const scroller = options.scroller();
    const balloon = options.balloon();
    if (!scroller || !balloon) return null;
    const pane = paneOf(scroller);
    const area = {
      left: pane.left + EDGE,
      top: pane.top + EDGE,
      right: pane.right - RAIL_WIDTH - EDGE,
      bottom: pane.bottom - EDGE,
    };
    const size = { width: balloon.offsetWidth, height: balloon.offsetHeight };
    return { scroller, pane, area, size };
  }

  function place(): void {
    const g = geometry();
    if (!g) return;
    const live = measureSpot();
    // Mid-travel the balloon already sits where the passage will come to rest,
    // so it can be read while the document moves under it.
    const ahead = travelTo === undefined ? 0 : travelTo - g.scroller.scrollTop;
    const rest = live && { ...live, top: live.top - ahead, bottom: live.bottom - ahead };
    const side = chooseSide(rest, g.size, g.area);
    const at = placeBalloon(rest, g.size, g.area, side);
    const box = { left: at.x, top: at.y, right: at.x + g.size.width, bottom: at.y + g.size.height };
    const spot = live && live.bottom > g.pane.top && live.top < g.pane.bottom ? live : null;
    setFrame({
      pane: g.pane,
      spot,
      side,
      at: { x: Math.round(at.x), y: Math.round(at.y) },
      leader: spot && ahead === 0 ? leaderOf(box, spot, side) : null,
      view: viewOf(g.scroller),
    });
  }

  function glide(scroller: HTMLElement, to: number): void {
    const from = scroller.scrollTop;
    const id = (run += 1);
    const duration = scrollDuration(to - from);
    const start = performance.now();
    travelTo = to;
    const step = (now: number): void => {
      if (id !== run) return;
      const t = Math.min(1, (now - start) / duration);
      scroller.scrollTop = from + (to - from) * (1 - (1 - t) ** 3);
      if (t < 1) {
        requestAnimationFrame(step);
        return;
      }
      travelTo = undefined;
      place();
    };
    requestAnimationFrame(step);
  }

  function halt(): void {
    run += 1;
    travelTo = undefined;
  }

  /** Brings the passage on show to where the balloon fits beside or under it. */
  function travel(): void {
    halt();
    const g = geometry();
    const spot = measureSpot();
    const inView =
      g && spot && spot.top >= g.area.top && spot.bottom <= g.area.bottom
        ? chooseSide(spot, g.size, g.area) !== 'docked'
        : false;
    if (g && spot && !inView) {
      const end = Math.max(0, g.scroller.scrollHeight - g.scroller.clientHeight);
      const to = scrollTarget(spot, g, { top: g.scroller.scrollTop, end });
      if (prefersMotion() && Math.abs(to - g.scroller.scrollTop) >= 2) glide(g.scroller, to);
      else g.scroller.scrollTop = to;
    }
    parked = travelTo ?? g?.scroller.scrollTop;
    place();
  }

  /**
   * The balloon changed size, as it does a moment into every stop when its text
   * is rendered: what fitted beside the passage may not any more. While the page
   * is where the tour left it, the tour makes room again as for a new stop. Once
   * the reader has scrolled, the page is theirs and only the balloon moves.
   */
  function refit(): void {
    const top = options.scroller()?.scrollTop;
    const untouched = top !== undefined && parked !== undefined && Math.abs(top - parked) < 1;
    if (untouched || travelTo !== undefined) travel();
    else place();
  }

  createAnchorEffect(() => true, place);
  // A new card on the same passage travels too: a taller balloon may need the room.
  const shown = () =>
    [options.tour().target(), options.tour().controller.currentNode()?.id] as const;
  createEffect(on(shown, travel));

  onMount(() => {
    const scroller = options.scroller();
    const balloon = options.balloon();
    if (!scroller || !balloon) return;
    // The balloon grows and shrinks with what it says. The document does too,
    // without a scroll: an image loads, a diagram renders, a detail opens.
    const fit = new ResizeObserver(refit);
    fit.observe(balloon);
    const observer = new ResizeObserver(place);
    observer.observe(scroller);
    if (scroller.firstElementChild) observer.observe(scroller.firstElementChild);
    // The reader's own scrolling wins over a travel still under way, by wheel or scrollbar.
    const takeOver = (): void => {
      if (travelTo === undefined) return;
      halt();
      place();
    };
    scroller.addEventListener('wheel', takeOver, { passive: true });
    scroller.addEventListener('pointerdown', takeOver, { passive: true });
    onCleanup(() => {
      fit.disconnect();
      observer.disconnect();
      scroller.removeEventListener('wheel', takeOver);
      scroller.removeEventListener('pointerdown', takeOver);
    });
  });
  onCleanup(() => {
    halt();
    highlightPassage(null);
  });

  return { frame, travel };
}
