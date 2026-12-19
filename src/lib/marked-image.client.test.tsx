import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { validateChatImages } from '../../electron/shared/agent-chat-types';
import type { MarkupShape } from './image-markup';
import { renderMarkup } from './marked-image';

// happy-dom decodes and encodes no images; these stand in for the browser's.
class LoadedImage {
  naturalWidth = 3000;
  naturalHeight = 2000;
  src = '';
  decode = async () => undefined;
}

const MB = 1024 * 1024;
const shapes: MarkupShape[] = [
  { kind: 'note', from: { x: 1, y: 1 }, to: { x: 9, y: 9 }, text: 'Fix' },
];
const screenshot = { name: 'shot.png', mediaType: 'image/png', data: 'aGVsbG8=' };
/** Base64 of the given length, standing in for an encoded image. */
const encoded = (type: string, length: number) =>
  `data:${type};base64,${'A'.repeat(Math.ceil(length / 4) * 4)}`;

beforeEach(() => {
  vi.stubGlobal('Image', LoadedImage);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () =>
      new Proxy({} as CanvasRenderingContext2D, {
        get: () => () => undefined,
        set: () => true,
      }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('keeps a commented screenshot as PNG when it is small', async () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(encoded('image/png', 1000));

  const image = await renderMarkup(screenshot, shapes);

  expect(image.mediaType).toBe('image/png');
  expect(image.name).toBe('shot.png');
});

it('lets four large commented screenshots fit in one chat message', async () => {
  // A 3000×2000 screenshot is a 3 MB PNG; WebP shrinks it to under 1 MB.
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation((type?: string) =>
    type === 'image/webp' ? encoded('image/webp', 1.2 * MB) : encoded('image/png', 4 * MB),
  );

  const images = await Promise.all([1, 2, 3, 4].map(() => renderMarkup(screenshot, shapes)));

  expect(images.map((image) => [image.mediaType, image.name])).toEqual(
    Array(4).fill(['image/webp', 'shot.webp']),
  );
  expect(() => validateChatImages(images)).not.toThrow();
});

it('scales a screenshot down when even WebP is too large', async () => {
  const sizes: number[] = [];
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (
    this: HTMLCanvasElement,
    type?: string,
  ) {
    sizes.push(this.width);
    // Size grows with area: 3 MB of WebP at full size.
    const length = Math.round((3 * MB * (this.width * this.height)) / (3000 * 2000));
    return encoded(type ?? 'image/png', type === 'image/webp' ? length : 2 * length);
  });

  const image = await renderMarkup(screenshot, shapes);

  expect(image.mediaType).toBe('image/webp');
  expect(image.data.length).toBeLessThanOrEqual(2 * MB);
  expect(Math.min(...sizes)).toBeLessThan(3000);
});
