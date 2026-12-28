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

/**
 * Decides which entries of a chat are in the page. A long chat takes a second or more
 * to build and lay out, so it has none until it is first on screen, then the newest.
 * The earlier ones follow in idle steps once the reader goes back in the conversation,
 * or while the newest do not fill the window. What is built stays; a chat that is off
 * screen again waits, as nobody needs more of it and a hidden log cannot be measured.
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
  /** The first entry asked for; Infinity before there is anything to show. */
  const [first, setFirst] = createSignal(Infinity);
  /** The first entry to show. Never a later one than before: a group can be split up. */
  const from = createMemo<number>(
    (shown) => Math.min(shown, options.groupStart(first())),
    Infinity,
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
  const addStep = () => {
    const next = Math.max(0, from() - STEP);
    const added = options.addAbove(() => setFirst(next));
    if (!added) setAttempt((count) => count + 1);
  };
  createEffect(() => {
    if (from() === 0 || !onScreen()) return;
    if (from() === Infinity) {
      if (options.count()) setFirst(Math.max(0, options.count() - STEP));
      return;
    }
    attempt();
    if (topShows() || options.readingBack()) onCleanup(whenIdle(addStep));
  });
  /** Has the entries from `index` on in the page now, e.g. to jump to one. */
  const buildFrom = (index: number) => setFirst((current) => Math.min(current, index));
  return { from, buildFrom };
}
