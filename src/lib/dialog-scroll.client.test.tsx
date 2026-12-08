import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, expect, it, vi } from 'vitest';
import { Dialog } from '../components/Dialog';
import { createDialogScroll } from './dialog-scroll';

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
});

function ScrollingDialog() {
  let scroller: HTMLDivElement | undefined;
  createDialogScroll(
    () => scroller,
    () => true,
  );
  return (
    <Dialog open onClose={vi.fn()} ariaLabel="Diff">
      <ul
        aria-label="Files"
        tabindex="0"
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') e.preventDefault();
        }}
      />
      <div data-testid="scroller" ref={scroller} />
    </Dialog>
  );
}

const press = (target: Element | null, key: string) =>
  target?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
const scroller = () => document.querySelector<HTMLElement>('[data-testid="scroller"]');

it('scrolls the dialog with the arrow keys, but not on keys a control inside used', () => {
  dispose = render(() => <ScrollingDialog />, document.body);
  press(document.body, 'ArrowDown');
  expect(scroller()?.scrollTop).toBe(40);
  press(document.querySelector('[aria-label="Files"]'), 'ArrowDown');
  expect(scroller()?.scrollTop).toBe(40);
});

it('leaves the keys to a dialog opened over it', () => {
  const [settingsOpen, setSettingsOpen] = createSignal(false);
  dispose = render(
    () => (
      <>
        <ScrollingDialog />
        <Dialog open={settingsOpen()} onClose={vi.fn()} ariaLabel="Settings">
          <button type="button">Toggle</button>
        </Dialog>
      </>
    ),
    document.body,
  );
  setSettingsOpen(true);
  press(document.querySelector('[aria-label="Settings"] button'), 'PageDown');
  expect(scroller()?.scrollTop).toBe(0);
});
