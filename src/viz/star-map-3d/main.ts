import type { VizRect, VizSnapshot } from '../types';
import type { Rect, Spot } from './camera';
import { createCamera, spotOf } from './camera';
import { wire } from './input';
import type { Body, Rest } from './model';
import { layout, orbitSpeed, ringGap, vanished, waits, workOf } from './model';
import { createNavigation } from './navigation';
import { createOverlay } from './overlay';
import { renderAttention, renderLegend, renderPanel } from './panel';
import { $, pc } from './pc';
import type { Stage } from './stage';
import { createStage } from './stage';
import { createTweens } from './tween';

interface Point {
  x: number;
  y: number;
}

const canvas = $<HTMLCanvasElement>('map');
// Asked directly: this page is a document of its own, and the app's helper for this
// would bring the app's UI framework into it.
const motion = !matchMedia('(prefers-reduced-motion: reduce)').matches;
const camera = createCamera();
const tweens = createTweens(motion);
const size = () => ({ width: canvas.clientWidth, height: canvas.clientHeight });

/** The Needs-you list's box, or null while it is hidden or not laid out yet. */
function listBox(): Rect | null {
  if ($('attention').hidden) return null;
  const box = $('attention').getBoundingClientRect();
  return box.width && box.height ? box : null;
}
const nav = createNavigation({ camera, motion, size, list: listBox });

function openStage(): Stage | null {
  try {
    return createStage(canvas, camera);
  } catch (error) {
    // Without 3D the map stays dark, but its names, list, details and keys all still work.
    console.warn('Star map 3D: 3D drawing is not available', error);
    $('notice').hidden = false;
    return null;
  }
}
const stage = openStage();
// A map at rest draws nothing by itself: after the graphics context was lost and has come
// back, it would stay blank until something moved.
canvas.addEventListener('webglcontextrestored', kick);

let data: VizSnapshot = { version: 1, projects: [], tasks: [] };
let bodies: Body[] = [];
let spots = new Map<Body, Spot>();
let selected: { kind: Body['kind']; id: string } | null = null;
let pointer: Point | null = null;
let hovered: Body | null = null;
// The task whose card in the Needs-you list is pointed at or focused.
let pointed: string | null = null;
let scheduled = false;
// Something changed since the last frame was drawn, rather than time merely passing.
let dirty = true;
let snap = true;
let last = 0;
let clock = 0;
// Task id → seconds spent working while this page was open: how far round it has travelled.
const phase = new Map<string, number>();
// Task id → where it rests on its orbit, so a task that leaves does not shift the rest.
const turns = new Map<string, Rest>();
// Task id → radians travelled from its rest spot; see orbitSpeed.
const travel = new Map<string, number>();

const isSelected = (body: Body) => body.kind === selected?.kind && body.id === selected.id;
const picked = () => bodies.find(isSelected);
const lit = () =>
  hovered ?? bodies.find((body) => body.kind === 'task' && body.id === pointed) ?? undefined;
const ballOf = (body: Body) => spots.get(body) ?? spotOf(camera, size(), body);

/** The ring round a picked body: clear of its ships, and never too small to see. */
function ringOf(body: Body): Spot {
  const ball = ballOf(body);
  const reach = body.kind === 'project' ? body.r * 1.35 : body.r + ringGap(body.moon) + 0.15;
  return { ...ball, r: Math.max((ball.r * reach) / Math.max(body.r, 1e-6), 7) };
}

/** Where a name goes: beside a task's ring, under the near edge of a project's system. */
const anchorOf = (body: Body) =>
  body.kind === 'project'
    ? spotOf(camera, size(), { x: body.x, z: body.z + body.reach, r: 0 })
    : ringOf(body);

function boxOf(body: Body): VizRect {
  const { x, y, r } = ringOf(body);
  return { left: x - r, top: y - r, width: r * 2, height: r * 2 };
}

/** The body at a point of the window or within a few pixels of it; the nearest, in front on a tie. */
function bodyAt(point: Point): Body | null {
  const gap = (body: Body) => {
    const ball = ballOf(body);
    return Math.max(Math.hypot(point.x - ball.x, point.y - ball.y) - ball.r, 0);
  };
  return bodies.reduce<Body | null>(
    (best, body) => (gap(body) <= 8 && (!best || gap(body) <= gap(best)) ? body : best),
    null,
  );
}

function schedule(): void {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(frame);
}

function kick(): void {
  dirty = true;
  schedule();
}

/** Whether the map keeps moving by itself: only while something is being worked on or waits. */
const ambient = () =>
  motion && data.tasks.some((task) => task.status === 'working' || task.status === 'needs-you');
const settling = () => nav.moving() || tweens.easing() || Boolean(stage?.bursting());

function advance(elapsed: number): void {
  if (!motion) return;
  clock += elapsed;
  const body = picked();
  // What is picked holds still, so its details do not travel; so does a picked moon's planet.
  const held = body?.kind === 'task' ? [body.id, ...(body.moon ? [body.center.id] : [])] : [];
  const orbits = new Map(bodies.flatMap((b) => (b.kind === 'task' ? [[b.id, b.orbit]] : [])));
  for (const task of data.tasks) {
    if (task.status !== 'working' || held.includes(task.id)) continue;
    phase.set(task.id, (phase.get(task.id) ?? 0) + elapsed);
    // Not drawn yet: it starts travelling once it has an orbit.
    const orbit = orbits.get(task.id);
    if (orbit !== undefined)
      travel.set(task.id, (travel.get(task.id) ?? 0) + elapsed * orbitSpeed(orbit));
  }
}

const overlay = createOverlay(ringOf);

/** The details beside what is picked, following it as the map moves. */
function placePanel(): void {
  const body = picked();
  if (body && !$('panel').hidden) pc.ui.place($('panel'), boxOf(body));
}

function draw(time: number): void {
  const window = size();
  if (!window.width || !window.height) return;
  tweens.begin(time);
  // No more than a tenth of a second at once: after a pause the map goes on, it does not leap.
  advance(Math.min(time - last, 100) / 1000);
  last = time;
  bodies = layout(data, { travel, turns, ease: tweens.ease });
  tweens.sweep();
  nav.frame(time, bodies, snap);
  snap = false;
  spots = new Map(bodies.map((body) => [body, spotOf(camera, window, body)]));
  hovered = pointer && bodyAt(pointer);
  canvas.style.cursor = hovered ? 'pointer' : 'grab';
  const traced = (body: Body) => isSelected(body) || body === lit();
  stage?.resize(window);
  stage?.draw(bodies, { time: clock, phase, now: Date.now(), camera, traced });
  const sight = { bodies, size: window, ball: ballOf, anchor: anchorOf, now: Date.now() };
  overlay({ ...sight, picked: picked(), lit: lit() });
  placePanel();
  // From the first map on, what arrives is news and grows in.
  if (bodies.length) tweens.open();
}

function frame(time: number): void {
  scheduled = false;
  // Orbits are slow: 30 pictures a second show them as well as 60, at half the work.
  if (!dirty && !settling() && time - last < 30) return schedule();
  dirty = false;
  draw(time);
  if (ambient() || settling()) schedule();
}

function showPanel(): void {
  renderPanel(picked(), data);
  placePanel();
}

function select(body: Body | null): void {
  // What was typed for one task or project must not be sent to the next one picked.
  if (body?.id !== selected?.id)
    for (const field of document.querySelectorAll('input')) field.value = '';
  selected = body && { kind: body.kind, id: body.id };
  $('status').textContent = '';
  showPanel();
  kick();
}

/** Arrow keys walk the map in drawing order: a sun, its planets and their moons, the next sun. */
function step(direction: 1 | -1): void {
  if (!bodies.length) return;
  const at = bodies.findIndex(isSelected);
  const from = at < 0 && direction > 0 ? -1 : Math.max(at, 0); // nothing picked: start at an end
  const next = bodies[(from + direction + bodies.length) % bodies.length];
  select(next);
  nav.reveal(next);
}

renderLegend();
wire({
  canvas,
  nav,
  kick,
  bodyAt,
  picked,
  select,
  step,
  boxOf,
  hover(point) {
    pointer = point;
    kick();
  },
  point(taskId) {
    pointed = taskId;
    kick();
  },
  resized() {
    snap = true;
    kick();
  },
});
// Kept inside the window as a line is added to or taken from the details.
new ResizeObserver(placePanel).observe($('panel'));
// Moonlets grow with time alone, also on a map with nothing else moving.
setInterval(() => {
  if (data.tasks.some((task) => workOf(task).length)) kick();
}, 15000);

pc.onData((next) => {
  // The planets as last drawn: the closed tasks' burst where they were. With reduced
  // motion they just go, as anything else on the map does.
  if (motion) for (const planet of vanished(bodies, next)) stage?.burst(planet);
  data = next;
  for (const map of [phase, turns, travel])
    for (const id of map.keys()) if (!next.tasks.some((task) => task.id === id)) map.delete(id);
  // A card that goes takes no pointer or focus event with it: its ring goes here.
  if (!next.tasks.some((task) => task.id === pointed && waits(task))) pointed = null;
  $('empty').hidden = next.projects.length > 0;
  renderAttention(next);
  kick();
  // The panel reads positions from `bodies`, which the next frame rebuilds.
  requestAnimationFrame(showPanel);
});
kick();
