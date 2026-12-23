import { createSignal, onCleanup, type Accessor } from 'solid-js';
import { holdPress } from '../lib/click-hold';

// Text that changes in its own fixed space, so nothing below it moves.
const IN_PLACE =
  '.thread-line:not(.whole), .thread-meta, .task-board-glyph, .thread-screen, .chat-request-hint, .thread-finish-status, .task-suggestion-actions, h3';
// What a click acts on at once, as opposed to a row, which only opens its task.
const ACTS = '.thread-answer, .thread-finish, .thread-stop, .task-suggestion';

function movesRows(record: MutationRecord): boolean {
  const at = record.target instanceof Element ? record.target : record.target.parentElement;
  return !at?.closest(IN_PLACE);
}

const rowOf = (list: HTMLElement, taskId: string) =>
  list.querySelector<HTMLElement>(`.thread-row[data-task-id="${CSS.escape(taskId)}"]`);

/**
 * Focus whose control went with an answered question: to the next waiting row, else to the
 * task's own, or the first once a merge took that one away. Always the row itself, so Enter
 * opens a task and never answers or merges one.
 */
function rowAfter(list: HTMLElement, taskId: string, answering: boolean): HTMLElement | null {
  const own = rowOf(list, taskId);
  // One that waits folded up shows no answer yet, so the row itself says that it asks.
  const stillAsks = !!own?.closest('[data-asks]');
  const next =
    answering && !stillAsks
      ? list.querySelector<HTMLElement>('[data-asks] .thread-row')
      : undefined;
  return next ?? own ?? list.querySelector<HTMLElement>('.thread-row');
}

/**
 * Rows come, go and grow by themselves while the user aims at one. So a pointer reaches an
 * answer or a merge only once the list has held still for a moment, and the keyboard stays in
 * the list when the control it was on goes. Returns how to tell it that the list came into view.
 */
export function guardThreadList(list: HTMLElement): () => void {
  let movedAt = Date.now();
  let held: { element: Element; taskId: string; answering: boolean } | undefined;
  const refocus = () => {
    if (!held || held.element.isConnected) return;
    const { taskId, answering } = held;
    held = undefined;
    const active = document.activeElement;
    if (!active || active === document.body) rowAfter(list, taskId, answering)?.focus();
  };
  const watch = new MutationObserver((records) => {
    if (records.some(movesRows)) movedAt = Date.now();
    refocus();
  });
  watch.observe(list, { childList: true, characterData: true, subtree: true });
  onCleanup(() => watch.disconnect());

  const hold = (event: MouseEvent) => {
    // A key press on a focused control clicks it too, wherever that control moved.
    if (event.detail === 0 || !(event.target instanceof Element)) return;
    if (event.target.closest(ACTS)) holdPress(event, movedAt);
  };
  list.addEventListener('mousedown', hold, true);
  list.addEventListener('click', hold, true);
  list.addEventListener('focusin', ({ target }) => {
    if (!(target instanceof Element)) return;
    const taskId = target.closest('.thread-item')?.querySelector<HTMLElement>('.thread-row')
      ?.dataset.taskId;
    held = taskId
      ? { element: target, taskId, answering: !!target.closest('.thread-answer') }
      : undefined;
  });
  // The user left by themselves, unless the control was removed under them.
  list.addEventListener('focusout', ({ target }) =>
    queueMicrotask(() => {
      if (held?.element === target && held?.element.isConnected) held = undefined;
    }),
  );
  return () => (movedAt = Date.now());
}

/** How long rows wait for the pointer or the keyboard to go on before they move after all. */
const HOLD_MS = 5_000;

/**
 * True while the user points at the list or types in it, so rows keep their place. It ends as
 * the pointer leaves, and by itself, as a pointer left lying there must not freeze the list.
 */
export function createListHold(): { held: Accessor<boolean>; watch: (list: HTMLElement) => void } {
  const [held, setHeld] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const release = () => {
    clearTimeout(timer);
    setHeld(false);
  };
  const hold = () => {
    clearTimeout(timer);
    timer = setTimeout(release, HOLD_MS);
    setHeld(true);
  };
  onCleanup(() => clearTimeout(timer));
  return {
    held,
    watch: (list) => {
      list.addEventListener('pointermove', hold);
      list.addEventListener('pointerleave', release);
      // Also for the Tab that brought the focus here: its key goes up on the new control.
      list.addEventListener('keyup', hold);
    },
  };
}
