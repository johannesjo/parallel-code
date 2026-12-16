import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicMaterial,
  Points,
  PointsMaterial,
  Sprite,
} from 'three';
import type { Object3D } from 'three';
import { ballColor } from './colors';
import type { Kit } from './kit';
import { FLAT, LIGHT, glow } from './kit';
import type { Planet } from './model';
import { hash } from './model';

/** Planets of tasks that left the map, bursting where they were last drawn. */
export interface Blasts {
  /** Sets off a burst where `planet` was last drawn; once per task. */
  add(planet: Planet): void;
  /** Moves every burst on to `time` (the frame's clock, in seconds) and clears those that are over. */
  update(time: number): void;
  /** Whether a burst is still going, so the map keeps drawing until it is over. */
  busy(): boolean;
}

// Seconds. Far longer than the map's other motion: a showpiece played once, as a task
// leaves for good, and nothing waits on it.
const LIFE = 1.4;
const SHARDS = 64;
const HOT = new Color('#fff1c9');
const FIRE = new Color('#ff8a3d');
// Brighter than white, so the glow pass (see stage.ts) makes it blaze.
const blazing = (color: Color, by: number) => color.clone().multiplyScalar(by);

const clamp01 = (t: number) => Math.min(Math.max(t, 0), 1);
const easeOut = (t: number) => 1 - (1 - clamp01(t)) ** 3;
const fade = (t: number) => 1 - clamp01(t);

type Play = (age: number) => void;

/** A white flash that is gone within half a second, and a fireball that lingers a little. */
function fire(root: Group, kit: Pick<Kit, 'glow'>, planet: Planet): Play {
  const flash = glow(kit, blazing(HOT, 3), 1);
  const ball = glow(kit, blazing(FIRE.clone().lerp(ballColor(planet), 0.3), 1.6), 1);
  root.add(ball, flash);
  return (age) => {
    flash.scale.setScalar(planet.r * (2 + 6 * easeOut(age / 0.3)));
    flash.material.opacity = fade(age / 0.45) ** 2;
    ball.scale.setScalar(planet.r * (1.5 + 4.5 * easeOut(age / 0.9)));
    ball.material.opacity = 0.9 * fade(age / 1.1) ** 1.5;
  };
}

/** A ring that races out along the plane of the orbits, as a shock wave does. */
function shock(root: Group, kit: Pick<Kit, 'pulse'>, planet: Planet): Play {
  const material = new MeshBasicMaterial({
    color: blazing(HOT.clone().lerp(FIRE, 0.4), 1.2),
    side: DoubleSide,
    ...LIGHT,
  });
  const ring = new Mesh(kit.pulse, material);
  ring.rotation.x = FLAT;
  root.add(ring);
  return (age) => {
    ring.scale.setScalar(planet.r * (1.2 + 5.5 * easeOut(age / 0.9)));
    material.opacity = 0.8 * fade(age / 0.9) ** 2;
  };
}

/**
 * Glowing shards that fly apart: white-hot, burning, and in the planet's colour. Their paths
 * come from the task's id, so the same task always bursts the same way.
 */
function debris(root: Group, kit: Pick<Kit, 'glow'>, planet: Planet): Play {
  const ways = Array.from({ length: SHARDS }, (_, i) => {
    const turn = hash(`${planet.id}:${i}:turn`) * Math.PI * 2;
    // Mostly along the plane of the orbits, where the eye looks for the planet.
    const rise = (hash(`${planet.id}:${i}:rise`) - 0.5) * 0.9;
    const speed = 0.4 + hash(`${planet.id}:${i}:speed`) * 0.6;
    const flat = Math.cos(rise) * speed;
    return [Math.cos(turn) * flat, Math.sin(rise) * speed, Math.sin(turn) * flat];
  });
  const colors = new Float32Array(SHARDS * 3);
  const shades = [blazing(HOT, 2), blazing(FIRE, 1.6), blazing(ballColor(planet), 1.4)];
  ways.forEach((_, i) => colors.set(shades[i % 3].toArray(), i * 3));
  const places = new BufferAttribute(new Float32Array(SHARDS * 3), 3);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', places);
  geometry.setAttribute('color', new BufferAttribute(colors, 3));
  const material = new PointsMaterial({
    size: planet.r * 1.3,
    map: kit.glow,
    vertexColors: true,
    ...LIGHT,
  });
  const shards = new Points(geometry, material);
  // Its bounds are measured once, at the first frame, when the shards are still bunched
  // up: culled by those, shards that fly into view near the window's edge would not show.
  shards.frustumCulled = false;
  root.add(shards);
  return (age) => {
    const out = planet.r * (0.5 + 6 * easeOut(age / LIFE));
    ways.forEach(([x, y, z], i) => places.setXYZ(i, x * out, y * out, z * out));
    places.needsUpdate = true;
    material.opacity = fade(age / LIFE) ** 1.3;
  };
}

/** Frees what a burst drew with. The shared ring shape and glow stay (see Kit). */
function drop(root: Object3D): void {
  root.removeFromParent();
  root.traverse((part) => {
    if (part instanceof Points) part.geometry.dispose();
    if (part instanceof Mesh || part instanceof Sprite || part instanceof Points) {
      part.material.dispose();
    }
  });
}

interface Blast {
  root: Group;
  /** The clock at its first frame; unset until it is first drawn. */
  start?: number;
  parts: Play[];
}

export function createBlasts(scene: Object3D, kit: Pick<Kit, 'glow' | 'pulse'>): Blasts {
  // Task id → its burst. Two updates may arrive before a frame redraws the map, and both
  // would report the same planet gone.
  const live = new Map<string, Blast>();
  return {
    add(planet) {
      if (live.has(planet.id)) return;
      const root = new Group();
      root.position.set(planet.x, 0, planet.z);
      const parts = [fire(root, kit, planet), shock(root, kit, planet), debris(root, kit, planet)];
      scene.add(root);
      live.set(planet.id, { root, parts });
    },
    update(time) {
      for (const [id, blast] of live) {
        blast.start ??= time;
        const age = time - blast.start;
        if (age < LIFE) {
          for (const play of blast.parts) play(age);
          continue;
        }
        drop(blast.root);
        live.delete(id);
      }
    },
    busy: () => live.size > 0,
  };
}
