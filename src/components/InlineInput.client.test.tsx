import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { expect, it, onTestFinished, vi } from 'vitest';
import { DialogsHiddenContext } from '../lib/dialog-stack';
import { Dialog } from './Dialog';
import { InlineInput } from './InlineInput';
import { clickBesideDialog, typeInto } from './dialog-test-helpers';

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

it('keeps the draft when Escape closes a dialog opened over it, or ends an IME conversion', () => {
  const [settingsOpen, setSettingsOpen] = createSignal(false);
  const onDismiss = vi.fn();
  const closeSettings = vi.fn(() => setSettingsOpen(false));
  const container = document.createElement('div');
  document.body.append(container);
  const dispose = render(
    () => (
      <>
        <Dialog open onClose={vi.fn()} ariaLabel="Diff">
          <InlineInput onSubmit={() => {}} onDismiss={onDismiss} />
        </Dialog>
        <Dialog open={settingsOpen()} onClose={closeSettings} ariaLabel="Settings">
          <button type="button">Toggle</button>
        </Dialog>
      </>
    ),
    container,
  );
  onTestFinished(() => {
    dispose();
    container.remove();
  });
  const escape = (isComposing = false) =>
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', isComposing, bubbles: true, cancelable: true }),
    );

  escape(true);
  expect(onDismiss).not.toHaveBeenCalled();
  setSettingsOpen(true);
  escape();
  expect(closeSettings).toHaveBeenCalledOnce();
  expect(onDismiss).not.toHaveBeenCalled();
  escape();
  expect(onDismiss).toHaveBeenCalledOnce();
});

it('keeps its dialog open for the text in it, except when the user closes it', () => {
  const onClose = vi.fn();
  const container = document.createElement('div');
  document.body.append(container);
  const dispose = render(
    () => (
      <Dialog open onClose={onClose} ariaLabel="Diff">
        <InlineInput onSubmit={() => {}} onDismiss={() => {}} />
      </Dialog>
    ),
    container,
  );
  onTestFinished(() => {
    dispose();
    container.remove();
  });

  typeInto('input', 'Why not reuse the');
  clickBesideDialog();
  expect(onClose).not.toHaveBeenCalled();
  typeInto('input', ' ');
  clickBesideDialog();
  expect(onClose).toHaveBeenCalledOnce();
});
