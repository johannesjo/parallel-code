import { render } from 'solid-js/web';
import { afterEach, expect, it, vi } from 'vitest';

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
