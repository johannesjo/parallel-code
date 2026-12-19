import { For, Show, createEffect, createSignal, on, onCleanup } from 'solid-js';
import { Portal } from 'solid-js/web';
import {
  createAnchorEffect,
  createHeldSignal,
  placeBelow,
  type BelowAnchor,
} from '../lib/floating';
import { AnnotationBubble } from './AnnotationBubble';
import type { DocumentAnnotation } from './types';
import { focusAnnotation, registerPinnedBubble, workspaceUi } from './workspace-ui';
import { commentNumber } from './comment-list';

interface AnnotationMarkerProps {
  /** Portalled controls must follow their owning panel’s visibility. */
  floatingUiVisible?: boolean;
  annotations: DocumentAnnotation[];
}

/** Widest the popover gets; narrower windows leave a margin either side. */
const POP_WIDTH = 440;
const EDGE = 12;
/** How long the popover stays once the pointer leaves it or the symbol. */
export const HOVER_HOLD_MS = 150;

/**
 * Flush under the symbol, right-aligned with it, and kept inside the window;
 * above the symbol when the popover would not fit below and has more room up.
 */
export function placePopover(anchor: DOMRect, height?: number): BelowAnchor {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  return placeBelow(anchor, Math.min(POP_WIDTH, viewport.width - 64), viewport, EDGE, height);
}

/**
 * The symbol the pointer entered last. One note shows at a time: entering
 * another symbol shuts the note before it at once, not after its hover hold.
 */
const [pointedMarker, setPointedMarker] = createSignal<symbol | null>(null);

/** Whether focus is in a text field inside `root`, such as a comment being edited. */
function typingIn(root: HTMLElement | undefined): boolean {
  const el = document.activeElement;
  return !!el && !!root?.contains(el) && el.matches('input, textarea');
}

/** Numbers the marker shows before it folds the rest into "+k". */
const SHOWN_NUMBERS = 3;

function numbersOf(annotations: readonly DocumentAnnotation[]): number[] {
  return annotations.map((a) => commentNumber(a.id)).filter((n): n is number => n !== undefined);
}

function describe(annotations: readonly DocumentAnnotation[]): string {
  const numbers = numbersOf(annotations);
  if (numbers.length === 0) return 'Comment on this passage';
  if (numbers.length === 1) return `Comment ${numbers[0]} on this passage`;
  const last = numbers[numbers.length - 1];
  return `Comments ${numbers.slice(0, -1).join(', ')} and ${last} on this passage`;
}

/** "3", "2 3", or "2 3 4 +1": compact, with the full list in the aria-label. */
function numberText(annotations: readonly DocumentAnnotation[]): string {
  const numbers = numbersOf(annotations);
  const shown = numbers.slice(0, SHOWN_NUMBERS).join(' ');
  const more = numbers.length - SHOWN_NUMBERS;
  return more > 0 ? `${shown} +${more}` : shown;
}

/** A question the agent has not come back on yet. */
function isAwaitingAnswer(annotation: DocumentAnnotation): boolean {
  return annotation.kind === 'question' && annotation.answerStatus === 'pending';
}

/**
 * The notes on a passage as a symbol in its margin. They open over the
 * document on hover, on keyboard focus, or pinned by a click, so the prose
 * reads exactly as it does without them. The popover floats over the window
 * rather than sitting in the block: a page's own CSS can clip what is inside
 * its elements, and nothing in the workspace may paint over an open note.
 */
export function AnnotationMarker(props: AnnotationMarkerProps) {
  let root: HTMLDivElement | undefined;
  let button: HTMLButtonElement | undefined;
  let pop: HTMLDivElement | undefined;
  const [pinned, setPinned] = createSignal(false);
  createEffect(() => {
    const id = workspaceUi.focusedAnnotationId;
    if (props.floatingUiVisible === false || !id || !props.annotations.some((a) => a.id === id))
      return;
    setPinned(true);
    const frame = requestAnimationFrame(() => {
      const note = pop?.querySelector<HTMLElement>(`[data-annotation-id="${CSS.escape(id)}"]`);
      note?.scrollIntoView({ block: 'nearest' });
      note?.focus({ preventScroll: true });
    });
    onCleanup(() => cancelAnimationFrame(frame));
  });
  const [focused, setFocused] = createSignal(false);
  const hover = createHeldSignal<boolean>(HOVER_HOLD_MS);
  const self = Symbol('marker');
  const replaced = () => pointedMarker() !== null && pointedMarker() !== self;
  const open = () =>
    props.floatingUiVisible !== false && (pinned() || focused() || hover.value() === true);
  function enter() {
    hover.set(true);
    setPointedMarker(self);
  }
  // Released on the way out, so another note closing later still fades.
  const release = () => {
    if (pointedMarker() === self) setPointedMarker(null);
  };
  function leave() {
    hover.clear();
    release();
  }
  // Deleting its last note under the pointer removes it without a mouseleave.
  onCleanup(release);
  const [pos, setPos] = createSignal<BelowAnchor | null>(null);
  const awaiting = () => props.annotations.some(isAwaitingAnswer);
  const label = () =>
    `${describe(props.annotations)}${awaiting() ? ', waiting for an answer' : ''}`;

  function place() {
    // The popover is hidden with visibility, not display, so its height is
    // measurable before it opens.
    if (button) setPos(placePopover(button.getBoundingClientRect(), pop?.offsetHeight));
  }
  createAnchorEffect(open, place);
  createEffect(() => {
    if (!open()) return;
    const observer = new ResizeObserver(place);
    const block = root?.closest('.doc-block');
    if (block) observer.observe(block);
    if (pop) observer.observe(pop);
    onCleanup(() => observer.disconnect());
  });

  /** The symbol and its popover count as one thing for focus and clicks. */
  const inside = (node: EventTarget | null) =>
    node instanceof Node && (!!root?.contains(node) || !!pop?.contains(node));

  // A pinned bubble covers the prose, so anything else the reader does closes it.
  createEffect(() => {
    if (!pinned()) return;
    const outside = (e: MouseEvent) => {
      if (!inside(e.target)) close();
    };
    document.addEventListener('mousedown', outside);
    onCleanup(() => document.removeEventListener('mousedown', outside));
  });

  /**
   * Shuts the bubble however it was opened. Focus goes back to the symbol
   * first when it sat inside the popover, so it is not dropped as that hides.
   */
  function close() {
    if (pop?.contains(document.activeElement)) button?.focus();
    setPinned(false);
    if (props.annotations.some((a) => a.id === workspaceUi.focusedAnnotationId))
      focusAnnotation(null);
    setFocused(false);
    hover.clear();
  }

  // A pinned or focused note gives way too, unless the reader is typing in it.
  createEffect(
    on(
      pointedMarker,
      () => {
        if (!replaced() || typingIn(pop)) return;
        if (pinned() || focused()) close();
        // Off now, not after the hold: the pointer may leave the other symbol first.
        hover.set(false);
      },
      { defer: true },
    ),
  );

  // Escape anywhere in the workspace closes a pinned bubble before anything
  // else does; with the focus elsewhere, the handler below never sees the key.
  createEffect(() => {
    if (!pinned()) return;
    onCleanup(registerPinnedBubble(close));
  });

  // Bound natively, not delegated: the key has to stop at the bubble, before
  // the window's shortcuts or a dialog under the popover take it for their own
  // Escape and close more than the note.
  function onKeyDown(e: KeyboardEvent) {
    if (e.key !== 'Escape' || !open()) return;
    e.stopPropagation();
    close();
  }

  function onFocusOut(e: FocusEvent) {
    if (!inside(e.relatedTarget)) setFocused(false);
  }

  return (
    <div
      ref={root}
      class="docws-marker"
      classList={{
        'is-pinned': pinned(),
        'is-question': props.annotations.some((a) => a.kind === 'question'),
      }}
      on:keydown={onKeyDown}
      onMouseEnter={enter}
      onMouseLeave={leave}
      onFocusIn={() => setFocused(true)}
      onFocusOut={onFocusOut}
    >
      <button
        ref={button}
        type="button"
        class="docws-marker-btn"
        aria-label={label()}
        aria-expanded={pinned()}
        onClick={(e) => {
          const next = !pinned();
          if (next) setPinned(true);
          else close();
          // Focus alone holds the bubble open, so a click that closes it has to
          // give the focus back. A keyboard activation (detail 0) keeps it.
          if (!next && e.detail > 0) e.currentTarget.blur();
        }}
      >
        {/* A question waiting on its agent spins in the margin, so the wait is
            visible without opening the bubble to read "Answering…". */}
        <Show
          when={awaiting()}
          fallback={
            <span class="docws-marker-numbers" aria-hidden="true">
              {numberText(props.annotations)}
            </span>
          }
        >
          <span class="inline-spinner" aria-hidden="true" />
        </Show>
      </button>
      <Portal>
        <div
          ref={pop}
          class="docws-marker-pop"
          inert={props.floatingUiVisible === false}
          classList={{ 'is-open': open() && pos() !== null, 'is-replaced': replaced() }}
          role="group"
          aria-label={label()}
          style={{
            visibility: props.floatingUiVisible === false ? 'hidden' : undefined,
            transition: props.floatingUiVisible === false ? 'none' : undefined,
            top: `${pos()?.top ?? 0}px`,
            right: `${pos()?.right ?? 0}px`,
            'max-height': `min(60vh, ${pos()?.maxHeight ?? 0}px)`,
          }}
          on:keydown={onKeyDown}
          onMouseEnter={enter}
          onMouseLeave={leave}
          onFocusIn={() => setFocused(true)}
          onFocusOut={onFocusOut}
        >
          <For each={props.annotations}>
            {(annotation) => <AnnotationBubble annotation={annotation} />}
          </For>
        </div>
      </Portal>
    </div>
  );
}
