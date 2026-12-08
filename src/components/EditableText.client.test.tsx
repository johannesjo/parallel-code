import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditableText } from './EditableText';

const disposers: Array<() => void> = [];

afterEach(() => {
  while (disposers.length > 0) disposers.pop()?.();
  document.body.replaceChildren();
});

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

  // Chromium fires blur on the input that closing the editor removes.
  it.each([
    ['Escape', []],
    ['Enter', [['Renamed']]],
  ])('commits once at most when %s closes the editor and blur follows', (key, commits) => {
    const container = document.createElement('div');
    document.body.append(container);
    const onCommit = vi.fn();
    disposers.push(
      render(() => <EditableText value="Task title" onCommit={onCommit} />, container),
    );

    container.querySelector('span')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    const input = container.querySelector('input');
    if (!input) throw new Error('Missing input');
    input.value = 'Renamed';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    input.dispatchEvent(new FocusEvent('blur'));

    expect(onCommit.mock.calls).toEqual(commits);
  });

  it('keeps editing through an Enter or Escape that ends an IME conversion', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const onCommit = vi.fn();
    disposers.push(
      render(() => <EditableText value="Task title" onCommit={onCommit} />, container),
    );

    container.querySelector('span')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    const input = container.querySelector('input');
    for (const key of ['Enter', 'Escape'])
      input?.dispatchEvent(new KeyboardEvent('keydown', { key, isComposing: true, bubbles: true }));

    expect(onCommit).not.toHaveBeenCalled();
    expect(container.querySelector('input')).toBe(input);
  });
});
