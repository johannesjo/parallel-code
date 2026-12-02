import { Color, DoubleSide, Group, Mesh, ShaderMaterial, Sprite, Vector3 } from 'three';
import { moonColor, planetColor, projectColor, sunColor } from './colors';
import type { Kit, Node, Part } from './kit';
import { LIGHT, FLAT, glow } from './kit';
import type { Body, Planet, Sun } from './model';
import { hash, workOf } from './model';
import {
  BALL_VERTEX,
  FLAT_VERTEX,
  MOON_FRAGMENT,
  ORBIT_FRAGMENT,
  PLANET_FRAGMENT,
  SUN_FRAGMENT,
} from './shaders';
import { beam, doneBand, ember, moonlets, pulses, ships } from './signals';

/** What a look is made of, for telling when to build a body anew. */
export function lookOf(body: Body): string {
  if (body.kind === 'project') return `sun|${body.item.color}`;
  const { item } = body;
  const agents = item.agents.map((agent) => `${agent.id}:${agent.status}`);
  const work = workOf(item).map((entry) => entry.id);
  return [body.moon, body.sun.item.color, item.status, agents.join(), work.join()].join('|');
}

function makeSun(sun: Sun, kit: Kit): Node {
  const color = sunColor(projectColor(sun.item.color));
  const uniforms = { uColor: { value: color }, uTime: { value: 0 } };
  const surface = new ShaderMaterial({
    vertexShader: BALL_VERTEX,
    fragmentShader: SUN_FRAGMENT,
    uniforms,
  });
  const root = new Group();
  const wide = glow(kit, color, 0.22);
  wide.scale.setScalar(9);
  const near = glow(kit, color, 0.35);
  near.scale.setScalar(3.6);
  root.add(new Mesh(kit.ball, surface), wide, near);
  return {
    look: lookOf(sun),
    root,
    update(body, frame) {
      root.position.set(body.x, 0, body.z);
      uniforms.uTime.value = frame.time;
    },
  };
}

/** The line of a task's orbit, and its wake while it works. */
function orbitOf(root: Group, kit: Kit, planet: Planet): Part {
  const uniforms = {
    uColor: { value: projectColor(planet.sun.item.color).lerp(new Color('#ffffff'), 0.25) },
    uR: { value: 1 },
    uLine: { value: 0.18 },
    uWake: { value: planet.item.status === 'working' ? 1 : 0 },
    uAngle: { value: 0 },
    uWidth: { value: 0 },
  };
  const material = new ShaderMaterial({
    vertexShader: FLAT_VERTEX,
    fragmentShader: ORBIT_FRAGMENT,
    uniforms,
    side: DoubleSide,
    ...LIGHT,
  });
  const ring = new Mesh(kit.orbit, material);
  ring.rotation.x = FLAT;
  root.add(ring);
  return (body, frame) => {
    ring.position.set(body.center.x, 0, body.center.z);
    ring.scale.setScalar(Math.max(body.orbit, 1e-3));
    uniforms.uR.value = Math.max(body.orbit, 1e-3);
    uniforms.uAngle.value = body.angle;
    uniforms.uWidth.value = body.r * 0.9;
    uniforms.uLine.value = (frame.traced(body) ? 0.45 : 0.18) * (body.moon ? 0.6 : 1);
  };
}

const GLOW = { working: 0.12, 'needs-you': 0.35, done: 0.06, idle: 0, failed: 0 };

/** The ball itself: clouded and in its project's colour for a planet, grey cratered rock for a moon. */
function ballOf(at: Group, kit: Kit, context: { planet: Planet; sun: Vector3 }): Part {
  const { planet, sun } = context;
  const { status } = planet.item;
  const seed = hash(planet.id);
  const project = projectColor(planet.sun.item.color);
  const uniforms = {
    uColor: {
      value: planet.moon ? moonColor(project, status) : planetColor(project, seed, status),
    },
    uSun: { value: sun },
    uSeed: { value: seed },
    uGlow: { value: GLOW[status] },
    uHeat: { value: status === 'failed' ? 1 : 0 },
  };
  const surface = new ShaderMaterial({
    vertexShader: BALL_VERTEX,
    fragmentShader: planet.moon ? MOON_FRAGMENT : PLANET_FRAGMENT,
    uniforms,
  });
  const ball = new Mesh(kit.ball, surface);
  at.add(ball);
  return (body, frame) => {
    ball.scale.setScalar(Math.max(body.r, 1e-3));
    // A planet turns as it travels. A moon keeps one face to the light (see MOON_FRAGMENT).
    if (!body.moon) ball.rotation.y = seed * 6 + (frame.phase.get(body.id) ?? 0) * 0.05;
  };
}

function makePlanet(planet: Planet, kit: Kit): Node {
  const root = new Group();
  const at = new Group();
  root.add(at);
  const sun = new Vector3();
  const { status } = planet.item;
  const parts: Part[] = [
    orbitOf(root, kit, planet),
    ballOf(at, kit, { planet, sun }),
    ships(at, kit, planet),
    moonlets(at, kit, { planet, sun }),
  ];
  if (status === 'done') parts.push(doneBand(at, kit));
  if (status === 'failed') parts.push(ember(at, kit));
  if (status === 'needs-you') parts.push(pulses(at, kit), beam(at, kit));
  return {
    look: lookOf(planet),
    root,
    update(body, frame) {
      if (body.kind !== 'task') return;
      at.position.set(body.x, 0, body.z);
      sun.set(body.sun.x, 0, body.sun.z);
      for (const part of parts) part(body, frame);
    },
  };
}

export const makeNode = (body: Body, kit: Kit): Node =>
  body.kind === 'project' ? makeSun(body, kit) : makePlanet(body, kit);

/** Frees what a node drew with. Shapes and the glow are shared (see Kit) and stay. */
export function dropNode(node: Node): void {
  node.root.removeFromParent();
  node.root.traverse((part) => {
    if (part instanceof Mesh || part instanceof Sprite) part.material.dispose();
  });
}
