import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditableText } from './EditableText';

const disposers: Array<() => void> = [];

afterEach(() => {
  while (disposers.length > 0) disposers.pop()?.();
  document.body.replaceChildren();
});

/** Opens the editor on "Old name" and types "New name" into it. */
function edit(onCommit: (value: string) => void): HTMLInputElement {
  const container = document.createElement('div');
  document.body.append(container);
  disposers.push(render(() => <EditableText value="Old name" onCommit={onCommit} />, container));
  container.querySelector('span')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  const input = container.querySelector('input');
  if (!input) throw new Error('no input');
  input.value = 'New name';
  input.dispatchEvent(new InputEvent('input', { bubbles: true }));
  return input;
}

const press = (input: HTMLInputElement, key: string) =>
  input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));

describe('EditableText', () => {
  it('keeps the display typography while editing', () => {
    const container = document.createElement('div');
    document.body.append(container);
    disposers.push(
      render(
        () => <EditableText value="Task title" onCommit={() => undefined} class="task-heading" />,
        container,
      ),
    );

    const display = container.querySelector('span');
    expect(display?.classList.contains('task-heading')).toBe(true);

    display?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));

    const input = container.querySelector('input');
    expect(input?.classList.contains('task-heading')).toBe(true);
    expect(input?.style.fontSize).toBe('');
    expect(input?.style.fontFamily).toBe('');
    expect(input?.style.fontWeight).toBe('');
  });

  it('keeps the old value when Escape cancels, though removing the input blurs it', () => {
    const onCommit = vi.fn();
    const input = edit(onCommit);
    press(input, 'Escape');
    // Chromium blurs a focused element as it leaves the page.
    input.dispatchEvent(new FocusEvent('blur'));
    expect(onCommit).not.toHaveBeenCalled();
    expect(document.body.textContent).toBe('Old name');
  });

  it('commits once on Enter', () => {
    const onCommit = vi.fn();
    const input = edit(onCommit);
    press(input, 'Enter');
    input.dispatchEvent(new FocusEvent('blur'));
    expect(onCommit).toHaveBeenCalledOnce();
    expect(onCommit).toHaveBeenCalledWith('New name');
  });
});
