import { describe, expect, it } from 'vitest';
import { placeBeside } from './place';

const WINDOW = { width: 1000, height: 600 };
const POPUP = { width: 300, height: 200 };
const near = (left: number, top: number) => ({ left, top, width: 40, height: 40 });

describe('a popup beside what a visualization drew', () => {
  it('goes to its right, level with its top, 8px clear of it', () => {
    expect(placeBeside(near(100, 100), POPUP, WINDOW)).toEqual({ left: 148, top: 100 });
  });

  it('goes to its left when the right has no room for it', () => {
    // 848 + 300 runs past 1000 − 12; 800 − 8 − 300 = 492.
    expect(placeBeside(near(800, 100), POPUP, WINDOW)).toEqual({ left: 492, top: 100 });
  });

  it('stays 12px inside the window above and below', () => {
    expect(placeBeside(near(100, 500), POPUP, WINDOW).top).toBe(388);
    expect(placeBeside(near(100, -50), POPUP, WINDOW).top).toBe(12);
  });

  it('keeps to the left edge where neither side has room, or the window is too small', () => {
    expect(placeBeside(near(150, 100), POPUP, { width: 400, height: 600 }).left).toBe(12);
    expect(placeBeside(near(100, 100), { width: 500, height: 700 }, WINDOW)).toEqual({
      left: 148,
      top: 12,
    });
    expect(placeBeside(near(100, 100), POPUP, { width: 200, height: 150 })).toEqual({
      left: 12,
      top: 12,
    });
  });
});
