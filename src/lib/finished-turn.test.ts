import { expect, it } from 'vitest';
import { FINISHED_RESULT_CHARS, restoreFinishedTurn } from './finished-turn';

it('restores a saved turn with only what it knows', () => {
  expect(restoreFinishedTurn({ at: 5 })).toEqual({ at: 5 });
  expect(
    restoreFinishedTurn({ at: 5, result: 'Retries\nback off.', asks: true, hidden: true, more: 1 }),
  ).toEqual({ at: 5, result: 'Retries back off.', asks: true, hidden: true });
  expect(restoreFinishedTurn({ at: 5, result: 7, asks: 'yes', hidden: 1 })).toEqual({ at: 5 });
});

it('cuts a result longer than the list shows', () => {
  const restored = restoreFinishedTurn({ at: 5, result: 'word '.repeat(500) });
  expect(restored?.result?.length).toBeLessThanOrEqual(FINISHED_RESULT_CHARS);
});

it.each([undefined, null, 'a turn', [5], {}, { at: '5' }, { at: Number.NaN }])(
  'drops %j',
  (value) => {
    expect(restoreFinishedTurn(value)).toBeUndefined();
  },
);
