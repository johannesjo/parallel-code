import { createSignal } from 'solid-js';

/** A type of its own: as plain text, an entry dropped on a text field would be typed into it. */
const ENTRY_DRAG_TYPE = 'application/x-parallel-code-list-entry';

/**
 * Drag to reorder: the entry in hand and the one it is over, enough to show
 * where it will land. The card list and the slots on a card share it.
 */
export function createListDrag(options: {
  indexOf: (id: string) => number;
  /** The entry in hand takes the place of the one at `index`. */
  onDrop: (id: string, index: number) => void;
}) {
  const [id, setId] = createSignal<string>();
  const [over, setOver] = createSignal<number>();
  let pending: ReturnType<typeof setTimeout> | undefined;
  const from = () => {
    const held = id();
    return held === undefined ? -1 : options.indexOf(held);
  };
  const end = () => {
    clearTimeout(pending);
    setId(undefined);
    setOver(undefined);
  };
  return {
    id,
    // A moment later: the browser takes its picture of the entry after this event, and it should not be the dimmed one.
    start: (event: DragEvent, entryId: string) => {
      event.dataTransfer?.setData(ENTRY_DRAG_TYPE, entryId);
      pending = setTimeout(() => setId(entryId));
    },
    over: (index: number | undefined) => setOver(index),
    end,
    /** The edge of the entry at `index` the one in hand lands on. */
    side: (index: number) => {
      if (id() === undefined || over() !== index || from() === index) return undefined;
      return from() < index ? 'after' : 'before';
    },
    drop: (index: number) => {
      const held = id();
      if (held !== undefined) options.onDrop(held, index);
      end();
    },
  };
}

export type ListDrag = ReturnType<typeof createListDrag>;
