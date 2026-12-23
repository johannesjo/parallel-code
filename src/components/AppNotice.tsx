import { Show, onCleanup } from 'solid-js';
import { Portal } from 'solid-js/web';
import { getDeepActiveElement } from '../lib/dom-focus';
import { linkButtonStyle } from '../lib/theme';
import { store } from '../store/core';
import {
  clearNotification,
  earlierFailures,
  holdNotification,
  notificationAction,
} from '../store/notification';
import type { AppStore } from '../store/types';
import { AlertIcon, CircleCheckIcon, CloseIcon } from './icons';

/** A check for finished work, an alert for a failure; nothing for any other message. */
export function NoticeIcon(props: { tone: AppStore['notificationTone'] }) {
  return (
    <>
      <Show when={props.tone === 'success'}>
        <span class="app-notice-check" aria-hidden="true">
          <CircleCheckIcon size={16} />
        </span>
      </Show>
      <Show when={props.tone === 'error'}>
        <span class="app-notice-error" role="img" aria-label="Error">
          <AlertIcon size={16} />
        </span>
      </Show>
    </>
  );
}

/**
 * The app's short notices, at the bottom of the window. In the body, as dialogs are:
 * inside the app's frame a dialog's backdrop would cover them and take their clicks.
 * Both live regions stay mounted: screen readers announce changes to an existing region,
 * not a region that appears with its text. A failure is read at once, the rest when it suits.
 */
export function AppNotice(props: { onShowRecent: () => void }) {
  const failed = () => store.notificationTone === 'error';
  return (
    <Portal>
      <div role="status" aria-live="polite">
        <Show when={store.notification && !failed()}>
          <Notice onShowRecent={props.onShowRecent} />
        </Show>
      </div>
      <div role="alert">
        <Show when={store.notification && failed()}>
          <Notice onShowRecent={props.onShowRecent} />
        </Show>
      </div>
    </Portal>
  );
}

function Notice(props: { onShowRecent: () => void }) {
  let root: HTMLDivElement | undefined;
  const inside = (target: EventTarget | null) =>
    target instanceof Node && root?.contains(target) === true;

  // What last had the keyboard outside the notice gets it back when the notice goes. Not
  // the event's relatedTarget: Shift+Tab from the start of the window arrives without one.
  let outside = getDeepActiveElement() as HTMLElement | null;
  const onFocusIn = (e: FocusEvent) => {
    const isInside = inside(e.target);
    if (!isInside) outside = getDeepActiveElement() as HTMLElement | null;
    holdNotification('focus', isInside);
  };
  document.addEventListener('focusin', onFocusIn);
  onCleanup(() => {
    document.removeEventListener('focusin', onFocusIn);
    if (inside(document.activeElement)) outside?.focus();
    holdNotification('pointer', false);
    holdNotification('focus', false);
  });

  return (
    <div
      ref={root}
      class="app-notice"
      onClick={() => clearNotification()}
      // A click here must not take the keyboard from the terminal or field in use.
      onMouseDown={(e) => e.preventDefault()}
      // On move, not on enter: a notice that comes up under a resting pointer goes by itself.
      onPointerMove={() => holdNotification('pointer', true)}
      onPointerLeave={() => holdNotification('pointer', false)}
      onFocusOut={(e) => {
        if (!inside(e.relatedTarget)) holdNotification('focus', false);
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        // Marked handled, so the same press does not also close what is open behind it.
        e.preventDefault();
        clearNotification();
      }}
    >
      <Show when={store.notificationBusy}>
        <span class="inline-spinner" aria-hidden="true" />
      </Show>
      <NoticeIcon tone={store.notificationTone} />
      <div class="app-notice-body">
        <div class="app-notice-text">{store.notification}</div>
        <Show when={notificationAction()}>
          {(action) => (
            <button
              type="button"
              style={{ ...linkButtonStyle, color: 'inherit', 'font-size': 'inherit' }}
              onClick={(e) => {
                // The notice dismisses on any click; clear it before running, so a notice the action shows stays up.
                e.stopPropagation();
                const { run } = action();
                clearNotification();
                run();
              }}
            >
              {action().label}
            </button>
          )}
        </Show>
        <Show when={store.notificationTone === 'error' && earlierFailures()}>
          {(count) => (
            <button
              type="button"
              style={linkButtonStyle}
              title="Show recent messages"
              onClick={(e) => {
                e.stopPropagation();
                props.onShowRecent();
              }}
            >
              {count()} earlier
            </button>
          )}
        </Show>
      </div>
      {/* Its click reaches the notice, which goes on any click. */}
      <button type="button" class="app-notice-close" aria-label="Dismiss">
        <CloseIcon size={12} />
      </button>
    </div>
  );
}
