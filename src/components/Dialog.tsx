import {
  Show,
  createEffect,
  createMemo,
  createUniqueId,
  on,
  onCleanup,
  useContext,
  type JSX,
} from 'solid-js';
import { Portal } from 'solid-js/web';
import { createFocusRestore } from '../lib/focus-restore';
import { createFocusTrap } from '../lib/focus-trap';
import {
  DialogsHiddenContext,
  ShownViewContext,
  isTopmost,
  isUnderFullWindow,
  popDialog,
  pushDialog,
} from '../lib/dialog-stack';
import { theme } from '../lib/theme';

interface DialogProps {
  open: boolean;
  onClose: () => void;
  width?: string;
  zIndex?: number;
  /**
   * For a view that fills the window: it starts below the app's own title bar, so
   * the window can still be moved and minimised, and closes once the user goes to
   * another view from there. macOS has no such bar.
   */
  fullWindow?: boolean;
  panelStyle?: JSX.CSSProperties;
  /** Overrides on the backdrop, e.g. a darker one for a dialog that is all there is to read. */
  overlayStyle?: JSX.CSSProperties;
  /** Element id whose text labels this dialog (sets aria-labelledby). */
  labelledBy?: string;
  /** Accessible name for dialogs without a visible title. */
  ariaLabel?: string;
  /** Element id (or space-separated list) describing this dialog (aria-describedby). */
  describedBy?: string;
  /** False for dialogs holding work a stray click must not throw away; Escape and Cancel still close. */
  closeOnBackdrop?: boolean;
  children: JSX.Element;
}

export function Dialog(props: DialogProps) {
  let panelRef: HTMLDivElement | undefined;
  const dialogId = createUniqueId();
  const hidden = useContext(DialogsHiddenContext);
  const shown = () => props.open && !hidden();

  // Armed by a dialog opened in view, so focus saved and restored is this
  // task's. Hiding must not send focus back into the task being left; a dialog
  // closed in the background restores focus once its task returns. One opened
  // in the background skips it: on return, focus is still the other task's.
  const restore = createMemo<'off' | 'armed' | 'skip'>((was) => {
    if (!props.open) return was === 'armed' && hidden() ? 'armed' : 'off';
    if (was !== 'off') return was;
    return hidden() ? 'skip' : 'armed';
  }, 'off');
  createFocusRestore(() => restore() === 'armed');
  // Only the topmost dialog traps Tab. Two live traps fight over every press:
  // the lower one moves focus into its own panel, then the upper one sees focus
  // outside itself and resets to its first control, so Tab never advances.
  createFocusTrap(
    () => shown() && isTopmost(dialogId),
    () => panelRef,
  );

  // Closes for something else to be seen, as on a click beside it, unless it holds work.
  const giveWay = () => {
    if (props.closeOnBackdrop !== false) props.onClose();
  };

  // Register / unregister with the global dialog stack so only the
  // topmost panel claims aria-modal.
  createEffect(() => {
    if (!props.open) return;
    pushDialog(dialogId, hidden, props.fullWindow, giveWay);
    onCleanup(() => popDialog(dialogId));
  });

  // A view the user goes to from the title bar would stay hidden behind this one,
  // yet its fields take the keyboard, and so would what the board's controls there
  // open.
  const view = useContext(ShownViewContext);
  createEffect(() => {
    if (!props.fullWindow || !shown()) return;
    createEffect(on(view, giveWay, { defer: true }));
    const onClick = (e: MouseEvent) => {
      if (e.target instanceof Element && e.target.closest('.task-board-controls')) giveWay();
    };
    document.addEventListener('click', onClick, true);
    onCleanup(() => document.removeEventListener('click', onClick, true));
  });

  // A viewer may lie over everything, popovers included, but not over Settings
  // opened from the title bar while it shows.
  const layer = () =>
    props.zIndex === undefined || (props.fullWindow && !isTopmost(dialogId))
      ? 'var(--z-modal)'
      : String(props.zIndex);

  // Hiding drops focus, so the field last focused gets it back on return.
  let lastFocused: HTMLElement | undefined;

  // Opened from a shortcut, focus would stay in the terminal behind the
  // overlay and keystrokes would reach the agent. A frame later, so a child
  // that focuses its own field on mount keeps it.
  createEffect(() => {
    if (!shown()) return;
    const frame = requestAnimationFrame(() => {
      if (!panelRef || panelRef.contains(document.activeElement)) return;
      const target =
        lastFocused?.isConnected && panelRef.contains(lastFocused) ? lastFocused : panelRef;
      target.focus();
    });
    onCleanup(() => cancelAnimationFrame(frame));
  });

  // Escape closes only the topmost dialog.
  createEffect(() => {
    if (!shown()) return;
    const handler = (e: KeyboardEvent) => {
      // An Escape during IME composition cancels the conversion, not the dialog.
      if (e.key !== 'Escape' || e.isComposing) return;
      if (!isTopmost(dialogId)) return;
      // Solid delegates its handlers to document too, where stopPropagation
      // cannot reach this listener: an Escape a control inside already took
      // (e.g. cancelling a rename) is marked handled instead.
      if (e.defaultPrevented) return;
      e.stopPropagation();
      props.onClose();
    };
    document.addEventListener('keydown', handler);
    onCleanup(() => document.removeEventListener('keydown', handler));
  });

  // Scroll the panel with arrow/page keys, but ONLY when the panel itself
  // is focused — not when events bubble from interactive children like
  // <select>, <input>, etc.  We use a native listener (not SolidJS delegation)
  // so we can check e.target reliably.
  createEffect(() => {
    if (!props.open) return;
    const el = panelRef;
    if (!el) return;

    const step = 40;
    const page = 200;
    const handler = (e: KeyboardEvent) => {
      if (e.target !== el) return;
      // A dialog with a pinned footer scrolls an inner region, not the panel.
      const target = el.querySelector<HTMLElement>('[data-dialog-scroll]') ?? el;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        target.scrollTop += step;
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        target.scrollTop -= step;
      } else if (e.key === 'PageDown') {
        e.preventDefault();
        target.scrollTop += page;
      } else if (e.key === 'PageUp') {
        e.preventDefault();
        target.scrollTop -= page;
      }
    };
    el.addEventListener('keydown', handler);
    onCleanup(() => el.removeEventListener('keydown', handler));
  });

  let pressedBackdrop = false;

  return (
    <Portal>
      <Show when={props.open}>
        <div
          class="dialog-overlay"
          style={{
            position: 'fixed',
            inset: '0',
            top:
              props.fullWindow || isUnderFullWindow(dialogId) ? 'var(--full-window-top, 0px)' : '0',
            // The panel's shadow would fall on the title bar above it.
            overflow: props.fullWindow ? 'clip' : undefined,
            display: hidden() ? 'none' : 'flex',
            'align-items': 'center',
            'justify-content': 'center',
            background: 'rgba(0,0,0,0.55)',
            'z-index': layer(),
            ...props.overlayStyle,
          }}
          // Shortcuts treat any visible .dialog-overlay as modal (see shortcuts.ts).
          hidden={hidden()}
          // Solid passes presses in a portal on to its owner's handlers, and a
          // task's agent pane focuses its own input on any press: a field here
          // would lose the keyboard the moment it is clicked.
          onPointerDown={(e) => e.stopPropagation()}
          // A drag between the panel and the backdrop, either way, clicks the
          // backdrop too (their common ancestor); only a press that began and
          // ended there closes.
          onMouseDown={(e) => (pressedBackdrop = e.target === e.currentTarget)}
          onMouseUp={(e) => {
            if (e.target !== e.currentTarget) pressedBackdrop = false;
          }}
          onClick={(e) => {
            const closes =
              e.target === e.currentTarget && pressedBackdrop && props.closeOnBackdrop !== false;
            pressedBackdrop = false;
            if (closes) props.onClose();
          }}
        >
          <div
            ref={panelRef}
            tabIndex={0}
            role="dialog"
            data-dialog-id={dialogId}
            aria-modal={isTopmost(dialogId) ? 'true' : undefined}
            aria-labelledby={props.labelledBy}
            aria-label={props.labelledBy ? undefined : props.ariaLabel}
            aria-describedby={props.describedBy}
            class="dialog-panel"
            style={{
              background: theme.islandBg,
              border: `1px solid ${theme.border}`,
              'border-radius': 'var(--radius-lg)',
              padding: '28px',
              width: props.width ?? '400px',
              'max-height': '80vh',
              overflow: 'auto',
              display: 'flex',
              'flex-direction': 'column',
              gap: '16px',
              outline: 'none',
              'box-shadow':
                '0 12px 48px rgba(0,0,0,0.5), 0 0 0 1px color-mix(in srgb, var(--fg) 3%, transparent) inset',
              ...props.panelStyle,
            }}
            onClick={(e) => e.stopPropagation()}
            onFocusIn={(e) => {
              if (e.target instanceof HTMLElement) lastFocused = e.target;
            }}
          >
            {props.children}
          </div>
        </div>
      </Show>
    </Portal>
  );
}
