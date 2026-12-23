import { describe, expect, it } from 'vitest';
import { arrowHead, markupUnit, settle } from './image-markup';

describe('markupUnit', () => {
  it('scales lines with the image and never goes below 2px', () => {
    expect(markupUnit(1920, 1080)).toBe(4);
    expect(markupUnit(200, 100)).toBe(2);
  });
});

describe('settle', () => {
  const red = '#ff2d55';
  it('drops an arrow from a press that barely moved and keeps a real one', () => {
    const slip = {
      kind: 'arrow' as const,
      color: red,
      from: { x: 10, y: 10 },
      to: { x: 14, y: 12 },
    };
    expect(settle(slip, 4)).toBeUndefined();
    const arrow = { ...slip, to: { x: 40, y: 10 } };
    expect(settle(arrow, 4)).toBe(arrow);
  });

  it('turns a comment area that barely moved into a spot', () => {
    const note = { kind: 'note' as const, from: { x: 10, y: 10 }, to: { x: 13, y: 11 }, text: '' };
    expect(settle(note, 4)).toEqual({ ...note, to: { x: 10, y: 10 } });
    const area = { ...note, to: { x: 60, y: 40 } };
    expect(settle(area, 4)).toBe(area);
  });

  it('keeps a pen click as a dot', () => {
    const dot = { kind: 'pen' as const, color: red, points: [{ x: 1, y: 1 }] };
    expect(settle(dot, 4)).toBe(dot);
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
