import { Show, createEffect, createUniqueId, type JSX } from 'solid-js';
import { createPopover } from '../components/create-popover';

/** A disclosure with ordinary Tab navigation for the workspace's mixed buttons and settings. */
export function ToolbarPopover(props: {
  label: string;
  icon: JSX.Element;
  /** Hands the trigger to a caller that returns focus to it. */
  triggerRef?: (trigger: HTMLButtonElement) => void;
  children: (close: () => void) => JSX.Element;
}) {
  const id = createUniqueId();
  let trigger: HTMLButtonElement | undefined;
  let panel: HTMLDivElement | undefined;
  const popover = createPopover(
    () => trigger,
    () => panel,
  );
  // The document's own overlays (block toolbar, open notes, tour route) float
  // over the window, above the whole tile, so a panel layered in the header
  // slid under them. The top layer clears them, while the panel keeps its
  // place in the tab order and still hides with its tile.
  createEffect(() => {
    if (popover.open()) panel?.showPopover();
  });
  function close() {
    popover.setShown(false);
    trigger?.focus({ preventScroll: true });
  }
  return (
    <div
      class="docws-popover-anchor"
      onFocusOut={(event) => {
        if (
          event.relatedTarget instanceof Node &&
          !event.currentTarget.contains(event.relatedTarget)
        )
          popover.setShown(false);
      }}
    >
      <button
        ref={(el) => {
          trigger = el;
          props.triggerRef?.(el);
        }}
        type="button"
        class="docws-btn docws-popover-trigger"
        title={props.label}
        aria-label={props.label}
        aria-haspopup="dialog"
        aria-expanded={popover.open()}
        aria-controls={popover.open() ? id : undefined}
        onClick={() => popover.setShown(!popover.open())}
      >
        {props.icon}
      </button>
      <Show when={popover.open()}>
        <div
          ref={panel}
          id={id}
          role="dialog"
          aria-label={props.label}
          class="docws-options"
          popover="manual"
        >
          {props.children(close)}
        </div>
      </Show>
    </div>
  );
}
