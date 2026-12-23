import { createSignal, type JSX } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Dialog } from './Dialog';
import { PopupMenu } from './PopupMenu';
import { TooltipLayer } from './TooltipLayer';

const REST = 400;

let dispose: () => void;
/** Tells the layer whether an element is on screen, as the browser would. */
let reportPresence: (present: boolean) => void;
let watched: Element | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  reportPresence = () => undefined;
  watched = undefined;
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: IntersectionObserverCallback) {
        reportPresence = (isIntersecting) =>
          callback(
            [{ isIntersecting } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          );
      }
      observe(element: Element) {
        watched = element;
      }
      disconnect() {}
    },
  );
});

afterEach(() => {
  dispose();
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function mount(content: () => JSX.Element) {
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(
    () => (
      <>
        {content()}
        <TooltipLayer />
      </>
    ),
    host,
  );
}

function find(selector: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(selector);
  if (!el) throw new Error(`No ${selector}`);
  return el;
}

const tooltip = () => document.querySelector<HTMLElement>('.app-tooltip');
const shown = () => tooltip()?.textContent ?? null;
const wait = (ms: number) => vi.advanceTimersByTime(ms);

function send(type: string, el: EventTarget, init: PointerEventInit = {}) {
  el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'mouse', ...init }));
}

/** The pointer comes to `el` and moves on it, as a hand brings it there. */
function point(el: Element, init: PointerEventInit = {}) {
  send('pointerover', el, init);
  send('pointermove', el, init);
}

function hover(el: Element, init: PointerEventInit = {}) {
  point(el, init);
  wait(REST);
}

function press(key: string, target: EventTarget = document.activeElement ?? document.body) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}

function tabTo(el: HTMLElement) {
  press('Tab');
  el.focus();
}

/** A box for an element, which has none in the test DOM. */
function layOut(el: Element, left: number, top: number, width: number, height: number) {
  el.getBoundingClientRect = () => new DOMRect(left, top, width, height);
}

/** Reads a selector that the test DOM does not know as `means`. */
function teach(selector: string, means: string) {
  const { matches } = Element.prototype;
  vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, asked) {
    return matches.call(this, asked.replace(selector, means));
  });
}

const Buttons = () => (
  <>
    <button id="a" title="Alpha" />
    <button id="b" title="Beta" />
    <p id="plain">Text</p>
  </>
);

describe('for the pointer', () => {
  it('shows the title after a rest, and keeps it from the browser until the pointer leaves', () => {
    mount(Buttons);
    point(find('#a'));
    expect(find('#a').getAttribute('title')).toBe('');
    wait(REST - 1);
    expect(shown()).toBeNull();
    wait(1);
    expect(shown()).toBe('Alpha');
    expect(tooltip()?.getAttribute('aria-hidden')).toBe('true');
    point(find('#plain'));
    expect(shown()).toBeNull();
    expect(find('#a').title).toBe('Alpha');
  });

  it('waits while the pointer still moves, but not for a trembling hand', () => {
    mount(Buttons);
    point(find('#a'), { clientX: 10 });
    wait(300);
    send('pointermove', find('#a'), { clientX: 30 });
    wait(300);
    expect(shown()).toBeNull();
    send('pointermove', find('#a'), { clientX: 32 });
    wait(100);
    expect(shown()).toBe('Alpha');
    send('pointermove', find('#a'), { clientX: 60 });
    expect(shown()).toBe('Alpha');
  });

  it('shows nothing for controls that the pointer only passes', () => {
    mount(Buttons);
    point(find('#a'));
    wait(REST - 1);
    point(find('#b'));
    expect(shown()).toBeNull();
    wait(REST - 1);
    find('#b').remove();
    wait(1000);
    expect(shown()).toBeNull();
  });

  it('goes on to the next control at once, also across a gap', () => {
    mount(Buttons);
    hover(find('#a'));
    point(find('#plain'));
    wait(100);
    point(find('#b'));
    expect(shown()).toBe('Beta');
    expect(tooltip()?.classList).toContain('instant');
    point(find('#plain'));
    wait(1000);
    point(find('#a'));
    expect(shown()).toBeNull();
    wait(REST);
    expect(shown()).toBe('Alpha');
    expect(tooltip()?.classList).not.toContain('instant');
  });

  it('waits for a rest on every row of a list', () => {
    mount(Buttons);
    for (const id of ['#a', '#b']) layOut(find(id), 0, 0, 300, 24);
    hover(find('#a'));
    point(find('#b'));
    expect(shown()).toBeNull();
    wait(REST);
    expect(shown()).toBe('Beta');
  });

  it('shows nothing for content that slides under a resting pointer', () => {
    mount(Buttons);
    send('pointerover', find('#a'));
    wait(1000);
    expect(shown()).toBeNull();
    // The browser would show it, though.
    expect(find('#a').getAttribute('title')).toBe('');
  });

  it('shows nothing during a drag or for a touch', () => {
    mount(Buttons);
    hover(find('#a'), { buttons: 1 });
    expect(shown()).toBeNull();
    hover(find('#b'), { pointerType: 'touch' });
    expect(shown()).toBeNull();
    expect(find('#b').title).toBe('Beta');
  });

  it('explains disabled buttons', () => {
    mount(() => <button id="off" disabled title="Commit first" />);
    hover(find('#off'));
    expect(shown()).toBe('Commit first');
  });

  it('cuts a title that is longer than it could show', () => {
    mount(() => <button id="prompt" title={'word '.repeat(1000)} />);
    hover(find('#prompt'));
    expect(shown()).toHaveLength(2000);
  });

  it('says nothing that its element already shows, unless part of that is cut off', () => {
    mount(() => (
      <>
        <button id="close" title="Close task">
          <span>Close task</span>
        </button>
        <button id="name" title="Add a 5-day forecast view">
          <span>Add a 5-day forecast view</span>
        </button>
      </>
    ));
    hover(find('#close'));
    expect(shown()).toBeNull();
    vi.spyOn(find('#name span'), 'scrollWidth', 'get').mockReturnValue(200);
    hover(find('#name'));
    expect(shown()).toBe('Add a 5-day forecast view');
  });

  it('takes the inner of two titles, and none for an empty one', () => {
    mount(() => (
      <div id="row" title="Row">
        <b id="name" />
        <button id="close" title="Close" />
        <span id="quiet" title="" />
      </div>
    ));
    hover(find('#name'));
    expect(shown()).toBe('Row');
    hover(find('#close'));
    expect(shown()).toBe('Close');
    expect(find('#row').title).toBe('Row');
    hover(find('#quiet'));
    expect(shown()).toBeNull();
  });

  it('shows what the app writes as the pointer arrives or rests, and lets it stand', async () => {
    const [title, setTitle] = createSignal<string | undefined>('Copy');
    mount(() => (
      <>
        <button id="copy" title={title()} />
        <button
          id="link"
          title="docs.md"
          onMouseEnter={(event) => (event.currentTarget.title = 'docs.md, 2m ago')}
        />
      </>
    ));
    hover(find('#copy'));
    setTitle('Copied');
    await vi.advanceTimersByTimeAsync(0);
    expect(shown()).toBe('Copied');
    setTitle(undefined);
    await vi.advanceTimersByTimeAsync(0);
    expect(shown()).toBeNull();

    send('pointerover', find('#link'));
    find('#link').dispatchEvent(new MouseEvent('mouseenter'));
    send('pointermove', find('#link'));
    wait(REST);
    expect(shown()).toBe('docs.md, 2m ago');
    send('pointerout', find('#link'));
    expect(find('#link').title).toBe('docs.md, 2m ago');
    expect(find('#copy').hasAttribute('title')).toBe(false);
  });

  it.each<[string, () => void]>([
    ['a press', () => send('pointerdown', find('#a'))],
    ['a key', () => press('x')],
    ['Escape', () => press('Escape')],
    ['another window', () => window.dispatchEvent(new Event('blur'))],
    ['a new window size', () => window.dispatchEvent(new Event('resize'))],
    ['a dialog that takes the focus', () => find('#b').focus()],
    ['the end of its element', () => reportPresence(false)],
  ])('goes with %s, and stays away until the pointer comes back', (_what, happen) => {
    mount(Buttons);
    hover(find('#a'));
    expect(shown()).toBe('Alpha');
    happen();
    expect(shown()).toBeNull();
    send('pointermove', find('#a'), { clientX: 50 });
    wait(1000);
    expect(shown()).toBeNull();
    // The browser must not show it instead.
    expect(find('#a').getAttribute('title')).toBe('');
    point(find('#plain'));
    hover(find('#a'));
    expect(shown()).toBe('Alpha');
  });

  it('goes with the card that its title button covers, not with the button', () => {
    mount(() => (
      <div id="card">
        <button id="open" title="Open the task" />
      </div>
    ));
    const button = find('#open');
    Object.defineProperty(button, 'offsetParent', { value: find('#card') });
    const { getComputedStyle } = window;
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) =>
      element === button && pseudo === '::after'
        ? ({ position: 'absolute', inset: '0px' } as CSSStyleDeclaration)
        : getComputedStyle(element, pseudo),
    );
    hover(button);
    expect(shown()).toBe('Open the task');
    expect(watched).toBe(find('#card'));
  });

  it('stays while a modifier key is held down, to read a shortcut by', () => {
    mount(Buttons);
    hover(find('#a'));
    press('Control');
    expect(shown()).toBe('Alpha');
  });

  it('goes when its element scrolls away, not when something else scrolls', () => {
    mount(() => (
      <>
        <div id="list">
          <button id="item" title="Item" />
        </div>
        <div id="terminal" />
      </>
    ));
    hover(find('#item'));
    find('#terminal').dispatchEvent(new Event('scroll'));
    expect(shown()).toBe('Item');
    find('#list').dispatchEvent(new Event('scroll'));
    expect(shown()).toBeNull();
    wait(1000);
    expect(shown()).toBeNull();
    send('pointermove', find('#item'), { clientX: 50 });
    wait(REST);
    expect(shown()).toBe('Item');
  });

  it('gives every title back when the pointer leaves the window or the layer goes', () => {
    mount(Buttons);
    hover(find('#a'));
    send('pointerout', find('#a'), { relatedTarget: null });
    expect(shown()).toBeNull();
    expect(find('#a').title).toBe('Alpha');
    const b = find('#b');
    hover(b);
    dispose();
    expect(b.title).toBe('Beta');
  });
});

describe('for keyboard focus', () => {
  it('shows the title after a rest, without touching it', () => {
    mount(Buttons);
    tabTo(find('#a'));
    wait(REST - 1);
    tabTo(find('#b'));
    wait(REST - 1);
    expect(shown()).toBeNull();
    wait(1);
    expect(shown()).toBe('Beta');
    expect(find('#b').title).toBe('Beta');
    press('Tab');
    expect(shown()).toBeNull();
    tabTo(find('#a'));
    wait(REST);
    expect(shown()).toBe('Alpha');
    find('#a').blur();
    expect(shown()).toBeNull();
  });

  it('survives the scroll that brings its control into view', () => {
    mount(Buttons);
    tabTo(find('#a'));
    wait(200);
    document.dispatchEvent(new Event('scroll'));
    wait(REST);
    expect(shown()).toBe('Alpha');
  });

  it('shows nothing for focus that a press or the app placed', () => {
    mount(Buttons);
    press('Tab');
    send('pointerdown', find('#a'));
    find('#a').focus();
    wait(1000);
    expect(shown()).toBeNull();
    // A dialog that Escape closed hands the focus back, and the browser marks it as visible.
    press('Escape');
    find('#b').focus();
    wait(1000);
    expect(shown()).toBeNull();
  });

  it('shows nothing where the browser marks no focus', () => {
    teach(':focus-visible', '#b');
    mount(Buttons);
    tabTo(find('#a'));
    wait(1000);
    expect(shown()).toBeNull();
    tabTo(find('#b'));
    wait(REST);
    expect(shown()).toBe('Beta');
  });

  it('leaves frames alone, and fields with a caret, and explains the others by their label', () => {
    teach(':read-write', 'textarea, [contenteditable], input:not([type="checkbox"])');
    mount(() => (
      <>
        <input id="name" title="Any name" />
        <textarea id="notes" title="Notes" />
        <div id="editor" contentEditable title="Editor" />
        <iframe id="page" srcdoc="" title="page.html" />
        <label title="Skips the review">
          <input id="skip" type="checkbox" />
        </label>
      </>
    ));
    for (const id of ['#name', '#notes', '#editor', '#page']) {
      tabTo(find(id));
      wait(1000);
      expect(shown()).toBeNull();
    }
    tabTo(find('#skip'));
    wait(REST);
    expect(shown()).toBe('Skips the review');
  });

  it('knows a title that is blank because the pointer is there too', () => {
    mount(Buttons);
    point(find('#a'));
    tabTo(find('#a'));
    wait(REST);
    expect(shown()).toBe('Alpha');
  });

  it('gives way to the pointer once that moves on something with a title', () => {
    mount(Buttons);
    tabTo(find('#a'));
    wait(REST);
    send('pointerover', find('#b'));
    expect(shown()).toBe('Alpha');
    send('pointermove', find('#b'));
    expect(shown()).toBeNull();
    wait(REST);
    expect(shown()).toBe('Beta');
  });
});

describe('beside dialogs and menus', () => {
  it('lies above a dialog, and lets the Escape that puts it away close that too', () => {
    const toTopLayer = vi.spyOn(HTMLElement.prototype, 'showPopover');
    const onClose = vi.fn();
    mount(() => (
      <Dialog open onClose={onClose}>
        <button id="ok" title="Save (Enter)" />
      </Dialog>
    ));
    wait(100); // The dialog takes the focus a frame after it opened.
    hover(find('#ok'));
    expect(shown()).toBe('SaveEnter');
    expect(toTopLayer.mock.contexts).toEqual([tooltip()]);
    press('Escape', find('#ok'));
    expect(shown()).toBeNull();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('goes with the keys that an open menu keeps to itself', () => {
    const onClose = vi.fn();
    mount(() => (
      <PopupMenu label="Actions" at={{ x: 0, y: 0 }} width={160} onClose={onClose}>
        <button id="one" role="menuitem" title="Explains one" />
      </PopupMenu>
    ));
    hover(find('#one'));
    expect(shown()).toBe('Explains one');
    press('Escape', find('#one'));
    expect(shown()).toBeNull();
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe('for something to choose from', () => {
  it('stands beside the menu and follows from item to item at once', () => {
    mount(() => (
      <div id="menu" role="menu">
        <button id="one" role="menuitem" title="Explains one" />
        <button id="two" role="menuitem" title="Explains two" />
      </div>
    ));
    layOut(find('#menu'), 100, 100, 240, 60);
    layOut(find('#one'), 104, 104, 232, 24);
    layOut(find('#two'), 104, 128, 232, 24);
    hover(find('#one'), { clientX: 120, clientY: 110 });
    expect(tooltip()?.style.left).toBe('346px');
    point(find('#two'), { clientX: 120, clientY: 134 });
    expect(shown()).toBe('Explains two');
    expect(tooltip()?.style.left).toBe('346px');
  });

  it('explains the options of an open select, not the select', () => {
    teach(':open', '.open');
    mount(() => (
      <select id="effort" class="open" title="Reasoning level">
        <option id="low" />
        <option id="high" title="Thinks for longer" />
      </select>
    ));
    hover(find('#low'));
    expect(shown()).toBeNull();
    // The browser would show it, though.
    expect(find('#effort').getAttribute('title')).toBe('');
    hover(find('#high'));
    expect(shown()).toBe('Thinks for longer');
    find('#effort').classList.remove('open');
    hover(find('#effort'));
    expect(shown()).toBe('Reasoning level');
  });
});

describe('the keys at the end of a title', () => {
  const keys = (title: string) => {
    mount(() => <button id="el" title={title} />);
    hover(find('#el'));
    return tooltip()?.querySelector('kbd')?.textContent ?? null;
  };

  it.each([
    ['Settings (Ctrl+,)', 'Ctrl+,'],
    ['Show or hide Project chat (Ctrl + Shift + J)', 'Ctrl + Shift + J'],
    ['Redo (Ctrl/Cmd+Shift+Z or Ctrl+Y)', 'Ctrl/Cmd+Shift+Z or Ctrl+Y'],
    ['Send (Enter)', 'Enter'],
    ['Previous image (←)', '←'],
  ])('are set apart in %s', (title, expected) => {
    expect(keys(title)).toBe(expected);
    expect(shown()).toBe(title.replace(/ \(.*/, '') + expected);
  });

  it.each([
    'All changes (including uncommitted)',
    'Start (Ctrl+Shift+K for a new one)',
    'Plan (B)',
    'Zoom in (+)',
    'src/app (copy).ts',
  ])('are not seen in %s', (title) => {
    expect(keys(title)).toBeNull();
    expect(shown()).toBe(title);
  });
});
