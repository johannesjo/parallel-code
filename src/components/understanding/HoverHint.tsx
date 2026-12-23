import { Show, createEffect, createSignal, createUniqueId, onCleanup, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import {
  createAnchorEffect,
  createHeldSignal,
  placeBelow,
  type BelowAnchor,
} from '../../lib/floating';

const HINT_WIDTH = 300;
/** Room a hint is taken to need until it is drawn and can be measured. */
const HINT_HEIGHT = 200;

/**
 * Hover and keyboard-focus popover anchored to a control. Wraps the control; `children`
 * renders it and gives it `aria-describedby={describedBy()}`, and `hint`
 * renders the popover body from the `.tour-hint-*` parts.
 */
export function HoverHint(props: {
  hint: () => JSX.Element;
  /** Extra class on the wrapper, for callers that position the control through it. */
  class?: string;
  children: (describedBy: () => string | undefined) => JSX.Element;
}) {
  const id = createUniqueId();
  const held = createHeldSignal<boolean>(150);
  const open = () => !!held.value();
  const [position, setPosition] = createSignal<BelowAnchor>({ top: 0, right: 0, maxHeight: 0 });
  let anchor: HTMLDivElement | undefined;
  let hint: HTMLDivElement | undefined;

  createAnchorEffect(open, () => {
    if (!anchor) return;
    setPosition(
      placeBelow(
        anchor.getBoundingClientRect(),
        Math.min(HINT_WIDTH, window.innerWidth - 24),
        { width: window.innerWidth, height: window.innerHeight },
        12,
        // Its real height, so a long hint goes above the control before it runs off
        // the window's foot, and a short one above rests on the control.
        hint?.offsetHeight || HINT_HEIGHT,
      ),
    );
  });

  // Any press dismisses the hint, so one that missed the pointer leaving is never
  // stuck. Capturing, because dialogs stop presses from bubbling.
  createEffect(() => {
    if (!open()) return;
    const close = () => held.set(false);
    document.addEventListener('pointerdown', close, true);
    onCleanup(() => document.removeEventListener('pointerdown', close, true));
  });

  return (
    <>
      <div
        ref={anchor}
        class={props.class ? `tour-hint-anchor ${props.class}` : 'tour-hint-anchor'}
        onMouseEnter={() => held.set(true)}
        // Closes even while the control keeps focus: a clicked button stays
        // focused, and the hint would otherwise outlive the pointer.
        onMouseLeave={() => held.clear()}
        onFocusIn={(event) => {
          // Only keyboard focus moving here from another control. A click, or a
          // dialog handing focus back as it closes (from nowhere, and marked
          // :focus-visible when Enter or Escape closed it), would open the hint
          // with the pointer elsewhere and no way to leave it.
          if (
            event.relatedTarget instanceof Element &&
            event.target instanceof Element &&
            event.target.matches(':focus-visible')
          )
            held.set(true);
        }}
        onFocusOut={(event) => {
          if (!(event.relatedTarget instanceof Node) || !anchor?.contains(event.relatedTarget))
            held.set(false);
        }}
      >
        {props.children(() => (open() ? id : undefined))}
      </div>
      <Show when={open()}>
        <Portal>
          <div
            ref={hint}
            id={id}
            role="tooltip"
            class="tour-hint"
            style={{
              top: `${position().top}px`,
              right: `${position().right}px`,
              width: `${HINT_WIDTH}px`,
            }}
          >
            {props.hint()}
          </div>
        </Portal>
      </Show>
    </>
  );
}
