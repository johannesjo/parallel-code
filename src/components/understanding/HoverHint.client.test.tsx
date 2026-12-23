import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HoverHint } from './HoverHint';
import { tabTo } from './hint-test-helpers';

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Opens a hint `height` px tall on a control 20px high whose top edge is at `top`, in an 800px window. */
function openHint(top: number, height: number): HTMLElement {
  vi.stubGlobal('innerHeight', 800);
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.getAttribute('role') === 'tooltip' ? height : 0;
  });
  dispose = render(
    () => (
      <HoverHint hint={() => <p>Why</p>}>
        {(describedBy) => (
          <button type="button" aria-describedby={describedBy()}>
            Score
          </button>
        )}
      </HoverHint>
    ),
    document.body,
  );
  const anchor = document.body.querySelector<HTMLElement>('.tour-hint-anchor');
  if (!anchor) throw new Error('No anchor');
  anchor.getBoundingClientRect = () =>
    ({ top, bottom: top + 20, left: 100, right: 200, width: 100, height: 20 }) as DOMRect;
  anchor.dispatchEvent(new MouseEvent('mouseenter'));
  const hint = document.body.querySelector<HTMLElement>('[role="tooltip"]');
  if (!hint) throw new Error('No hint');
  return hint;
}

describe('HoverHint placement', () => {
  it('hangs under its control while the hint fits there', () => {
    // Control ends at 520; 2px gap.
    expect(openHint(500, 150).style.top).toBe('522px');
  });

  it('sits above its control when a tall hint would run past the foot of the window', () => {
    // 800 − 520 leaves 280 below, less the gap and the 12px edge: 330 does not fit. Above: 500 − 2 − 330.
    expect(openHint(500, 330).style.top).toBe('168px');
  });

  it('rests on its control when it sits above, however short it is', () => {
    // Control starts at 700, too low for 150px below; the hint ends 2px above it: 700 − 2 − 150.
    expect(openHint(700, 150).style.top).toBe('548px');
  });
});

/** Renders a hint around a button and returns both; the hint is null while closed. */
function renderHint(): {
  anchor: HTMLElement;
  button: HTMLButtonElement;
  hint: () => Element | null;
} {
  dispose = render(
    () => (
      <HoverHint hint={() => <p>Why</p>}>
        {(describedBy) => (
          <button type="button" aria-describedby={describedBy()}>
            Score
          </button>
        )}
      </HoverHint>
    ),
    document.body,
  );
  const anchor = document.body.querySelector<HTMLElement>('.tour-hint-anchor');
  const button = document.body.querySelector('button');
  if (!anchor || !button) throw new Error('Not rendered');
  return { anchor, button, hint: () => document.body.querySelector('[role="tooltip"]') };
}

/** Focus that came from a mouse press or a script, which the browser does not mark :focus-visible. */
function stubPointerFocus(): void {
  const matches = Element.prototype.matches;
  vi.spyOn(Element.prototype, 'matches').mockImplementation(function (
    this: Element,
    selector: string,
  ) {
    return selector === ':focus-visible' ? false : matches.call(this, selector);
  });
}

describe('HoverHint visibility', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('closes when the pointer leaves a control it clicked', () => {
    vi.useFakeTimers();
    stubPointerFocus();
    const { anchor, button, hint } = renderHint();
    anchor.dispatchEvent(new MouseEvent('mouseenter'));
    tabTo(button);
    anchor.dispatchEvent(new MouseEvent('mouseleave'));
    vi.advanceTimersByTime(150);
    expect(hint()).toBeNull();
  });

  it('stays closed when a click focuses its control', () => {
    stubPointerFocus();
    const { button, hint } = renderHint();
    tabTo(button);
    expect(hint()).toBeNull();
  });

  it('stays closed when a dialog closed by a key hands focus back to its control', () => {
    const { button, hint } = renderHint();
    // The dialog's field had focus; Enter or Escape removed it with the dialog.
    const field = document.createElement('input');
    document.body.append(field);
    field.focus();
    field.remove();
    button.focus();
    expect(hint()).toBeNull();
  });

  it('opens for keyboard focus and closes when focus moves on', () => {
    const { button, hint } = renderHint();
    const next = document.createElement('button');
    document.body.append(next);
    tabTo(button);
    expect(hint()).not.toBeNull();
    next.focus();
    expect(hint()).toBeNull();
  });

  it.each([
    ['elsewhere', () => document.body],
    ['on its control', () => document.body.querySelector('button')],
  ])('closes on a press %s, even when the pointer was never seen leaving', (_where, target) => {
    const { anchor, hint } = renderHint();
    anchor.dispatchEvent(new MouseEvent('mouseenter'));
    expect(hint()).not.toBeNull();
    target()?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    expect(hint()).toBeNull();
  });

  it('closes on a press that the pressed element keeps to itself', () => {
    const { anchor, hint } = renderHint();
    const overlay = document.createElement('div');
    overlay.addEventListener('pointerdown', (event) => event.stopPropagation());
    document.body.append(overlay);
    anchor.dispatchEvent(new MouseEvent('mouseenter'));
    overlay.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    expect(hint()).toBeNull();
  });
});
