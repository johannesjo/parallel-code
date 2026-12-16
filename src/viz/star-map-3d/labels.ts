import type { Size, Spot } from './camera';
import type { Body } from './model';
import { waits } from './model';

/** A name to write beside a body: where the body shows, and how much room the name takes. */
export interface LabelSpec {
  key: string;
  /** How much it matters: the lower, the earlier it claims its place. */
  rank: number;
  spot: Spot;
  width: number;
  height: number;
  /** Centred under its spot, as a project's name is; beside it otherwise. */
  below: boolean;
}

export interface LabelPlace {
  left: number;
  top: number;
}

/** How much a name matters. What is picked or pointed at comes first, then projects, then what waits. */
export function rankOf(body: Body, lit: boolean): number {
  if (lit) return 0;
  if (body.kind === 'project') return 1;
  if (waits(body.item)) return 2;
  return body.item.status === 'working' ? 3 : 4;
}

/**
 * Whether a body is named at all. What waits for you is named at any distance; the
 * others once they are more than a speck, and moons, which crowd their planet, only up close.
 */
export function named(body: Body, rank: number, spot: Spot): boolean {
  if (rank <= 2) return true;
  return spot.r >= (body.kind === 'task' && body.moon ? 6 : 2.5);
}

const overlaps = (a: LabelPlace & LabelSpec, b: LabelPlace & LabelSpec) =>
  a.left < b.left + b.width + 6 &&
  b.left < a.left + a.width + 6 &&
  a.top < b.top + b.height + 2 &&
  b.top < a.top + a.height + 2;

function choices(spec: LabelSpec): LabelPlace[] {
  const { spot, width, height } = spec;
  if (spec.below) return [{ left: spot.x - width / 2, top: spot.y + spot.r + 6 }];
  const top = spot.y - height / 2;
  // To its right, else to its left.
  return [
    { left: spot.x + spot.r + 10, top },
    { left: spot.x - spot.r - 10 - width, top },
  ];
}

/**
 * Where each name goes, the ones that matter most first. A name that would cover one
 * already placed is left out until there is room, unless it is a project's or the
 * picked one's, which always show. Names wholly outside the window are left out.
 */
export function declutter(specs: readonly LabelSpec[], size: Size): Map<string, LabelPlace> {
  const placed: (LabelPlace & LabelSpec)[] = [];
  const out = new Map<string, LabelPlace>();
  for (const spec of [...specs].sort((a, b) => a.rank - b.rank)) {
    const options = choices(spec).map((place) => ({ ...spec, ...place }));
    const free = options.find((option) => !placed.some((other) => overlaps(option, other)));
    const pick = free ?? (spec.rank <= 1 ? options[0] : undefined);
    if (!pick) continue;
    const outside =
      pick.left > size.width ||
      pick.top > size.height ||
      pick.left + pick.width < 0 ||
      pick.top + pick.height < 0;
    if (outside) continue;
    placed.push(pick);
    out.set(spec.key, { left: pick.left, top: pick.top });
  }
  return out;
}

/** How long ago, in the fewest words: "now", "12m", "3h", "2d". */
export function age(since: number, now: number): string {
  const minutes = Math.floor(Math.max(now - since, 0) / 60000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

/** What is written beside a body: its name, and for a task that waits, why and since when. */
export function labelText(body: Body, lit: boolean, now: number): { name: string; why: string } {
  // Longer only for the one looked at: a long name would crowd out its neighbours.
  const most = lit ? 60 : 30;
  const full = body.item.name;
  const name = full.length > most ? full.slice(0, most - 1) + '…' : full;
  const attention = body.kind === 'task' ? body.item.attention : undefined;
  if (!attention) return { name, why: '' };
  const since = attention.since === undefined ? '' : ` · ${age(attention.since, now)}`;
  return { name, why: attention.label + since };
}

interface LabelNode {
  element: HTMLElement;
  key: string;
  width: number;
  height: number;
}

export interface LabelLayer {
  /** Writes `text` for `key` if it changed, and says how much room it takes. */
  measure(
    key: string,
    text: { name: string; why: string; kind: string },
  ): { width: number; height: number };
  /** Moves every name to its place and hides those without one; forgets names not measured since the last call. */
  show(places: ReadonlyMap<string, LabelPlace>): void;
}

function write(node: LabelNode, text: { name: string; why: string; kind: string }): void {
  const key = JSON.stringify(text);
  if (node.key === key) return;
  node.key = key;
  node.element.className = `label ${text.kind}`;
  const name = document.createElement('span');
  name.textContent = text.name;
  const why = document.createElement('small');
  why.textContent = text.why;
  node.element.replaceChildren(name, ...(text.why ? [why] : []));
  node.width = node.element.offsetWidth;
  node.height = node.element.offsetHeight;
}

/** The names over the map: plain elements, so they stay sharp and readable at any zoom. */
export function createLabelLayer(container: HTMLElement): LabelLayer {
  const nodes = new Map<string, LabelNode>();
  const seen = new Set<string>();
  return {
    measure(key, text) {
      let node = nodes.get(key);
      if (!node) {
        node = { element: document.createElement('div'), key: '', width: 0, height: 0 };
        container.append(node.element);
        nodes.set(key, node);
      }
      seen.add(key);
      write(node, text);
      return { width: node.width, height: node.height };
    },
    show(places) {
      for (const [key, node] of nodes) {
        const place = places.get(key);
        if (!seen.has(key)) {
          node.element.remove();
          nodes.delete(key);
        } else if (place) {
          node.element.style.transform = `translate(${Math.round(place.left)}px, ${Math.round(place.top)}px)`;
        }
        node.element.style.visibility = place ? 'visible' : 'hidden';
      }
      seen.clear();
    },
  };
}
