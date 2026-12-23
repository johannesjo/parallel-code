import type { JSX } from 'solid-js';
import { batch, createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DialogsHiddenContext, ShownViewContext, closeShownDialogs } from '../lib/dialog-stack';
import { Dialog } from './Dialog';

const disposers: (() => void)[] = [];
afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
  document.body.replaceChildren();
});

const panels = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')];
const focusedLabel = () => document.activeElement?.getAttribute('aria-label') ?? null;
function pressTab(shiftKey = false) {
  document.activeElement?.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true }),
  );
}

/** A lower dialog with an upper one stacked on top of it, as a tour is over the plan viewer. */
function mountStacked() {
  const host = document.createElement('div');
  document.body.append(host);
  const [upperOpen, setUpperOpen] = createSignal(true);
  disposers.push(
    render(
      () => (
        <>
          <Dialog open={true} onClose={vi.fn()}>
            <button aria-label="lower one" />
            <button aria-label="lower two" />
          </Dialog>
          <Dialog open={upperOpen()} onClose={vi.fn()}>
            <button aria-label="upper one" />
            <button aria-label="upper two" />
          </Dialog>
        </>
      ),
      host,
    ),
  );
  return { setUpperOpen };
}

describe('Dialog focus trap with stacked dialogs', () => {
  it('cycles Tab inside the topmost dialog only', () => {
    mountStacked();
    const lower = panels()[0];

    pressTab();
    expect(focusedLabel()).toBe('upper one');
    // Before the underlying trap was suspended, this reset to the first control.
    pressTab();
    expect(focusedLabel()).toBe('upper two');
    pressTab();
    expect(focusedLabel()).toBe('upper one');
    expect(lower.contains(document.activeElement)).toBe(false);
  });

  it('hands the trap back to the dialog below when the top one closes', () => {
    const { setUpperOpen } = mountStacked();
    setUpperOpen(false);
    const lower = panels()[0];

    pressTab();
    expect(focusedLabel()).toBe('lower one');
    pressTab();
    expect(focusedLabel()).toBe('lower two');
    expect(lower.contains(document.activeElement)).toBe(true);
  });
});

describe('Dialog focus trap', () => {
  it('goes on from a focused element that is no tab stop itself', () => {
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(
      render(
        () => (
          <Dialog open={true} onClose={vi.fn()}>
            <button aria-label="one" />
            <button aria-label="two" />
            <div aria-label="line" tabIndex={-1} />
            <button aria-label="three" />
          </Dialog>
        ),
        host,
      ),
    );
    const line = document.querySelector<HTMLElement>('[aria-label="line"]');
    line?.focus();
    pressTab();
    expect(focusedLabel()).toBe('three');
    pressTab();
    expect(focusedLabel()).toBe('one');
    pressTab(true);
    expect(focusedLabel()).toBe('three');
    line?.focus();
    pressTab(true);
    expect(focusedLabel()).toBe('two');
  });
});

describe('Dialog backdrop', () => {
  function mountOne() {
    const onClose = vi.fn();
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(
      render(
        () => (
          <Dialog open={true} onClose={onClose}>
            <input aria-label="field" />
          </Dialog>
        ),
        host,
      ),
    );
    const overlay = document.querySelector<HTMLElement>('.dialog-overlay');
    if (!overlay) throw new Error('No overlay');
    return { onClose, overlay };
  }
  const press = (el: Element | null, type: string) =>
    el?.dispatchEvent(new MouseEvent(type, { bubbles: true }));

  it('closes on a click that starts and ends on the backdrop', () => {
    const { onClose, overlay } = mountOne();

    press(overlay, 'mousedown');
    press(overlay, 'mouseup');
    press(overlay, 'click');

    expect(onClose).toHaveBeenCalledOnce();
  });

  it('stays open when a press on the backdrop is released in the panel', () => {
    const { onClose, overlay } = mountOne();

    press(overlay, 'mousedown');
    press(document.querySelector('[aria-label="field"]'), 'mouseup');
    press(overlay, 'click');

    expect(onClose).not.toHaveBeenCalled();
  });

  it('stays open when a text selection is dragged out onto the backdrop', () => {
    const { onClose, overlay } = mountOne();

    // The browser sends the click to the common ancestor: the backdrop.
    press(document.querySelector('[aria-label="field"]'), 'mousedown');
    press(overlay, 'mouseup');
    press(overlay, 'click');

    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('Dialog that fills the window', () => {
  /** A viewer opened from a task's dialog, as the diff viewer is from Finish. */
  function mountViewer(options: { holdsWork?: boolean } = {}) {
    const [view, setView] = createSignal('tiles');
    const [hidden, setHidden] = createSignal(false);
    const [open, setOpen] = createSignal(true);
    const onCloseBelow = vi.fn();
    const onClose = vi.fn(() => setOpen(false));
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(
      render(
        () => (
          <ShownViewContext.Provider value={view}>
            <DialogsHiddenContext.Provider value={hidden}>
              <Dialog open={true} onClose={onCloseBelow}>
                Finish
              </Dialog>
              <Dialog
                open={open()}
                fullWindow
                closeOnBackdrop={!options.holdsWork}
                onClose={onClose}
              >
                Changes
              </Dialog>
            </DialogsHiddenContext.Provider>
          </ShownViewContext.Provider>
        ),
        host,
      ),
    );
    return { setView, setHidden, setOpen, onClose, onCloseBelow };
  }
  const starts = () =>
    [...document.querySelectorAll<HTMLElement>('.dialog-overlay')].map((o) => o.style.top);
  const belowTitleBar = 'var(--full-window-top, 0px)';

  it('leaves the title bar in reach, past the dialog it was opened from too', () => {
    const { setOpen } = mountViewer();
    expect(starts()).toEqual([belowTitleBar, belowTitleBar]);
    // Nor does its panel's shadow reach the bar.
    expect(document.querySelectorAll<HTMLElement>('.dialog-overlay')[1].style.overflow).toBe(
      'clip',
    );

    // Alone again, a dialog's backdrop covers the whole window.
    setOpen(false);
    expect(starts()).toEqual(['0px']);
  });

  it('closes when the user goes to another view, and nothing else does', () => {
    const { setView, onClose, onCloseBelow } = mountViewer();
    setView('board');
    expect(onClose).toHaveBeenCalledOnce();
    expect(onCloseBelow).not.toHaveBeenCalled();
  });

  it('stays, unseen, while its task is in the background', () => {
    const { setView, setHidden, onClose } = mountViewer();
    batch(() => {
      setView('another task');
      setHidden(true);
    });
    setView('board');
    batch(() => {
      setView('tiles');
      setHidden(false);
    });
    expect(onClose).not.toHaveBeenCalled();
    setView('board');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('stays when closing it would throw work away', () => {
    const { setView, onClose } = mountViewer({ holdsWork: true });
    setView('board');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes for what the board opens from the title bar, not for the window buttons there', () => {
    const { onClose } = mountViewer();
    const titleBar = document.createElement('div');
    titleBar.innerHTML =
      '<div class="task-board-controls"><button>Add idea</button></div><button>Minimize</button>';
    document.body.append(titleBar);
    const [addIdea, minimize] = titleBar.querySelectorAll('button');

    minimize.click();
    expect(onClose).not.toHaveBeenCalled();
    addIdea.click();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('lies over everything until a dialog such as Settings opens over it', () => {
    const [settings, setSettings] = createSignal(false);
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(
      render(
        () => (
          <>
            <Dialog open={settings()} zIndex={1100} onClose={vi.fn()}>
              Settings
            </Dialog>
            <Dialog open={true} fullWindow zIndex={3000} onClose={vi.fn()}>
              Image
            </Dialog>
          </>
        ),
        host,
      ),
    );
    const layers = () =>
      [...document.querySelectorAll<HTMLElement>('.dialog-overlay')].map((o) => [
        o.textContent,
        o.style.zIndex,
      ]);
    expect(layers()).toEqual([['Image', '3000']]);
    setSettings(true);
    expect(layers()).toEqual([
      ['Settings', '1100'],
      ['Image', 'var(--z-modal)'],
    ]);
    setSettings(false);
    expect(layers()).toEqual([['Image', '3000']]);
  });
});

describe('Dialog in front of something the user has to see', () => {
  it('closes, unless that would throw work away', () => {
    const onClose = vi.fn();
    const onCloseWithWork = vi.fn();
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(
      render(
        () => (
          <>
            <Dialog open={true} onClose={onClose}>
              Pull request
            </Dialog>
            <Dialog open={true} closeOnBackdrop={false} onClose={onCloseWithWork}>
              Drawing
            </Dialog>
            <Dialog open={false} onClose={onCloseWithWork}>
              Closed
            </Dialog>
          </>
        ),
        host,
      ),
    );
    closeShownDialogs();
    expect(onClose).toHaveBeenCalledOnce();
    expect(onCloseWithWork).not.toHaveBeenCalled();
  });
});

describe('Dialog presses', () => {
  it('keeps a press inside the dialog from reaching the component that opened it', () => {
    // A task's agent pane focuses its own input on any press; Solid hands
    // presses in a portal to the portal's owner tree too.
    const hostPress = vi.fn();
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(
      render(
        () => (
          <div onPointerDown={hostPress}>
            <Dialog open={true} onClose={vi.fn()}>
              <textarea aria-label="comment" />
            </Dialog>
          </div>
        ),
        host,
      ),
    );

    document
      .querySelector('[aria-label="comment"]')
      ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));

    expect(hostPress).not.toHaveBeenCalled();
  });
});

describe('Dialog initial focus', () => {
  const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));

  function mountWithTerminalFocused(children: () => JSX.Element) {
    const terminal = document.createElement('textarea');
    terminal.setAttribute('aria-label', 'terminal');
    document.body.append(terminal);
    terminal.focus();
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(
      render(
        () => (
          <Dialog open={true} onClose={vi.fn()}>
            {children()}
          </Dialog>
        ),
        host,
      ),
    );
  }

  it('moves focus off the element behind the dialog, so typing cannot reach it', async () => {
    mountWithTerminalFocused(() => <button aria-label="ok" />);
    await nextFrame();
    expect(panels()[0].contains(document.activeElement)).toBe(true);
  });

  it('keeps focus a child already claimed on mount', async () => {
    mountWithTerminalFocused(() => (
      <input aria-label="name" ref={(el) => queueMicrotask(() => el.focus())} />
    ));
    await nextFrame();
    expect(focusedLabel()).toBe('name');
  });
});
