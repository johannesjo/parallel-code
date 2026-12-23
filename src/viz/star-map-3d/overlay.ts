import type { Size, Spot } from './camera';
import type { LabelSpec } from './labels';
import { createLabelLayer, declutter, labelText, named, rankOf } from './labels';
import type { Body } from './model';
import { $ } from './pc';

/** What one frame shows, as far as the names and rings over the map need it. */
export interface Sight {
  bodies: readonly Body[];
  size: Size;
  /** Where a body's ball shows in the window. */
  ball(body: Body): Spot;
  /** Where its name goes beside or under: its ring for a task, the near edge of its system for a project. */
  anchor(body: Body): Spot;
  picked: Body | undefined;
  /** What the mouse is on, or whose card is pointed at. */
  lit: Body | undefined;
  now: number;
}

function moveHalo(halo: HTMLElement, spot: Spot | undefined): void {
  halo.hidden = !spot;
  if (!spot) return;
  halo.style.width = halo.style.height = `${spot.r * 2}px`;
  halo.style.transform = `translate(${spot.x - spot.r}px, ${spot.y - spot.r}px)`;
}

/** The names beside the bodies and the rings round the picked and the pointed-at one. */
export function createOverlay(ringOf: (body: Body) => Spot): (sight: Sight) => void {
  const layer = createLabelLayer($('labels'));
  const specOf = (body: Body, sight: Sight): LabelSpec[] => {
    const lit = body === sight.picked || body === sight.lit;
    const rank = rankOf(body, lit);
    if (!named(body, rank, sight.ball(body))) return [];
    const key = `${body.kind}:${body.id}`;
    const kind = body.kind === 'project' ? 'project' : body.item.status;
    const room = layer.measure(key, { ...labelText(body, lit, sight.now), kind });
    return [{ key, rank, spot: sight.anchor(body), ...room, below: body.kind === 'project' }];
  };
  return (sight) => {
    const specs = sight.bodies.flatMap((body) => specOf(body, sight));
    layer.show(declutter(specs, sight.size));
    moveHalo($('picked'), sight.picked && ringOf(sight.picked));
    moveHalo($('lit'), sight.lit && sight.lit !== sight.picked ? ringOf(sight.lit) : undefined);
  };
}
