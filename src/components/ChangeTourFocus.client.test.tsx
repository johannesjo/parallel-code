import { describe, expect, it } from 'vitest';
import { FOCUS_CARD_ROOM, focusFrame, linesBox } from './ChangeTourFocus';

const pane = { left: 0, top: 100, right: 1400, bottom: 900 };
const card = { width: 372, height: 400 };

describe('the change tour over the diff', () => {
  it('puts the card beside the stop’s lines, level with their top, tied by a line', () => {
    // The lines run to where the diff leaves room for the card.
    const lines = { left: 0, top: 300, right: 1400 - FOCUS_CARD_ROOM, bottom: 340 };

    const frame = focusFrame(pane, lines, card);

    // Spotlight 8px around the lines; card 30px right of it, level with its top.
    expect(frame.spot).toEqual({ left: -8, top: 292, right: 970, bottom: 348 });
    expect(frame.side).toBe('right');
    expect(frame.at).toEqual({ x: 1000, y: 292 });
    expect(frame.leader?.end.x).toBe(970);
  });

  it('dims nothing and parks the card in its corner while the lines are scrolled away', () => {
    const frame = focusFrame(pane, { left: 0, top: 0, right: 962, bottom: 40 }, card);

    expect(frame.spot).toBeNull();
    expect(frame.side).toBe('docked');
    // Bottom right, 14px inside the pane.
    expect(frame.at).toEqual({ x: 1014, y: 486 });
    expect(frame.leader).toBeNull();
  });

  it('finds the stop’s lines by their numbers on the side they are numbered on', () => {
    const scroller = document.createElement('div');
    const line = (n: number, top: number) => {
      const el = document.createElement('div');
      el.dataset.filePath = 'a.ts';
      el.dataset.newLine = String(n);
      el.getBoundingClientRect = () => new DOMRect(10, top, 500, 20);
      return el;
    };
    scroller.append(line(1, 0), line(2, 20), line(3, 40), line(4, 60));

    expect(linesBox(scroller, { filePath: 'a.ts', line: 2, endLine: 3, side: 'new' })).toEqual({
      left: 10,
      top: 20,
      right: 510,
      bottom: 60,
    });
    expect(linesBox(scroller, { filePath: 'a.ts', line: 2, side: 'old' })).toBeNull();
    expect(linesBox(scroller, { filePath: 'b.ts', line: 2, side: 'new' })).toBeNull();
  });
});
