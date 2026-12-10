/** A point in image pixels, so the drawing is exact at the image's own size. */
export interface Point {
  x: number;
  y: number;
}

export type MarkupTool = 'note' | 'arrow' | 'pen';

/** A numbered comment on a spot (`from` = `to`) or an area; the rest only draws. */
export type MarkupShape =
  | { kind: 'note'; from: Point; to: Point; text: string }
  | { kind: 'arrow'; color: string; from: Point; to: Point }
  | { kind: 'pen'; color: string; points: Point[] };

export type NoteShape = Extract<MarkupShape, { kind: 'note' }>;

/** Colours that stand out on screenshots, for arrows and lines. */
export const MARKUP_COLORS = [
  { name: 'Red', color: '#ff2d55' },
  { name: 'Yellow', color: '#ffcc00' },
  { name: 'Blue', color: '#0a84ff' },
  { name: 'Black', color: '#111111' },
] as const;

/** Comment markers keep one colour, so their numbers read the same on every image. */
const NOTE_COLOR = '#ff2d55';

/** Line width in image pixels: thick enough to read once the image is scaled down to fit. */
export function markupUnit(width: number, height: number): number {
  return Math.max(2, Math.round(Math.max(width, height) / 500));
}

export const isNote = (shape: MarkupShape): shape is NoteShape => shape.kind === 'note';

/** A comment area this small is a click on a spot; an arrow this short is a slip. */
const tooShort = (from: Point, to: Point, unit: number) =>
  Math.hypot(to.x - from.x, to.y - from.y) < unit * 3;

/** The shape as kept, or undefined when the press was a slip worth nothing. */
export function settle(shape: MarkupShape, unit: number): MarkupShape | undefined {
  if (shape.kind === 'arrow') return tooShort(shape.from, shape.to, unit) ? undefined : shape;
  if (shape.kind === 'note' && tooShort(shape.from, shape.to, unit))
    return { ...shape, to: shape.from };
  return shape;
}

/** The two back corners of an arrowhead pointing at `to`. */
export function arrowHead(from: Point, to: Point, length: number): [Point, Point] {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const corner = (side: number): Point => ({
    x: to.x - length * Math.cos(angle + side * 0.45),
    y: to.y - length * Math.sin(angle + side * 0.45),
  });
  return [corner(1), corner(-1)];
}

/** Draws the image with every shape over it, filling the canvas at the image's size. */
export function drawMarkup(
  context: CanvasRenderingContext2D,
  image: CanvasImageSource,
  shapes: readonly MarkupShape[],
): void {
  const { width, height } = context.canvas;
  const unit = markupUnit(width, height);
  context.clearRect(0, 0, width, height);
  context.drawImage(image, 0, 0, width, height);
  context.lineCap = 'round';
  context.lineJoin = 'round';
  let label = 0;
  for (const shape of shapes) {
    if (shape.kind === 'note') drawNote(context, { note: shape, label: ++label, unit });
    else if (shape.kind === 'arrow') drawArrow(context, shape, unit);
    else drawPen(context, shape, unit);
  }
}

function drawPen(
  context: CanvasRenderingContext2D,
  line: { color: string; points: Point[] },
  unit: number,
) {
  const [first, ...rest] = line.points;
  if (!first) return;
  context.strokeStyle = line.color;
  context.lineWidth = unit * 1.5;
  context.beginPath();
  context.moveTo(first.x, first.y);
  // A click without a drag still leaves a dot.
  for (const point of rest.length ? rest : [first]) context.lineTo(point.x, point.y);
  context.stroke();
}

function drawArrow(
  context: CanvasRenderingContext2D,
  line: { color: string; from: Point; to: Point },
  unit: number,
) {
  const { from, to } = line;
  const [left, right] = arrowHead(from, to, unit * 8);
  context.strokeStyle = line.color;
  context.fillStyle = line.color;
  context.lineWidth = unit * 1.5;
  context.beginPath();
  context.moveTo(from.x, from.y);
  context.lineTo(to.x, to.y);
  context.stroke();
  context.beginPath();
  context.moveTo(to.x, to.y);
  context.lineTo(left.x, left.y);
  context.lineTo(right.x, right.y);
  context.closePath();
  context.fill();
  context.stroke();
}

function drawNote(
  context: CanvasRenderingContext2D,
  options: { note: NoteShape; label: number; unit: number },
) {
  const { note, label, unit } = options;
  const { width, height } = context.canvas;
  const x = Math.min(note.from.x, note.to.x);
  const y = Math.min(note.from.y, note.to.y);
  context.lineWidth = unit;
  context.strokeStyle = NOTE_COLOR;
  if (note.from.x !== note.to.x || note.from.y !== note.to.y)
    context.strokeRect(x, y, Math.abs(note.to.x - note.from.x), Math.abs(note.to.y - note.from.y));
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
