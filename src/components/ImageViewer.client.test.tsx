import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('../lib/ipc', () => ({ invoke: mocks.invoke }));

import { createImageViewer, type ImageViewer } from './ImageViewer';

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

function mount(): ImageViewer {
  let viewer: ImageViewer | undefined;
  const container = document.createElement('div');
  document.body.append(container);
  dispose = render(() => {
    viewer = createImageViewer();
    return viewer.view();
  }, container);
  if (!viewer) throw new Error('viewer not created');
  return viewer;
}

it('says why an image could not be shown, without the IPC wrapper', async () => {
  mocks.invoke.mockRejectedValue(
    new Error(
      "Error invoking remote method 'read_image_file': Error: Image too large to view (max 25 MB)",
    ),
  );
  mount().show('/repo/huge.png');
  await vi.waitFor(() =>
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      'Could not show huge.png: Image too large to view (max 25 MB)',
    ),
  );
});

it('keeps the newest image when an older one finishes loading later', async () => {
  let finishFirst: (url: string) => void = () => {};
  mocks.invoke
    .mockReturnValueOnce(new Promise((resolve) => (finishFirst = resolve)))
    .mockResolvedValueOnce('data:image/png;base64,Mg==');
  const viewer = mount();
  viewer.show('/repo/first.png');
  viewer.show('/repo/second.png');
  await vi.waitFor(() => expect(document.querySelector('img[alt="second.png"]')).not.toBeNull());
  finishFirst('data:image/png;base64,MQ==');
  await Promise.resolve();
  expect(document.querySelector('img')?.getAttribute('alt')).toBe('second.png');
});

it('opens each image at fit, even after zooming while it loaded', async () => {
  let finish: (url: string) => void = () => {};
  mocks.invoke.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  mount().show('/repo/slow.png');
  document.querySelector<HTMLButtonElement>('button[title="Zoom in (+)"]')?.click();
  finish('data:image/png;base64,MQ==');
  await vi.waitFor(() => expect(document.querySelector('img[alt="slow.png"]')).not.toBeNull());
  expect(document.querySelector('button[title="Fit to window (0)"]')?.textContent).toBe('100%');
});

const markUp = () =>
  document.querySelector<HTMLButtonElement>('button[aria-pressed][title^="Draw"]');
// From an element, as a real key press is: at the document itself capture order is not kept.
const pressKey = (key: string, init: KeyboardEventInit = {}) =>
  document.body.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
  );

async function openMarkup(viewer: ImageViewer, path = '/repo/shot.png') {
  viewer.show(path);
  await vi.waitFor(() => expect(markUp()).not.toBeNull());
  markUp()?.click();
}

it('swaps zoom for drawing tools while marking up, and Escape returns to viewing', async () => {
  mocks.invoke.mockResolvedValue('data:image/png;base64,MQ==');
  await openMarkup(mount());
  expect(document.querySelector('[role="toolbar"][aria-label="Markup tools"]')).not.toBeNull();
  expect(document.querySelector('button[title="Zoom in (+)"]')).toBeNull();
  pressKey('Escape');
  expect(document.querySelector('[role="toolbar"]')).toBeNull();
  // The viewer itself stays open on the image.
  expect(document.querySelector('img[alt="shot.png"]')).not.toBeNull();
});

// happy-dom loads no images; markup draws once its image has loaded.
class LoadedImage {
  naturalWidth = 200;
  naturalHeight = 100;
  onload: (() => void) | null = null;
  set src(_url: string) {
    queueMicrotask(() => this.onload?.());
  }
}

const undoButton = () => document.querySelector<HTMLButtonElement>('button[title$="+Z)"]');
const textField = () => document.querySelector<HTMLInputElement>('input[aria-label="Text to add"]');

const imageLoaded = () =>
  vi.waitFor(() => expect(document.querySelector('button.markup-copy:disabled')).toBeNull());

async function openTextField() {
  [...document.querySelectorAll<HTMLButtonElement>('.markup-tool')]
    .find((button) => button.textContent === 'Text')
    ?.click();
  await imageLoaded();
  document
    .querySelector('.markup-stage')
    ?.dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true }));
}

async function addText(value: string) {
  await openTextField();
  const field = textField();
  if (!field) throw new Error('no text field');
  field.value = value;
  field.dispatchEvent(new InputEvent('input', { bubbles: true }));
  field.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
  );
}

describe('marking up', () => {
  beforeEach(() => {
    vi.stubGlobal('Image', LoadedImage);
    mocks.invoke.mockResolvedValue('data:image/png;base64,MQ==');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    Reflect.deleteProperty(navigator, 'clipboard');
  });

  it('keeps a dragged box and drops a press that barely moved', async () => {
    // The 200×100 image shown at 400×200 on screen.
    vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 400, 200),
    );
    await openMarkup(mount());
    [...document.querySelectorAll<HTMLButtonElement>('.markup-tool')]
      .find((button) => button.textContent === 'Box')
      ?.click();
    await imageLoaded();
    const stage = document.querySelector('.markup-stage');
    const press = (type: string, clientX: number, clientY: number) =>
      stage?.dispatchEvent(new PointerEvent(type, { button: 0, bubbles: true, clientX, clientY }));
    press('pointerdown', 100, 100);
    press('pointerup', 102, 101);
    expect(undoButton()?.disabled).toBe(true);
    press('pointerdown', 100, 100);
    press('pointermove', 200, 150);
    press('pointerup', 200, 150);
    expect(undoButton()?.disabled).toBe(false);
  });

  it('adds typed text as a mark that undo takes back', async () => {
    await openMarkup(mount());
    expect(undoButton()?.disabled).toBe(true);
    await addText('Bug here');
    expect(textField()).toBeNull();
    expect(undoButton()?.disabled).toBe(false);
    pressKey('z', { ctrlKey: true });
    expect(undoButton()?.disabled).toBe(true);
  });

  it('lets Escape in the text field drop only the text', async () => {
    await openMarkup(mount());
    await openTextField();
    textField()?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    expect(textField()).toBeNull();
    expect(document.querySelector('[role="toolbar"]')).not.toBeNull();
    expect(undoButton()?.disabled).toBe(true);
  });

  it('keeps the drawing when markup is left and reopened, but not for another image', async () => {
    const viewer = mount();
    await openMarkup(viewer);
    await addText('keep me');
    markUp()?.click();
    markUp()?.click();
    expect(undoButton()?.disabled).toBe(false);
    await openMarkup(viewer, '/repo/other.png');
    expect(undoButton()?.disabled).toBe(true);
  });

  it('keeps the drawing from a backdrop click or a held Escape, but closes on a fresh one', async () => {
    await openMarkup(mount());
    await addText('keep me');
    pressKey('Escape');
    expect(document.activeElement).toBe(markUp());
    pressKey('Escape', { repeat: true });
    const backdrop = document.querySelector('.dialog-overlay');
    backdrop?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    backdrop?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    pressKey('Escape');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('says why the image could not be copied', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) => done(null));
    await openMarkup(mount());
    await imageLoaded();
    document.querySelector<HTMLButtonElement>('button.markup-copy')?.click();
    await vi.waitFor(() =>
      expect(document.querySelector('.markup-error')?.textContent).toBe(
        'Could not copy: Could not encode the image.',
      ),
    );
  });

  it('copies the marked-up image to the clipboard as a PNG', async () => {
    const write = vi.fn(async () => undefined);
    vi.stubGlobal(
      'ClipboardItem',
      class {
        constructor(readonly items: Record<string, Blob>) {}
      },
    );
    Object.defineProperty(navigator, 'clipboard', { value: { write }, configurable: true });
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) =>
      done(new Blob(['png'], { type: 'image/png' })),
    );
    await openMarkup(mount());
    await imageLoaded();
    document.querySelector<HTMLButtonElement>('button.markup-copy')?.click();
    await vi.waitFor(() =>
      expect(document.querySelector('button.markup-copy')?.textContent).toBe('Copied'),
    );
    const [[items]] = write.mock.calls as unknown as [[{ items: Record<string, Blob> }[]]];
    expect(Object.keys(items[0].items)).toEqual(['image/png']);
  });
});
