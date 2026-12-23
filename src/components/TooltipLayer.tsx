import { Show, createEffect, createSignal, on, onCleanup, onMount } from 'solid-js';
import { TOOLTIP_EDGE, isLarge, placeTooltip, type Box, type Point } from '../lib/floating';
import { holdTitle, titleOwner, type HeldTitle } from '../lib/native-title';

/** How long the pointer or the keyboard focus rests on something before its title shows. */
const REST_MS = 400;
/** The next tooltip shows at once within this time after the pointer left the last one. */
const WARM_MS = 300;
/** A hand that rests still moves the pointer this far. */
const JITTER_PX = 4;
const MAX_WIDTH = 320;
/** More than the box can show; a task's title holds its whole first prompt. */
const MAX_LENGTH = 2000;

/** The keys that move focus. Focus that follows another key was placed by the app. */
const FOCUS_KEYS = new Set(
  'Tab ArrowUp ArrowDown ArrowLeft ArrowRight Home End PageUp PageDown'.split(' '),
);
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta']);

/**
 * Keys in brackets that end a title, as in "Settings (Ctrl+,)". A lone letter or sign is left in
 * the text, since it can as well be part of a name.
 */
const SHORTCUT =
  /^(.+) \(((?:(?:Ctrl\/Cmd|Ctrl|Cmd|Alt|Opt|Shift|Super) ?\+ ?)+[^\s()]+(?: or [^\s()]+)?|Esc|Escape|Enter|Tab|[←→↑↓])\)$/s;

interface Tip {
  element: HTMLElement;
  /** Where the pointer rests; missing when it is the keyboard focus that asks. */
  pointer?: Point;
}

/**
 * Shows the `title` of whatever the pointer or the keyboard focus is on, for the whole window and
 * in place of the browser's own tooltip. Where no event arrives, the browser's still shows.
 */
export function TooltipLayer() {
  const [shown, setShown] = createSignal<(Tip & { instant: boolean }) | null>(null);
  const [text, setText] = createSignal('');
  /** Shown, or waiting to be. */
  let current: Tip | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /**
   * The title under the pointer. It stays blank until the pointer leaves, even once its tooltip
   * was put away, or the browser would bring up its own.
   */
  let held: HeldTitle | null = null;
  /** Where the pointer rests on it: null before it has moved there, 'done' once put away. */
  let rest: Point | 'done' | null = null;
  let leftAt = -Infinity;
  let navigating = false;

  const titleOf = (element: HTMLElement) =>
    (held?.element === element ? held.text() : element.title) ?? '';

  function close() {
    clearTimeout(timer);
    current = null;
    setShown(null);
  }

  /** Puts the tooltip away until the pointer or the focus comes to something new. */
  function dismiss() {
    close();
    if (held) rest = 'done';
  }

  function show(tip: Tip, instant = false) {
    close();
    const { element } = tip;
    const title = titleOf(element);
    if (!title || !element.checkVisibility() || repeats(element, title)) return;
    // The pointer is on its options, which have titles of their own or none.
    if (element instanceof HTMLSelectElement && element.matches(':open')) return;
    current = tip;
    setText(title);
    setShown({ ...tip, instant });
  }

  function showAfterRest(tip: Tip) {
    close();
    current = tip;
    timer = setTimeout(() => show(tip), REST_MS);
  }

  function leave() {
    if (current?.pointer) {
      if (shown()) leftAt = performance.now();
      close();
    }
    held?.release();
    held = null;
    rest = null;
  }

  function onPointer(event: PointerEvent) {
    if (event.pointerType === 'touch') return;
    const owner = titleOwner(event.target);
    if (owner !== (held?.element ?? null)) {
      leave();
      if (owner?.title) held = holdTitle(owner);
    }
    // Content that slides under a resting pointer brings no move, and shows nothing.
    if (event.type !== 'pointermove' || !held || event.buttons) return;
    if (rest === 'done' || shown()?.pointer) return;
    const pointer = { x: event.clientX, y: event.clientY };
    if (rest && Math.hypot(pointer.x - rest.x, pointer.y - rest.y) <= JITTER_PX) return;
    rest = pointer;
    const { element } = held;
    const tip = { element, pointer };
    // Down rows or across cards, tooltips that follow at once would only be in the way.
    const follows =
      performance.now() - leftAt < WARM_MS && (isItem(element) || !isLarge(hitBox(element)));
    if (follows) show(tip, true);
    else showAfterRest(tip);
  }

  function onPointerOut(event: PointerEvent) {
    if (event.pointerType !== 'touch' && !event.relatedTarget) leave();
  }

  function onScroll(event: Event) {
    // Only if it moves the element: a terminal or a chat elsewhere scrolls all the time.
    if (!current || !(event.target instanceof Node)) return;
    if (!event.target.contains(current.element)) return;
    const tip = current;
    const waiting = !shown();
    close();
    if (tip.pointer) rest = null;
    // The browser scrolls what gets the focus into view.
    else if (waiting) showAfterRest(tip);
  }

  function onFocusIn({ target }: FocusEvent) {
    if (!(target instanceof HTMLElement)) return;
    // A dialog that opens takes the focus and covers what the tooltip is about.
    if (current && !current.element.contains(target)) dismiss();
    if (!navigating || !target.matches(':focus-visible')) return;
    // Not where typing goes. A frame's title is only its name.
    if (target.matches(':read-write, iframe')) return;
    const element = titleOf(target) ? target : target.closest<HTMLElement>('label[title]');
    if (element) showAfterRest({ element });
  }

  function onFocusOut() {
    if (current && !current.pointer) close();
  }

  function onKeyDown(event: KeyboardEvent) {
    // Held down while its shortcut is being read.
    if (MODIFIER_KEYS.has(event.key)) return;
    navigating = FOCUS_KEYS.has(event.key);
    dismiss();
  }

  function onPress() {
    navigating = false;
    dismiss();
  }

  onMount(() => {
    const listeners = new AbortController();
    const { signal } = listeners;
    const options = { capture: true, passive: true, signal };
    document.addEventListener('pointerover', onPointer, options);
    document.addEventListener('pointermove', onPointer, options);
    document.addEventListener('pointerout', onPointerOut, options);
    document.addEventListener('pointerdown', onPress, options);
    document.addEventListener('scroll', onScroll, options);
    document.addEventListener('focusin', onFocusIn, options);
    document.addEventListener('focusout', onFocusOut, options);
    // On the window, ahead of menus that keep their keys to themselves.
    window.addEventListener('keydown', onKeyDown, options);
    window.addEventListener('resize', dismiss, options);
    window.addEventListener('blur', onPress, { signal }); // Not capturing: only the window's own.
    onCleanup(() => {
      listeners.abort();
      leave();
      close();
    });
  });

  createEffect(() => {
    const element = shown()?.element;
    if (!element) return;
    // An element that goes from under a resting pointer sends no event.
    const presence = new IntersectionObserver((entries) => {
      if (!entries.at(-1)?.isIntersecting) dismiss();
    });
    presence.observe(hitElement(element));
    const title = new MutationObserver(() => {
      const next = titleOf(element);
      if (next) setText(next);
      else close();
    });
    title.observe(element, { attributeFilter: ['title'] });
    onCleanup(() => {
      presence.disconnect();
      title.disconnect();
    });
  });

  return (
    <Show when={shown()} keyed>
      {(tip) => (
        <Tooltip text={text()} element={tip.element} pointer={tip.pointer} instant={tip.instant} />
      )}
    </Show>
  );
}

function Tooltip(props: Tip & { text: string; instant: boolean }) {
  let box: HTMLDivElement | undefined;
  const withKeys = () => SHORTCUT.exec(props.text);
  // The top layer clears dialogs, menus and open pickers.
  onMount(() => box?.showPopover());
  createEffect(
    on(
      () => props.text,
      () => {
        if (box) place(box, props.element, props.pointer);
      },
    ),
  );
  return (
    <div
      ref={box}
      popover="manual"
      // Screen readers have the title itself.
      aria-hidden="true"
      class="app-tooltip"
      classList={{ instant: props.instant }}
    >
      <Show when={withKeys()} fallback={props.text.slice(0, MAX_LENGTH)}>
        {(match) => (
          <>
            {match()[1]}
            <kbd>{match()[2]}</kbd>
          </>
        )}
      </Show>
    </div>
  );
}

function place(box: HTMLElement, element: HTMLElement, pointer: Point | undefined) {
  const anchor = hitBox(element);
  const list = listAround(element);
  const room = roomFor(list ?? anchor);
  box.style.maxWidth = `${Math.min(MAX_WIDTH, room.right - room.left - 2 * TOOLTIP_EDGE)}px`;
  box.style.width = box.style.webkitLineClamp = '';
  drawIn(box);

  const put = () => {
    const size = box.getBoundingClientRect();
    const spot = placeTooltip(anchor, size, room, pointer, list);
    box.style.left = `${Math.round(spot.left)}px`;
    box.style.top = `${Math.round(spot.top)}px`;
    return { height: size.height, excess: size.height - spot.maxHeight };
  };
  const { height, excess } = put();
  if (excess <= 0) return;
  // Neither side of the element has room for all of it: drop the lines that do not fit.
  const line = parseFloat(getComputedStyle(box).lineHeight);
  const lines = Math.floor(height / line) - Math.ceil(excess / line);
  box.style.webkitLineClamp = String(Math.max(1, lines));
  put();
}

/** A box whose text wraps keeps its full width; this ends it at the longest line. */
function drawIn(box: HTMLElement) {
  const range = document.createRange();
  range.selectNodeContents(box);
  const lines = range.getBoundingClientRect();
  const { left } = box.getBoundingClientRect();
  box.style.width = `${Math.ceil(lines.right - left + (lines.left - left))}px`;
}

/** What answers for `element`: a card's title button covers the card with a stretched ::after. */
function hitElement(element: HTMLElement): Element {
  const after = getComputedStyle(element, '::after');
  const stretched = after.position === 'absolute' && after.inset === '0px';
  return (stretched && element.offsetParent) || element;
}

const hitBox = (element: HTMLElement): Box => hitElement(element).getBoundingClientRect();

/** Whether the element already shows all that its title says: its text, with none of it cut off. */
function repeats(element: HTMLElement, title: string): boolean {
  if (element.innerText.trim() !== title) return false;
  return ![element, ...element.querySelectorAll('*')].some(
    (el) => el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight,
  );
}

/** Something to choose from a menu or a list. */
const isItem = (element: HTMLElement) =>
  element.matches('[role^="menuitem"], [role="option"], option');

/** The menu or list that `element` is an item of. */
function listAround(element: HTMLElement): Box | undefined {
  if (!isItem(element)) return undefined;
  // The box in which a select shows its options is no element.
  return (element.closest('[role="menu"], [role="listbox"]') ?? element).getBoundingClientRect();
}

/** The part of the window next to `anchor` that no browser preview, a native view, paints over. */
function roomFor(anchor: Box): Box {
  const room = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
  for (const element of document.querySelectorAll('.task-browser-viewport')) {
    const view = element.getBoundingClientRect();
    if (!view.width) continue;
    if (view.left >= anchor.right) room.right = Math.min(room.right, view.left);
    else if (view.right <= anchor.left) room.left = Math.max(room.left, view.right);
    else if (view.top >= anchor.bottom) room.bottom = Math.min(room.bottom, view.top);
    else if (view.bottom <= anchor.top) room.top = Math.max(room.top, view.bottom);
  }
  return room;
}
