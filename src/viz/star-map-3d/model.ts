import type { VizProject, VizSnapshot, VizTask, VizWork } from '../types';

/**
 * Where everything on the map is: suns, planets and moons on one flat plane, in
 * units of a sun's radius. Nothing here draws; `stage.ts` does.
 */

/** A project. */
export interface Sun {
  kind: 'project';
  id: string;
  item: VizProject;
  x: number;
  z: number;
  r: number;
  /** How far out its system reaches. */
  reach: number;
  /** Where it is headed, for the camera to frame. */
  goal: { x: number; z: number };
}

/** A task: a planet round its project's sun, or a moon round its parent task's planet. */
export interface Planet {
  kind: 'task';
  id: string;
  item: VizTask;
  x: number;
  z: number;
  r: number;
  orbit: number;
  angle: number;
  center: Sun | Planet;
  sun: Sun;
  moon: boolean;
}

export type Body = Sun | Planet;

/** What the layout needs besides the data: how far each task has travelled, and eased values. */
export interface LayoutContext {
  /** Task id → radians it has travelled from its rest spot while working, at `orbitSpeed`. */
  travel: ReadonlyMap<string, number>;
  /** Task id → where it rests on its orbit, filled in on its first layout and kept after. */
  turns: Map<string, Rest>;
  /** A number on its way to `to`; starts at `from` when it is new. */
  ease: (key: string, to: number, from?: number) => number;
}

/** Stable 0..1 number from an id, so a system is turned the same way on every update. */
export function hash(text: string): number {
  let h = 2166136261;
  for (const ch of text) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  // Mix once more: ids that differ in one character must not land side by side.
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const lineCount = (n: number | undefined) =>
  n !== undefined && Number.isFinite(n) && n > 0 ? n : 0;

/**
 * 0..1: how much a task's branch changed, on a log scale that tops out at 3000 lines,
 * so a one-line fix and a rewrite differ at a glance without the rewrite filling the map.
 */
export function weight(task: VizTask): number {
  const lines = lineCount(task.lines?.added) + lineCount(task.lines?.removed);
  return Math.min(Math.log10(1 + lines) / Math.log10(3001), 1);
}

export const SUN_SIZE = 1;
export const planetSize = (task: VizTask) => 0.34 + weight(task) * 0.56;
export const moonSize = (task: VizTask) => 0.16 + weight(task) * 0.16;

/** What a task's agents run beside their turn. An exited agent's work is over, whatever it last said. */
export function workOf(task: VizTask): VizWork[] {
  return task.agents.flatMap((agent) =>
    agent.status === 'exited'
      ? []
      : (agent.work ?? []).filter((item) => Number.isFinite(item.since)),
  );
}

const WORK_MIN = 0.06;
const WORK_MAX = 0.17;
/** Grows with how long it has run, on a log scale so the first minutes show; full size from an hour on. */
export function workSize(item: VizWork, at: number): number {
  const minutes = Math.max(at - item.since, 0) / 60000;
  return WORK_MIN + (WORK_MAX - WORK_MIN) * Math.min(Math.log10(1 + minutes) / Math.log10(61), 1);
}

/** How far past a body's edge its ships and work moons circle. */
export const ringGap = (moon: boolean) => (moon ? 0.2 : 0.3);
// How far past its edge a body and what circles it reach; work moons make that ring wider.
const ringReach = (task: VizTask, moon: boolean) =>
  ringGap(moon) + (workOf(task).length ? WORK_MAX : 0.08);
const satellites = (task: VizTask) => (task.agents.length ? ringReach(task, true) : 0);
const moonOrbit = (planetR: number, task: VizTask, index: number) =>
  planetR + ringReach(task, false) + 0.3 + index * 0.5;

interface System {
  project: VizProject;
  tasks: VizTask[];
  planets: VizTask[];
}

function systems(data: VizSnapshot): System[] {
  return data.projects.map((project) => {
    const tasks = data.tasks.filter((task) => task.projectId === project.id);
    const ids = new Set(tasks.map((task) => task.id));
    // Subtasks are one level deep in Parallel Code: they orbit their parent as moons.
    const planets = tasks.filter((task) => !task.parentId || !ids.has(task.parentId));
    return { project, tasks, planets };
  });
}

/** How far out from its orbit a planet and what circles it reach. */
function extent(task: VizTask, moons: VizTask[]): number {
  const r = planetSize(task);
  return Math.max(
    r + ringReach(task, false),
    ...moons.map((moon, index) => moonOrbit(r, task, index) + moonSize(moon) + satellites(moon)),
  );
}

/**
 * Each planet's orbit, spaced by what circles there so neighbours never touch as they
 * travel, and how far out the whole system reaches.
 */
function orbits({ tasks, planets }: System): { radii: number[]; reach: number } {
  let outer = SUN_SIZE + 0.5;
  let reach = outer + 1.6;
  const radii = planets.map((task) => {
    const moons = tasks.filter((child) => child.parentId === task.id);
    const size = extent(task, moons);
    const orbit = outer + 0.25 + size;
    outer = orbit + size;
    reach = outer + 0.9;
    return orbit;
  });
  return { radii, reach };
}

export interface Spot {
  x: number;
  z: number;
  reach: number;
}

const GAP = 1.6;

/**
 * Where each sun goes: the first project in the middle, each next one in the spot
 * nearest the middle that touches one already placed and stays GAP clear of all,
 * so a small project sits beside a big one rather than a big one's width away.
 */
export function arrange(reaches: readonly number[]): Spot[] {
  const spots: Spot[] = [];
  for (const reach of reaches) spots.push({ ...nearestFree(spots, reach), reach });
  return spots;
}

function nearestFree(spots: readonly Spot[], reach: number): { x: number; z: number } {
  if (!spots.length) return { x: 0, z: 0 };
  // Touching counts as clear; the sum can miss it by a hair.
  const clear = (x: number, z: number) =>
    spots.every((o) => Math.hypot(o.x - x, o.z - z) >= o.reach + reach + GAP - 1e-6);
  let best: { x: number; z: number } | null = null;
  for (const other of spots) {
    const distance = other.reach + reach + GAP;
    for (let k = 0; k < 24; k++) {
      const x = other.x + Math.cos((k * Math.PI) / 12) * distance;
      const z = other.z + Math.sin((k * Math.PI) / 12) * distance;
      if (best && Math.hypot(x, z) >= Math.hypot(best.x, best.z)) continue;
      if (clear(x, z)) best = { x, z };
    }
  }
  if (best) return best;
  // None of those free: past the outermost edge, which is clear of every system.
  const edge = Math.max(...spots.map((o) => Math.hypot(o.x, o.z) + o.reach));
  const angle = spots.length * 2.4;
  return { x: Math.cos(angle) * (edge + reach + GAP), z: Math.sin(angle) * (edge + reach + GAP) };
}

interface Path {
  center: Sun | Planet;
  sun: Sun;
  orbit: number;
  r: number;
  /** 0..1: where the task rests on its orbit; a working task travels on from there. */
  turn: number;
  moon: boolean;
}

/**
 * Radians a working task travels per second on an orbit this wide: slower further out, as
 * planets are. Summed frame by frame, so an orbit that shrinks changes the pace, not the place.
 */
export const orbitSpeed = (orbit: number) => 0.11 / Math.sqrt(Math.max(orbit, 0.5));

function place(task: VizTask, path: Path, context: LayoutContext): Planet {
  const { center, sun, orbit, r, moon } = path;
  const angle = path.turn * Math.PI * 2 + (context.travel.get(task.id) ?? 0);
  const x = center.x + Math.cos(angle) * orbit;
  const z = center.z + Math.sin(angle) * orbit;
  return { kind: 'task', id: task.id, item: task, x, z, r, orbit, angle, center, sun, moon };
}

/** A task's golden-angle step round what it circles: a sun, or for a moon its planet. */
export interface Rest {
  center: string;
  step: number;
}

/**
 * Where a task rests on its orbit. Kept from its first layout, so a sibling that comes or
 * goes does not move it. A new task, or one that now circles something else, takes the
 * first step no sibling holds; after removals, neighbours may sit closer than one step.
 */
function stepOf(
  id: string,
  group: { center: string; siblings: readonly VizTask[] },
  turns: Map<string, Rest>,
): number {
  const kept = turns.get(id);
  if (kept?.center === group.center) return kept.step;
  const taken = new Set(
    group.siblings.flatMap((task) => {
      const rest = turns.get(task.id);
      return rest?.center === group.center ? [rest.step] : [];
    }),
  );
  let step = 0;
  while (taken.has(step)) step++;
  turns.set(id, { center: group.center, step });
  return step;
}

function placeSystem(system: System & { radii: number[] }, sun: Sun, context: LayoutContext) {
  const { ease, turns } = context;
  const spin = hash(sun.id);
  // Golden-angle steps: planets on neighbouring orbits, and their names, stay apart.
  const turn = (id: string, center: string, siblings: readonly VizTask[]) =>
    spin + stepOf(id, { center, siblings }, turns) * 0.382;
  return system.planets.flatMap((task, index) => {
    const planet = place(
      task,
      {
        center: sun,
        sun,
        orbit: ease(`task:${task.id}:orbit`, system.radii[index]),
        r: ease(`task:${task.id}:r`, planetSize(task), 0),
        turn: turn(task.id, `project:${sun.id}`, system.planets),
        moon: false,
      },
      context,
    );
    const moons = system.tasks.filter((child) => child.parentId === task.id);
    return [
      planet,
      ...moons.map((child, moon) =>
        place(
          child,
          {
            center: planet,
            sun,
            // Clear of the planet, its ships and work moons, however big it is.
            // The slot eases, so a moon that leaves lets the outer ones glide inward.
            orbit: moonOrbit(planet.r, task, ease(`task:${child.id}:slot`, moon)),
            r: ease(`task:${child.id}:r`, moonSize(child), 0),
            turn: turn(child.id, task.id, moons),
            moon: true,
          },
          context,
        ),
      ),
    ];
  });
}

/** Every body of the map, in drawing order: a sun, its planets each followed by its moons, the next sun. */
export function layout(data: VizSnapshot, context: LayoutContext): Body[] {
  const all = systems(data).map((system) => ({ ...system, ...orbits(system) }));
  const spots = arrange(all.map((system) => system.reach));
  return all.flatMap((system, index) => {
    const goal = { x: spots[index].x, z: spots[index].z };
    const sun: Sun = {
      kind: 'project',
      id: system.project.id,
      item: system.project,
      x: context.ease(`sun:${system.project.id}:x`, goal.x),
      z: context.ease(`sun:${system.project.id}:z`, goal.z),
      r: SUN_SIZE,
      reach: system.reach,
      goal,
    };
    return [sun, ...placeSystem(system, sun, context)];
  });
}

/**
 * The planets and moons drawn now whose tasks `next` no longer lists. The data holds open
 * tasks only, so these were finished, closed or put away (minimized, or archived by
 * their coordinating agent); the page cannot tell which.
 */
export function vanished(bodies: readonly Body[], next: VizSnapshot): Planet[] {
  const open = new Set(next.tasks.map((task) => task.id));
  return bodies.filter((body): body is Planet => body.kind === 'task' && !open.has(body.id));
}

/** What the app lists under Needs you: a question, a problem or a review waiting on you. */
export const waits = (task: VizTask) => Boolean(task.attention) || task.status === 'needs-you';

const URGENCY = { question: 0, problem: 1, review: 2 };
const urgency = (task: VizTask) => (task.attention ? URGENCY[task.attention.kind] : 0);
const since = (task: VizTask) => task.attention?.since ?? 0;
/** Most pressing first, as in the app: a blocked agent, then a problem, reviews last; among questions the newest first. */
export const byUrgency = (a: VizTask, b: VizTask) =>
  urgency(a) - urgency(b) || (urgency(a) === 0 ? since(b) - since(a) : 0);
