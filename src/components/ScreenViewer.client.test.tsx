import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ScreenViewer, viewerImages } from './ScreenViewer';
import { DialogsHiddenContext } from '../lib/dialog-stack';
import { Dialog } from './Dialog';

const image = (name: string) => ({
  path: `/out/${name}`,
  dataUrl: `data:image/png;base64,${name}`,
});
const shots = [
  { label: 'Login', before: image('a'), after: image('b') },
  { label: 'Signup', after: image('c') },
];

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  document.body.innerHTML = '';
});

const press = (key: string) => document.dispatchEvent(new KeyboardEvent('keydown', { key }));
const shown = () => document.querySelector('.screen-viewer-stage img')?.getAttribute('alt');
const zoomLabel = () => document.querySelector('.screen-viewer-zoom')?.textContent;

function mount(start: number) {
  const [index, setIndex] = createSignal<number | undefined>(start);
  const onOpenExternal = vi.fn();
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(
    () => (
      <ScreenViewer
        images={viewerImages(shots)}
        index={index()}
        onIndex={setIndex}
        onOpenExternal={onOpenExternal}
      />
    ),
    host,
  );
  return { index, onOpenExternal };
}

describe('viewerImages', () => {
  it('orders each screen before, then after, and skips a missing before', () => {
    expect(viewerImages(shots).map((v) => `${v.label} ${v.side}`)).toEqual([
      'Login Before',
      'Login After',
      'Signup After',
    ]);
  });
});

describe('ScreenViewer', () => {
  it('steps through the images with the arrow keys, wrapping at the ends', () => {
    mount(0);
    expect(shown()).toBe('Login, before');
    press('ArrowRight');
    expect(shown()).toBe('Login, after');
    press('ArrowRight');
    press('ArrowRight');
    expect(shown()).toBe('Login, before');
    press('ArrowLeft');
    expect(shown()).toBe('Signup, after');
  });

  it('keeps the zoom between before and after of one screen, and fits a new screen', () => {
    mount(0);
    press('+');
    expect(zoomLabel()).toBe('125%');
    press('ArrowRight');
    expect(zoomLabel()).toBe('125%');
    press('ArrowRight');
    expect(zoomLabel()).toBe('100%');
    press('+');
    press('0');
    expect(zoomLabel()).toBe('100%');
  });

  it('leaves keys typed into a field to the field', () => {
    mount(0);
    const field = document.createElement('input');
    document.body.append(field);
    for (const key of ['ArrowRight', '+', '0']) {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      field.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    }
    expect(shown()).toBe('Login, before');
    expect(zoomLabel()).toBe('100%');
  });

  it('leaves keys to a dialog opened over it', () => {
    mount(0);
    const [open, setOpen] = createSignal(false);
    const host = document.createElement('div');
    document.body.append(host);
    const disposeSettings = render(
      () => (
        <Dialog open={open()} onClose={() => setOpen(false)} ariaLabel="Settings">
          <button type="button">Toggle</button>
        </Dialog>
      ),
      host,
    );
    setOpen(true);
    const toggle = document.querySelector('[aria-label="Settings"] button');
    for (const key of ['ArrowRight', '+'])
      toggle?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    expect(shown()).toBe('Login, before');
    expect(zoomLabel()).toBe('100%');
    disposeSettings();
  });

  it('leaves the title bar in reach', () => {
    mount(0);
    expect(document.querySelector<HTMLElement>('.dialog-overlay')?.style.top).toBe(
      'var(--full-window-top, 0px)',
    );
  });

  it('closes on Escape', () => {
    const { index } = mount(1);
    press('Escape');
    expect(index()).toBeUndefined();
    expect(shown()).toBeUndefined();
  });

  it('opens the shown image in the system viewer', () => {
    const { onOpenExternal } = mount(1);
    document.querySelector<HTMLButtonElement>('[title="Open in the system viewer"]')?.click();
    expect(onOpenExternal).toHaveBeenCalledWith(shots[0].after);
  });
});

it("leaves keys to the task on screen while the viewer's task is in the background", () => {
  const [backgrounded, setBackgrounded] = createSignal(true);
  const onIndex = vi.fn();
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(
    () => (
      <DialogsHiddenContext.Provider value={backgrounded}>
        <ScreenViewer
          images={viewerImages(shots)}
          index={0}
          onIndex={onIndex}
          onOpenExternal={vi.fn()}
        />
      </DialogsHiddenContext.Provider>
    ),
    host,
  );
  const arrow = new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true });
  document.dispatchEvent(arrow);
  expect(arrow.defaultPrevented).toBe(false);
  expect(onIndex).not.toHaveBeenCalled();

  setBackgrounded(false);
  press('ArrowRight');
  expect(onIndex).toHaveBeenCalledWith(1);
});
