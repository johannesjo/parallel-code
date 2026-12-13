import type { ChatImage } from '../../electron/shared/agent-chat-types';
import { drawMarkup, isNote, type MarkupShape } from './image-markup';

/** An image as loaded, in any format the renderer can draw. */
export interface SourceImage {
  name: string;
  mediaType: string;
  data: string;
}

interface Marked {
  /** The image before marking, so reopening edits the marks rather than drawing over them. */
  original: SourceImage;
  shapes: MarkupShape[];
}

// Keyed by identity: an image carries its marks until it is replaced or sent.
// shortcut: identity map — a field on ChatImage if marks ever need to survive IPC.
const marked = new WeakMap<object, Marked>();

const AGENT_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

export function markupFor(image: object): Marked | undefined {
  return marked.get(image);
}

export const dataUrlOf = (image: SourceImage) => `data:${image.mediaType};base64,${image.data}`;

export function sourceFromDataUrl(name: string, dataUrl: string): SourceImage {
  const comma = dataUrl.indexOf(',');
  const mediaType = /^data:([^;,]+)/.exec(dataUrl)?.[1] ?? 'image/png';
  return { name, mediaType, data: dataUrl.slice(comma + 1) };
}

/** Comments left blank say nothing, so they neither get a number nor get drawn. */
const kept = (shapes: readonly MarkupShape[]) =>
  shapes.filter((shape) => !isNote(shape) || shape.text.trim());

export const commentsOf = (image: object) =>
  (marked.get(image)?.shapes ?? []).filter(isNote).map((note) => note.text.trim());

/** The comments as message text; the numbers match the markers drawn on each image. */
export function notesText(images: readonly SourceImage[]): string {
  return images
    .map((image, index) => {
      const comments = commentsOf(image);
      if (!comments.length) return '';
      return [
        `Comments on image ${index + 1} (${image.name}), numbered like the markers drawn on it:`,
        ...comments.map((text, n) => `${n + 1}. ${text}`),
      ].join('\n');
    })
    .filter(Boolean)
    .join('\n\n');
}

/**
 * Draws the marks onto the original and remembers them on the result. Without
 * marks an image agents accept comes back as it was; any other becomes a PNG.
 */
export async function renderMarkup(
  original: SourceImage,
  shapes: readonly MarkupShape[],
): Promise<ChatImage> {
  const marks = kept(shapes);
  // Checked just now: its type is one agents take. The object itself, as a copy loses its marks.
  if (!marks.length && AGENT_TYPES.includes(original.mediaType)) return original as ChatImage;
  const rendered = await drawOnto(original, marks);
  marked.set(rendered, { original, shapes: marks });
  return rendered;
}

/** The original with the marks drawn on, at the original's size. */
async function canvasOf(image: SourceImage, shapes: MarkupShape[]): Promise<HTMLCanvasElement> {
  const source = new Image();
  source.src = dataUrlOf(image);
  await source.decode();
  const canvas = document.createElement('canvas');
  canvas.width = source.naturalWidth;
  canvas.height = source.naturalHeight;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Could not draw on the image.');
  drawMarkup(context, source, shapes);
  return canvas;
}

async function drawOnto(image: SourceImage, shapes: MarkupShape[]): Promise<ChatImage> {
  const canvas = await canvasOf(image, shapes);
  // A GIF or WebP becomes a still PNG; only JPEG keeps its lossy encoding to stay small.
  const mediaType = image.mediaType === 'image/jpeg' ? 'image/jpeg' : 'image/png';
  const url = canvas.toDataURL(mediaType, 0.92);
  const name = mediaType === image.mediaType ? image.name : image.name.replace(/(\.\w+)?$/, '.png');
  return { name, mediaType, data: url.slice(url.indexOf(',') + 1) };
}

/** Puts the marked-up image on the clipboard; clipboards take images as PNG only. */
export async function copyMarkup(original: SourceImage, shapes: readonly MarkupShape[]) {
  const canvas = await canvasOf(original, kept(shapes));
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Could not encode the image.');
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
}
