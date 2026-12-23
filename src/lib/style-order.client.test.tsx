import { createSignal, type JSX } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, describe, expect, it } from 'vitest';

let dispose: (() => void) | undefined;

afterEach(() => {
  dispose?.();
  dispose = undefined;
});

function styleOf(element: () => JSX.Element): CSSStyleDeclaration {
  const host = document.createElement('div');
  dispose = render(element, host);
  if (!(host.firstElementChild instanceof HTMLElement)) throw new Error('Nothing was rendered');
  return host.firstElementChild.style;
}

// Solid alone fails both; the build corrects it in vite.solid.ts.
describe('a style with a spread', () => {
  it('lets a value written after the spread win', () => {
    const base = { color: 'gray', padding: '8px' };
    const style = styleOf(() => <p style={{ ...base, color: 'red' }} />);
    expect(style.color).toBe('red');
    expect(style.padding).toBe('8px');
  });

  it('brings a value back when a spread stops replacing it', () => {
    const [wide, setWide] = createSignal(true);
    const style = styleOf(() => <p style={{ gap: '8px', ...(wide() ? { gap: '20px' } : {}) }} />);
    expect(style.gap).toBe('20px');
    setWide(false);
    expect(style.gap).toBe('8px');
  });
});
