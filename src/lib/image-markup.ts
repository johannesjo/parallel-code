/** A point in image pixels, so the drawing is exact at the image's own size. */
export interface Point {
  x: number;
  y: number;
}

export type MarkupTool = 'pen' | 'arrow' | 'box' | 'text';

export type MarkupShape =
  | { kind: 'pen'; color: string; points: Point[] }
  | { kind: 'arrow' | 'box'; color: string; from: Point; to: Point }
  | { kind: 'text'; color: string; at: Point; text: string };

/** Colours that stand out on screenshots; each has a halo that keeps its text readable. */
export const MARKUP_COLORS = [
  { name: 'Red', color: '#ff2d55', halo: '#ffffff' },
  { name: 'Yellow', color: '#ffcc00', halo: '#000000' },
  { name: 'Blue', color: '#0a84ff', halo: '#ffffff' },
  { name: 'Black', color: '#111111', halo: '#ffffff' },
] as const;

/** Line width in image pixels: thick enough to read once the image is scaled down to fit. */
export function markupUnit(width: number, height: number): number {
  return Math.max(2, Math.round(Math.max(width, height) / 500));
}

/** Text height in image pixels. */
export const textSize = (unit: number) => unit * 9;

/** A press that moves less than this is a slip, not an arrow or a box. */
export function isTooSmall(shape: MarkupShape, unit: number): boolean {
  if (shape.kind === 'text') return !shape.text.trim();
  if (shape.kind === 'pen') return false;
  return Math.hypot(shape.to.x - shape.from.x, shape.to.y - shape.from.y) < unit * 2;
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
  for (const shape of shapes) drawShape(context, shape, unit);
}

function drawShape(context: CanvasRenderingContext2D, shape: MarkupShape, unit: number) {
  context.strokeStyle = shape.color;
  context.fillStyle = shape.color;
  context.lineWidth = unit * 1.5;
  if (shape.kind === 'pen') drawPen(context, shape.points);
  else if (shape.kind === 'text') drawText(context, shape, unit);
  else if (shape.kind === 'arrow') drawArrow(context, shape, unit);
  else
    context.strokeRect(
      shape.from.x,
      shape.from.y,
      shape.to.x - shape.from.x,
      shape.to.y - shape.from.y,
    );
}

function drawPen(context: CanvasRenderingContext2D, points: Point[]) {
  const [first, ...rest] = points;
  if (!first) return;
  context.beginPath();
  context.moveTo(first.x, first.y);
  // A click without a drag still leaves a dot.
  for (const point of rest.length ? rest : [first]) context.lineTo(point.x, point.y);
  context.stroke();
}

function drawArrow(
  context: CanvasRenderingContext2D,
  line: { from: Point; to: Point },
  unit: number,
) {
  const { from, to } = line;
  const [left, right] = arrowHead(from, to, unit * 8);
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

function drawText(
  context: CanvasRenderingContext2D,
  shape: { color: string; at: Point; text: string },
  unit: number,
) {
  const halo = MARKUP_COLORS.find((entry) => entry.color === shape.color)?.halo ?? '#ffffff';
  context.font = `600 ${textSize(unit)}px sans-serif`;
  context.textBaseline = 'top';
  context.textAlign = 'left';
  context.lineWidth = unit * 1.5;
  context.strokeStyle = halo;
  context.strokeText(shape.text, shape.at.x, shape.at.y);
  context.fillText(shape.text, shape.at.x, shape.at.y);
}
