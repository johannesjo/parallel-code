import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { expect, it, onTestFinished, vi } from 'vitest';
import { DialogsHiddenContext } from '../lib/dialog-stack';
import { InlineInput } from './InlineInput';

vi.mock('../lib/theme', () => ({ theme: {} }));

it("leaves Escape to the task shown while its task's dialog is hidden", () => {
  const [hidden, setHidden] = createSignal(true);
  const onDismiss = vi.fn();
  const container = document.createElement('div');
  document.body.append(container);
  const dispose = render(
    () => (
      <DialogsHiddenContext.Provider value={hidden}>
        <InlineInput onSubmit={() => {}} onDismiss={onDismiss} />
      </DialogsHiddenContext.Provider>
    ),
    container,
  );
  onTestFinished(() => {
    dispose();
    container.remove();
  });
  const escape = () => {
    const event = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    document.body.dispatchEvent(event);
    return event;
  };

  expect(escape().defaultPrevented).toBe(false);
  expect(onDismiss).not.toHaveBeenCalled();

  setHidden(false);
  expect(escape().defaultPrevented).toBe(true);
  expect(onDismiss).toHaveBeenCalledOnce();
});
