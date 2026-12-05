import { PerspectiveCamera, Plane, Raycaster, Vector2, Vector3 } from 'three';

/**
 * The camera looks down on the plane of the orbits from one fixed direction. All
 * that changes is the point of the plane it looks at and how far away it stands.
 */
export interface View {
  x: number;
  z: number;
  dist: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** A circle on the plane of the orbits. */
export interface Disc {
  x: number;
  z: number;
  r: number;
}

/** A circle in the window, in CSS pixels. */
export interface Spot {
  x: number;
  y: number;
  r: number;
}

// The direction the camera stands off in: 34° above the plane, looking north.
const UP = 0.56;
const BACK = 0.83;
export const NEAREST = 3;

export const createCamera = () => new PerspectiveCamera(32, 1, 0.1, 6000);

/** Stands the camera where `view` says, for a window of `size`. */
export function aim(camera: PerspectiveCamera, view: View, size: Size): void {
  camera.aspect = size.width / Math.max(size.height, 1);
  camera.updateProjectionMatrix();
  camera.position.set(view.x, view.dist * UP, view.z + view.dist * BACK);
  camera.lookAt(view.x, 0, view.z);
  camera.updateMatrixWorld();
}

const ray = new Raycaster();
const plane = new Plane(new Vector3(0, 1, 0), 0);

/** Where a point of the window touches the plane of the orbits, or null above the horizon. */
export function touch(
  camera: PerspectiveCamera,
  size: Size,
  point: { x: number; y: number },
): { x: number; z: number } | null {
  const at = new Vector2((point.x / size.width) * 2 - 1, 1 - (point.y / size.height) * 2);
  ray.setFromCamera(at, camera);
  const hit = ray.ray.intersectPlane(plane, new Vector3());
  return hit && { x: hit.x, z: hit.z };
}

/** Where a ball resting on the plane shows in the window, and how big. */
export function spotOf(camera: PerspectiveCamera, size: Size, ball: Disc): Spot {
  const at = new Vector3(ball.x, 0, ball.z);
  const away = camera.position.distanceTo(at);
  at.project(camera);
  // Behind the camera a point would show mirrored: it is nowhere in the window instead.
  if (at.z > 1) return { x: -1e6, y: -1e6, r: 0 };
  const perUnit = size.height / (2 * Math.tan((camera.fov * Math.PI) / 360));
  return {
    x: (at.x * 0.5 + 0.5) * size.width,
    y: (-at.y * 0.5 + 0.5) * size.height,
    r: (ball.r / Math.max(away, 1e-6)) * perUnit,
  };
}

/**
 * Nearer or further by `factor`, keeping the point `about` of the plane where it is
 * in the window: the camera and what it looks at both move towards or away from it.
 */
export function zoomAbout(view: View, factor: number, about: { x: number; z: number }): View {
  return {
    x: about.x + (view.x - about.x) * factor,
    z: about.z + (view.z - about.z) * factor,
    dist: view.dist * factor,
  };
}

/** The window's box round a set of discs, as the camera sees them now. */
function boundsOf(camera: PerspectiveCamera, size: Size, discs: readonly Disc[]): Rect {
  const box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const disc of discs) {
    for (let k = 0; k < 16; k++) {
      const angle = (k * Math.PI) / 8;
      const edge = { x: disc.x + Math.cos(angle) * disc.r, z: disc.z + Math.sin(angle) * disc.r };
      const { x, y } = spotOf(camera, size, { ...edge, r: 0 });
      box.left = Math.min(box.left, x);
      box.right = Math.max(box.right, x);
      box.top = Math.min(box.top, y);
      box.bottom = Math.max(box.bottom, y);
    }
  }
  return box;
}

const middle = (box: Rect) => ({ x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 });

/**
 * The view that shows all `discs` as large as `area` of the window allows, in its
 * middle. The camera is left standing there.
 */
export function fitView(
  camera: PerspectiveCamera,
  size: Size,
  frame: { discs: readonly Disc[]; area: Rect },
): View {
  const { discs, area } = frame;
  const cx =
    (Math.min(...discs.map((d) => d.x - d.r)) + Math.max(...discs.map((d) => d.x + d.r))) / 2;
  const cz =
    (Math.min(...discs.map((d) => d.z - d.r)) + Math.max(...discs.map((d) => d.z + d.r))) / 2;
  const wide = Math.max(...discs.map((d) => Math.hypot(d.x - cx, d.z - cz) + d.r));
  // From far enough out that all of it is in front of the camera.
  let view: View = { x: cx, z: cz, dist: Math.max(40, wide * 3) };
  // Perspective has no formula for this: step towards it, which settles in a few rounds.
  for (let round = 0; round < 10; round++) {
    aim(camera, view, size);
    const box = boundsOf(camera, size, discs);
    const grow = Math.max(
      (box.right - box.left) / Math.max(area.right - area.left, 1),
      (box.bottom - box.top) / Math.max(area.bottom - area.top, 1),
    );
    const from = touch(camera, size, middle(box));
    const to = touch(camera, size, middle(area));
    if (from && to) view = { ...view, x: view.x + from.x - to.x, z: view.z + from.z - to.z };
    view = { ...view, dist: Math.max(view.dist * grow, NEAREST) };
  }
  aim(camera, view, size);
  return view;
}
