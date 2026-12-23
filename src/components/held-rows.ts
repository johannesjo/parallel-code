import { createMemo, createSignal, type Accessor } from 'solid-js';

export interface HeldRows<T> {
  /** What the list holds now. */
  listed: Accessor<T[]>;
  /** The rows shown, which stand still while held. */
  rows: Accessor<T[]>;
  hold: (on: boolean) => void;
}

/**
 * A list and its rows. Under the pointer the rows stand still, so one that leaves or joins
 * just then never puts another row's button in the click's way.
 */
export function createHeldRows<T>(list: Accessor<T[]>): HeldRows<T> {
  const [held, setHeld] = createSignal(false);
  const listed = createMemo(list, [], {
    equals: (a, b) => a.length === b.length && a.every((item, i) => item === b[i]),
  });
  const rows = createMemo<T[]>((shown) => (held() ? shown : listed()), []);
  return { listed, rows, hold: setHeld };
}
