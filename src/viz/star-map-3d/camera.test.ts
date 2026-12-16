import { describe, expect, it } from 'vitest';
import {
  aim,
  createCamera,
  fitView,
  spotOf,
  touch,
  zoomAbout,
  type Disc,
  type Rect,
  type Size,
  type View,
} from './camera';

const size: Size = { width: 1000, height: 600 };
const view: View = { x: 10, z: -4, dist: 50 };

function standing(at: View = view) {
  const camera = createCamera();
  aim(camera, at, size);
  return camera;
}

describe('aim and spotOf', () => {
  it('shows the point looked at in the middle of the window', () => {
    const spot = spotOf(standing(), size, { x: view.x, z: view.z, r: 1 });
    expect(spot.x).toBeCloseTo(500, 3);
    expect(spot.y).toBeCloseTo(300, 3);
  });

  it('shows a ball smaller the further away the camera stands', () => {
    const ball = { x: view.x, z: view.z, r: 1 };
    const near = spotOf(standing({ ...view, dist: 30 }), size, ball);
    const far = spotOf(standing({ ...view, dist: 90 }), size, ball);
    expect(near.r).toBeGreaterThan(far.r * 2.9);
    expect(near.r).toBeLessThan(far.r * 3.1);
  });

  it('puts a point further north higher up in the window', () => {
    const camera = standing();
    const here = spotOf(camera, size, { x: view.x, z: view.z, r: 0 });
    const north = spotOf(camera, size, { x: view.x, z: view.z - 10, r: 0 });
    expect(north.y).toBeLessThan(here.y);
  });

  it('puts a point behind the camera far off the window', () => {
    // The camera stands south of its target, looking north; this is south of it.
    const behind = spotOf(standing(), size, { x: view.x, z: view.z + 500, r: 1 });
    expect(Math.abs(behind.x)).toBeGreaterThan(1e5);
    expect(behind.r).toBe(0);
  });
});

describe('touch', () => {
  it('finds the ground point under the middle of the window', () => {
    const hit = touch(standing(), size, { x: 500, y: 300 });
    expect(hit?.x).toBeCloseTo(view.x, 3);
    expect(hit?.z).toBeCloseTo(view.z, 3);
  });

  it('undoes spotOf for ground points', () => {
    const camera = standing();
    for (const ground of [
      { x: 0, z: 0 },
      { x: 25, z: -12 },
      { x: -8, z: 9 },
    ]) {
      const { x, y } = spotOf(camera, size, { ...ground, r: 0 });
      const hit = touch(camera, size, { x, y });
      expect(hit?.x).toBeCloseTo(ground.x, 3);
      expect(hit?.z).toBeCloseTo(ground.z, 3);
    }
  });

  it('finds nothing above the horizon', () => {
    // A low, far camera sees sky at the top edge only when it looks flat; this one looks 34° down,
    // so a point well above the window does not touch the ground in front of it.
    expect(touch(standing({ x: 0, z: 0, dist: 50 }), size, { x: 500, y: -5000 })).toBeNull();
  });
});

describe('zoomAbout', () => {
  it('keeps the point zoomed about at the same place in the window', () => {
    const about = { x: 18, z: 3 };
    const before = spotOf(standing(), size, { ...about, r: 0 });
    for (const factor of [0.5, 0.8, 1.7]) {
      const after = spotOf(standing(zoomAbout(view, factor, about)), size, { ...about, r: 0 });
      expect(after.x).toBeCloseTo(before.x, 3);
      expect(after.y).toBeCloseTo(before.y, 3);
    }
  });

  it('stands nearer for a factor below one', () => {
    expect(zoomAbout(view, 0.5, { x: 0, z: 0 }).dist).toBe(25);
  });
});

describe('fitView', () => {
  const area: Rect = { left: 100, top: 50, right: 900, bottom: 550 };
  const discs: Disc[] = [
    { x: 0, z: 0, r: 10 },
    { x: 40, z: 15, r: 6 },
    { x: -25, z: 30, r: 8 },
  ];

  const outline = (camera: ReturnType<typeof createCamera>, at: View) => {
    aim(camera, at, size);
    return discs.flatMap((d) =>
      [0, 1, 2, 3, 4, 5, 6, 7].map((k) =>
        spotOf(camera, size, {
          x: d.x + Math.cos((k * Math.PI) / 4) * d.r,
          z: d.z + Math.sin((k * Math.PI) / 4) * d.r,
          r: 0,
        }),
      ),
    );
  };
  const inside = (points: { x: number; y: number }[]) =>
    points.every(
      (p) =>
        p.x >= area.left - 1 &&
        p.x <= area.right + 1 &&
        p.y >= area.top - 1 &&
        p.y <= area.bottom + 1,
    );

  it('shows every disc inside the area', () => {
    const fitted = fitView(createCamera(), size, { discs, area });
    expect(inside(outline(createCamera(), fitted))).toBe(true);
  });

  it('is not needlessly far: 15% nearer would push a disc out', () => {
    const fitted = fitView(createCamera(), size, { discs, area });
    const closer = { ...fitted, dist: fitted.dist * 0.85 };
    expect(inside(outline(createCamera(), closer))).toBe(false);
  });

  it('fills the area in one direction', () => {
    const fitted = fitView(createCamera(), size, { discs, area });
    const points = outline(createCamera(), fitted);
    const wide = Math.max(...points.map((p) => p.x)) - Math.min(...points.map((p) => p.x));
    const tall = Math.max(...points.map((p) => p.y)) - Math.min(...points.map((p) => p.y));
    expect(Math.max(wide / 800, tall / 500)).toBeGreaterThan(0.95);
  });
});
