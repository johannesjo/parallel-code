import type { PerspectiveCamera } from 'three';
import type { Disc, Rect, Size, View } from './camera';
import { NEAREST, aim, createCamera, fitView, spotOf, touch, zoomAbout } from './camera';
import type { Body, Sun } from './model';

interface Point {
  x: number;
  y: number;
}

export interface NavigationOptions {
  camera: PerspectiveCamera;
  motion: boolean;
  size: () => Size;
  /** The box of the Needs-you list in the window, or null while it is not showing. */
  list: () => Rect | null;
}

/** Where the camera stands, and every way of moving it. */
export interface Navigation {
  /** Moves the camera on for a frame at `time` (ms). `snap` skips the glide, as on a resize. */
  frame(time: number, bodies: readonly Body[], snap: boolean): void;
  /** Whether the camera is still gliding. */
  moving(): boolean;
  /** Drags the map: what was under `from` is under `to` afterwards. */
  pan(from: Point, to: Point): void;
  /** Nearer (factor < 1) or further at once, keeping what is under `at` there. */
  zoomAt(factor: number, at: Point): void;
  /** The same with a glide, towards a body or else the middle of the window. */
  zoomBy(factor: number, body: Body | undefined): void;
  /** Shows everything again, and keeps doing so until the map is moved by hand. */
  fit(): void;
  /** Brings a body into the middle if it is out of sight or under the list. */
  reveal(body: Body): void;
}

const START: View = { x: 0, z: 0, dist: 24 };
const MARGIN = 40; // px kept clear round everything when it is all in view
const isSun = (body: Body): body is Sun => body.kind === 'project';

/** The parts of the window the map can be framed in: all of it, or what the list leaves free. */
function areas(size: Size, list: Rect | null): Rect[] {
  const whole = { left: 0, top: 0, right: size.width, bottom: size.height };
  const free = list
    ? [
        { ...whole, left: list.right },
        { ...whole, top: list.bottom },
      ]
    : [whole];
  return free
    .map((area) => ({
      left: area.left + MARGIN,
      top: area.top + MARGIN,
      right: area.right - MARGIN,
      bottom: area.bottom - MARGIN,
    }))
    .filter((area) => area.right - area.left > 80 && area.bottom - area.top > 80);
}

/** Works out the view that shows every system, only when what it depends on has changed. */
function createFitter(options: NavigationOptions) {
  // Its own camera: trying views out must not move the one that draws.
  const probe = createCamera();
  let key = '';
  let fitted = START;
  return (bodies: readonly Body[]): View => {
    const size = options.size();
    // Whole systems, where they are headed: the frame does not chase planets or a glide.
    const discs: Disc[] = bodies.filter(isSun).map((sun) => ({ ...sun.goal, r: sun.reach }));
    const within = areas(size, options.list());
    const next = JSON.stringify([size, discs, within]);
    if (next === key) return fitted;
    key = next;
    const views = within.map((area) => fitView(probe, size, { discs, area }));
    // The largest picture any of the free areas allows.
    fitted =
      discs.length && views.length ? views.reduce((a, b) => (b.dist < a.dist ? b : a)) : START;
    return fitted;
  };
}

const same = (a: View, b: View) => a.x === b.x && a.z === b.z && a.dist === b.dist;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

export function createNavigation(options: NavigationOptions): Navigation {
  const { camera, size } = options;
  const fitter = createFitter(options);
  let view = START;
  let glide: { from: View; to: View; start?: number } | null = null;
  let follow = true;
  let bodies: readonly Body[] = [];
  // Never so far out that the map is a speck, however little there is on it.
  const farthest = () => Math.max(fitter(bodies).dist * 2.5, 30);
  // The factor that takes a view at `dist` no nearer or further than the map allows.
  const clamp = (factor: number, dist: number) =>
    Math.min(Math.max(dist * factor, NEAREST), Math.max(farthest(), dist)) / dist;
  const jump = (to: View) => {
    view = to;
    glide = null;
    aim(camera, view, size());
  };
  const moveTo = (to: View, snap = false) => {
    if (snap || !options.motion) jump(to);
    else if (!same(to, glide?.to ?? view)) glide = { from: view, to };
  };
  const ground = (at: Point) => touch(camera, size(), at) ?? { x: view.x, z: view.z };
  return {
    frame(time, next, snap) {
      bodies = next;
      if (follow) moveTo(fitter(bodies), snap);
      if (glide) {
        glide.start ??= time;
        // 180ms, easing out: long enough to see where the map went, short enough not to wait on.
        const t = Math.min((time - glide.start) / 180, 1);
        const k = 1 - (1 - t) ** 3;
        const { from, to } = glide;
        view = {
          x: mix(from.x, to.x, k),
          z: mix(from.z, to.z, k),
          dist: mix(from.dist, to.dist, k),
        };
        if (t === 1) glide = null;
      }
      aim(camera, view, size());
    },
    moving: () => glide !== null,
    pan(from, to) {
      const a = ground(from);
      const b = ground(to);
      follow = false;
      jump({ ...view, x: view.x + a.x - b.x, z: view.z + a.z - b.z });
    },
    zoomAt(factor, at) {
      follow = false;
      jump(zoomAbout(view, clamp(factor, view.dist), ground(at)));
    },
    zoomBy(factor, body) {
      follow = false;
      const from = glide?.to ?? view;
      moveTo(zoomAbout(from, clamp(factor, from.dist), body ?? { x: from.x, z: from.z }));
    },
    fit() {
      follow = true;
    },
    reveal(body) {
      const { width, height } = size();
      const spot = spotOf(camera, size(), body);
      const list = options.list();
      const hidden = spot.x < 24 || spot.y < 24 || spot.x > width - 24 || spot.y > height - 24;
      const covered = list !== null && spot.x < list.right + 24 && spot.y < list.bottom + 24;
      if (!hidden && !covered) return;
      follow = false;
      moveTo({ ...(glide?.to ?? view), x: body.x, z: body.z });
    },
  };
}
