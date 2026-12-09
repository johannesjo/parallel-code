import type { ChatImage } from '../../../electron/shared/agent-chat-types';

/** A comment on a spot (w = h = 0) or an area of an image, in fractions of its size. */
export interface ImageNote {
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
}

interface Annotated {
  /** The image as attached, so reopening edits the comments rather than drawing over them. */
  original: ChatImage;
  notes: ImageNote[];
}

/** Marker colour on the image itself: it must stand out against any screenshot. */
const NOTE_COLOR = '#ff2d55';

// Keyed by identity: an attachment carries its comments until it is replaced or sent.
// shortcut: identity map — a field on ChatImage if comments ever need to survive IPC.
const annotated = new WeakMap<ChatImage, Annotated>();

export function notesFor(image: ChatImage): Annotated | undefined {
  return annotated.get(image);
}

/** The comments as message text; the numbers match the markers drawn on each image. */
export function notesText(images: ChatImage[]): string {
  return images
    .map((image, index) => {
      const notes = annotated.get(image)?.notes ?? [];
      if (!notes.length) return '';
      const lines = notes.map((note, n) => `${n + 1}. ${note.text}`);
      return [
        `Comments on image ${index + 1} (${image.name}), numbered like the markers drawn on it:`,
        ...lines,
      ].join('\n');
    })
    .filter(Boolean)
    .join('\n\n');
}

/** Draws numbered markers onto the original image and remembers its comments. */
export async function annotate(original: ChatImage, notes: ImageNote[]): Promise<ChatImage> {
  if (!notes.length) return original;
  const rendered = await drawNotes(original, notes);
  annotated.set(rendered, { original, notes });
  return rendered;
}

async function drawNotes(image: ChatImage, notes: ImageNote[]): Promise<ChatImage> {
  const source = new Image();
  source.src = `data:${image.mediaType};base64,${image.data}`;
  await source.decode();
  const { naturalWidth: width, naturalHeight: height } = source;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Could not draw the comments onto the image.');
  context.drawImage(source, 0, 0);
  const unit = Math.max(2, Math.round(Math.max(width, height) / 500));
  notes.forEach((note, index) => drawMarker(context, { note, label: index + 1, unit }));
  // A GIF or WebP becomes a still PNG; only JPEG keeps its lossy encoding to stay small.
  const mediaType = image.mediaType === 'image/jpeg' ? 'image/jpeg' : 'image/png';
  const url = canvas.toDataURL(mediaType, 0.92);
  const name = mediaType === image.mediaType ? image.name : image.name.replace(/(\.\w+)?$/, '.png');
  return { name, mediaType, data: url.slice(url.indexOf(',') + 1) };
}

function drawMarker(
  context: CanvasRenderingContext2D,
  options: { note: ImageNote; label: number; unit: number },
) {
  const { note, label, unit } = options;
  const { width, height } = context.canvas;
  const x = note.x * width;
  const y = note.y * height;
  context.lineWidth = unit;
  context.strokeStyle = NOTE_COLOR;
  if (note.w > 0 && note.h > 0) context.strokeRect(x, y, note.w * width, note.h * height);
  // The badge stays inside the image even for a spot at its very edge.
  const radius = unit * 7;
  const cx = Math.min(Math.max(x, radius), width - radius);
  const cy = Math.min(Math.max(y, radius), height - radius);
  context.beginPath();
  context.arc(cx, cy, radius, 0, Math.PI * 2);
  context.fillStyle = NOTE_COLOR;
  context.fill();
  context.strokeStyle = '#fff';
  context.lineWidth = unit / 2;
  context.stroke();
  context.fillStyle = '#fff';
  context.font = `bold ${radius * 1.2}px sans-serif`;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(String(label), cx, cy);
}
