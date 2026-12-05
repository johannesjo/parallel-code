import { describe, expect, it } from 'vitest';
import {
  chooseSide,
  frameOf,
  leaderOf,
  placeBalloon,
  railTops,
  scrollDelta,
  scrollDuration,
  scrollTarget,
  spotOf,
} from './placement';

const area = { left: 0, top: 0, right: 1200, bottom: 800 };
const balloon = { width: 372, height: 300 };

describe('chooseSide', () => {
  it('goes beside the passage when the margin is wide enough', () => {
    expect(chooseSide({ left: 100, top: 200, right: 700, bottom: 260 }, balloon, area)).toBe(
      'right',
    );
  });

  it('goes left when only that margin has room', () => {
    expect(chooseSide({ left: 500, top: 200, right: 1100, bottom: 260 }, balloon, area)).toBe(
      'left',
    );
  });

  it('goes below a passage that fills the width', () => {
    expect(chooseSide({ left: 20, top: 100, right: 1180, bottom: 160 }, balloon, area)).toBe(
      'below',
    );
  });

  it('goes above when the passage sits low', () => {
    expect(chooseSide({ left: 20, top: 600, right: 1180, bottom: 700 }, balloon, area)).toBe(
      'above',
    );
  });

  it('docks when no side has room', () => {
    expect(chooseSide({ left: 20, top: 200, right: 1180, bottom: 600 }, balloon, area)).toBe(
      'docked',
    );
  });

  it('docks when the passage is scrolled out of the area or there is none', () => {
    expect(chooseSide({ left: 100, top: -90, right: 700, bottom: -10 }, balloon, area)).toBe(
      'docked',
    );
    expect(chooseSide(null, balloon, area)).toBe('docked');
  });
});

describe('placeBalloon', () => {
  const spot = { left: 100, top: 200, right: 700, bottom: 260 };

  it('puts the balloon a gap away, level with the passage', () => {
    expect(placeBalloon(spot, balloon, area, 'right')).toEqual({ x: 730, y: 200 });
    expect(placeBalloon(spot, balloon, area, 'below')).toEqual({ x: 124, y: 290 });
  });

  it('keeps the balloon inside the area beside a passage near the bottom', () => {
    const low = { left: 100, top: 700, right: 700, bottom: 760 };
    expect(placeBalloon(low, balloon, area, 'right')).toEqual({ x: 730, y: 500 });
  });

  it('waits in the bottom corner when docked', () => {
    expect(placeBalloon(null, balloon, area, 'docked')).toEqual({ x: 828, y: 500 });
  });
});

describe('a docked balloon bigger than its area', () => {
  it('keeps its top-left corner, where reading starts, inside', () => {
    const small = { left: 10, top: 20, right: 300, bottom: 600 };
    expect(placeBalloon(null, { width: 400, height: 700 }, small, 'docked')).toEqual({
      x: 10,
      y: 20,
    });
  });
});

describe('frameOf', () => {
  const paragraph = { left: 100, top: 200, right: 900, bottom: 300 };

  it('frames the whole block around a quote while the block is a short read', () => {
    const quoted = { left: 300, top: 234, right: 700, bottom: 266 };
    expect(frameOf(paragraph, quoted, 280)).toEqual(paragraph);
  });

  it('frames only the quoted lines of a long block, across its width', () => {
    const list = { left: 100, top: 200, right: 900, bottom: 800 };
    const quoted = { left: 300, top: 434, right: 700, bottom: 466 };
    expect(frameOf(list, quoted, 280)).toEqual({ left: 100, top: 434, right: 900, bottom: 466 });
  });

  it('follows a quote that runs on into the next block', () => {
    const quoted = { left: 100, top: 266, right: 900, bottom: 380 };
    expect(frameOf(paragraph, quoted, 280)).toEqual({
      left: 100,
      top: 266,
      right: 900,
      bottom: 380,
    });
  });

  it('frames the block when no words in it are quoted', () => {
    expect(frameOf(paragraph, null, 280)).toEqual(paragraph);
  });
});

describe('leaderOf', () => {
  it('ends on the edge of the spotlight that faces the balloon', () => {
    const spot = { left: 100, top: 200, right: 700, bottom: 260 };
    const beside = leaderOf({ left: 730, top: 200, right: 1102, bottom: 500 }, spot, 'right');
    expect(beside?.end).toEqual({ x: 700, y: 234 });
    const under = leaderOf({ left: 124, top: 290, right: 496, bottom: 590 }, spot, 'below');
    expect(under?.end).toEqual({ x: 164, y: 260 });
  });

  it('draws nothing for a docked balloon', () => {
    const spot = { left: 100, top: 200, right: 700, bottom: 260 };
    expect(leaderOf({ left: 828, top: 500, right: 1200, bottom: 800 }, spot, 'docked')).toBeNull();
  });
});

describe('scrolling to a passage', () => {
  it('brings the passage up, leaving a quarter of the area above it at most', () => {
    // 800 high, passage 60 + gap 30 + balloon 300 leaves 410 spare: half is 205, capped at 200.
    expect(scrollDelta({ left: 0, top: 1500, right: 600, bottom: 1560 }, 300, area)).toBe(1300);
  });

  it('keeps a small lead when passage and balloon fill the area', () => {
    expect(scrollDelta({ left: 0, top: 900, right: 600, bottom: 1400 }, 300, area)).toBe(884);
  });

  const room = { size: balloon, area };

  it('scrolls a passage further down the document up, the balloon under it', () => {
    // Passage 100 + gap 30 + balloon 300 leaves 370 of 800 spare: the passage comes to rest 185 down.
    const passage = { left: 100, top: 900, right: 1100, bottom: 1000 };
    expect(scrollTarget(passage, room, { top: 0, end: 2000 })).toBe(715);
  });

  it('scrolls back where the document ends too soon, just enough for the balloon above', () => {
    // At the end already, 200 under the passage and 250 over it: 80 more over it fit gap and balloon.
    const passage = { left: 100, top: 250, right: 1100, bottom: 600 };
    expect(scrollTarget(passage, room, { top: 1000, end: 1000 })).toBe(920);
  });

  it('stays where a document too short to scroll leaves no choice', () => {
    const passage = { left: 100, top: 250, right: 1100, bottom: 600 };
    expect(scrollTarget(passage, room, { top: 0, end: 0 })).toBe(0);
  });

  it('takes between 180 and 250 ms', () => {
    expect(scrollDuration(10)).toBe(180);
    expect(scrollDuration(1000)).toBe(220);
    expect(scrollDuration(-9000)).toBe(250);
  });
});

describe('spotOf', () => {
  it('grows the passage by the spotlight padding on every side', () => {
    expect(spotOf({ left: 10, top: 20, right: 30, bottom: 40 })).toEqual({
      left: 2,
      top: 12,
      right: 38,
      bottom: 48,
    });
  });
});

describe('railTops', () => {
  it('places pins by their share of the document', () => {
    expect(railTops([0, 0.5, 1], 400, 24)).toEqual([0, 200, 400]);
  });

  it('keeps neighbouring pins apart and lets a stop without a passage follow', () => {
    expect(railTops([0.1, 0.11, null, 0.9], 400, 24)).toEqual([40, 64, 88, 360]);
  });

  it('keeps pins crowded at the end of the document on the rail', () => {
    expect(railTops([0.9, 0.95, 1], 100, 24)).toEqual([52, 76, 100]);
  });
});
