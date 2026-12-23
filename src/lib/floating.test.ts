import { describe, expect, it } from 'vitest';
import { placeBelow, placeTooltip } from './floating';

const viewport = { width: 1000, height: 800 };

describe('placeBelow', () => {
  it('hangs the overlay flush under the anchor, right-aligned with it', () => {
    const place = placeBelow({ right: 700, bottom: 300 }, 400, viewport);
    expect(place.top).toBe(302);
    expect(place.right).toBe(300);
    expect(place.maxHeight).toBe(800 - 302 - 12);
  });

  it('keeps an anchor at the window edge from pushing the overlay off it', () => {
    // A marker in the margin can sit past the right edge of the window.
    expect(placeBelow({ right: 1010, bottom: 10 }, 400, viewport).right).toBe(12);
    // Near the left edge, right-alignment would run the overlay off the left.
    expect(placeBelow({ right: 100, bottom: 10 }, 400, viewport).right).toBe(1000 - 400 - 12);
  });

  it('leaves the overlay at least a little room when the anchor is near the bottom', () => {
    expect(placeBelow({ right: 500, bottom: 790 }, 400, viewport).maxHeight).toBe(120);
  });

  it('goes above an anchor near the bottom once it knows it would not fit below', () => {
    const anchor = { top: 700, right: 500, bottom: 720 };
    // Without a height there is nothing to compare, so the overlay stays below.
    expect(placeBelow(anchor, 400, viewport).top).toBe(722);
    const above = placeBelow(anchor, 400, viewport, 12, 300);
    expect(above.top).toBe(700 - 2 - 300);
    expect(above.maxHeight).toBe(700 - 2 - 12);
  });

  it('stays below while the overlay fits there, and when there is even less room above', () => {
    expect(placeBelow({ top: 100, right: 500, bottom: 120 }, 400, viewport, 12, 300).top).toBe(122);
    expect(placeBelow({ top: 40, right: 500, bottom: 760 }, 400, viewport, 12, 300).top).toBe(762);
  });

  it('pins a taller-than-the-room overlay to the top edge when flipped', () => {
    const place = placeBelow({ top: 500, right: 500, bottom: 780 }, 400, viewport, 12, 900);
    expect(place.top).toBe(12);
    expect(place.maxHeight).toBe(500 - 2 - 12);
  });
});

describe('placeTooltip', () => {
  const room = { left: 0, top: 0, right: 1000, bottom: 800 };
  const size = { width: 100, height: 30 };
  const box = (left: number, top: number, width: number, height: number) => ({
    left,
    top,
    right: left + width,
    bottom: top + height,
  });

  it('hangs centred under a control, wherever the pointer is on it', () => {
    const place = placeTooltip(box(400, 100, 40, 20), size, room, { x: 401, y: 119 });
    expect(place).toEqual({ left: 370, top: 126, maxHeight: 800 - 8 - 126 });
  });

  it('stays inside the window at its edges', () => {
    expect(placeTooltip(box(0, 100, 40, 20), size, room).left).toBe(8);
    expect(placeTooltip(box(960, 100, 40, 20), size, room).left).toBe(1000 - 8 - 100);
  });

  it('goes above a control that has no room for it below', () => {
    const place = placeTooltip(box(400, 770, 40, 20), size, room);
    expect(place.top).toBe(770 - 6 - 30);
    expect(place.maxHeight).toBe(770 - 6 - 8);
  });

  it('takes the side with more room when it fits on neither, and says how much there is', () => {
    const tall = { width: 100, height: 700 };
    expect(placeTooltip(box(400, 300, 40, 20), tall, room).maxHeight).toBe(800 - 8 - 326);
    expect(placeTooltip(box(400, 500, 40, 20), tall, room).maxHeight).toBe(500 - 6 - 8);
  });

  it('starts at the pointer on a row, below the row and the cursor', () => {
    const row = box(100, 200, 600, 24);
    expect(placeTooltip(row, size, room, { x: 300, y: 202 })).toMatchObject({
      left: 300,
      top: 230,
    });
    expect(placeTooltip(row, size, room, { x: 300, y: 222 })).toMatchObject({
      left: 300,
      top: 242,
    });
  });

  it('stays near the pointer on a card, above it at the foot of the window', () => {
    const card = box(100, 100, 280, 690);
    expect(placeTooltip(card, size, room, { x: 150, y: 300 })).toMatchObject({
      left: 150,
      top: 320,
    });
    expect(placeTooltip(card, size, room, { x: 150, y: 780 })).toMatchObject({
      left: 150,
      top: 744,
    });
  });

  it('starts at the beginning of a row for keyboard focus', () => {
    expect(placeTooltip(box(100, 200, 600, 24), size, room)).toMatchObject({ left: 100, top: 230 });
  });

  it('goes beside the menu that an item is in, level with the item', () => {
    const item = box(405, 200, 170, 24);
    const menu = box(400, 100, 180, 300);
    expect(placeTooltip(item, size, room, { x: 450, y: 210 }, menu)).toEqual({
      left: 586,
      top: 197,
      maxHeight: 784,
    });
  });

  it('goes to the other side of a menu at the edge of the window, and stays inside', () => {
    const item = box(815, 770, 170, 24);
    const menu = box(810, 500, 180, 298);
    const tall = { width: 300, height: 90 };
    expect(placeTooltip(item, tall, room, undefined, menu)).toMatchObject({
      left: 810 - 6 - 300,
      top: 800 - 8 - 90,
    });
  });

  it('goes below an item when neither side of its menu has room', () => {
    const item = box(100, 200, 800, 24);
    expect(placeTooltip(item, size, room, { x: 300, y: 202 }, item)).toMatchObject({
      left: 300,
      top: 230,
    });
  });

  it('keeps to the room it is given beside a browser preview', () => {
    const besidePreview = { ...room, right: 320 };
    expect(placeTooltip(box(290, 100, 20, 20), size, besidePreview).left).toBe(320 - 8 - 100);
    const abovePreview = { ...room, bottom: 240 };
    expect(placeTooltip(box(400, 200, 40, 20), size, abovePreview).top).toBe(200 - 6 - 30);
  });
});
