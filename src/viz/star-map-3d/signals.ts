import { Color, DoubleSide, Group, Mesh, MeshBasicMaterial, ShaderMaterial, Vector3 } from 'three';
import { STATUS_COLOR, WORK_COLOR } from './colors';
import type { Kit, Part } from './kit';
import { FLAT, LIGHT, glow } from './kit';
import type { Planet } from './model';
import { hash, ringGap, workOf, workSize } from './model';
import { BALL_VERTEX, BEAM_FRAGMENT, FLAT_VERTEX, MOON_FRAGMENT } from './shaders';

/** A thin ring round a finished task, tilted like a gas giant's. */
export function doneBand(at: Group, kit: Kit): Part {
  const material = new MeshBasicMaterial({
    color: new Color(STATUS_COLOR.done).multiplyScalar(0.5),
    side: DoubleSide,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
  });
  const band = new Mesh(kit.band, material);
  band.rotation.set(FLAT + 0.42, 0.3, 0);
  at.add(band);
  return (planet) => band.scale.setScalar(planet.r);
}

/** Rings that keep widening from a task that needs you: the one loud signal on the map. */
export function pulses(at: Group, kit: Kit): Part {
  const rings = [0, 1, 2].map(() => {
    const material = new MeshBasicMaterial({
      color: STATUS_COLOR['needs-you'],
      side: DoubleSide,
      ...LIGHT,
    });
    const ring = new Mesh(kit.pulse, material);
    ring.rotation.x = FLAT;
    at.add(ring);
    return { ring, material };
  });
  return (planet, frame) =>
    rings.forEach(({ ring, material }, index) => {
      const beat = (frame.time * 0.45 + index / 3) % 1;
      ring.scale.setScalar(planet.r * (1.3 + beat * 4.2));
      material.opacity = (1 - beat) ** 1.6 * 0.9;
    });
}

/** A beam of light standing over a task that needs you, to find it from far away. */
export function beam(at: Group, kit: Kit): Part {
  const uniforms = {
    uColor: { value: new Color(STATUS_COLOR['needs-you']) },
    uPulse: { value: 1 },
  };
  const material = new ShaderMaterial({
    vertexShader: FLAT_VERTEX,
    fragmentShader: BEAM_FRAGMENT,
    uniforms,
    side: DoubleSide,
    ...LIGHT,
  });
  const light = new Mesh(kit.beam, material);
  const halo = glow(kit, STATUS_COLOR['needs-you'], 0.4);
  at.add(light, halo);
  return (planet, frame) => {
    // Turned about its foot to face the camera, so it never shows edge-on.
    const { x, z } = frame.camera.position;
    light.rotation.y = Math.atan2(x - planet.x, z - planet.z);
    light.scale.setScalar(planet.moon ? 0.35 : 1);
    halo.scale.setScalar(planet.r * 7);
    uniforms.uPulse.value = 0.5 + 0.5 * Math.sin(frame.time * 2.2);
  };
}

/** Each agent is a ship: a point of light that circles only while that agent is working. */
export function ships(at: Group, kit: Kit, planet: Planet): Part {
  const size = planet.moon ? 0.6 : 1;
  const fleet = planet.item.agents.map((agent, index, all) => {
    const working = agent.status === 'working';
    const ship = glow(kit, working ? '#ffffff' : '#8b90a8', 0.9);
    ship.scale.setScalar((working ? 0.4 : 0.24) * size);
    at.add(ship);
    return { ship, working, start: (index / all.length) * Math.PI * 2 };
  });
  return (body, frame) =>
    fleet.forEach(({ ship, working, start }) => {
      const angle = start + (working ? frame.time * 1.6 : 0);
      const far = body.r + ringGap(body.moon);
      ship.position.set(Math.cos(angle) * far, 0.12 * Math.sin(angle * 0.7), Math.sin(angle) * far);
    });
}

/**
 * Each sub-agent or background command is a pale moonlet on the ships' ring that grows
 * the longer it runs. Its spot comes from its id, so one that starts or ends moves no other.
 */
export function moonlets(at: Group, kit: Kit, context: { planet: Planet; sun: Vector3 }): Part {
  const work = workOf(context.planet.item).map((item) => {
    const uniforms = {
      uColor: { value: new Color(WORK_COLOR) },
      uSun: { value: context.sun },
      uSeed: { value: hash(item.id) },
      // Shares its drawing program with the subtask moons: left out, it would wear the
      // char of whichever moon was drawn before it.
      uHeat: { value: 0 },
    };
    const rock = new ShaderMaterial({
      vertexShader: BALL_VERTEX,
      fragmentShader: MOON_FRAGMENT,
      uniforms,
    });
    const ball = new Mesh(kit.ball, rock);
    at.add(ball);
    return { ball, item, start: hash(`work:${item.id}`) * Math.PI * 2 };
  });
  return (body, frame) =>
    work.forEach(({ ball, item, start }) => {
      // It circles as far as its planet has travelled, so it rests while work pauses.
      const angle = start + (frame.phase.get(body.id) ?? 0) * 0.3;
      const far = body.r + ringGap(body.moon);
      ball.position.set(Math.cos(angle) * far, 0, Math.sin(angle) * far);
      ball.scale.setScalar(workSize(item, frame.now));
    });
}

export function ember(at: Group, kit: Kit): Part {
  const red = glow(kit, STATUS_COLOR.failed, 0.35);
  at.add(red);
  return (planet) => red.scale.setScalar(planet.r * 3.2);
}
