import { type Accessor, createEffect, createMemo, createSignal, on, onCleanup } from 'solid-js';

/**
 * Whether the end of the scrolling `box` has been in view since `content` last
 * changed. A new content starts over from its top. Stays true once reached, so
 * scrolling back up or a smaller window takes nothing away again.
 */
export function createReadToEnd(
  content: Accessor<unknown>,
  box: () => HTMLElement | undefined,
): Accessor<boolean> {
  const [read, setRead] = createSignal(false);
  // Callers derive it from a screen read every second; only a new content starts over.
  const current = createMemo(content);
  createEffect(
    on(current, () => {
      setRead(false);
      const element = box();
      if (!element) return;
      element.scrollTop = 0;
      const measure = () => {
        // Zoomed windows scroll by fractions of a pixel, which can stop just short of the end.
        const left = element.scrollHeight - element.clientHeight - element.scrollTop;
        if (left <= 1) setRead(true);
      };
      measure();
      element.addEventListener('scroll', measure, { passive: true });
      const observer = new ResizeObserver(measure);
      observer.observe(element);
      onCleanup(() => {
        element.removeEventListener('scroll', measure);
        observer.disconnect();
      });
    }),
  );
  return read;
}
