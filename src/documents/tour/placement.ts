/**
 * Geometry of the tour layer: where the balloon sits relative to the passage
 * it explains, how the leader line runs between them, and how far the document
 * scrolls to bring a passage up. All in viewport pixels, no DOM.
 */

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

/** Beside the passage when there is room, else below or above, else over the corner. */
export type BalloonSide = 'right' | 'left' | 'below' | 'above' | 'docked';

/** Air between a passage and the edge of its spotlight. */
export const SPOT_PAD = 8;
/** Air between spotlight and balloon; the leader line crosses it. */
export const BALLOON_GAP = 30;

/** A length in pixels, as inline styles take it. */
export const px = (value: number): string => `${value}px`;

const clamp = (value: number, min: number, max: number): number =>
  Math.min(Math.max(value, min), Math.max(min, max));

/** The passage's box grown by the spotlight's padding. */
export function spotOf(passage: Box): Box {
  return {
    left: passage.left - SPOT_PAD,
    top: passage.top - SPOT_PAD,
    right: passage.right + SPOT_PAD,
    bottom: passage.bottom + SPOT_PAD,
  };
}

/**
 * What the spotlight frames: the whole block around the quoted words while
 * that stays a short read (`roomy` pixels at most), else the lines the words
 * are on, across the block's width. Either way no line of text is cut through.
 */
export function frameOf(block: Box, quoted: Box | null, roomy: number): Box {
  if (!quoted) return block;
  const inside = quoted.top >= block.top - 1 && quoted.bottom <= block.bottom + 1;
  if (inside && block.bottom - block.top <= roomy) return block;
  return { left: block.left, right: block.right, top: quoted.top, bottom: quoted.bottom };
}

export function chooseSide(spot: Box | null, size: Size, area: Box): BalloonSide {
  if (!spot || spot.bottom <= area.top || spot.top >= area.bottom) return 'docked';
  const fits: Record<Exclude<BalloonSide, 'docked'>, boolean> = {
    right: area.right - spot.right - BALLOON_GAP >= size.width,
    left: spot.left - area.left - BALLOON_GAP >= size.width,
    below: area.bottom - spot.bottom - BALLOON_GAP >= size.height,
    above: spot.top - area.top - BALLOON_GAP >= size.height,
  };
  const order = ['right', 'left', 'below', 'above'] as const;
  return order.find((side) => fits[side]) ?? 'docked';
}

/** Top-left corner of the balloon. Docked, it waits in the area's bottom corner. */
export function placeBalloon(spot: Box | null, size: Size, area: Box, side: BalloonSide): Point {
  if (!spot || side === 'docked') {
    // A balloon bigger than the area keeps the corner it is read from inside.
    return {
      x: Math.max(area.left, area.right - size.width),
      y: Math.max(area.top, area.bottom - size.height),
    };
  }
  const y = clamp(spot.top, area.top, area.bottom - size.height);
  const x = clamp(spot.left + 24, area.left, area.right - size.width);
  if (side === 'right') return { x: spot.right + BALLOON_GAP, y };
  if (side === 'left') return { x: spot.left - BALLOON_GAP - size.width, y };
  if (side === 'below') return { x, y: spot.bottom + BALLOON_GAP };
  return { x, y: spot.top - BALLOON_GAP - size.height };
}

export interface Leader {
  /** SVG path from the balloon to the edge of the spotlight. */
  path: string;
  /** Where the line meets the spotlight. */
  end: Point;
}

/** The line tying balloon to passage; none when the balloon is docked. */
export function leaderOf(balloon: Box, spot: Box, side: BalloonSide): Leader | null {
  if (side === 'docked') return null;
  if (side === 'right' || side === 'left') {
    const a = { x: side === 'right' ? balloon.left : balloon.right, y: balloon.top + 34 };
    const b = {
      x: side === 'right' ? spot.right : spot.left,
      y: clamp(a.y, spot.top + 12, spot.bottom - 12),
    };
    const bend = (b.x - a.x) / 2;
    return {
      path: `M ${a.x} ${a.y} C ${a.x + bend} ${a.y} ${b.x - bend} ${b.y} ${b.x} ${b.y}`,
      end: b,
    };
  }
  const a = { x: balloon.left + 40, y: side === 'below' ? balloon.top : balloon.bottom };
  const b = {
    x: clamp(a.x, spot.left + 16, spot.right - 16),
    y: side === 'below' ? spot.bottom : spot.top,
  };
  const bend = (b.y - a.y) / 2;
  return {
    path: `M ${a.x} ${a.y} C ${a.x} ${a.y + bend} ${b.x} ${b.y - bend} ${b.x} ${b.y}`,
    end: b,
  };
}

/**
 * How far the document scrolls so the passage ends up near the top of the
 * area, with room for the balloon under it. Positive scrolls down.
 */
export function scrollDelta(spot: Box, balloonHeight: number, area: Box): number {
  const viewport = area.bottom - area.top;
  const needed = spot.bottom - spot.top + BALLOON_GAP + balloonHeight;
  const lead = clamp((viewport - needed) / 2, 16, viewport * 0.25);
  return spot.top - area.top - lead;
}

/**
 * Where the document scrolls to for a passage: near the top of the area, the
 * balloon under it. Where the document ends too soon for that, only as far
 * back as lets the balloon sit above the passage instead of over it.
 */
export function scrollTarget(
  spot: Box,
  room: { size: Size; area: Box },
  scroll: { top: number; end: number },
): number {
  const { size, area } = room;
  const sideAt = (to: number): BalloonSide => {
    const by = scroll.top - to;
    return chooseSide({ ...spot, top: spot.top + by, bottom: spot.bottom + by }, size, area);
  };
  const under = clamp(scroll.top + scrollDelta(spot, size.height, area), 0, scroll.end);
  if (sideAt(under) !== 'docked') return under;
  const roomAbove = area.top + size.height + BALLOON_GAP;
  const over = clamp(scroll.top + spot.top - roomAbove, 0, scroll.end);
  return sideAt(over) === 'docked' ? under : over;
}

/** Scroll time for a distance: long enough to follow, never something to wait on. */
export function scrollDuration(distance: number): number {
  return clamp(140 + Math.abs(distance) * 0.08, 180, 250);
}

/**
 * Tops of the route rail's pins, from each stop's place in the document
 * (0 at its start, 1 at its end). Neighbouring pins keep `spacing` apart so
 * stops close together stay clickable, and none is pushed past the rail's
 * end; a stop without a passage follows the one before it.
 */
export function railTops(
  fractions: readonly (number | null)[],
  height: number,
  spacing: number,
): number[] {
  let floor = 0;
  const tops = fractions.map((fraction) => {
    const top = Math.max(fraction === null ? floor : fraction * height, floor);
    floor = top + spacing;
    return top;
  });
  let ceiling = height;
  for (let index = tops.length - 1; index >= 0; index -= 1) {
    tops[index] = Math.min(tops[index], ceiling);
    ceiling = tops[index] - spacing;
  }
  return tops;
}
