import { describe, expect, it } from 'vitest';
import { createTweens } from './tween';

describe('createTweens', () => {
  it('eases a changed value over about 200 ms', () => {
    const tweens = createTweens(true);
    tweens.begin(0);
    tweens.ease('x', 0);
    tweens.begin(1000);
    expect(tweens.ease('x', 10)).toBe(0);
    expect(tweens.easing()).toBe(true);
    tweens.begin(1100);
    const middle = tweens.ease('x', 10);
    expect(middle).toBeGreaterThan(0);
    expect(middle).toBeLessThan(10);
    tweens.begin(1200);
    expect(tweens.ease('x', 10)).toBe(10);
    expect(tweens.easing()).toBe(false);
  });

  it('eases out: more than half way at half the time', () => {
    const tweens = createTweens(true);
    tweens.begin(0);
    tweens.ease('x', 0);
    tweens.begin(1000);
    tweens.ease('x', 10);
    tweens.begin(1100);
    expect(tweens.ease('x', 10)).toBeGreaterThan(5);
  });

  it('jumps at once without motion', () => {
    const tweens = createTweens(false);
    tweens.begin(0);
    tweens.ease('x', 0);
    tweens.begin(1000);
    expect(tweens.ease('x', 10)).toBe(10);
    expect(tweens.easing()).toBe(false);
  });

  it('starts a new key at its first value until the page is open', () => {
    const tweens = createTweens(true);
    tweens.begin(0);
    expect(tweens.ease('a', 5, 0)).toBe(5);
    tweens.open();
    tweens.begin(10);
    expect(tweens.ease('b', 5, 0)).toBe(0);
    tweens.begin(210);
    expect(tweens.ease('b', 5, 0)).toBe(5);
  });

  it('has a new key without a start value arrive where it is', () => {
    const tweens = createTweens(true);
    tweens.open();
    tweens.begin(0);
    expect(tweens.ease('c', 7)).toBe(7);
  });

  it('forgets keys not asked for in a frame, so they grow in again', () => {
    const tweens = createTweens(true);
    tweens.open();
    tweens.begin(0);
    tweens.ease('a', 4, 0);
    tweens.begin(1000);
    tweens.ease('b', 1, 1);
    tweens.sweep();
    tweens.begin(2000);
    expect(tweens.ease('a', 4, 0)).toBe(0);
  });

  it('keeps keys that were asked for', () => {
    const tweens = createTweens(true);
    tweens.open();
    tweens.begin(0);
    tweens.ease('a', 4, 0);
    tweens.begin(500);
    expect(tweens.ease('a', 4, 0)).toBe(4);
    tweens.sweep();
    tweens.begin(600);
    expect(tweens.ease('a', 4, 0)).toBe(4);
  });
});
