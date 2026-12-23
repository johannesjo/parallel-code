import type { JSX } from 'solid-js';
import { ErrorBoundary, Show, batch, createSignal, onMount } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DialogsHiddenContext,
  ShownViewContext,
  closeShownDialogs,
  useDialogHold,
} from '../lib/dialog-stack';
import { onKeyboardLost } from '../lib/focus-restore';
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

describe('Dialog whose content crashes', () => {
  it('shows the error in the dialog, keeps what is behind it, and recovers on Retry', () => {
    const [broken, setBroken] = createSignal(false);
    const onClose = vi.fn();
    const content = () => {
      if (broken()) throw new Error('Unreadable diff');
      return 'The diff';
    };
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(
      render(
        () => (
          <ErrorBoundary fallback={<p>Whole window replaced</p>}>
            <p>Terminals</p>
            <Dialog open={true} onClose={onClose}>
              <p>{content()}</p>
            </Dialog>
          </ErrorBoundary>
        ),
        host,
      ),
    );
    const button = (label: string) =>
      [...panels()[0].querySelectorAll('button')].find((el) => el.textContent === label);
    expect(panels()[0].textContent).toBe('The diff');

    setBroken(true);
    expect(host.textContent).toBe('Terminals');
    expect(panels()[0].textContent).toContain('Unreadable diff');
    button('Close')?.click();
    expect(onClose).toHaveBeenCalledTimes(1);

    setBroken(false);
    button('Retry')?.click();
    expect(panels()[0].textContent).toBe('The diff');
  });

  it('holds no work any more, so that a click beside it closes it', () => {
    const [broken, setBroken] = createSignal(false);
    const onClose = vi.fn();
    const Draft = () => {
      useDialogHold(() => true);
      return (
        <p>
          {(() => {
            if (broken()) throw new Error('Unreadable draft');
            return 'The draft';
          })()}
        </p>
      );
    };
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(
      render(
        () => (
          <Dialog open={true} onClose={onClose}>
            <Draft />
          </Dialog>
        ),
        host,
      ),
    );
    const clickBeside = () => {
      const overlay = document.querySelector('.dialog-overlay');
      for (const type of ['mousedown', 'mouseup', 'click'])
        overlay?.dispatchEvent(new MouseEvent(type, { bubbles: true }));
    };
    clickBeside();
    expect(onClose).not.toHaveBeenCalled();
    setBroken(true);
    clickBeside();
    expect(onClose).toHaveBeenCalledOnce();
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
  function mountOne(closeOnBackdrop?: boolean) {
    const onClose = vi.fn();
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(
      render(
        () => (
          <Dialog open={true} onClose={onClose} closeOnBackdrop={closeOnBackdrop}>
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

  it('takes the keyboard from no field in a dialog that stays, only from one that closes', () => {
    const takesKeyboard = (overlay: HTMLElement) =>
      overlay.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));

    expect(takesKeyboard(mountOne(false).overlay)).toBe(false);
    disposers.splice(0).forEach((dispose) => dispose());
    // Losing it, a field reports the change it holds before it goes.
    expect(takesKeyboard(mountOne().overlay)).toBe(true);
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

  it('closes when the user goes to another view, with the dialog it was opened from', () => {
    const { setView, onClose, onCloseBelow } = mountViewer();
    setView('board');
    expect(onClose).toHaveBeenCalledOnce();
    // Left open, Finish would lie over the board instead.
    expect(onCloseBelow).toHaveBeenCalledOnce();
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

  it('stays when closing it would throw work away, and what it was opened from with it', () => {
    const { setView, onClose, onCloseBelow } = mountViewer({ holdsWork: true });
    setView('board');
    expect(onClose).not.toHaveBeenCalled();
    expect(onCloseBelow).not.toHaveBeenCalled();
  });

  it('stays for text typed into a field that says so, until the text is gone', () => {
    const [view, setView] = createSignal('tiles');
    const [text, setText] = createSignal('');
    const [fieldShown, setFieldShown] = createSignal(true);
    const onClose = vi.fn();
    const Field = () => {
      useDialogHold(() => text() !== '');
      return <input aria-label="comment" />;
    };
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(
      render(
        () => (
          <ShownViewContext.Provider value={view}>
            <Dialog open={true} fullWindow onClose={onClose}>
              <Show when={fieldShown()}>
                <Field />
              </Show>
            </Dialog>
          </ShownViewContext.Provider>
        ),
        host,
      ),
    );
    setText('Half a thought');
    setView('board');
    expect(onClose).not.toHaveBeenCalled();
    setText('');
    setView('tiles');
    expect(onClose).toHaveBeenCalledTimes(1);
    // Sent, the comment's field is gone and holds nothing any more.
    setText('Half a thought');
    setFieldShown(false);
    setView('board');
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('keeps the keyboard when it stays, although the view behind it takes it', async () => {
    const { setView } = mountViewer({ holdsWork: true });
    const [, viewer] = panels();
    const card = document.createElement('button');
    document.body.append(card);
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    await frame();
    expect(document.activeElement).toBe(viewer);

    setView('board');
    card.focus();
    await frame();
    expect(document.activeElement).toBe(viewer);
    // Later as well: the board takes it once its cards have settled.
    card.focus();
    await Promise.resolve();
    expect(document.activeElement).toBe(viewer);
    // From then on the user moves it, as into a menu the viewer opens.
    viewer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    card.focus();
    await Promise.resolve();
    expect(document.activeElement).toBe(card);
  });

  it('leaves the keyboard to the view it closes for', async () => {
    const [view, setView] = createSignal('tiles');
    const [open, setOpen] = createSignal(false);
    const card = document.createElement('button');
    const host = document.createElement('div');
    document.body.append(card, host);
    const Board = () => {
      onMount(() => card.focus());
      return null;
    };
    disposers.push(
      render(
        () => (
          <ShownViewContext.Provider value={view}>
            <Dialog open={open()} fullWindow onClose={() => setOpen(false)}>
              Changes
            </Dialog>
            <Show when={view() === 'board'}>
              <Board />
            </Show>
          </ShownViewContext.Provider>
        ),
        host,
      ),
    );
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    // Which of the dialog's effects hears of the new view first changes from time to time.
    for (let round = 0; round < 6; round++) {
      setOpen(true);
      await frame();
      setView('board');
      await frame();
      expect(panels()).toEqual([]);
      expect(document.activeElement, `round ${round}`).toBe(card);
      setView('tiles');
      card.blur();
    }
  });

  it('closes for what the title bar leads to, even back to its own view, but not for the window buttons', () => {
    const titleBar = document.createElement('div');
    titleBar.innerHTML = `
      <div class="task-board-controls"><button>Add idea</button></div>
      <div class="workspace-controls">
        <button>Settings</button>
        <button aria-pressed="true">Tiles</button>
        <button aria-pressed="false">Board</button>
      </div>
      <button class="focus-mode-task-indicator" aria-current="true">This task</button>
      <button class="focus-mode-task-indicator">Another task</button>
      <button>Minimize</button>`;
    document.body.append(titleBar);
    const closing = [...titleBar.querySelectorAll('button')].filter((button) => {
      const { onClose, setOpen } = mountViewer();
      button.click();
      setOpen(false);
      return onClose.mock.calls.length > 0;
    });
    // The others change the view, which closes it, or open something over it.
    expect(closing.map((button) => button.textContent)).toEqual(['Add idea', 'Tiles', 'This task']);
  });

  it('lies over everything until another dialog opens, which is then in front', () => {
    const [settings, setSettings] = createSignal(false);
    const [help, setHelp] = createSignal(false);
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(
      render(
        () => (
          <>
            <Dialog open={settings()} zIndex={1100} onClose={vi.fn()}>
              Settings
            </Dialog>
            <Dialog open={help()} onClose={vi.fn()}>
              Shortcuts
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
      ['Image', 'calc(var(--z-modal) - 1)'],
    ]);
    setHelp(true);
    expect(layers()).toEqual([
      ['Settings', 'calc(var(--z-modal) - 1)'],
      ['Shortcuts', 'var(--z-modal)'],
      ['Image', 'calc(var(--z-modal) - 2)'],
    ]);
    setHelp(false);
    setSettings(false);
    expect(layers()).toEqual([['Image', '3000']]);
  });

  it('stays behind the question it asks while what it shows is updated', () => {
    const [run, setRun] = createSignal({ note: '' });
    const [asking, setAsking] = createSignal(false);
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(
      render(
        () => (
          <>
            <Dialog open={!!run()} fullWindow onClose={vi.fn()}>
              Compare
            </Dialog>
            <Dialog open={asking()} onClose={vi.fn()}>
              Reject all?
            </Dialog>
          </>
        ),
        host,
      ),
    );
    const inFront = () => document.querySelector('[aria-modal="true"]')?.textContent;
    setAsking(true);
    expect(inFront()).toBe('Reject all?');
    setRun({ note: 'Saved meanwhile' });
    expect(inFront()).toBe('Reject all?');
  });
});

describe('Dialog in front of something the user has to see', () => {
  it('closes, unless that would throw work away', () => {
    const closed: string[] = [];
    const host = document.createElement('div');
    document.body.append(host);
    const dialog = (name: string, options: { open?: boolean; holdsWork?: boolean } = {}) => (
      <Dialog
        open={options.open ?? true}
        closeOnBackdrop={!options.holdsWork}
        onClose={() => closed.push(name)}
      >
        {name}
      </Dialog>
    );
    disposers.push(
      render(
        () => (
          <>
            {dialog('Finish')}
            {dialog('Drawing', { holdsWork: true })}
            {dialog('Pull request')}
            {dialog('Closed', { open: false })}
          </>
        ),
        host,
      ),
    );
    closeShownDialogs();
    // Not Finish either: the drawing was opened from it and would go with it.
    expect(closed).toEqual(['Pull request']);
  });

  it('keeps the keyboard when it stays, whatever was opened behind it', async () => {
    const [terminal, host] = [document.createElement('textarea'), document.createElement('div')];
    document.body.append(terminal, host);
    disposers.push(
      render(
        () => (
          <Dialog open closeOnBackdrop={false} onClose={vi.fn()}>
            <input aria-label="Title" ref={(el) => onMount(() => el.focus())} />
          </Dialog>
        ),
        host,
      ),
    );
    expect(closeShownDialogs()).toBe(false);
    // Once it has started, the terminal takes the keyboard.
    terminal.focus();
    await Promise.resolve();
    expect(focusedLabel()).toBe('Title');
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

  it('lets the app place the keyboard when the element that had it is gone', async () => {
    const lost = vi.fn();
    onKeyboardLost(lost);
    const opener = document.body.appendChild(document.createElement('button'));
    opener.focus();
    const [open, setOpen] = createSignal(true);
    const host = document.body.appendChild(document.createElement('div'));
    disposers.push(
      render(
        () => (
          <Dialog open={open()} onClose={vi.fn()}>
            {null}
          </Dialog>
        ),
        host,
      ),
    );
    await nextFrame();
    setOpen(false);
    await nextFrame();
    expect(document.activeElement).toBe(opener);
    expect(lost).not.toHaveBeenCalled();

    setOpen(true);
    await nextFrame();
    opener.remove();
    setOpen(false);
    await nextFrame();
    expect(lost).toHaveBeenCalledOnce();
  });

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

  it('passes over controls in an inert drawing, which cannot take the focus', () => {
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(
      render(
        () => (
          <Dialog open={true} onClose={vi.fn()}>
            <button aria-label="one" />
            <div inert>
              <button aria-label="drawn" />
            </div>
            <button aria-label="two" />
          </Dialog>
        ),
        host,
      ),
    );
    document.querySelector<HTMLElement>('[aria-label="one"]')?.focus();
    pressTab();
    expect(focusedLabel()).toBe('two');
    pressTab(true);
    expect(focusedLabel()).toBe('one');
  });
});
