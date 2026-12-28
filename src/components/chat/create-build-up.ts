import { createEffect, createMemo, createSignal, onCleanup, onMount } from 'solid-js';

/** Entries built at once: few enough that a step does not hold up a click or typing. */
const STEP = 20;
/** A step goes ahead after this long if the window is not idle: Chromium holds idle work back
 *  after a touch, while a reader who flicked to the top is waiting for the earlier entries. */
const IDLE_TIMEOUT_MS = 200;

function whenIdle(run: () => void): () => void {
  // Safari, and so the phone UI on iOS, has no idle callbacks.
  if (typeof window.requestIdleCallback !== 'function') {
    const timer = setTimeout(run, 50);
    return () => clearTimeout(timer);
  }
  const handle = window.requestIdleCallback(run, { timeout: IDLE_TIMEOUT_MS });
  return () => window.cancelIdleCallback(handle);
}

/** The entries from `start` up to, but not including, `end`. */
interface Range {
  start: number;
  end: number;
}

/** `ranges` in order, with `added` joined to those it touches. */
function withRange(ranges: Range[], added: Range): Range[] {
  const touches = (range: Range) => range.start <= added.end && added.start <= range.end;
  const near = [added, ...ranges.filter(touches)];
  const joined = {
    start: Math.min(...near.map((range) => range.start)),
    end: Math.max(...near.map((range) => range.end)),
  };
  return [...ranges.filter((range) => !touches(range)), joined].sort((a, b) => a.start - b.start);
}

/**
 * Decides which entries of a chat are in the page. A long chat takes a second or more
 * to build and lay out, so it has none until it is first on screen, then the newest.
 * The earlier ones follow in idle steps once the reader goes back in the conversation,
 * or while the newest do not fill the window. A jump builds what is around its target, and
 * the steps close the gap that leaves. What is built stays; a chat that is off screen
 * again waits, as nobody needs more of it and a hidden log cannot be measured.
 *
 * It asks the browser rather than isTaskChatOnScreen, which counts a tile as visible until
 * it is measured: leaving focus mode would build the tiles outside the window as well.
 */
export function createBuildUp(options: {
  /** An empty element above the entries: seeing it means there is room for earlier ones. */
  top: () => HTMLElement;
  log: () => HTMLElement;
  count: () => number;
  /** Where the group of entries that `index` belongs to begins, as one is shown whole. */
  groupStart: (index: number) => number;
  readingBack: () => boolean;
  /** Runs a change that adds entries above the others, or returns false to be asked again. */
  addAbove: (change: () => void) => boolean;
}) {
  const [topShows, setTopShows] = createSignal(false);
  const [onScreen, setOnScreen] = createSignal(false);
  const [asked, setAsked] = createSignal<Range[]>([]);
  const ask = (...ranges: Range[]) => setAsked((all) => ranges.reduce(withRange, all));
  /** What to show. Never less than before: a group can be split up. */
  const built = createMemo<Range[]>(
    (before) =>
      asked().reduce(
        (all, { start, end }) => withRange(all, { start: options.groupStart(start), end }),
        before,
      ),
    [],
  );
  // Also wakes the effect below when a step had to wait.
  const [attempt, setAttempt] = createSignal(0);
  onMount(() => {
    const observer = new IntersectionObserver((changes) => {
      for (const { target, isIntersecting } of changes)
        (target === options.top() ? setTopShows : setOnScreen)(isIntersecting);
    });
    observer.observe(options.top());
    observer.observe(options.log());
    onCleanup(() => observer.disconnect());
  });
  const askStep = () => {
    const [first, next] = built();
    if (!next || (topShows() && first.start > 0)) {
      ask({ start: Math.max(0, first.start - STEP), end: first.start });
      return;
    }
    // From both sides, as the reader can come to the gap from either.
    const half = STEP / 2;
    ask({ start: first.end, end: first.end + half }, { start: next.start - half, end: next.start });
  };
  const addStep = () => {
    if (!options.addAbove(askStep)) setAttempt((count) => count + 1);
  };
  createEffect(() => {
    if (!onScreen()) return;
    const ranges = built();
    if (ranges.at(-1)?.end !== Infinity) {
      if (options.count()) ask({ start: Math.max(0, options.count() - STEP), end: Infinity });
      return;
    }
    if (ranges.length === 1 && ranges[0].start === 0) return;
    attempt();
    // A gap closes in any case: a jump to one of the newest entries can leave it in view.
    if (ranges.length > 1 || topShows() || options.readingBack()) onCleanup(whenIdle(addStep));
  });
  return {
    shows: (index: number) => built().some(({ start, end }) => index >= start && index < end),
    /** Whether entries are missing from `index` on, below others that are there. */
    gapAt: (index: number) => built().some(({ end }) => index === end),
    /** Has the entries around `index` in the page now, e.g. to jump to one. */
    buildAround: (index: number) =>
      ask({ start: Math.max(0, index - STEP / 2), end: index + STEP }),
  };
}
