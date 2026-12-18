import { createSignal, For, Show } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PopupMenu } from './PopupMenu';

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
});

function mount(options: { checked?: string; rows?: string[] } = {}) {
  const [open, setOpen] = createSignal(false);
  const [rows, setRows] = createSignal(options.rows ?? ['One', 'Two', 'Three']);
  let trigger: HTMLButtonElement | undefined;
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(
    () => (
      <>
        <button ref={trigger} onClick={() => setOpen(!open())}>
          Open
        </button>
        <Show when={open()}>
          <PopupMenu label="Things" anchor={trigger} width={160} onClose={() => setOpen(false)}>
            <For each={rows()}>
              {(row) => (
                <button
                  role={options.checked ? 'menuitemradio' : 'menuitem'}
                  aria-checked={options.checked ? row === options.checked : undefined}
                >
                  {row}
                </button>
              )}
            </For>
          </PopupMenu>
        </Show>
      </>
    ),
    host,
  );
  if (!trigger) throw new Error('No trigger');
  return { trigger, open, setRows };
}

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));
const menu = () => document.querySelector<HTMLElement>('[role="menu"]');
const press = (key: string) =>
  document.activeElement?.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
  );

async function openMenu(options?: Parameters<typeof mount>[0]) {
  const opened = mount(options);
  opened.trigger.focus();
  opened.trigger.click();
  await nextFrame();
  return opened;
}

describe('PopupMenu', () => {
  it('floats over the window, outside the trigger, with the menu role and its name', async () => {
    const { trigger } = await openMenu();
    expect(menu()?.getAttribute('aria-label')).toBe('Things');
    expect(trigger.parentElement?.contains(menu())).toBe(false);
  });

  it('opens with focus on the first item', async () => {
    await openMenu();
    expect(document.activeElement?.textContent).toBe('One');
  });

  it('opens with focus on the checked choice of a set', async () => {
    await openMenu({ checked: 'Two' });
    expect(document.activeElement?.textContent).toBe('Two');
  });

  it('moves with the arrows, wrapping, and jumps with Home and End', async () => {
    await openMenu();
    press('ArrowUp');
    expect(document.activeElement?.textContent).toBe('Three');
    press('ArrowDown');
    expect(document.activeElement?.textContent).toBe('One');
    press('End');
    expect(document.activeElement?.textContent).toBe('Three');
    press('Home');
    expect(document.activeElement?.textContent).toBe('One');
  });

  it('closes on Escape, hands focus back to the trigger and keeps the press from a dialog behind', async () => {
    const { trigger, open } = await openMenu();
    const behind = vi.fn();
    document.addEventListener('keydown', behind);
    press('Escape');
    document.removeEventListener('keydown', behind);
    expect(open()).toBe(false);
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(behind).not.toHaveBeenCalled();
  });

  it('closes on Tab', async () => {
    const { open } = await openMenu();
    press('Tab');
    expect(open()).toBe(false);
  });

  it('closes on a press outside, but not on a press inside', async () => {
    const { open } = await openMenu();
    document.activeElement?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(open()).toBe(true);
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(open()).toBe(false);
  });

  it('closes on a click on the layer around it, which takes that click', async () => {
    const { open } = await openMenu();
    document.querySelector<HTMLElement>('.popup-menu-layer')?.click();
    expect(open()).toBe(false);
  });

  it('closes when focus moves elsewhere', async () => {
    const { open } = await openMenu();
    const elsewhere = document.createElement('button');
    document.body.append(elsewhere);
    elsewhere.focus();
    expect(open()).toBe(false);
  });

  it('moves focus from the menu to rows that arrive while it is open', async () => {
    const { setRows } = await openMenu({ rows: [] });
    expect(document.activeElement).toBe(menu());
    setRows(['Late']);
    await vi.waitFor(() => expect(document.activeElement?.textContent).toBe('Late'));
  });
});
