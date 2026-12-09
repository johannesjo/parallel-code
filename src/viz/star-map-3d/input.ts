import type { VizRect } from '../types';
import type { Body } from './model';
import type { Navigation } from './navigation';
import { run } from './panel';
import { $, pc } from './pc';

interface Point {
  x: number;
  y: number;
}

/** What the mouse, the keys and the buttons can do to the map. */
export interface Controls {
  canvas: HTMLCanvasElement;
  nav: Navigation;
  /** Draws again; everything here changes something the next frame shows. */
  kick(): void;
  bodyAt(point: Point): Body | null;
  picked(): Body | undefined;
  select(body: Body | null): void;
  /** Picks the next or previous body in drawing order. */
  step(direction: 1 | -1): void;
  /** Where the mouse is over the map, or null once it has left. */
  hover(point: Point | null): void;
  /** The task whose card the mouse or focus is on. */
  point(taskId: string | null): void;
  boxOf(body: Body): VizRect;
  resized(): void;
}

const at = (event: MouseEvent): Point => ({ x: event.clientX, y: event.clientY });
const STEP = 1.3;

/**
 * A task clicked opens beside the map in full, which its details would only
 * repeat. Should the app refuse, the details open to say why.
 */
function pick(select: Controls['select'], body: Body | null): void {
  if (body?.kind !== 'task') return select(body);
  select(null);
  pc.openTask(body.id).catch((error: unknown) => {
    select(body);
    $('status').textContent = error instanceof Error ? error.message : String(error);
  });
}

function wirePointer({ canvas, nav, kick, ...controls }: Controls): void {
  let drag: (Point & { moved: boolean }) | null = null;
  canvas.addEventListener('pointerdown', (event) => {
    drag = { ...at(event), moved: false };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener('pointermove', (event) => {
    controls.hover(at(event));
    // A click that slips a few pixels is still a click.
    if (drag && (drag.moved || Math.hypot(event.clientX - drag.x, event.clientY - drag.y) >= 4)) {
      nav.pan(drag, at(event));
      drag = { ...at(event), moved: true };
    }
    kick();
  });
  canvas.addEventListener('pointerup', (event) => {
    if (drag && !drag.moved) pick(controls.select, controls.bodyAt(at(event)));
    drag = null;
  });
  // A press the system took over, as a touch can be: the map must not stay held.
  canvas.addEventListener('pointercancel', () => (drag = null));
  canvas.addEventListener('pointerleave', () => controls.hover(null));
  canvas.addEventListener('dblclick', () => {
    nav.fit();
    kick();
  });
  const wheel = (event: WheelEvent) => {
    event.preventDefault();
    nav.zoomAt(Math.exp(event.deltaY * 0.0015), at(event));
    kick();
  };
  canvas.addEventListener('wheel', wheel, { passive: false });
}

function wireKeys({ canvas, nav, kick, ...controls }: Controls): void {
  const zoom = (factor: number) => () => nav.zoomBy(factor, controls.picked());
  const keys = new Map<string, () => void>([
    ['ArrowRight', () => controls.step(1)],
    ['ArrowDown', () => controls.step(1)],
    ['ArrowLeft', () => controls.step(-1)],
    ['ArrowUp', () => controls.step(-1)],
    ['+', zoom(1 / STEP)],
    ['=', zoom(1 / STEP)],
    ['-', zoom(STEP)],
    ['0', nav.fit],
  ]);
  const held = (event: KeyboardEvent) => event.ctrlKey || event.metaKey || event.altKey;
  // Anywhere in the page (tabbing into it leaves focus on none of its parts), short
  // of a field of the details: there these keys move the caret and type.
  addEventListener('keydown', (event) => {
    const act = keys.get(event.key);
    if (event.target instanceof HTMLInputElement || held(event) || !act) return;
    event.preventDefault();
    act();
    kick();
  });
  // Enter on the map, not on a button or card that has its own: open the picked task, or
  // start typing a new one in the picked project.
  addEventListener('keydown', (event) => {
    const onMap = event.target === canvas || event.target === document.body;
    const picked = controls.picked();
    if (event.key !== 'Enter' || !onMap || held(event) || event.repeat || !picked) return;
    event.preventDefault();
    if (picked.kind === 'task') $('open').click();
    else $('new-task').querySelector('input')?.focus();
  });
  addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || $('panel').hidden) return;
    // Kept: the app closes the view on an Escape press the page did not keep.
    event.preventDefault();
    controls.select(null);
    canvas.focus();
  });
}

/** A card's planet is ringed while the mouse or focus is on the card, to find it on the map. */
function wireList({ point }: Controls): void {
  const cardOf = (event: Event) =>
    (event.target instanceof Element &&
      event.target.closest<HTMLElement>('[data-task-id]')?.dataset.taskId) ||
    null;
  $('attention-list').addEventListener('pointerover', (event) => point(cardOf(event)));
  $('attention-list').addEventListener('focusin', (event) => point(cardOf(event)));
  $('attention-list').addEventListener('focusout', () => point(null));
  $('attention').addEventListener('pointerleave', () => point(null));
}

const field = (form: string) => {
  const input = $(form).querySelector('input');
  if (!input) throw new Error(`page.html has no field in #${form}`);
  return input;
};

function wireActions({ canvas, picked, select, boxOf }: Controls): void {
  // The button's task or project; none once it has gone from the map.
  const listen = (type: 'click' | 'submit') => (id: string, act: (body: Body) => void) =>
    $(id).addEventListener(type, (event) => {
      event.preventDefault();
      const body = picked();
      if (body) act(body);
    });
  const on = listen('click');
  const onSubmit = listen('submit');
  $('close').addEventListener('click', () => {
    select(null);
    canvas.focus();
  });
  // The question opens beside the planet, over its details.
  on('answer', (body) => run(pc.answerTask(body.id, { near: boxOf(body) }), ''));
  on('open', ({ id }) => run(pc.openTask(id), ''));
  on('stop', ({ id }) => run(pc.stopAgent(id), 'Stopped.'));
  on('finish', ({ id }) => run(pc.finishTask(id), ''));
  onSubmit('message', ({ id }) => {
    const input = field('message');
    run(pc.sendMessage(id, input.value), 'Sent.', input);
  });
  onSubmit('new-task', ({ id }) => {
    const input = field('new-task');
    run(pc.newTask({ projectId: id, prompt: input.value }), 'Task started.', input);
  });
  // The app's New Task panel, for an agent, a branch or anything else to pick first.
  on('draft', ({ id }) => {
    const input = field('new-task');
    run(pc.openNewTask({ projectId: id, prompt: input.value }), '', input);
  });
}

function wireZoom({ nav, kick, picked }: Controls): void {
  const press = (id: string, act: () => void) =>
    $(id).addEventListener('click', () => {
      act();
      kick();
    });
  press('zoom-in', () => nav.zoomBy(1 / STEP, picked()));
  press('zoom-out', () => nav.zoomBy(STEP, picked()));
  press('zoom-fit', nav.fit);
}

export function wire(controls: Controls): void {
  wirePointer(controls);
  wireKeys(controls);
  wireList(controls);
  wireActions(controls);
  wireZoom(controls);
  addEventListener('resize', controls.resized);
}
