import { describe, expect, it } from 'vitest';
import { columnShift } from './column-shift';

describe('columnShift', () => {
  it('keeps the text where it was when the panel takes room it can spare', () => {
    // 1400 wide body, panel takes 400: the column was centred in 1400, now in 1000.
    expect(columnShift({ bodyWidth: 1400, mainWidth: 1000, columnWidth: 800 })).toBe(84);
  });

  it('moves nothing without a panel', () => {
    expect(columnShift({ bodyWidth: 1000, mainWidth: 1000, columnWidth: 800 })).toBe(0);
  });

  it('settles for the middle of what is left when the column fills the pane', () => {
    expect(columnShift({ bodyWidth: 1100, mainWidth: 700, columnWidth: 700 })).toBe(0);
  });

  it('shifts only as far as the column fits', () => {
    // Half of the panel's 600 would be 300; the pane has (900 - 800) / 2 - 16 = 34 to spare.
    expect(columnShift({ bodyWidth: 1500, mainWidth: 900, columnWidth: 800 })).toBe(34);
  });
});
