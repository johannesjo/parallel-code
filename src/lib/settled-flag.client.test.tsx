import { createRoot, createSignal } from 'solid-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHeldFlag, createSettledFlag } from './settled-flag';

describe('createSettledFlag', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function setup(initial: boolean) {
    return createRoot((dispose) => {
      const [source, setSource] = createSignal(initial);
      const settled = createSettledFlag(source, 60);
      return { settled, setSource, dispose };
    });
  }

  it('starts with the source value so a mounted active panel is not delayed', () => {
    const { settled, dispose } = setup(true);
    expect(settled()).toBe(true);
    dispose();
  });

  it('turns true only after the source stayed true for the delay', () => {
    const { settled, setSource, dispose } = setup(false);
    setSource(true);
    vi.advanceTimersByTime(59);
    expect(settled()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(settled()).toBe(true);
    dispose();
  });

  it('never turns true when the source is only briefly true', () => {
    const { settled, setSource, dispose } = setup(false);
    setSource(true);
    vi.advanceTimersByTime(30);
    setSource(false);
    vi.advanceTimersByTime(100);
    expect(settled()).toBe(false);
    dispose();
  });

  it('turns false immediately', () => {
    const { settled, setSource, dispose } = setup(true);
    setSource(false);
    expect(settled()).toBe(false);
    dispose();
  });
});

describe('createHeldFlag', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function setup(initial: boolean) {
    return createRoot((dispose) => {
      const [source, setSource] = createSignal(initial);
      // Read along with the source but no part of the answer, like an agent's running output.
      const [noise, setNoise] = createSignal(0);
      const held = createHeldFlag(() => {
        noise();
        return source();
      }, 1_000);
      return { held, setSource, setNoise, dispose };
    });
  }

  it('starts with the source value', () => {
    for (const initial of [true, false]) {
      const { held, dispose } = setup(initial);
      expect(held()).toBe(initial);
      dispose();
    }
  });

  it('turns true at once and false only after the source stayed false for the hold', () => {
    const { held, setSource, dispose } = setup(false);
    setSource(true);
    expect(held()).toBe(true);
    setSource(false);
    vi.advanceTimersByTime(999);
    expect(held()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(held()).toBe(false);
    dispose();
  });

  it('stays true while the source flips quickly', () => {
    const { held, setSource, dispose } = setup(true);
    for (let i = 0; i < 5; i++) {
      setSource(false);
      vi.advanceTimersByTime(600);
      expect(held()).toBe(true);
      setSource(true);
      vi.advanceTimersByTime(600);
      expect(held()).toBe(true);
    }
    dispose();
  });

  it('ends its hold on time although something else the source reads keeps changing', () => {
    const { held, setSource, setNoise, dispose } = setup(true);
    setSource(false);
    for (let i = 0; i < 10; i++) {
      setNoise((n) => n + 1);
      vi.advanceTimersByTime(100);
    }
    expect(held()).toBe(false);
    dispose();
  });
});
