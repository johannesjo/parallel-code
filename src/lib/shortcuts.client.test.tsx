import { expect, it, vi } from 'vitest';
import { initShortcuts, registerShortcut } from './shortcuts';

it("keeps shortcuts working past a background task's hidden dialog", () => {
  const handler = vi.fn();
  const unregister = registerShortcut({ key: 'k', modifiers: { ctrl: true }, handler });
  const stop = initShortcuts();
  const overlay = document.createElement('div');
  overlay.className = 'dialog-overlay';
  overlay.hidden = true;
  document.body.append(overlay);
  const press = () =>
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }));
  try {
    press();
    expect(handler).toHaveBeenCalledOnce();
    // A dialog in view still blocks it.
    overlay.hidden = false;
    press();
    expect(handler).toHaveBeenCalledOnce();
  } finally {
    overlay.remove();
    stop();
    unregister();
  }
});

it('leaves Escape to the open list of a select, and to nothing behind it', () => {
  const handler = vi.fn();
  const closeDialog = vi.fn();
  const unregister = registerShortcut({
    key: 'Escape',
    modifiers: {},
    dialogSafe: true,
    handler,
  });
  const stop = initShortcuts();
  const select = document.createElement('select');
  select.append(document.createElement('option'));
  document.body.append(select);
  document.addEventListener('keydown', closeDialog);
  const press = (target: Element) => {
    const init = { key: 'Escape', bubbles: true, cancelable: true, composed: true };
    const event = new KeyboardEvent('keydown', init);
    target.dispatchEvent(event);
    return event;
  };
  try {
    // The keyboard is on one of its options while the list is open.
    expect(press(select.options[0]).defaultPrevented).toBe(false);
    expect(handler).not.toHaveBeenCalled();
    expect(closeDialog).not.toHaveBeenCalled();

    press(document.body);
    expect(handler).toHaveBeenCalledOnce();
    expect(closeDialog).toHaveBeenCalledOnce();
  } finally {
    document.removeEventListener('keydown', closeDialog);
    select.remove();
    stop();
    unregister();
  }
});

it('presses a button once for a held Enter, and leaves it to text areas', () => {
  const stop = initShortcuts();
  const [button, field] = [document.createElement('button'), document.createElement('textarea')];
  document.body.append(button, field);
  const enter = (target: Element, repeat: boolean) => {
    const event = new KeyboardEvent('keydown', {
      key: 'Enter',
      repeat,
      bubbles: true,
      cancelable: true,
    });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };
  try {
    expect(enter(button, false)).toBe(false);
    expect(enter(button, true)).toBe(true);
    expect(enter(field, true)).toBe(false);
  } finally {
    button.remove();
    field.remove();
    stop();
  }
});
