import { createRoot } from 'solid-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocTour, Passage } from './create-doc-tour';
import { createTourFrame } from './create-tour-frame';

// Reduced motion: the page jumps to where it would glide, so a test sees the end at once.
vi.mock('../../lib/reducedMotion', async (original) => ({
  ...(await original<typeof import('../../lib/reducedMotion')>()),
  prefersMotion: () => false,
}));

/** Stands in for the browser's observer: a test says when an element changed size. */
class FakeResizeObserver {
  static all: FakeResizeObserver[] = [];
  targets: Element[] = [];
  constructor(readonly callback: () => void) {
    FakeResizeObserver.all.push(this);
  }
  observe(el: Element): void {
    this.targets.push(el);
  }
  unobserve(): void {}
  disconnect(): void {
    this.targets = [];
  }
}
const resized = (el: Element): void =>
  FakeResizeObserver.all.filter((o) => o.targets.includes(el)).forEach((o) => o.callback());

let dispose: (() => void) | undefined;
beforeEach(() => vi.stubGlobal('ResizeObserver', FakeResizeObserver));
afterEach(() => {
  dispose?.();
  dispose = undefined;
  FakeResizeObserver.all = [];
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const rect = (left: number, top: number, width: number, height: number): DOMRect =>
  ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect;

/**
 * A pane 1000 wide and 700 tall at the window's corner, over a long document.
 * Its one passage spans the column 400 down the document and is 100 tall, so
 * the balloon (372 wide) has no room left or right of it, only above or below.
 */
function mountFrame(balloonHeight: number) {
  const size = { height: balloonHeight };
  const scroller = document.createElement('div');
  const block = document.createElement('p');
  const balloon = document.createElement('section');
  scroller.append(block);
  document.body.append(scroller, balloon);
  Object.defineProperties(scroller, {
    clientWidth: { value: 1000 },
    clientHeight: { value: 700 },
    scrollHeight: { value: 3000 },
    scrollTop: { value: 0, writable: true },
  });
  scroller.getBoundingClientRect = () => rect(0, 0, 1000, 700);
  block.getBoundingClientRect = () => rect(100, 400 - scroller.scrollTop, 800, 100);
  Object.defineProperties(balloon, {
    offsetWidth: { value: 372 },
    offsetHeight: { get: () => size.height },
  });

  const passage: Passage = { block: 0, span: null };
  const tour = {
    target: () => passage,
    texts: () => [],
    controller: { currentNode: () => ({ id: 'stop-1' }) },
  } as unknown as DocTour;
  const { frame } = createRoot((stop) => {
    dispose = stop;
    return createTourFrame({
      tour: () => tour,
      scroller: () => scroller,
      balloon: () => balloon,
      blockElement: () => block,
    });
  });

  /** The balloon's text arrives, or a note opens in it: it is this tall now. */
  const grow = (height: number): void => {
    size.height = height;
    resized(balloon);
  };
  /** Whether the balloon lies on the lit passage, top to bottom. */
  const covers = (): boolean => {
    const f = frame();
    if (!f?.spot) return false;
    return f.at.y < f.spot.bottom && f.at.y + size.height > f.spot.top;
  };
  return { frame, scroller, grow, covers };
}

describe('the tour frame', () => {
  it('leaves the page where it is while the balloon fits beside the passage', () => {
    const { frame, scroller, covers } = mountFrame(280);

    expect(scroller.scrollTop).toBe(0);
    expect(frame()?.side).toBe('above');
    expect(covers()).toBe(false);
  });

  it('makes room when the balloon grows past what fitted, never dropping it on the passage', () => {
    const { frame, scroller, grow, covers } = mountFrame(280);

    // A stop's text is rendered a moment after its balloon was first measured.
    grow(360);

    // Above no longer fits. The passage goes near the top of the pane, 91 under
    // the balloon's area (half the room the pair leaves), the balloon under it.
    expect(scroller.scrollTop).toBe(295);
    expect(frame()?.side).toBe('below');
    expect(covers()).toBe(false);
  });

  it('leaves the page alone when the taller balloon still fits beside a passage moved half out of view', () => {
    const { frame, scroller, grow, covers } = mountFrame(280);
    // The reader scrolled on: the passage's upper half is above the pane now.
    scroller.scrollTop = 450;
    window.dispatchEvent(new Event('scroll'));
    expect(frame()?.side).toBe('below');

    grow(360);

    expect(scroller.scrollTop).toBe(450);
    expect(frame()?.side).toBe('below');
    expect(covers()).toBe(false);
  });

  it('leaves the page where the reader moved it, even with the balloon left no room beside the passage', () => {
    const { frame, scroller, grow } = mountFrame(280);
    // A short scroll on: the passage is on show, with too little room above or below it.
    scroller.scrollTop = 100;
    window.dispatchEvent(new Event('scroll'));
    expect(frame()?.side).toBe('docked');

    grow(360);

    expect(scroller.scrollTop).toBe(100);
  });

  it('does not pull the reader back to a passage they scrolled away from', () => {
    const { frame, scroller, grow } = mountFrame(280);
    scroller.scrollTop = 1500;
    window.dispatchEvent(new Event('scroll'));

    grow(360);

    expect(scroller.scrollTop).toBe(1500);
    expect(frame()?.side).toBe('docked');
  });
});
