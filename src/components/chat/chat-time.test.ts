import { describe, expect, it } from 'vitest';
import { messageTime, turnLength } from './chat-time';

describe('turnLength', () => {
  it('reads in seconds, then minutes, then hours', () => {
    expect(turnLength(0)).toBe('0s');
    expect(turnLength(45_900)).toBe('45s');
    expect(turnLength(185_000)).toBe('3m 05s');
    expect(turnLength(4_320_000)).toBe('1h 12m');
  });
});

describe('messageTime', () => {
  // Local times, so the day boundaries hold in any time zone the tests run in.
  const now = new Date(2026, 11, 11, 15, 0).getTime();
  // ICU may separate "AM" with a narrow no-break space.
  const shown = (at: Date) => messageTime(at.getTime(), now, 'en-US').replace(/\s/g, ' ');

  it('shows only the time for a message from today', () => {
    expect(shown(new Date(2026, 11, 11, 9, 5))).toBe('9:05 AM');
  });

  it('adds the day for an earlier date, and the year for an earlier year', () => {
    expect(shown(new Date(2026, 11, 9, 9, 5))).toBe('Dec 9, 9:05 AM');
    expect(shown(new Date(2025, 11, 11, 9, 5))).toBe('Dec 11, 2025, 9:05 AM');
  });
});
