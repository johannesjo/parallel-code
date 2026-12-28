import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatScroll, type ChatScrollControls } from './ChatScroll';

// happy-dom has no layout, so the log's geometry is faked: a 300px viewport over
// `height` px of content, with scrollTop clamped the way a browser clamps it.
let height = 1000;
let top = 0;
let resized: () => void;
let controls: ChatScrollControls;
let container: HTMLDivElement;
let dispose: (() => void) | undefined;

beforeEach(() => {
  height = 1000;
  top = 0;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: ResizeObserverCallback) {
        resized = () => callback([], this as unknown as ResizeObserver);
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callback(0);
    return 0;
  });
  container = document.createElement('div');
  document.body.append(container);
  dispose = render(
    () => <ChatScroll onControls={(given) => (controls = given)}>log</ChatScroll>,
    container,
  );
  const log = scroller();
  Object.defineProperty(log, 'scrollHeight', { get: () => height });
  Object.defineProperty(log, 'clientHeight', { get: () => 300, configurable: true });
  Object.defineProperty(log, 'scrollTop', {
    get: () => top,
    set: (value: number) => (top = Math.max(0, Math.min(value, height - 300))),
  });
  resized();
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  container.remove();
  vi.unstubAllGlobals();
});

const scroller = () => container.querySelector<HTMLElement>('.chat-scroll') as HTMLElement;
const jumpButton = () => container.querySelector('.chat-jump');
/** New output lands; the observer reacts before the next paint. */
function grow(by: number) {
  height += by;
  resized();
}
/** A scroll event reporting wherever the log is now, as the browser delivers it. */
function scrolled(to = top) {
  top = to;
  scroller().dispatchEvent(new Event('scroll'));
}

it('keeps following when output lands between its own scroll and that scroll event', () => {
  expect(top).toBe(700);
  // The event for the scroll to 700 arrives only after another 200px streamed in.
  height += 200;
  scrolled();
  grow(0);
  expect(top).toBe(900);
  expect(jumpButton()).toBeNull();
});

it('stops following once the reader scrolls up, and resumes at the bottom', () => {
  scroller().dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }));
  // A smooth scroll starts close to the bottom; it must not count as coming back.
  scrolled(690);
  grow(200);
  expect(top).toBe(690);
  expect(jumpButton()).not.toBeNull();
  scrolled(900);
  grow(100);
  expect(top).toBe(1000);
  expect(jumpButton()).toBeNull();
});

it('keeps following after a click that leaves the log at the bottom', () => {
  scroller().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  window.dispatchEvent(new PointerEvent('pointerup'));
  grow(200);
  expect(top).toBe(900);
});

it('holds the view when a click expands something in the log', () => {
  scroller().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  height += 400; // a disclosure opens on click, before the next frame
  window.dispatchEvent(new PointerEvent('pointerup'));
  resized();
  expect(top).toBe(700);
  expect(jumpButton()).not.toBeNull();
});

/** Goes to `target`, which the browser brings into view by scrolling to `to`. */
function goTo(to: number, target: HTMLElement = document.createElement('p')) {
  target.scrollIntoView = () => (top = to);
  controls.goTo(target);
}

it('holds the view where a search jump puts it while the matching entry opens', () => {
  goTo(200);
  scrolled();
  grow(400);
  expect(top).toBe(200);
  expect(jumpButton()).not.toBeNull();
});

it('holds a search match on the last screen when new output lands', () => {
  goTo(700);
  scrolled();
  grow(200);
  expect(top).toBe(700);
  expect(jumpButton()).not.toBeNull();
});

it('leaves a touch that turned into a scroll to its own scroll events', () => {
  scroller().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  window.dispatchEvent(new PointerEvent('pointercancel'));
  // The finger is dragging the log up; output landing now must not pull it back.
  grow(200);
  expect(top).toBe(700);
  scrolled(900);
  grow(100);
  expect(top).toBe(1000);
});

it('keeps the reader in place when moving the log resets its scroll position', () => {
  scroller().dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }));
  scrolled(400);
  // Chromium sends no scroll event when a moved scroller drops back to the top;
  // the size change in its new layout is the only signal.
  top = 0;
  resized();
  expect(top).toBe(400);
});

it('stays at the top when the reader scrolled there', () => {
  scroller().dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }));
  scrolled(0);
  resized();
  expect(top).toBe(0);
});

/** A finger dragged from `fromY` to `toY` that the browser turned into a pan. */
function swipe(fromY: number, toY: number) {
  const log = scroller();
  const touch = (clientY: number) => new Touch({ identifier: 1, target: log, clientY });
  log.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }));
  log.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [touch(fromY)] }));
  window.dispatchEvent(new PointerEvent('pointercancel', { pointerType: 'touch' }));
  log.dispatchEvent(new TouchEvent('touchend', { bubbles: true, changedTouches: [touch(toY)] }));
}

it('keeps following after a swipe at the bottom that had nothing left to scroll', () => {
  // A phone reader nudges the log upward to see more; it is already at the end,
  // so no scroll event follows.
  swipe(500, 300);
  grow(200);
  expect(top).toBe(900);
  // A sideways swipe over a code block drifts a few px down.
  swipe(400, 404);
  grow(100);
  expect(top).toBe(1000);
  expect(jumpButton()).toBeNull();
});

it('settles a cancelled touch at the bottom like an ended one', () => {
  const log = scroller();
  const touch = new Touch({ identifier: 1, target: log, clientY: 400 });
  log.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }));
  log.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [touch] }));
  log.dispatchEvent(new TouchEvent('touchcancel', { bubbles: true }));
  grow(200);
  expect(top).toBe(900);
  expect(jumpButton()).toBeNull();
});

it('stays paused after a swipe that pulled the log back from the bottom', () => {
  swipe(300, 500);
  // The fling's first frame still sits within the bottom zone.
  scrolled(690);
  grow(200);
  expect(top).toBe(690);
});

describe('earlier entries added above', () => {
  /** The heights of the entries in the log, oldest first. */
  let heights: number[];

  /** Lays the entries out one below the other, the first at the top of the log. */
  function lay(next: number[]) {
    heights = next;
    height = next.reduce((sum, entry) => sum + entry, 0);
    const transcript = container.querySelector('.chat-transcript');
    while ((transcript?.childElementCount ?? 0) < next.length) transcript?.prepend(newEntry());
  }
  function newEntry() {
    const entry = document.createElement('p');
    entry.getBoundingClientRect = () => {
      const index = entries().indexOf(entry);
      const above = heights.slice(0, index).reduce((sum, other) => sum + other, 0);
      return new DOMRect(0, above - top, 100, heights[index]);
    };
    return entry;
  }
  const entries = () => Array.from(container.querySelectorAll<HTMLElement>('.chat-transcript > *'));
  /** The build-up adds an entry above the one at `index`, in place of a line that stood
   *  for it if `instead`. */
  function addBefore(index: number, by: number, instead = false) {
    const added = controls.addAbove(() => {
      entries()[index].before(newEntry());
      if (instead) entries()[index].previousElementSibling?.remove();
      lay([...heights.slice(0, instead ? index - 1 : index), by, ...heights.slice(index)]);
    });
    resized();
    return added;
  }
  /** The build-up adds an entry; the observer reacts before the next paint. */
  function addAbove(by: number) {
    const added = controls.addAbove(() => lay([by, ...heights]));
    resized();
    return added;
  }
  function scrollUp(to: number) {
    scroller().dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }));
    scrolled(to);
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['performance'] });
    const transcript = document.createElement('div');
    transcript.className = 'chat-transcript';
    scroller().firstElementChild?.replaceChildren(transcript);
    lay([300, 300, 400]);
  });
  afterEach(() => vi.useRealTimers());

  it('leaves the newest message in view', () => {
    expect(addAbove(500)).toBe(true);
    expect(top).toBe(1200);
    expect(jumpButton()).toBeNull();
  });

  it('does not move what a reader who scrolled up is looking at', () => {
    scrollUp(400);
    vi.advanceTimersByTime(1000);
    expect(addAbove(500)).toBe(true);
    expect(top).toBe(900);
    // The event for that correction is no scroll of the reader's, so the next step can follow.
    scrolled();
    expect(addAbove(500)).toBe(true);
    expect(top).toBe(1400);
    expect(jumpButton()).not.toBeNull();
  });

  it('does not move the reader when an entry above changes height later', () => {
    scrollUp(400);
    vi.advanceTimersByTime(1000);
    addAbove(500);
    // Its code blocks get their colours, or a diagram is drawn.
    lay([350, 300, 300, 400]);
    resized();
    expect(top).toBe(750);
    lay([800, 300, 300, 400]);
    resized();
    expect(top).toBe(1200);
    // The reader goes on; from there, only what is above them counts.
    scrolled(900);
    lay([800, 300, 300, 900]);
    resized();
    expect(top).toBe(900);
  });

  it('does not lose the place to a change that no observer reported yet', () => {
    scrollUp(400);
    vi.advanceTimersByTime(1000);
    // An entry above grows, and the next ones are added before the next frame.
    lay([350, 300, 400]);
    addAbove(500);
    expect(top).toBe(950);
    // The log moves to another layout, which resets its scroll position.
    top = 0;
    addAbove(100);
    expect(top).toBe(1050);
  });

  it('keeps the place of a reader whose chat is hidden meanwhile', () => {
    scrollUp(400);
    Object.defineProperty(scroller(), 'clientHeight', { get: () => 0, configurable: true });
    const shown = heights;
    lay([0, 0, 0]);
    resized();
    lay(shown);
    Object.defineProperty(scroller(), 'clientHeight', { get: () => 300 });
    resized();
    expect(top).toBe(400);
  });

  it('forgets the place of a reader who came back to the newest message', () => {
    scrollUp(400);
    controls.toLatest();
    scroller().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    resized();
    expect(top).toBe(700);
  });

  it('stays where a search jump went when more is added before its scroll event', () => {
    scrollUp(400);
    vi.advanceTimersByTime(1000);
    goTo(0, entries()[0]);
    addAbove(500);
    expect(top).toBe(500);
    // Nor does an entry that changes height bring the reader back.
    goTo(100, entries()[0]);
    resized();
    expect(top).toBe(100);
  });

  it('keeps a search match in view when more is added between it and what is above it', () => {
    // The match is the last entry; the one before it is at the top edge of the log.
    goTo(500, entries()[2]);
    scrolled();
    expect(addBefore(2, 2000)).toBe(true);
    expect(top).toBe(2500);
    scrolled();
    expect(addBefore(2, 700)).toBe(true);
    expect(top).toBe(3200);
  });

  it('leaves an entry the reader opens above a search match where it is', () => {
    goTo(500, entries()[2]);
    scrolled();
    // With the keyboard too, a click is what opens it.
    entries()[1].click();
    lay([300, 700, 400]);
    resized();
    expect(top).toBe(500);
    // Now that entry is what stays in place.
    addAbove(200);
    expect(top).toBe(700);
  });

  it('keeps the reader in place when the line for missing messages goes', () => {
    lay([300, 40, 660]);
    entries()[1].className = 'chat-gap';
    // Only the end of that line is still in view.
    scrollUp(320);
    vi.advanceTimersByTime(1000);
    addBefore(2, 500, true);
    expect(top).toBe(780);
  });

  it('does not move a reader who reached the top of what is there', () => {
    scrollUp(0);
    vi.advanceTimersByTime(1000);
    addAbove(500);
    expect(top).toBe(500);
  });

  it('does not cut a scroll short when an entry above changes height', () => {
    scrollUp(400);
    lay([350, 300, 400]);
    resized();
    expect(top).toBe(400);
    // What they see now is their place.
    vi.advanceTimersByTime(1000);
    addAbove(500);
    expect(top).toBe(900);
  });

  it('waits while the reader is scrolling', () => {
    scrollUp(400);
    expect(addAbove(500)).toBe(false);
    expect(height).toBe(1000);
    expect(top).toBe(400);
    vi.advanceTimersByTime(1000);
    expect(addAbove(500)).toBe(true);
  });
});
