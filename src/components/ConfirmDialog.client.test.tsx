import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfirmDialog } from './ConfirmDialog';
import { DialogsHiddenContext } from '../lib/dialog-stack';

const disposers: (() => void)[] = [];
afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
  document.body.replaceChildren();
});

const confirmButton = () =>
  [...document.querySelectorAll('button')].find((button) => button.textContent === 'Merge');

describe('ConfirmDialog', () => {
  it('gives the keyboard back to where it was', async () => {
    const box = document.createElement('textarea');
    const host = document.createElement('div');
    document.body.append(box, host);
    const [open, setOpen] = createSignal(false);
    disposers.push(
      render(
        () => (
          <ConfirmDialog
            open={open()}
            title="Close task"
            message="The worktree will be deleted."
            onConfirm={vi.fn()}
            onCancel={() => setOpen(false)}
          />
        ),
        host,
      ),
    );
    box.focus();

    // Often enough for Solid to run the effects of `open` in every order it gets to.
    for (let time = 1; time <= 12; time++) {
      setOpen(true);
      await vi.waitFor(() => expect(document.activeElement?.textContent).toBe('Cancel'));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

      await vi.waitFor(() => expect(document.activeElement, `time ${time}`).toBe(box));
    }
  });

  it('shows the confirm icon until loading replaces it with the spinner', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const [loading, setLoading] = createSignal(false);
    disposers.push(
      render(
        () => (
          <ConfirmDialog
            open={true}
            title="Merge"
            message="Merge the branch?"
            confirmLabel="Merge"
            confirmIcon={<svg data-testid="merge-icon" />}
            confirmLoading={loading()}
            onConfirm={vi.fn()}
            onCancel={vi.fn()}
          />
        ),
        host,
      ),
    );

    expect(confirmButton()?.querySelector('[data-testid="merge-icon"]')).not.toBeNull();
    expect(confirmButton()?.querySelector('.inline-spinner')).toBeNull();

    setLoading(true);
    expect(confirmButton()?.querySelector('[data-testid="merge-icon"]')).toBeNull();
    expect(confirmButton()?.querySelector('.inline-spinner')).not.toBeNull();
  });

  it('keeps the room of its wider label while it loads', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const [loading, setLoading] = createSignal(false);
    disposers.push(
      render(
        () => (
          <ConfirmDialog
            open={true}
            title="Merge"
            message="Merge the branch?"
            confirmLabel={loading() ? 'Merging…' : 'Merge into main'}
            confirmReserve="Merge into main"
            confirmLoading={loading()}
            onConfirm={vi.fn()}
            onCancel={vi.fn()}
          />
        ),
        host,
      ),
    );
    const button = () => document.querySelector('.btn-primary');
    const reserved = () => button()?.querySelector<HTMLElement>(':scope > .stable-label')?.dataset;

    // Nothing to reserve yet, so a label too long for the button can end in an ellipsis.
    expect([button()?.textContent, reserved()?.reserve]).toEqual(['Merge into main', undefined]);
    setLoading(true);
    expect([button()?.textContent, reserved()?.reserve]).toEqual(['Merging…', 'Merge into main']);
  });

  it('lets Escape leave without what Cancel does, where the two differ', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const onCancel = vi.fn();
    const onDismiss = vi.fn();
    const [differs, setDiffers] = createSignal(true);
    disposers.push(
      render(
        () => (
          <ConfirmDialog
            open={true}
            title="Merge"
            message="Merge the branch?"
            onConfirm={vi.fn()}
            onCancel={onCancel}
            onDismiss={differs() ? onDismiss : undefined}
          />
        ),
        host,
      ),
    );
    const escape = () =>
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    escape();
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
    [...document.querySelectorAll('button')].find((b) => b.textContent === 'Cancel')?.click();
    expect(onCancel).toHaveBeenCalledTimes(1);

    setDiffers(false);
    escape();
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it('keeps a not-yet-ready confirm in the Tab order without acting on it', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const [disabled, setDisabled] = createSignal(true);
    const onConfirm = vi.fn();
    disposers.push(
      render(
        () => (
          <ConfirmDialog
            open={true}
            title="Merge"
            message="Merge the branch?"
            confirmLabel="Merge"
            confirmDisabled={disabled()}
            confirmFocusable
            onConfirm={onConfirm}
            onCancel={vi.fn()}
          />
        ),
        host,
      ),
    );

    // Natively disabled buttons drop out of the Tab order, shifting typed key sequences.
    expect(confirmButton()?.disabled).toBe(false);
    expect(confirmButton()?.getAttribute('aria-disabled')).toBe('true');
    confirmButton()?.click();
    expect(onConfirm).not.toHaveBeenCalled();

    setDisabled(false);
    expect(confirmButton()?.getAttribute('aria-disabled')).toBe('false');
    confirmButton()?.click();
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("leaves focus in the task on screen when it opens in a background task's panel", async () => {
    const field = document.createElement('textarea');
    document.body.append(field);
    field.focus();
    const host = document.createElement('div');
    document.body.append(host);
    const [backgrounded, setBackgrounded] = createSignal(true);
    disposers.push(
      render(
        () => (
          <DialogsHiddenContext.Provider value={backgrounded}>
            <ConfirmDialog
              open={true}
              title="Close task"
              message="Close it?"
              cancelLabel="Keep"
              onConfirm={vi.fn()}
              onCancel={vi.fn()}
            />
          </DialogsHiddenContext.Provider>
        ),
        host,
      ),
    );
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    await nextFrame();
    expect(document.activeElement).toBe(field);

    setBackgrounded(false);
    await nextFrame();
    expect(document.activeElement?.textContent).toBe('Keep');
  });
});
