import { describe, expect, it } from 'vitest';
import { fitsOneRow } from './header-fit';

describe('fitsOneRow', () => {
  it('joins the rows once the content fits with room to spare', () => {
    expect(fitsOneRow({ available: 1200, needed: 1176 }, false)).toBe(true);
  });

  it('keeps two rows while the content only just fits', () => {
    expect(fitsOneRow({ available: 1200, needed: 1177 }, false)).toBe(false);
    expect(fitsOneRow({ available: 1200, needed: 1200 }, false)).toBe(false);
  });

  it('stays in one row until the content overflows', () => {
    expect(fitsOneRow({ available: 1200, needed: 1200 }, true)).toBe(true);
    expect(fitsOneRow({ available: 1200, needed: 1201 }, true)).toBe(false);
  });

  it('never joins the rows in a column narrow enough to shorten the branch bar', () => {
    expect(fitsOneRow({ available: 759, needed: 300 }, false)).toBe(false);
    expect(fitsOneRow({ available: 759, needed: 300 }, true)).toBe(false);
    expect(fitsOneRow({ available: 760, needed: 300 }, false)).toBe(true);
  });
});
