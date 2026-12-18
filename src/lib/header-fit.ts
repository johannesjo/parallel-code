/**
 * Spare width the title row needs before the branch bar joins it. Without it a
 * column sized right at the limit would flip the header between one row and two.
 */
export const ONE_ROW_SLACK = 24;

/**
 * Below this the branch bar's container queries (720px and under) shorten its
 * labels, so the width measured there is not the width it needs in the title row.
 */
export const ONE_ROW_MIN_WIDTH = 760;

export interface HeaderWidths {
  /** Width of the title row. */
  available: number;
  /** Width the title, the branch bar and the title actions need side by side. */
  needed: number;
}

/** Whether the branch bar fits in the title row. A header already in one row stays until it overflows. */
export function fitsOneRow(widths: HeaderWidths, wasOneRow: boolean): boolean {
  if (widths.available < ONE_ROW_MIN_WIDTH) return false;
  return widths.needed + (wasOneRow ? 0 : ONE_ROW_SLACK) <= widths.available;
}
