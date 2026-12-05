import { afterEach, describe, expect, it, vi } from 'vitest';
import page from './page.html?viz-page';
import { VIZ_UI_KIT } from '../../../electron/shared/viz-ui-kit';

const parsed = new DOMParser().parseFromString(page, 'text/html');
const script = parsed.querySelector('script')?.textContent ?? '';
parsed.querySelector('script')?.remove();

// One sun, two planets and a moon. Drawing order: Shop, Fix login, its moon, Add tests.
const SHOP = {
  version: 1,
  projects: [{ id: 'p1', name: 'Shop', color: 'hsl(210, 70%, 75%)' }],
  tasks: [
    { id: 't1', name: 'Fix login', projectId: 'p1', status: 'working', agents: [] },
    { id: 't2', name: 'Add tests', projectId: 'p1', status: 'idle', agents: [] },
    { id: 't3', name: 'Mock the server', projectId: 'p1', parentId: 't1', status: 'idle' },
  ].map((task) => ({ agents: [], ...task })),
};
// Nothing in it is working, so with motion on the map moves only when the camera does.
const CALM = { ...SHOP, tasks: SHOP.tasks.map((task) => ({ ...task, status: 'idle' })) };

const el = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as unknown as T;
const shown = (id: string) => getComputedStyle(el(id)).display !== 'none';
const title = () => (shown('panel') ? el('title').textContent : null);

/** The ring round what is picked, as the page placed it in the window. */
function ring() {
  const halo = el('picked');
  const r = parseFloat(halo.style.width) / 2;
  const [left, top] = (halo.style.transform.match(/-?[\d.]+(?=px)/g) ?? []).map(Number);
  return { x: left + r, y: top + r, r };
}

let cleanup = () => {};
afterEach(() => cleanup());

/** Runs the page as the frame does: its markup and styles in the document, then its script. */
function openPage(data: unknown = SHOP, motion = false) {
  document.head.innerHTML = parsed.head.innerHTML;
  document.body.innerHTML = parsed.body.innerHTML;
  // happy-dom lays nothing out; the map needs a size to fit itself into.
  Object.defineProperties(el('map'), {
    clientWidth: { get: () => 800 },
    clientHeight: { get: () => 600 },
  });
  const frames: FrameRequestCallback[] = [];
  // One clock for every frame, as a browser has: the page skips a frame that seems to come
  // before the last one drawn.
  let clock = 0;
  const flush = (time = clock) => {
    clock = time;
    frames.splice(0).forEach((callback) => callback(time));
  };
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
  // Reduced motion unless asked: the camera does not glide, so one frame settles everything.
  vi.stubGlobal('matchMedia', () => ({ matches: !motion }));
  // happy-dom has no 3D: the page says so once, and the library says why.
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  let push: (next: unknown) => void = () => {};
  let latest: { projects?: unknown[] } = {};
  const openTask = vi.fn(async () => undefined);
  const answerTask = vi.fn(async () => undefined);
  // The app's own cards, as the frame builds them.
  const kit = new Function(`return ${VIZ_UI_KIT}`)() as (deps: unknown) => { ui: unknown };
  const api = {
    onData: (listener: (next: unknown) => void) =>
      (push = (next) => listener((latest = next as typeof latest))),
    openTask,
    answerTask,
    finishTask: vi.fn(async () => undefined),
    stopAgent: vi.fn(async () => undefined),
    sendMessage: vi.fn(async () => undefined),
    newTask: vi.fn(async () => ({ taskId: 'new' })),
    openNewTask: vi.fn(async () => undefined),
    ui: kit({ openTask, answerTask, projects: () => latest.projects ?? [] }).ui,
  };
  vi.stubGlobal('parallelCode', api);
  // The page listens on the window, which outlives it here: taken off again after the test.
  const listen = vi.spyOn(window, 'addEventListener');
  new Function(script)();
  const added = listen.mock.calls.map(([type, listener]) => [type, listener] as const);
  listen.mockRestore();
  cleanup = () => {
    added.forEach(([type, listener]) => window.removeEventListener(type, listener));
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  };
  const update = (next: unknown) => {
    push(next);
    flush();
  };
  update(data);
  return { api, update, flush, frames, warn };
}

/** Presses a key on the map, or on the element given; says whether the page kept the press. */
function press(key: string, target: HTMLElement = el('map')): boolean {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

/** A click on the map at a point of the window. */
function click(x: number, y: number) {
  for (const type of ['pointerdown', 'pointerup'])
    el('map').dispatchEvent(
      new PointerEvent(type, { clientX: x, clientY: y, pointerId: 1, bubbles: true }),
    );
}

function submit(formId: string, text: string) {
  const form = el<HTMLFormElement>(formId);
  const input = form.querySelector('input');
  if (!input) throw new Error(`${formId} has no field`);
  input.value = text;
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

describe('the built-in Star map 3D page', () => {
  it('says so where 3D cannot be drawn, and still names what is on the map', () => {
    const { warn } = openPage();
    expect(shown('notice')).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    const names = [...el('labels').querySelectorAll('.label')].map((label) => label.textContent);
    expect(names).toEqual(expect.arrayContaining(['Shop', 'Fix login']));
    expect(shown('empty')).toBe(false);
  });

  it('invites a first project while there is none', () => {
    openPage({ version: 1, projects: [], tasks: [] });
    expect(shown('empty')).toBe(true);
  });

  it('steps through a sun, its planets and their moons with the arrow keys, round and round', () => {
    openPage();
    expect(title()).toBeNull();
    press('ArrowRight');
    expect(title()).toBe('Shop');
    press('ArrowDown');
    expect(title()).toBe('Fix login');
    press('ArrowRight');
    expect(title()).toBe('Mock the server');
    press('ArrowRight');
    expect(title()).toBe('Add tests');
    press('ArrowRight');
    expect(title()).toBe('Shop');
    press('ArrowLeft');
    expect(title()).toBe('Add tests');
    press('ArrowUp');
    expect(title()).toBe('Mock the server');
  });

  it('offers a project only the new-task field, and a task only its own actions', () => {
    openPage();
    press('ArrowRight');
    expect([shown('new-task'), shown('task-actions')]).toEqual([true, false]);
    press('ArrowRight');
    expect([shown('new-task'), shown('task-actions')]).toEqual([false, true]);
    // Fix login is working, so it can be stopped; its moon is idle.
    expect(shown('stop')).toBe(true);
    press('ArrowRight');
    expect(shown('stop')).toBe(false);
  });

  it('opens the planet that is clicked beside the map, and picks nothing on a click beside them all', async () => {
    const { api, flush } = openPage();
    press('ArrowRight');
    press('ArrowRight');
    flush();
    const planet = ring();
    press('Escape');
    click(planet.x, planet.y);
    expect(api.openTask.mock.calls).toEqual([['t1']]);
    // The task beside the map shows all its details would.
    expect(title()).toBeNull();
    // Should the app refuse, the details say why.
    api.openTask.mockRejectedValueOnce(new Error('Task not found.'));
    click(planet.x, planet.y);
    await vi.waitFor(() => expect(title()).toBe('Fix login'));
    expect(el('status').textContent).toBe('Task not found.');
    click(3, 3);
    expect(title()).toBeNull();
  });

  it('acts on what is picked on Enter: a task opens, a project takes a new task', () => {
    const { api } = openPage();
    expect(press('Enter')).toBe(false);
    press('ArrowRight');
    expect(press('Enter')).toBe(true);
    expect(document.activeElement).toBe(el('new-task').querySelector('input'));
    press('ArrowRight', document.body);
    press('Enter', document.body);
    expect(api.openTask).toHaveBeenCalledWith('t1');
    expect(press('Enter', el('finish'))).toBe(false);
    expect(api.openTask).toHaveBeenCalledTimes(1);
  });

  it('closes the details on Escape and leaves the next press to the view', () => {
    openPage();
    press('ArrowRight');
    // Kept: the frame closes the view on an Escape press the page did not keep.
    expect(press('Escape')).toBe(true);
    expect(title()).toBeNull();
    expect(press('Escape')).toBe(false);
  });

  it('closes the details of a task that has since gone', () => {
    const { update } = openPage();
    press('ArrowRight');
    press('ArrowRight');
    expect(title()).toBe('Fix login');
    update({ ...SHOP, tasks: [SHOP.tasks[1]] });
    expect(title()).toBeNull();
  });

  it('zooms with + and -, towards what is picked, and shows everything again on 0', () => {
    const { flush } = openPage();
    press('ArrowRight');
    press('ArrowRight');
    flush();
    const whole = ring();
    const after = (key: string) => {
      press(key);
      flush();
      return ring();
    };
    const near = after('+');
    expect(near.r).toBeGreaterThan(whole.r * 1.2);
    // Towards the planet: it is nearer the middle of the window than before, or stays there.
    const off = (at: { x: number; y: number }) => Math.hypot(at.x - 400, at.y - 300);
    expect(off(near)).toBeLessThanOrEqual(off(whole) * 1.3 + 1);
    expect(after('-').r).toBeCloseTo(whole.r);
    expect(after('-').r).toBeLessThan(whole.r);
    const again = after('0');
    expect(again.r).toBeCloseTo(whole.r);
    expect(again.x).toBeCloseTo(whole.x);
  });

  it('zooms with its buttons and with the wheel, about the pointer', () => {
    const { flush } = openPage();
    press('ArrowRight');
    press('ArrowRight');
    flush();
    const whole = ring();
    el('zoom-in').click();
    flush();
    expect(ring().r).toBeGreaterThan(whole.r);
    el('zoom-fit').click();
    flush();
    expect(ring().r).toBeCloseTo(whole.r);
    const wheel = new WheelEvent('wheel', { deltaY: -300, bubbles: true });
    // happy-dom's wheel event has no place in the window; a browser's has.
    Object.defineProperties(wheel, {
      clientX: { value: whole.x },
      clientY: { value: whole.y },
    });
    el('map').dispatchEvent(wheel);
    flush();
    // Nearer, and the planet under the pointer has stayed under it.
    expect(ring().r).toBeGreaterThan(whole.r * 1.3);
    expect(ring().x).toBeCloseTo(whole.x, 0);
    expect(ring().y).toBeCloseTo(whole.y, 0);
    el('zoom-out').click();
    flush();
    expect(ring().r).toBeLessThan(whole.r * 1.6);
  });

  it('leaves the keys of a field alone', () => {
    openPage();
    press('ArrowRight');
    const field = el('new-task').querySelector('input') ?? undefined;
    expect(press('ArrowRight', field)).toBe(false);
    expect(press('+', field)).toBe(false);
    expect(title()).toBe('Shop');
  });

  it('starts a task in the picked project and messages the picked task', () => {
    const { api } = openPage();
    press('ArrowRight');
    submit('new-task', 'Add a cart');
    expect(api.newTask).toHaveBeenCalledWith({ projectId: 'p1', prompt: 'Add a cart' });
    press('ArrowRight');
    submit('message', 'Use the new form');
    expect(api.sendMessage).toHaveBeenCalledWith('t1', 'Use the new form');
    el('stop').click();
    expect(api.stopAgent).toHaveBeenCalledWith('t1');
    el('finish').click();
    expect(api.finishTask).toHaveBeenCalledWith('t1');
  });

  it('does not send what was typed for one task to the next one picked', () => {
    openPage();
    press('ArrowRight');
    press('ArrowRight');
    const field = el('message').querySelector('input');
    if (!field) throw new Error('no message field');
    field.value = 'For Fix login only';
    press('ArrowRight');
    expect(field.value).toBe('');
  });

  it('says what the app answered when it refuses an action', async () => {
    const { api } = openPage();
    api.sendMessage.mockRejectedValueOnce(new Error('The agent has stopped.'));
    press('ArrowRight');
    press('ArrowRight');
    submit('message', 'Hello');
    await vi.waitFor(() => expect(el('status').textContent).toBe('The agent has stopped.'));
    // Kept in the field, to send again.
    expect(el('message').querySelector('input')?.value).toBe('Hello');
  });

  it('answers a waiting agent over the page, from the details and from its card', () => {
    const question = { kind: 'question', label: 'Approve request' };
    const waiting = (one: (typeof SHOP.tasks)[number]) =>
      one.id === 't1' ? { ...one, status: 'needs-you', attention: question } : one;
    const { api, update, flush } = openPage({ ...SHOP, tasks: SHOP.tasks.map(waiting) });
    const cards = el('attention-list').querySelectorAll<HTMLElement>('.pc-card');
    expect([...cards].map((card) => card.dataset.taskId)).toEqual(['t1']);
    expect(el('attention-count').textContent).toBe('1');
    press('ArrowRight');
    press('ArrowRight');
    flush();
    expect(shown('answer')).toBe(true);
    // One main action: the answer, not the task.
    expect(el('open').classList.contains('pc-button-primary')).toBe(false);
    el('answer').click();
    // The question opens beside the planet, where its ring is.
    const at = ring();
    expect(api.answerTask).toHaveBeenCalledWith('t1', {
      near: {
        left: expect.closeTo(at.x - at.r, 1),
        top: expect.closeTo(at.y - at.r, 1),
        width: expect.closeTo(at.r * 2, 1),
        height: expect.closeTo(at.r * 2, 1),
      },
    });
    el('attention-list').querySelector<HTMLButtonElement>('.pc-card-action')?.click();
    expect(api.answerTask).toHaveBeenCalledTimes(2);

    // Answered: the list goes, and the task is back to being opened.
    update(SHOP);
    expect(shown('attention')).toBe(false);
    expect(shown('answer')).toBe(false);
    expect(el('open').classList.contains('pc-button-primary')).toBe(true);
  });

  it('rings the planet of the card the mouse is on', () => {
    const waiting = { ...SHOP.tasks[1], status: 'needs-you' };
    const { flush } = openPage({ ...SHOP, tasks: [SHOP.tasks[0], waiting] });
    expect(shown('lit')).toBe(false);
    const card = el('attention-list').querySelector('.pc-card');
    card?.dispatchEvent(new Event('pointerover', { bubbles: true }));
    flush();
    expect(shown('lit')).toBe(true);
    el('attention').dispatchEvent(new Event('pointerleave'));
    flush();
    expect(shown('lit')).toBe(false);
  });

  it('explains its signs by shape and light, since a planet wears its project’s colour', () => {
    openPage();
    const legend = el('legend').textContent ?? '';
    for (const sign of ['wake: working', 'beam: needs you', 'ring: done', 'embers: failed'])
      expect(legend).toContain(sign);
  });

  it('keeps drawing while something is being worked on, and rests when nothing is', () => {
    const working = openPage(SHOP, true);
    working.flush(1000);
    working.flush(1400);
    expect(working.frames.length).toBe(1);
    cleanup();

    const calm = openPage(CALM, true);
    // The camera's glide and the planets growing in take a moment; then nothing is asked for.
    for (let time = 1000; time <= 3000; time += 100) calm.flush(time);
    expect(calm.frames.length).toBe(0);
  });

  it('carries a working planet round its sun, and holds it still while it is picked', () => {
    const { flush } = openPage(SHOP, true);
    const places: { x: number; y: number }[] = [];
    const name = () =>
      [...el('labels').querySelectorAll<HTMLElement>('.label')].find(
        (label) => label.textContent === 'Fix login',
      )?.style.transform;
    for (let time = 1000; time <= 2000; time += 100) flush(time);
    const before = name();
    for (let time = 2100; time <= 6000; time += 100) flush(time);
    expect(name()).not.toBe(before);

    press('ArrowRight');
    press('ArrowRight');
    for (let time = 6100; time <= 7000; time += 100) flush(time);
    places.push(ring());
    for (let time = 7100; time <= 9000; time += 100) flush(time);
    places.push(ring());
    expect(places[1].x).toBeCloseTo(places[0].x);
    expect(places[1].y).toBeCloseTo(places[0].y);
  });
});
