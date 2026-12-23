import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, describe, expect, it } from 'vitest';
import { DialogFooter } from './DialogFooter';

const disposers: (() => void)[] = [];
afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
  document.body.replaceChildren();
});

function mount(ui: () => ReturnType<typeof DialogFooter>) {
  const host = document.createElement('div');
  document.body.append(host);
  disposers.push(render(ui, host));
  return host;
}

describe('DialogFooter', () => {
  it('keeps the error slot in place before and after an error appears', () => {
    const [error, setError] = createSignal('');
    const host = mount(() => (
      <DialogFooter error={error()}>
        <button type="button">Save</button>
      </DialogFooter>
    ));
    const slot = host.querySelector('[role="alert"]');
    expect(slot).not.toBeNull();
    expect(slot?.textContent).toBe('');

    setError('Disk full');
    expect(host.querySelector('[role="alert"]')).toBe(slot);
    expect(slot?.textContent).toBe('Disk full');
  });

  it('shows a note while keeping the error slot ready', () => {
    const host = mount(() => (
      <DialogFooter note="Needs a name">
        <button type="button">Save</button>
      </DialogFooter>
    ));
    expect(host.textContent).toContain('Needs a name');
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('');
  });

  it('sets a blocking note apart from a quiet one', () => {
    const [blocks, setBlocks] = createSignal(false);
    const host = mount(() => (
      <DialogFooter note="Resolve the conflicts first." noteBlocks={blocks()}>
        <button type="button">Merge</button>
      </DialogFooter>
    ));
    expect(host.textContent).toContain('Resolve the conflicts first.');
    expect(host.querySelector('.dialog-footer-blocker')).toBeNull();

    setBlocks(true);
    expect(host.querySelector('.dialog-footer-blocker')?.textContent).toBe(
      'Resolve the conflicts first.',
    );
  });

  it('shows the action only beside a blocking note', () => {
    const [blocks, setBlocks] = createSignal(false);
    const host = mount(() => (
      <DialogFooter
        note="Resolve the conflicts first."
        noteBlocks={blocks()}
        noteAction={<button type="button">Fix</button>}
      >
        <button type="button">Merge</button>
      </DialogFooter>
    ));
    const labels = () => [...host.querySelectorAll('button')].map((b) => b.textContent);
    expect(labels()).toEqual(['Merge']);

    setBlocks(true);
    expect(labels()).toEqual(['Fix', 'Merge']);
  });

  it('keeps the blocker row once the blocker clears, so the buttons stay put', () => {
    const [note, setNote] = createSignal('Push the branch first.');
    const host = mount(() => (
      <DialogFooter note={note()} noteBlocks={note() !== ''}>
        <button type="button">Merge</button>
      </DialogFooter>
    ));
    const lead = host.querySelector('.dialog-footer-lead');
    expect(lead?.classList.contains('dialog-footer-lead--blocks')).toBe(true);

    setNote('');
    expect(host.querySelector('.dialog-footer-blocker')).toBeNull();
    expect(lead?.classList.contains('dialog-footer-lead--blocks')).toBe(true);
  });

  it('places the start action before the buttons', () => {
    const host = mount(() => (
      <DialogFooter start={<button type="button">Delete</button>}>
        <button type="button">Save</button>
      </DialogFooter>
    ));
    const labels = [...host.querySelectorAll('button')].map((b) => b.textContent);
    expect(labels).toEqual(['Delete', 'Save']);
  });
});
