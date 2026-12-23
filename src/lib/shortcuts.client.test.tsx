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
