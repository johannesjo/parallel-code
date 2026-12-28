import { Show, createSignal, onCleanup, onMount, type JSX } from 'solid-js';

// Px a finger may wander down during a swipe without counting as a pull back up.
const TOUCH_DRIFT = 10;
const SCROLL_UP_KEYS = new Set(['ArrowUp', 'PageUp', 'Home']);
// A scroll counts as over once no scroll event has come for this long.
const SCROLL_END_MS = 150;

export interface ChatScrollControls {
  /** Brings the newest message into view, e.g. after sending. */
  toLatest: () => void;
  /** Takes the reader to `target`, which then stays in place while more is added around it. */
  goTo: (target: HTMLElement) => void;
  /** Whether the newest message is in view; false once the reader scrolls up. */
  atLatest: () => boolean;
  /** Runs a change that adds content above what is there, without moving what a reader
   *  who scrolled up is looking at. Returns false, with nothing done, while they scroll:
   *  correcting the position would cut the scroll short. */
  addAbove: (change: () => void) => boolean;
}

/** Native scrolling keeps the reader in charge while streaming and disclosures resize.
 *  The log follows new output only while the reader is at the bottom. */
export function ChatScroll(props: {
  children: JSX.Element;
  onControls?: (controls: ChatScrollControls) => void;
  /** The reader is about to go to the very start, so that has to be there. */
  onHome?: () => void;
}) {
  let scroll: HTMLDivElement | undefined;
  let content: HTMLDivElement | undefined;
  let following = true;
  let lastTop = 0;
  let scrolledAt = -Infinity;
  let touchY = 0;
  /** The entry at the top of the reader's view, or the one they last went to or clicked, and
   *  where it was, so that adding one above it, or one growing once its code or diagram is
   *  drawn, does not move the reader. */
  let place: { entry: Element; top: number } | undefined;
  const [latest, setLatest] = createSignal(true);
  const scrolling = () => performance.now() - scrolledAt < SCROLL_END_MS;
  const atBottom = (element: HTMLElement) =>
    element.scrollHeight - element.scrollTop - element.clientHeight < 24;
  function bottom() {
    if (!scroll) return;
    following = true;
    place = undefined;
    scroll.scrollTop = scroll.scrollHeight;
    lastTop = scroll.scrollTop;
    setLatest(true);
  }
  const entryOf = (element: Element) => element.closest('.chat-transcript > :not(.chat-gap)');
  function holdAt(scroller: HTMLElement, entry: Element | null | undefined) {
    const edge = scroller.getBoundingClientRect().top;
    place = entry ? { entry, top: entry.getBoundingClientRect().top - edge } : undefined;
  }
  function holdPlace(scroller: HTMLElement) {
    const edge = scroller.getBoundingClientRect().top;
    const entries = scroller.querySelector('.chat-transcript')?.children ?? [];
    // Entries are in order from top to bottom. Halving finds the first one that is not above
    // the edge; measuring all of a long log takes several ms, too long for each scroll event.
    let start = 0;
    let end = entries.length;
    while (start < end) {
      const middle = Math.floor((start + end) / 2);
      if (entries[middle].getBoundingClientRect().bottom > edge) end = middle;
      else start = middle + 1;
    }
    // The line for missing messages goes once they are there, and the place with it.
    if (entries[start]?.matches('.chat-gap')) start++;
    holdAt(scroller, entries[start]);
  }
  function goTo(target: HTMLElement) {
    if (!scroll) return;
    // Opening the target may have grown the log; following would snap back to the bottom.
    following = false;
    target.scrollIntoView({ block: 'center' });
    lastTop = scroll.scrollTop;
    // Not the entry at the top edge: others may be added between that one and the target.
    holdAt(scroll, entryOf(target));
  }
  // By hand, as Safari, and so the phone UI on iOS, cannot be relied on for scroll anchoring.
  function keepPlace(scroller: HTMLElement) {
    // A hidden log has no geometry to go by.
    if (!place?.entry.isConnected || !scroller.clientHeight) return;
    const top = place.entry.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    if (Math.abs(top - place.top) < 1) return;
    if (scrolling()) {
      // A correction would cut the scroll short; go by what the reader sees now instead.
      place.top = top;
      return;
    }
    scroller.scrollTop += top - place.top;
    lastTop = scroller.scrollTop;
  }
  function addAbove(change: () => void) {
    // While following, the resize observer keeps the newest message in view.
    if (!scroll || following) {
      change();
      return true;
    }
    if (scrolling()) return false;
    // Taken from the reader's last scroll if there was one: what is there may have changed
    // since, unseen by the observer.
    if (!place?.entry.isConnected) holdPlace(scroll);
    change();
    keepPlace(scroll);
    return true;
  }
  /** Settle a click once it has done its work: one that opened a disclosure has
   *  grown the log below the reader, who stays put; any other click resumes. A
   *  cancelled pointer became a native scroll, whose scroll events decide instead. */
  function release(event: PointerEvent) {
    window.removeEventListener('pointerup', release);
    window.removeEventListener('pointercancel', release);
    if (event.type === 'pointercancel') return;
    requestAnimationFrame(() => {
      if (scroll && atBottom(scroll)) bottom();
    });
  }
  function settleTouch(event: TouchEvent) {
    const endY = event.changedTouches[0]?.clientY ?? touchY;
    if (endY - touchY > TOUCH_DRIFT) return;
    requestAnimationFrame(() => {
      if (scroll && atBottom(scroll)) bottom();
    });
  }
  onMount(() => {
    props.onControls?.({
      toLatest: bottom,
      goTo,
      atLatest: latest,
      addAbove,
    });
    if (!scroll || !content) return;
    const observer = new ResizeObserver(() => {
      if (following) return bottom();
      if (!scroll) return;
      // Layout flips reparent the log (see TaskPanel), and Chromium resets a moved
      // scroller to the top without a scroll event. A reader's own scroll there
      // records 0 first, so a 0 with a stale offset can only be such a reset.
      if (scroll.scrollTop === 0 && lastTop > 0) scroll.scrollTop = lastTop;
      keepPlace(scroll);
      setLatest(atBottom(scroll));
    });
    observer.observe(scroll);
    observer.observe(content);
    bottom();
    onCleanup(() => {
      observer.disconnect();
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
    });
  });
  return (
    <div class="chat-scroll-container">
      <div
        ref={scroll}
        class="chat-scroll"
        // Only the reader's own input pauses following. A scroll event never does:
        // output streamed in after our own scroll makes its event look short of the
        // bottom. Coming back down resumes, but an upward scroll still in flight
        // passes through the bottom zone and must not.
        onScroll={(event) => {
          const element = event.currentTarget;
          // Equal after a scroll of our own, which recorded where it went.
          if (element.scrollTop > lastTop && atBottom(element)) following = true;
          if (element.scrollTop !== lastTop) {
            scrolledAt = performance.now();
            holdPlace(element);
          }
          lastTop = element.scrollTop;
          setLatest(following);
        }}
        onWheel={(event) => {
          if (event.deltaY < 0 && event.currentTarget.scrollTop > 0) following = false;
        }}
        onKeyDown={(event) => {
          if (SCROLL_UP_KEYS.has(event.key)) following = false;
          // Command and the up arrow do on a Mac what Home does elsewhere.
          if (event.key !== 'Home' && !(event.metaKey && event.key === 'ArrowUp')) return;
          place = undefined;
          props.onHome?.();
        }}
        onTouchStart={(event) => {
          touchY = event.touches[0]?.clientY ?? 0;
        }}
        // A swipe at the end of the log scrolls nothing, so no scroll event resumes
        // following after its pointerdown paused it. One that did not pull the log
        // back toward older messages (finger moving down past a little drift) and
        // left it at the bottom resumes here; a cancelled touch is settled the same way.
        onTouchEnd={settleTouch}
        onTouchCancel={settleTouch}
        onPointerDown={() => {
          following = false;
          window.addEventListener('pointerup', release);
          window.addEventListener('pointercancel', release);
        }}
        // What the reader opens is what they look at now. Held at a search match below it,
        // the log would push it up by all that it opens.
        onClick={(event) => {
          const entry = entryOf(event.target);
          if (entry) holdAt(event.currentTarget, entry);
        }}
      >
        <div ref={content}>{props.children}</div>
      </div>
      <Show when={!latest()}>
        <button class="chat-jump" aria-label="Jump to latest message" onClick={bottom}>
          ↓ Latest
        </button>
      </Show>
    </div>
  );
}
