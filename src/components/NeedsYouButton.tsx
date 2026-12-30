import { Show, createMemo } from 'solid-js';
import { documentFocused, sidebarOpen } from '../store/project-pages';
import { computeNeedsYou } from '../store/sidebar-attention';
import { store } from '../store/store';
import { needYouLabel } from '../store/waiting-threads';
import { createWaitingOpener } from './AttentionTray';

/**
 * How much waits on the user, in the title bar while the sidebar and its Needs you list are
 * hidden, so that hiding them does not hide that. A focused document is left in peace.
 */
export function NeedsYouButton() {
  const waiting = createWaitingOpener();
  const entries = createMemo(() =>
    store.sidebarNeedsInputFirst && !sidebarOpen() && !documentFocused() ? computeNeedsYou() : [],
  );
  const label = () => `${needYouLabel(entries().length)}: open the next one`;

  let lastOpened: string | undefined;
  /** The longest wait first; each further click moves on to the next one. */
  function openNext(): void {
    const list = entries();
    const last = list.findIndex((entry) => entry.key === lastOpened);
    const from = last < 0 ? list.findIndex((e) => e.taskId === store.activeTaskId) : last;
    const next = list[(from + 1) % list.length];
    if (!next) return;
    lastOpened = next.key;
    waiting.open(next);
  }

  return (
    <>
      <Show when={entries().length > 0}>
        <button
          type="button"
          class="needs-you-button"
          title={label()}
          aria-label={label()}
          onClick={openNext}
        >
          {entries().length}
        </button>
      </Show>
      <waiting.ReviewDialog />
    </>
  );
}
