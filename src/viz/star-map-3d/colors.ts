import { Color, SRGBColorSpace } from 'three';
import type { VizStatus } from '../types';
import type { Planet } from './model';
import { hash } from './model';

/** The few colours that mean a state. Everything else on the map is its project's colour. */
export const STATUS_COLOR: Record<VizStatus, string> = {
  working: '#5ec8ff',
  'needs-you': '#ffb347',
  idle: '#8a93ad',
  done: '#6fdc8c',
  failed: '#ff6b6b',
};
export const WORK_COLOR = '#c9cfdf';
const FALLBACK = '#ffd27a';

/** A project's colour as the app gives it, or a warm yellow when it is not a colour. */
export function projectColor(value: string): Color {
  return new Color(
    /^(#[0-9a-f]{3,8}|(rgb|hsl)a?\(.+\))$/i.test(value.trim()) ? value.trim() : FALLBACK,
  );
}

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

/** A sun's colour: its project's, deepened so it is still that colour when it shines. */
export function sunColor(project: Color): Color {
  const hsl = project.getHSL({ h: 0, s: 0, l: 0 }, SRGBColorSpace);
  return new Color().setHSL(
    hsl.h,
    Math.min(hsl.s * 1.25, 0.9),
    Math.min(hsl.l, 0.56),
    SRGBColorSpace,
  );
}

/**
 * A planet's colour: its project's, a little to either side for each task so
 * neighbours differ, and deep enough to read on a dark sky. An idle task is greyed
 * and dimmed, a failed one charred; `seed` (0..1) is the task's own.
 */
export function planetColor(project: Color, seed: number, status: VizStatus): Color {
  const hsl = project.getHSL({ h: 0, s: 0, l: 0 }, SRGBColorSpace);
  const hue = (hsl.h + (seed - 0.5) * 0.09 + 1) % 1;
  const saturation = clamp(hsl.s, 0.5, 0.85) * (status === 'idle' ? 0.35 : 1);
  const light = (0.5 + (((seed * 7) % 1) - 0.5) * 0.14) * (status === 'idle' ? 0.6 : 1);
  return new Color().setHSL(hue, saturation, light, SRGBColorSpace);
}

/** A moon's colour: grey rock with a breath of its project's colour; darker while idle. */
export function moonColor(project: Color, status: VizStatus): Color {
  const rock = new Color('#9a9aa2').lerp(project, 0.16);
  return status === 'idle' ? rock.multiplyScalar(0.55) : rock;
}

/** The colour a task's ball is drawn in: a planet's or a moon's, as above. */
export function ballColor(planet: Planet): Color {
  const project = projectColor(planet.sun.item.color);
  const { status } = planet.item;
  return planet.moon ? moonColor(project, status) : planetColor(project, hash(planet.id), status);
}
