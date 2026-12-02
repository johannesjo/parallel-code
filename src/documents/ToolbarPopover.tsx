import { Show, createUniqueId, type JSX } from 'solid-js';
import { createPopover } from '../components/create-popover';

/** A disclosure with ordinary Tab navigation for the workspace's mixed buttons and settings. */
export function ToolbarPopover(props: {
  label: string;
  icon: JSX.Element;
  children: (close: () => void) => JSX.Element;
}) {
  const id = createUniqueId();
  let trigger: HTMLButtonElement | undefined;
  let panel: HTMLDivElement | undefined;
  const popover = createPopover(
    () => trigger,
    () => panel,
  );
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
        ref={trigger}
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
        <div ref={panel} id={id} role="dialog" aria-label={props.label} class="docws-options">
          {props.children(close)}
        </div>
      </Show>
    </div>
  );
}
