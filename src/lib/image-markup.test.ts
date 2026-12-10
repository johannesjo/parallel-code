import { describe, expect, it } from 'vitest';
import { arrowHead, isTooSmall, markupUnit } from './image-markup';

describe('markupUnit', () => {
  it('scales lines with the image and never goes below 2px', () => {
    expect(markupUnit(1920, 1080)).toBe(4);
    expect(markupUnit(200, 100)).toBe(2);
  });
});

describe('isTooSmall', () => {
  const red = '#ff2d55';
  it('drops a box or arrow from a press that barely moved', () => {
    const slip = { kind: 'box' as const, color: red, from: { x: 10, y: 10 }, to: { x: 12, y: 11 } };
    expect(isTooSmall(slip, 4)).toBe(true);
    expect(isTooSmall({ ...slip, kind: 'arrow', to: { x: 30, y: 10 } }, 4)).toBe(false);
  });

  it('keeps a pen click as a dot but drops blank text', () => {
    expect(isTooSmall({ kind: 'pen', color: red, points: [{ x: 1, y: 1 }] }, 4)).toBe(false);
    expect(isTooSmall({ kind: 'text', color: red, at: { x: 0, y: 0 }, text: '  ' }, 4)).toBe(true);
  });
});

describe('arrowHead', () => {
  it('puts both corners behind the tip, mirrored around the line', () => {
    // Pointing right along y = 0: corners sit left of the tip at ±length·sin(0.45).
    const [a, b] = arrowHead({ x: 0, y: 0 }, { x: 100, y: 0 }, 10);
    expect(a.x).toBeCloseTo(100 - 10 * 0.9004471, 4);
    expect(b.x).toBeCloseTo(a.x, 6);
    expect(a.y).toBeCloseTo(-4.3496553, 4);
    expect(b.y).toBeCloseTo(4.3496553, 4);
  });
});
