/** Room kept between the shifted column and the pane's edge. */
const GUTTER = 16;

/**
 * How far to move the text column right so that opening the side panel does
 * not move the text: the column stays where it was when it was centred in the
 * whole workspace (half of what the panel takes), as far as it fits. Where it
 * would not fit, it settles for the middle of what is left.
 */
export function columnShift(sizes: {
  /** The workspace body, panel included. */
  bodyWidth: number;
  /** The pane the text sits in. */
  mainWidth: number;
  /** The text column's own width on screen. */
  columnWidth: number;
}): number {
  const taken = Math.max(0, sizes.bodyWidth - sizes.mainWidth);
  const room = Math.max(0, (sizes.mainWidth - sizes.columnWidth) / 2 - GUTTER);
  return Math.round(Math.min(taken / 2, room));
}
