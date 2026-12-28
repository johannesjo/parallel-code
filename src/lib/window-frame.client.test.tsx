import { createRoot, createSignal } from 'solid-js';
import { afterEach, describe, expect, it } from 'vitest';
import { markWindowFrame } from './window-frame';

const marks = () => {
  const { windowBorder, windowFocused, windowMaximized, belowTitleBar } =
    document.documentElement.dataset;
  return { windowBorder, windowFocused, windowMaximized, belowTitleBar };
};

let dispose: (() => void) | undefined;
afterEach(() => dispose?.());

describe('markWindowFrame', () => {
  it('follows the window, so the stylesheet can draw its frame from <html>', () => {
    const [focused, setFocused] = createSignal(true);
    const [maximized, setMaximized] = createSignal(false);
    dispose = createRoot((end) => {
      markWindowFrame({ border: true, focused, maximized, titleBarShows: () => true });
      return end;
    });
    expect(marks()).toEqual({
      windowBorder: 'true',
      windowFocused: 'true',
      windowMaximized: 'false',
      belowTitleBar: 'true',
    });
    setFocused(false);
    setMaximized(true);
    expect(marks()).toMatchObject({ windowFocused: 'false', windowMaximized: 'true' });
  });

  it('lets a full-window view use the whole window while no title bar shows', () => {
    const [titleBarShows, setTitleBarShows] = createSignal(true);
    const always = () => true;
    dispose = createRoot((end) => {
      markWindowFrame({ border: true, focused: always, maximized: always, titleBarShows });
      return end;
    });
    setTitleBarShows(false);
    expect(marks().belowTitleBar).toBe('false');
    setTitleBarShows(true);
    expect(marks().belowTitleBar).toBe('true');
  });
});
