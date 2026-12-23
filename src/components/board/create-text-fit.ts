import { createEffect, createMemo, onCleanup } from 'solid-js';

// Wider than any scrollbar: fewer buttons can drop the board's scrollbar, and the
// width that frees must not bring the buttons back, or the card would flip forever.
const REGROW_PX = 24;

/**
 * Reports whether `content` fits in `box`, before the first paint of each new
 * `text` and on every resize; idle while `text` is undefined. Measures `content`
 * itself, since overflow at the top of a box does not count in its scrollHeight.
 */
export function createTextFit(
  text: () => string | undefined,
  elements: () => { box: HTMLElement; content: HTMLElement },
  report: (fits: boolean) => void,
): void {
  // Callers derive the text from busy task state; only a new text starts over.
  const current = createMemo(text);
  createEffect(() => {
    if (current() === undefined) return;
    const { box, content } = elements();
    let clippedWidth: number | undefined;
    const measure = () => {
      if (content.offsetHeight > box.clientHeight) clippedWidth = box.clientWidth;
      else if (clippedWidth !== undefined && box.clientWidth > clippedWidth + REGROW_PX)
        clippedWidth = undefined;
      report(clippedWidth === undefined);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    observer.observe(content);
    onCleanup(() => observer.disconnect());
  });
}
