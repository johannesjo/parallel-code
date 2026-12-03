import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { expect, it } from 'vitest';
import { createDialogScroll } from './dialog-scroll';
import { DialogsHiddenContext } from './dialog-stack';

const arrowDown = () => {
  const event = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
  document.dispatchEvent(event);
  return event;
};

it('leaves arrow keys to the task shown while its dialog is hidden', () => {
  const [hidden, setHidden] = createSignal(true);
  const scroller = document.createElement('div');
  function Viewer() {
    createDialogScroll(
      () => scroller,
      () => true,
    );
    return null;
  }
  const dispose = render(
    () => (
      <DialogsHiddenContext.Provider value={hidden}>
        <Viewer />
      </DialogsHiddenContext.Provider>
    ),
    document.body.appendChild(document.createElement('div')),
  );

  expect(arrowDown().defaultPrevented).toBe(false);
  setHidden(false);
  expect(arrowDown().defaultPrevented).toBe(true);
  dispose();
});
