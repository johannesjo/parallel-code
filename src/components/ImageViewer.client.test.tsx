import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('../lib/ipc', () => ({ invoke: mocks.invoke }));

import { notesText } from '../lib/marked-image';
import { osPlatform } from '../lib/platform';
import { IPC } from '../../electron/ipc/channels';
import { createImageViewer, type ImageViewer } from './ImageViewer';
import type { ImageDestination } from './MarkedImageActions';

let dispose: (() => void) | undefined;
// happy-dom loads and draws no images; these stand in for the browser's.
let decodedSrc = '';
class LoadedImage {
  naturalWidth = 200;
  naturalHeight = 100;
  onload: (() => void) | null = null;
  set src(url: string) {
    decodedSrc = url;
    queueMicrotask(() => this.onload?.());
  }
  decode = async () => undefined;
}
const fakeContext = (canvas: HTMLCanvasElement) =>
  new Proxy({} as CanvasRenderingContext2D, {
    get: (_target, key) => (key === 'canvas' ? canvas : () => undefined),
    set: () => true,
  });

beforeEach(() => {
  vi.stubGlobal('Image', LoadedImage);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    return fakeContext(this);
  } as unknown as HTMLCanvasElement['getContext']);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
    'data:image/png;base64,TUFSSw==',
  );
  // The 200×100 image shown at 400×200 on screen.
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, 400, 200),
  );
});
afterEach(() => {
  dispose?.();
  document.body.innerHTML = '';
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'clipboard');
});

/** The marked-up image of a file, present while it loads too. */
const canvasOf = (name: string) =>
  document.querySelector<HTMLCanvasElement>(`canvas[aria-label="${name}, marked up"]`);
const imageReady = () =>
  vi.waitFor(() =>
    expect(document.querySelector('.markup-stage canvas')?.getAttribute('width')).toBe('200'),
  );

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

it('leaves the title bar in reach', () => {
  mocks.invoke.mockReturnValue(new Promise(() => {}));
  mount().show('/repo/a.png');
  expect(document.querySelector<HTMLElement>('.dialog-overlay')?.style.top).toBe(
    'var(--full-window-top, 0px)',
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
  await vi.waitFor(() => expect(decodedSrc).toBe('data:image/png;base64,Mg=='));
  finishFirst('data:image/png;base64,MQ==');
  await new Promise((resolve) => setTimeout(resolve));
  expect(decodedSrc).toBe('data:image/png;base64,Mg==');
  expect(canvasOf('second.png')).not.toBeNull();
});

it('opens each image at fit, even after zooming while it loaded', async () => {
  let finish: (url: string) => void = () => {};
  mocks.invoke.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  mount().show('/repo/slow.png');
  pressKey('+');
  document.querySelector<HTMLButtonElement>('button[title="Zoom in (+)"]')?.click();
  finish('data:image/png;base64,MQ==');
  await imageReady();
  expect(document.querySelector('button[title="Fit to window (0)"]')?.textContent).toBe('100%');
});

const tools = () => document.querySelector('[role="group"][aria-label="Markup tools"]');
const nextImage = () => document.querySelector<HTMLButtonElement>('[title="Next image (→)"]');
// From an element, as a real key press is: at the document itself capture order is not kept.
const pressKey = (key: string, init: KeyboardEventInit = {}) =>
  document.body.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
  );

async function openMarkup(
  viewer: ImageViewer,
  path = '/repo/shot.png',
  destination?: ImageDestination,
) {
  viewer.show(path, destination);
  await imageReady();
}

it('opens straight into markup with zoom, and Escape closes the viewer', async () => {
  mocks.invoke.mockResolvedValue('data:image/png;base64,MQ==');
  await openMarkup(mount());
  expect(tools()).not.toBeNull();
  expect(document.querySelector('button[title="Zoom in (+)"]')).not.toBeNull();
  pressKey('Escape');
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it('browses neighboring terminal images in folder order', async () => {
  mocks.invoke.mockImplementation(async (channel: string) =>
    channel === IPC.ListSiblingImages ? ['shot2.png', 'shot10.png'] : 'data:image/png;base64,MQ==',
  );
  mount().show('~/Screenshots/shot10.png');
  await vi.waitFor(() => expect(nextImage()).not.toBeNull());
  expect(document.querySelector('[aria-label="Image 2 of 2"]')).not.toBeNull();
  nextImage()?.click();
  await vi.waitFor(() => expect(canvasOf('shot2.png')).not.toBeNull());
  expect(mocks.invoke).toHaveBeenLastCalledWith(IPC.ReadImageFile, {
    filePath: '~/Screenshots/shot2.png',
  });
  pressKey('ArrowLeft', { repeat: true });
  expect(mocks.invoke).toHaveBeenLastCalledWith(IPC.ReadImageFile, {
    filePath: '~/Screenshots/shot2.png',
  });
  pressKey('ArrowLeft');
  await vi.waitFor(() => expect(canvasOf('shot10.png')).not.toBeNull());
});

it.skipIf(osPlatform === 'win32')('does not split a POSIX filename at a backslash', async () => {
  mocks.invoke.mockImplementation(async (channel: string) =>
    channel === IPC.ListSiblingImages
      ? ['shot\\copy.png', 'other.png']
      : 'data:image/png;base64,MQ==',
  );
  mount().show('/repo/shot\\copy.png');
  await vi.waitFor(() => expect(nextImage()).not.toBeNull());
  expect(document.querySelector('.markup-stage canvas')?.getAttribute('aria-label')).toBe(
    'shot\\copy.png, marked up',
  );
  nextImage()?.click();
  await vi.waitFor(() => expect(canvasOf('other.png')).not.toBeNull());
  expect(mocks.invoke).toHaveBeenLastCalledWith(IPC.ReadImageFile, { filePath: '/repo/other.png' });
});

const undoButton = () => document.querySelector<HTMLButtonElement>('button[title$="+Z)"]');
const commentFields = () => [
  ...document.querySelectorAll<HTMLTextAreaElement>('.markup-notes textarea'),
];
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (element) => element.textContent === label,
  );
const stagePress = (type: string, clientX: number, clientY: number, init: PointerEventInit = {}) =>
  document
    .querySelector('.markup-stage')
    ?.dispatchEvent(
      new PointerEvent(type, { button: 0, bubbles: true, clientX, clientY, ...init }),
    );

/** Waits for the image, then picks Comment, clicks a spot and types a comment on it. */
async function addComment(text: string) {
  await vi.waitFor(() => expect(document.querySelector('.markup-stage canvas')).not.toBeNull());
  await new Promise((resolve) => setTimeout(resolve));
  button('Comment')?.click();
  stagePress('pointerdown', 100, 100);
  stagePress('pointerup', 100, 100);
  const field = commentFields().at(-1);
  if (!field) throw new Error('no comment field');
  field.value = text;
  field.dispatchEvent(new InputEvent('input', { bubbles: true }));
  return field;
}

describe('marking up', () => {
  beforeEach(() => {
    mocks.invoke.mockResolvedValue('data:image/png;base64,MQ==');
  });

  it('numbers a comment placed with a click, gives it the keyboard, and undo takes it back', async () => {
    await openMarkup(mount());
    expect(document.querySelector('.markup-notes-hint')).not.toBeNull();
    const field = await addComment('Bug here');
    expect(field.getAttribute('aria-label')).toBe('Comment 1');
    expect(document.activeElement).toBe(field);
    // In the field, Ctrl+Z undoes typing; from elsewhere it takes back the mark.
    const undoKey = { key: 'z', ctrlKey: true, bubbles: true, cancelable: true };
    field.dispatchEvent(new KeyboardEvent('keydown', undoKey));
    expect(commentFields()).toHaveLength(1);
    pressKey('z', { ctrlKey: true });
    expect(commentFields()).toHaveLength(0);
  });

  it('drops a comment left blank, so the numbers match what the agent gets', async () => {
    await openMarkup(mount());
    await addComment('');
    // Placing the next comment takes the keyboard from the blank one.
    const field = await addComment('Fix this');
    expect(commentFields()).toEqual([field]);
    expect(field.getAttribute('aria-label')).toBe('Comment 1');
  });

  it('hands the keyboard back to the image after Enter, so Ctrl+Z undoes the mark', async () => {
    await openMarkup(mount());
    const field = await addComment('Fix this');
    field.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
    expect(document.activeElement).toBe(document.querySelector('.markup-stage'));
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }),
    );
    expect(commentFields()).toHaveLength(0);
  });

  it('keeps a dragged arrow and drops a press that barely moved', async () => {
    await openMarkup(mount());
    button('Arrow')?.click();
    await new Promise((resolve) => setTimeout(resolve));
    stagePress('pointerdown', 100, 100);
    stagePress('pointerup', 102, 101);
    expect(undoButton()?.disabled).toBe(true);
    stagePress('pointerdown', 100, 100);
    stagePress('pointermove', 200, 150);
    stagePress('pointerup', 200, 150);
    expect(undoButton()?.disabled).toBe(false);
    expect(commentFields()).toHaveLength(0);
  });

  it('zooms the markup canvas and pans without placing a comment', async () => {
    await openMarkup(mount());
    await vi.waitFor(() =>
      expect(document.querySelector('.markup-stage canvas')?.getAttribute('width')).toBe('200'),
    );
    pressKey('+');
    expect(document.querySelector('button[title="Fit to window (0)"]')?.textContent).toBe('125%');
    expect(
      document.querySelector<HTMLCanvasElement>('.markup-stage canvas')?.style.transform,
    ).toContain('scale(1.25)');
    const first = { pointerType: 'touch', isPrimary: true, pointerId: 1 };
    const second = { pointerType: 'touch', isPrimary: false, pointerId: 2 };
    stagePress('pointerdown', 100, 100, first);
    stagePress('pointerdown', 300, 150, second);
    stagePress('pointermove', 320, 170, second);
    stagePress('pointercancel', 320, 170, second);
    stagePress('pointermove', 200, 150, first);
    stagePress('pointerup', 200, 150, first);
    expect(
      document.querySelector<HTMLCanvasElement>('.markup-stage canvas')?.style.transform,
    ).toContain('translate(100px, 50px)');
    expect(commentFields()).toHaveLength(0);
    pressKey('0');
    expect(document.querySelector('button[title="Fit to window (0)"]')?.textContent).toBe('100%');
  });

  it('opens in View: a double-click zooms in, a drag pans, and nothing gets marked', async () => {
    await openMarkup(mount());
    const stage = document.querySelector('.markup-stage');
    expect(stage?.getAttribute('data-tool')).toBe('view');
    expect(button('View')?.getAttribute('aria-pressed')).toBe('true');
    stagePress('pointerdown', 100, 100);
    stagePress('pointerup', 100, 100);
    expect(commentFields()).toHaveLength(0);
    expect(undoButton()?.disabled).toBe(true);
    stage?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: 0, clientY: 0 }));
    expect(document.querySelector('button[title="Fit to window (0)"]')?.textContent).toBe('200%');
    expect(stage?.hasAttribute('data-zoomed')).toBe(true);
    stagePress('pointerdown', 100, 100);
    stagePress('pointermove', 130, 110);
    stagePress('pointerup', 130, 110);
    expect(
      document.querySelector<HTMLCanvasElement>('.markup-stage canvas')?.style.transform,
    ).toContain('scale(2)');
    expect(commentFields()).toHaveLength(0);
    stage?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(document.querySelector('button[title="Fit to window (0)"]')?.textContent).toBe('100%');
  });

  it('does not zoom on a double-click while a drawing tool is picked', async () => {
    await openMarkup(mount());
    button('Pen')?.click();
    document
      .querySelector('.markup-stage')
      ?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(document.querySelector('button[title="Fit to window (0)"]')?.textContent).toBe('100%');
  });

  it('pans a zoomed image while Space is held, without placing a comment', async () => {
    await openMarkup(mount());
    button('Comment')?.click();
    pressKey('+');
    expect(document.querySelector('.markup-workspace .image-workspace-footer p')?.textContent).toBe(
      'Click a spot or drag over an area to add a comment. Hold Space to pan.',
    );
    pressKey(' ');
    expect(document.querySelector('.markup-stage')?.getAttribute('data-tool')).toBe('view');
    stagePress('pointerdown', 100, 100);
    stagePress('pointermove', 140, 120);
    stagePress('pointerup', 140, 120);
    expect(
      document.querySelector<HTMLCanvasElement>('.markup-stage canvas')?.style.transform,
    ).toContain('translate(40px, 20px)');
    expect(commentFields()).toHaveLength(0);
    document.body.dispatchEvent(
      new KeyboardEvent('keyup', { key: ' ', bubbles: true, cancelable: true }),
    );
    expect(document.querySelector('.markup-stage')?.getAttribute('data-tool')).toBe('note');
    await addComment('after panning');
    expect(commentFields()).toHaveLength(1);
  });

  it('lets Escape in a comment field leave the field, not the viewer', async () => {
    await openMarkup(mount());
    const field = await addComment('half');
    field.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    expect(document.activeElement).not.toBe(field);
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(commentFields()).toHaveLength(1);
  });

  it('starts another image without the last one’s marks', async () => {
    const viewer = mount();
    await openMarkup(viewer);
    await addComment('keep me');
    await openMarkup(viewer, '/repo/other.png');
    expect(commentFields()).toHaveLength(0);
  });

  it('keeps each image’s comments when stepping through a linked collection', async () => {
    const viewer = mount();
    viewer.show('/repo/after.png', undefined, ['/repo/before.png', '/repo/after.png']);
    const field = await addComment('Keep this comment');
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(document.querySelector('[aria-label="Image 2 of 2"]')).not.toBeNull();
    const toolbar = tools();
    nextImage()?.click();
    expect(tools()).toBe(toolbar);
    await vi.waitFor(() =>
      expect(document.querySelector('[aria-label="before.png, marked up"]')).not.toBeNull(),
    );
    expect(commentFields()).toHaveLength(0);
    pressKey('ArrowRight');
    await vi.waitFor(() => expect(commentFields()[0]?.value).toBe('Keep this comment'));
    expect(mocks.invoke.mock.calls.every(([channel]) => channel === IPC.ReadImageFile)).toBe(true);
  });

  it('returns to another edited image after adding one to chat', async () => {
    const deliver = vi.fn<ImageDestination['deliver']>(async () => undefined);
    const reveal = vi.fn();
    const viewer = mount();
    viewer.show('/repo/before.png', { kind: 'chat', deliver, reveal }, [
      '/repo/before.png',
      '/repo/after.png',
    ]);
    await addComment('Keep the original layout');
    nextImage()?.click();
    await addComment('Move this button');
    button('Add to chat')?.click();

    await vi.waitFor(() => expect(commentFields()[0]?.value).toBe('Keep the original layout'));
    expect(deliver.mock.calls.map(([image]) => image.name)).toEqual(['after.png']);
    expect(document.querySelector('.markup-delivered')?.textContent).toBe('Added to chat');
    expect(reveal).not.toHaveBeenCalled();

    await vi.waitFor(() => expect(button('Add to chat')?.disabled).toBe(false));
    button('Add to chat')?.click();
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    expect(deliver.mock.calls.map(([image]) => image.name)).toEqual(['after.png', 'before.png']);
    expect(reveal).toHaveBeenCalledOnce();
  });

  it('keeps the marks from a backdrop click or a held Escape, but closes on a fresh one', async () => {
    await openMarkup(mount());
    (await addComment('keep me')).blur();
    pressKey('Escape', { repeat: true });
    const backdrop = document.querySelector('.dialog-overlay');
    backdrop?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    backdrop?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    pressKey('Escape');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('adds the marked image with its comments to chat and closes', async () => {
    const send = vi.fn<ImageDestination['deliver']>(async () => undefined);
    await openMarkup(mount(), '/repo/shot.png', { kind: 'chat', deliver: send });
    await addComment('Make this bigger');
    await addComment('   ');
    button('Add to chat')?.click();
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    const [image] = send.mock.calls[0];
    expect(image).toEqual({ name: 'shot.png', mediaType: 'image/png', data: 'TUFSSw==' });
    // A blank comment says nothing, so only the real one is numbered and sent.
    expect(notesText([image])).toBe(
      'Comments on image 1 (shot.png), numbered like the markers drawn on it:\n1. Make this bigger',
    );
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
  });

  it('keeps the image if the chat draft is full', async () => {
    const deliver = vi.fn<ImageDestination['deliver']>(async () => {
      throw new Error('Attach at most four images.');
    });
    const viewer = mount();
    await openMarkup(viewer, '/repo/shot.png', { kind: 'chat', deliver });
    button('Add to chat')?.click();
    await vi.waitFor(() =>
      expect(document.querySelector('[role="alert"]')?.textContent).toBe(
        'Could not add to chat: Attach at most four images.',
      ),
    );
    expect(canvasOf('shot.png')).not.toBeNull();
    viewer.show('/repo/another.png', { kind: 'chat', deliver });
    await vi.waitFor(() => expect(canvasOf('another.png')).not.toBeNull());
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it('keeps the viewer open and says why a send failed', async () => {
    const send = vi.fn<ImageDestination['deliver']>(async () => {
      throw new Error('Wait for Claude to finish.');
    });
    await openMarkup(mount(), '/repo/shot.png', { kind: 'agent', deliver: send });
    button('Send to agent')?.click();
    await vi.waitFor(() =>
      expect(document.querySelector('.markup-error')?.textContent).toBe(
        'Could not send: Wait for Claude to finish.',
      ),
    );
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it('sends a terminal agent the message with the image, and keeps it from a backdrop click', async () => {
    const send = vi.fn<ImageDestination['deliver']>(async () => undefined);
    await openMarkup(mount(), '/repo/shot.png', { kind: 'agent', deliver: send });
    const message = document.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Message to the agent"]',
    );
    if (!message) throw new Error('no message field');
    message.value = 'Match the header to this';
    message.dispatchEvent(new InputEvent('input', { bubbles: true }));
    const backdrop = document.querySelector('.dialog-overlay');
    backdrop?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    backdrop?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    message.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    expect(document.activeElement).toBe(document.querySelector('.markup-stage'));
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    button('Send to agent')?.click();
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(send.mock.calls[0][1]).toBe('Match the header to this');
  });

  it('leaves the message to the chat composer when adding to chat', async () => {
    await openMarkup(mount(), '/repo/shot.png', { kind: 'chat', deliver: vi.fn() });
    expect(document.querySelector('textarea[aria-label="Message to the agent"]')).toBeNull();
  });

  it('offers no send where the image has no agent to go to', async () => {
    await openMarkup(mount());
    expect(button('Copy image')).toBeDefined();
    expect(button('Send to agent')).toBeUndefined();
  });

  it('says why the image could not be copied', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) => done(null));
    await openMarkup(mount());
    button('Copy image')?.click();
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
    button('Copy image')?.click();
    await vi.waitFor(() => expect(button('Copied')).toBeDefined());
    const [[items]] = write.mock.calls as unknown as [[{ items: Record<string, Blob> }[]]];
    expect(Object.keys(items[0].items)).toEqual(['image/png']);
  });
});
