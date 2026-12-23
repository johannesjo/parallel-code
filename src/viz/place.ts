import type { VizRect } from './types';

interface Size {
  width: number;
  height: number;
}

/** Between a popup and what it belongs to. */
const GAP = 8;
/** Between a popup and the edges of the window it is in. */
const EDGE = 12;

/**
 * Where a popup of `size` goes beside `near`, something a visualization drew,
 * inside `bounds`: to its right where there is room, else to its left, level
 * with its top, as the Board's question popup sits beside its card. Kept
 * inside the bounds either way; with no room beside it, it covers `near`.
 *
 * Keep in step with `place` in electron/shared/viz-ui-kit.ts, which places a
 * page's own panels the same way inside its frame.
 */
export function placeBeside(
  near: VizRect,
  size: Size,
  bounds: Size,
): { left: number; top: number } {
  const right = near.left + near.width + GAP;
  const left = right + size.width <= bounds.width - EDGE ? right : near.left - GAP - size.width;
  const inside = (value: number, length: number, room: number) =>
    Math.max(EDGE, Math.min(value, room - length - EDGE));
  return {
    left: inside(left, size.width, bounds.width),
    top: inside(near.top, size.height, bounds.height),
  };
}
