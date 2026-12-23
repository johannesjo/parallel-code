/** Clicks the backdrop of the dialog on top: beside its panel. */
export function clickBesideDialog(): void {
  const overlay = [...document.querySelectorAll('.dialog-overlay')].at(-1);
  if (!overlay) throw new Error('No dialog is open');
  for (const type of ['mousedown', 'mouseup', 'click'])
    overlay.dispatchEvent(new MouseEvent(type, { bubbles: true }));
}

/** Replaces the text of the field `selector` finds, as typing does. */
export function typeInto(selector: string, value: string): void {
  const field = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
  if (!field) throw new Error(`No field ${selector}`);
  field.value = value;
  field.dispatchEvent(new InputEvent('input', { bubbles: true }));
}
