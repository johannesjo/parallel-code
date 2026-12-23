import { createMemo, type Accessor } from 'solid-js';

export interface HeldRows<T> {
  /** What the list holds now. */
  listed: Accessor<T[]>;
  /** The rows shown, which stand still while held. */
  rows: Accessor<T[]>;
}

/**
 * A list and its rows. While `held` the rows stand still, so one that leaves or joins just
 * then never puts another row's button in the click's way.
 */
export function createHeldRows<T>(list: Accessor<T[]>, held: Accessor<boolean>): HeldRows<T> {
  const listed = createMemo(list, [], {
    equals: (a, b) => a.length === b.length && a.every((item, i) => item === b[i]),
  });
  const rows = createMemo<T[]>((shown) => (held() ? shown : listed()), []);
  return { listed, rows };
}
