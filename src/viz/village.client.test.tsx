import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import village from './village.html?raw';
import { VIZ_UI_KIT } from '../../electron/shared/viz-ui-kit';

const parsed = new DOMParser().parseFromString(village, 'text/html');
const script = parsed.querySelector('script')?.textContent ?? '';
parsed.querySelector('script')?.remove();

const task = (id: string, more: Record<string, unknown> = {}) => ({
  id,
  name: id,
  projectId: 'p1',
  status: 'idle',
  agents: [],
  ...more,
});

const SHOP = {
  version: 1,
  projects: [
    { id: 'p1', name: 'Shop', color: '#ffd27a' },
    { id: 'p2', name: 'Blog', color: '#7aa2ff' },
  ],
  tasks: [
    task('Fix login', { id: 't1', status: 'working' }),
    task('Login tests', { id: 't1a', parentId: 't1' }),
    task('Add tests', { id: 't2' }),
  ],
};

// Nothing is drawn here: every call on the canvas is taken and answered with the pen
// itself. Only where the village is drawn, the colours it paints in and what is written
// are kept.
const scale = vi.fn();
const translate = vi.fn();
const fillText = vi.fn();
// The outlines drawn, each with how opaque the pen was: a picked house's is the one at 0.9.
const outlines: { args: number[]; alpha: number }[] = [];
let alpha = 1;
const paints = new Set<unknown>();
// How deep in save() the drawing is: the river, the mill or a name moves the pen on its own.
let saved = 0;
const answers: Record<string | symbol, unknown> = {
  measureText: () => ({ width: 50 }),
  save: () => saved++,
  restore: () => saved--,
  scale,
  translate: (x: number, y: number) => translate(x, y, saved),
  fillText,
  roundRect: (...args: number[]) => outlines.push({ args, alpha }),
};
const pen: unknown = new Proxy(() => pen, {
  get: (_, key) => answers[key] ?? (() => pen),
  set: (_, key, value) => {
    if (key === 'fillStyle') paints.add(value);
    if (key === 'globalAlpha') alpha = Number(value);
    return true;
  },
});

const el = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as unknown as T;
const shown = (id: string) => getComputedStyle(el(id)).display !== 'none';
const title = () => (shown('panel') ? el('title').textContent : null);
const leads = (id: string) => el(id).classList.contains('pc-button-primary');

let cleanup = () => {};
afterEach(() => cleanup());

/** Runs the page as the frame does: its markup and styles in the document, then its script. */
function openPage(data: unknown = SHOP, motion = false, width = 800, height = 600) {
  document.head.innerHTML = parsed.head.innerHTML;
  document.body.innerHTML = parsed.body.innerHTML;
  saved = 0;
  // happy-dom lays nothing out; the village needs a size to fit itself into.
  Object.defineProperties(el('village'), {
    clientWidth: { get: () => width },
    clientHeight: { get: () => height },
  });
  const frames: FrameRequestCallback[] = [];
  const flush = (time = performance.now()) =>
    frames.splice(0).forEach((callback) => callback(time));
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
  // Reduced motion unless asked: nothing glides or grows, so one frame settles everything.
  vi.stubGlobal('matchMedia', () => ({ matches: !motion }));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(pen as never);
  let push: (next: unknown) => void = () => {};
  let latest: { projects?: unknown[] } = {};
  const openTask = vi.fn(async () => undefined);
  // The app's own cards, as the frame builds them.
  const kit = new Function(`return ${VIZ_UI_KIT}`)() as (deps: unknown) => { ui: unknown };
  const api = {
    onData: (listener: (next: unknown) => void) =>
      (push = (next) => listener((latest = next as typeof latest))),
    openTask,
    finishTask: vi.fn(async () => undefined),
    stopAgent: vi.fn(async () => undefined),
    sendMessage: vi.fn(async () => undefined),
    newTask: vi.fn(async () => ({ taskId: 'new' })),
    openNewTask: vi.fn(async () => undefined),
    ui: kit({ openTask, projects: () => latest.projects ?? [] }).ui,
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
  return { api, update, flush, pending: () => frames.length };
}

/** Presses a key on the village, or on the element given; says whether the page kept the press. */
function press(key: string, target: HTMLElement = el('village')): boolean {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

function mouse(type: string, x: number, y: number) {
  el('village').dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, bubbles: true }));
}

/** Clicks a point of the window and says what that picked: the task it opened, else the details'
 *  title. A task's name is its id here. */
function click(x: number, y: number) {
  const app = (window as unknown as { parallelCode: { openTask: Mock<(id: string) => unknown> } })
    .parallelCode;
  app.openTask.mockClear();
  mouse('pointerdown', x, y);
  mouse('pointerup', x, y);
  return app.openTask.mock.lastCall?.[0] ?? title();
}

/** Where the houses stand and where the village starts, in the window, as last drawn. */
function ground(update: (next: unknown) => void, data: unknown) {
  translate.mockClear();
  update(data);
  // The village as a whole is moved into place outside any save(); its parts within one.
  const whole = translate.mock.calls.find(([, , depth]) => depth === 0);
  if (!whole) throw new Error('no village was drawn');
  return { x: Number(whole[0]), y: Number(whole[1]) };
}

/** The outline round what is picked, where it was drawn in the window (the page sets its own scale). */
function pickedOutline() {
  const drawn = outlines.findLast((outline) => outline.alpha === 0.9);
  const [x, y, w] = drawn?.args ?? [];
  const [shiftX, shiftY] = translate.mock.calls.find(([, , depth]) => depth === 0) ?? [];
  const zoom = Number(scale.mock.lastCall?.[0]);
  return {
    left: shiftX + x * zoom,
    top: shiftY + y * zoom,
    right: shiftX + (x + w) * zoom,
  };
}

/** Where the details are, as the page placed them. */
const panelAt = () => ({
  left: parseFloat(el('panel').style.left),
  top: parseFloat(el('panel').style.top),
});

function submit(formId: string, text: string) {
  const form = el<HTMLFormElement>(formId);
  const input = form.querySelector('input');
  if (!input) throw new Error(`${formId} has no field`);
  input.value = text;
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

describe('the built-in Village page', () => {
  it('steps along the village with the arrow keys: a hamlet, its houses, the next hamlet', () => {
    openPage();
    expect(title()).toBeNull();
    const order = SHOP.tasks.length + SHOP.projects.length;
    const seen = Array.from({ length: order + 1 }, () => (press('ArrowRight'), title()));
    // A subtask is a smaller house right after its parent's; an empty project is a hamlet too.
    expect(seen).toEqual(['Shop', 'Fix login', 'Login tests', 'Add tests', 'Blog', 'Shop']);
    press('ArrowLeft');
    expect(title()).toBe('Blog');
  });

  it('starts at the far end when stepping backwards with nothing picked', () => {
    openPage();
    press('ArrowUp');
    expect(title()).toBe('Blog');
  });

  it('picks a project by its sign under the road', () => {
    const { update } = openPage();
    const { x, y: street } = ground(update, SHOP);
    // Straight down from where the first hamlet begins, short of its first house.
    const below = Array.from({ length: 150 }, (_, depth) => click(x + 5, street + depth));
    expect(below).toContain('Shop');
  });

  it('offers a project the new-task field, and a task its own actions', () => {
    const { api } = openPage();
    press('ArrowRight');
    expect([shown('new-task'), shown('task-actions'), shown('draft')]).toEqual([true, false, true]);
    submit('new-task', 'Add a cart');
    expect(api.newTask).toHaveBeenCalledWith({ projectId: 'p1', prompt: 'Add a cart' });
    (el('new-task').querySelector('input') as HTMLInputElement).value = 'Add a cart';
    el('draft').click();
    expect(api.openNewTask).toHaveBeenCalledWith({ projectId: 'p1', prompt: 'Add a cart' });

    press('ArrowRight');
    expect([shown('new-task'), shown('task-actions'), shown('draft')]).toEqual([
      false,
      true,
      false,
    ]);
    // Fix login is working, so it can be stopped; its subtask is idle.
    expect(shown('stop')).toBe(true);
    el('open').click();
    expect(api.openTask).toHaveBeenCalledWith('t1');
    submit('message', 'Use the new form');
    expect(api.sendMessage).toHaveBeenCalledWith('t1', 'Use the new form');
    el('stop').click();
    expect(api.stopAgent).toHaveBeenCalledWith('t1');
    press('ArrowRight');
    expect(shown('stop')).toBe(false);
  });

  it('makes Finish the leading action for a house whose work is done, and Open for any other', () => {
    const done = task('Ship it', { id: 't3', status: 'done' });
    const { api } = openPage({ ...SHOP, tasks: [done, ...SHOP.tasks] });
    press('ArrowRight');
    press('ArrowRight');
    expect(title()).toBe('Ship it');
    expect([leads('finish'), leads('open')]).toEqual([true, false]);
    el('finish').click();
    expect(api.finishTask).toHaveBeenCalledWith('t3');
    press('ArrowRight');
    expect(title()).toBe('Fix login');
    expect([leads('finish'), leads('open')]).toEqual([false, true]);
  });

  it('closes the details on Escape and leaves the next press to the view', () => {
    openPage();
    press('ArrowRight');
    // Kept: the frame closes the view on an Escape press the page did not keep.
    expect(press('Escape')).toBe(true);
    expect(title()).toBeNull();
    expect(press('Escape')).toBe(false);
  });

  it('leaves the keys of a field alone', () => {
    openPage();
    press('ArrowRight');
    const field = el('new-task').querySelector('input') ?? undefined;
    expect(press('ArrowRight', field)).toBe(false);
    expect(title()).toBe('Shop');
  });

  it('drops a half-typed message when another task is picked, so it cannot reach the wrong agent', () => {
    openPage();
    press('ArrowRight');
    press('ArrowRight');
    const field = el('message').querySelector('input') as HTMLInputElement;
    field.value = 'Use the new form';
    press('ArrowRight');
    expect(title()).toBe('Login tests');
    expect(field.value).toBe('');
  });

  it('lists what needs you as the app’s task cards, which open the task', () => {
    const asking = task('Pick a font', { id: 't3', status: 'needs-you' });
    const { api, update } = openPage({ ...SHOP, tasks: [...SHOP.tasks, asking] });
    const cards = el('attention-list').querySelectorAll<HTMLElement>('.pc-card');
    expect([...cards].map((card) => card.dataset.taskId)).toEqual(['t3']);
    cards[0]?.querySelector<HTMLButtonElement>('.pc-card-action')?.click();
    expect(api.openTask).toHaveBeenCalledWith('t3');
    update(SHOP);
    // Unseen, but keeping its box: the village's room beside it does not change.
    expect(getComputedStyle(el('attention')).visibility).toBe('hidden');
    expect(shown('attention')).toBe(true);
  });

  it('lines the art up with the screen pixels, also on a screen scaled by 125%', () => {
    vi.stubGlobal('devicePixelRatio', 1.25);
    const { update } = openPage();
    // Each pixel of the art is a whole number of screen pixels, so it must start on one too:
    // else every edge is smoothed over and the art goes soft.
    const { x, y } = ground(update, SHOP);
    expect(x * 1.25).toBeCloseTo(Math.round(x * 1.25), 9);
    expect(y * 1.25).toBeCloseTo(Math.round(y * 1.25), 9);
  });

  it('keeps the village where it is when the list of what needs you comes and goes', () => {
    // Add tests stops to ask something: the same houses, one more card in the list.
    const tasks = SHOP.tasks.map((one) =>
      one.id === 't2' ? { ...one, status: 'needs-you' } : one,
    );
    const { update } = openPage();
    // happy-dom lays nothing out: the list stands where its styles put it, empty or not.
    const box = new DOMRect(12, 12, 306, 120);
    vi.spyOn(el('attention'), 'getBoundingClientRect').mockReturnValue(box);
    const before = ground(update, SHOP);
    expect(ground(update, { ...SHOP, tasks })).toEqual(before);
    expect(el('attention').hidden).toBe(false);
    expect(ground(update, SHOP)).toEqual(before);
  });

  it('builds a bigger house the more lines its branch changed: tent, hut, cottage, farmhouse, town house', () => {
    const lines = (added: number, removed = 0) => ({ lines: { added, removed } });
    const tasks = [
      task('none'),
      // A page's data is documented for anyone to send: odd numbers count as none.
      task('odd', { lines: { added: -5, removed: Number.NaN } }),
      task('1', lines(1)),
      task('49', lines(40, 9)),
      task('50', lines(50)),
      task('499', lines(499)),
      task('500', lines(500)),
      task('2999', lines(2999)),
      task('3000', lines(3000)),
      task('10000', lines(9000, 1000)),
    ];
    const data = { ...SHOP, projects: [SHOP.projects[0]], tasks };
    // Wide enough for all ten side by side.
    const { update } = openPage(data, false, 1400);
    const { y: street } = ground(update, data);
    // Where each house stands, from clicks along the foot of the houses.
    const spans = new Map<string, number[]>();
    for (let x = 0; x < 1400; x++) {
      const name = click(x, street - 2);
      if (name) spans.set(name, [...(spans.get(name) ?? []), x]);
    }
    // How high each one reaches, from clicks straight up from its middle.
    const top = (name: string) => {
      const xs = spans.get(name) ?? [];
      const middle = (Math.min(...xs) + Math.max(...xs)) / 2;
      let y = street - 2;
      while (y > 0 && click(middle, y - 1) === name) y--;
      return street - y;
    };
    const [none, odd, one, hut, cottage, bigCottage, farmhouse, bigFarmhouse, townHouse, more] =
      tasks.map(({ name }) => top(name));
    expect(odd).toBe(none);
    // The tent while nothing is committed, a hut up to 49 lines, a cottage from 50 (of
    // two kinds, by the task), a farmhouse from 500 and a town house from 3000, the
    // largest there is.
    expect(one).toBeGreaterThan(none);
    expect(hut).toBe(one);
    expect(cottage).toBeGreaterThan(hut);
    expect(bigCottage).toBeGreaterThan(hut);
    expect(farmhouse).toBeGreaterThan(Math.max(cottage, bigCottage));
    expect(bigFarmhouse).toBe(farmhouse);
    expect(townHouse).toBeGreaterThan(bigFarmhouse);
    expect(more).toBe(townHouse);
    // The details say how much, and nothing while nothing is known.
    press('ArrowRight');
    press('ArrowRight');
    expect([title(), el('facts').textContent]).toEqual(['none', 'idle']);
    press('ArrowRight');
    press('ArrowRight');
    press('ArrowRight');
    expect(el('facts').textContent).toBe('idle · +40 −9 lines');
  });

  it('lights the windows while someone is home, stacks the hay once the work is in, and asks only where you are needed', () => {
    const cottage = (status: string) => ({
      ...SHOP,
      projects: [SHOP.projects[0]],
      tasks: [
        task('Cottage', {
          status,
          lines: { added: 100, removed: 0 },
          agents: [{ id: 'a1', name: 'Claude', status: 'idle' }],
        }),
      ],
    });
    // The colours that tell a house's state. A question is painted in the app's own
    // needs-you colour, which nothing else in the village uses.
    const marks = { lamplight: '#ffd27e', hay: '#d3a851', embers: '#ef7a6a', question: '#ffb347' };
    const { update } = openPage(cottage('idle'));
    const shows = (status: string) => {
      paints.clear();
      update(cottage(status));
      return Object.entries(marks)
        .filter(([, colour]) => paints.has(colour))
        .map(([mark]) => mark);
    };
    expect(shows('idle')).toEqual([]);
    expect(shows('working')).toEqual(['lamplight']);
    expect(shows('needs-you')).toEqual(['lamplight', 'question']);
    expect(shows('done')).toEqual(['lamplight', 'hay']);
    // A burnt-out shell, dark but for its embers.
    expect(shows('failed')).toEqual(['embers']);
  });

  it('lays the hamlets out in streets under each other when one street is not wide enough', () => {
    const projects = Array.from({ length: 8 }, (_, p) => ({ id: `p${p}`, name: `P${p}` }));
    const tasks = projects.map((project, p) => task(`T${p}`, { projectId: project.id }));
    const data = { version: 1, projects, tasks };
    const { update, flush } = openPage(data, false, 800, 900);
    const outlineOf = (steps: number) => {
      Array.from({ length: steps }, () => press('ArrowRight'));
      translate.mockClear();
      outlines.length = 0;
      flush();
      return pickedOutline();
    };
    press('ArrowRight'); // P0
    const first = outlineOf(1);
    expect(title()).toBe('T0');
    const last = outlineOf(14);
    expect(title()).toBe('T7');
    // Further down the window, and both in it: the whole village shows at once.
    expect(last.top).toBeGreaterThan(first.top + 100);
    expect(last.top).toBeLessThan(900);
    const still = ground(update, data);
    el('village').dispatchEvent(new WheelEvent('wheel', { deltaY: 300, cancelable: true }));
    flush();
    expect(ground(update, data)).toEqual(still);
  });

  it('draws a small village bigger, to fill the window', () => {
    const projects = Array.from({ length: 8 }, (_, p) => ({ id: `p${p}`, name: `P${p}` }));
    const tasks = projects.flatMap((project, p) =>
      [0, 1, 2].map((n) => task(`T${p}.${n}`, { id: `t${p}.${n}`, projectId: project.id })),
    );
    const { update, flush } = openPage({ version: 1, projects, tasks }, false, 2142, 1031);
    const houseWidth = () => {
      press('ArrowRight'); // the first hamlet
      press('ArrowRight'); // its first house
      outlines.length = 0;
      flush();
      const { left, right } = pickedOutline();
      return right - left;
    };
    const crowded = houseWidth();
    // Down to one house: the window has room to spare, so the house is drawn larger.
    update({ version: 1, projects: projects.slice(0, 1), tasks: tasks.slice(0, 1) });
    press('Escape');
    expect(houseWidth()).toBeGreaterThan(crowded * 1.5);
  });

  it('keeps a task with many subtasks inside the window, even when drawn large', () => {
    const subtasks = Array.from({ length: 9 }, (_, n) =>
      task(`Sub ${n}`, { id: `s${n}`, parentId: 't1' }),
    );
    const data = {
      version: 1,
      projects: [{ id: 'p1', name: 'Shop' }],
      tasks: [task('Big', { id: 't1' }), ...subtasks],
    };
    const { flush } = openPage(data, false, 1000, 800);
    press('ArrowLeft'); // round to the last house
    outlines.length = 0;
    flush();
    expect(title()).toBe('Sub 8');
    expect(pickedOutline().right).toBeLessThanOrEqual(1000);
  });

  it('goes on with a long hamlet in the next street, under a sign of its own', () => {
    const tasks = Array.from({ length: 12 }, (_, n) => task(`Long ${n}`, { id: `l${n}` }));
    const data = { version: 1, projects: [{ id: 'p1', name: 'Shop' }], tasks };
    const { update, flush } = openPage(data, false, 800, 900);
    fillText.mockClear();
    update(data);
    const written = fillText.mock.calls.map(([text]) => String(text));
    expect(written).toContain('Shop');
    expect(written).toContain('Shop (continued)');
    // One stop per hamlet: from the last house the arrow keys go round to its start.
    press('ArrowLeft');
    expect(title()).toBe('Long 11');
    press('ArrowRight');
    expect(title()).toBe('Shop');
    // The houses after the break stand on a street further down.
    const outlineOf = () => {
      translate.mockClear();
      outlines.length = 0;
      flush();
      return pickedOutline();
    };
    press('ArrowRight');
    const first = outlineOf().top;
    press('ArrowLeft');
    press('ArrowLeft');
    expect(title()).toBe('Long 11');
    expect(outlineOf().top).toBeGreaterThan(first + 100);
  });

  it('walks down a village taller than the window, and to a house picked by keyboard', () => {
    const projects = Array.from({ length: 30 }, (_, p) => ({ id: `p${p}`, name: `P${p}` }));
    const tasks = projects.map((project, p) => task(`T${p}`, { projectId: project.id }));
    const data = { version: 1, projects, tasks };
    const { update, flush } = openPage(data);
    const start = ground(update, data);
    el('village').dispatchEvent(new WheelEvent('wheel', { deltaY: 300, cancelable: true }));
    flush();
    const walked = ground(update, data);
    expect(walked.y).toBeLessThan(start.y);
    expect(walked.x).toBe(start.x);
    // Back to the far end of the village: the last house comes into sight.
    press('ArrowLeft');
    expect(title()).toBe('T29');
    translate.mockClear();
    outlines.length = 0;
    flush();
    expect(ground(update, data).y).toBeLessThan(walked.y);
    const { left, top, right } = pickedOutline();
    expect(top).toBeGreaterThan(0);
    expect(top).toBeLessThan(600);
    press('Escape');
    expect(click((left + right) / 2, top + 10)).toBe('T29');

    // A village that fits stays where it is.
    const small = ground(update, SHOP);
    el('village').dispatchEvent(new WheelEvent('wheel', { deltaY: 300, cancelable: true }));
    flush();
    expect(ground(update, SHOP)).toEqual(small);
  });

  it('shows the details beside the picked house, and keeps them there as the village moves', () => {
    const projects = Array.from({ length: 30 }, (_, p) => ({ id: `p${p}`, name: `P${p}` }));
    const tasks = projects.map((project, p) => task(`T${p}`, { projectId: project.id }));
    const data = { version: 1, projects, tasks };
    const { update, flush } = openPage(data);
    press('ArrowRight');
    press('ArrowRight');
    expect(title()).toBe('T0');
    translate.mockClear();
    outlines.length = 0;
    flush();
    // happy-dom gives the details no size: right of the outline, 8px clear, level with its top.
    const before = pickedOutline();
    expect(panelAt().left).toBeCloseTo(before.right + 8);
    expect(panelAt().top).toBeCloseTo(Math.max(12, before.top));
    // Walking down moves the house up; the details go with it.
    translate.mockClear();
    outlines.length = 0;
    el('village').dispatchEvent(new WheelEvent('wheel', { deltaY: 60, cancelable: true }));
    flush();
    const after = pickedOutline();
    expect(after.top).toBeLessThan(before.top);
    expect(panelAt().left).toBeCloseTo(after.right + 8);
    expect(panelAt().top).toBeCloseTo(Math.max(12, after.top));
    update(data);
  });

  it('draws only while something moves', () => {
    const calm = { ...SHOP, tasks: SHOP.tasks.map((one) => ({ ...one, status: 'idle' })) };
    const { update, pending } = openPage(calm, true);
    expect(pending()).toBe(0);
    update(SHOP);
    // Fix login is working: its chimney smokes and its villagers walk.
    expect(pending()).toBe(1);
    update(calm);
    expect(pending()).toBe(0);
    // Add tests stops to ask something: its speech bubble bobs.
    const tasks = calm.tasks.map((one) =>
      one.id === 't2' ? { ...one, status: 'needs-you' } : one,
    );
    update({ ...calm, tasks });
    expect(pending()).toBe(1);
  });

  it('builds a new house in about 200ms, also when the village had been still', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000);
    const { update, flush, pending } = openPage({ ...SHOP, tasks: [] }, true);
    // A quiet minute later, a task arrives.
    now.mockReturnValue(61_000);
    update({ ...SHOP, tasks: [task('New', { lines: { added: 3000, removed: 0 } })] });
    let frames = 1;
    for (let time = 61_016; pending() && frames < 60; time += 16, frames++) flush(time);
    // At 60 frames a second, within the 120–200ms the app gives anything that appears.
    expect(frames * 16).toBeGreaterThanOrEqual(120);
    expect(frames * 16).toBeLessThanOrEqual(200);
  });

  it('draws every state, subtasks and villagers, and closes every save() it opens', () => {
    const agents = ['working', 'idle', 'exited'].map((status, n) => ({
      id: `a${n}`,
      name: `A${n}`,
      status,
    }));
    const states = ['idle', 'working', 'needs-you', 'done', 'failed'];
    // Each state as a tent and as a house: a tent has a campfire, a house a chimney.
    const tasks = states.flatMap((status, n) => [
      task(`T${n}`, { status, agents, lines: { added: n * 900, removed: 0 } }),
      task(`R${n}`, { status, agents }),
    ]);
    const subtasks = states.map((status, n) =>
      task(`S${n}`, { status, agents, parentId: `T${n}`, lines: { added: 20, removed: 0 } }),
    );
    openPage({ ...SHOP, tasks: [...tasks, ...subtasks] }, true);
    // A save() left open every frame would pile up for as long as the view is open.
    expect(saved).toBe(0);
  });

  it('draws again after a frame that failed', () => {
    const { update } = openPage();
    scale.mockImplementationOnce(() => {
      throw new Error('no pen');
    });
    expect(() => update(SHOP)).toThrow('no pen');
    scale.mockClear();
    update(SHOP);
    expect(scale).toHaveBeenCalled();
  });

  it('names every state in its key, each after a small picture of it', () => {
    openPage();
    const key = [...el('legend').childNodes].map((node) =>
      node.nodeName === 'CANVAS' ? 'picture' : node.textContent,
    );
    expect(key).toEqual(
      ['idle', 'working', 'needs you', 'done', 'failed'].flatMap((state) => ['picture', state]),
    );
  });

  it('says so when there is nothing to show, or nothing open in a project', () => {
    fillText.mockClear();
    const { update } = openPage({ version: 1, projects: [], tasks: [] });
    const texts = fillText.mock.calls.map(([text]) => String(text));
    expect(texts.some((text) => text.startsWith('No projects yet.'))).toBe(true);
    update({ ...SHOP, tasks: [] });
    press('ArrowRight');
    expect(el('facts').textContent).toBe('No open tasks');
  });
});
