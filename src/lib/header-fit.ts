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

/**
 * Narrowest the title gets in one row, about 25 characters; the full title is
 * in its tooltip. Below this the header goes back to two rows.
 */
export const ONE_ROW_TITLE_MIN = 210;

/** Widest the branch name gets in one row, about 24 characters; matches `styles.css`. */
export const ONE_ROW_BRANCH_NAME_MAX = 176;

export interface HeaderWidths {
  /** Width of the title row. */
  available: number;
  /** Width the title at its narrowest, the branch bar and the title actions need side by side. */
  needed: number;
}

/** Whether the branch bar fits in the title row. A header already in one row stays until it overflows. */
export function fitsOneRow(widths: HeaderWidths, wasOneRow: boolean): boolean {
  if (widths.available < ONE_ROW_MIN_WIDTH) return false;
  return widths.needed + (wasOneRow ? 0 : ONE_ROW_SLACK) <= widths.available;
}
