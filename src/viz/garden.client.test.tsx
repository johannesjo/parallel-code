import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import garden from './garden.html?raw';
import { VIZ_UI_KIT } from '../../electron/shared/viz-ui-kit';

const parsed = new DOMParser().parseFromString(garden, 'text/html');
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
// itself. Only where the garden is drawn and what is written are kept, to read back.
const scale = vi.fn();
const translate = vi.fn();
const fillText = vi.fn();
const roundRect = vi.fn();
// How deep in save() the drawing is: a leaf, a flower or a name moves the pen on its own.
let saved = 0;
const answers: Record<string | symbol, unknown> = {
  measureText: () => ({ width: 50 }),
  save: () => saved++,
  restore: () => saved--,
  scale,
  translate: (x: number, y: number) => translate(x, y, saved),
  fillText,
  roundRect,
};
const pen: unknown = new Proxy(() => pen, {
  get: (_, key) => answers[key] ?? (() => pen),
  set: () => true,
});

const el = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as unknown as T;
const shown = (id: string) => getComputedStyle(el(id)).display !== 'none';
const title = () => (shown('panel') ? el('title').textContent : null);
const leads = (id: string) => el(id).classList.contains('pc-button-primary');

let cleanup = () => {};
afterEach(() => cleanup());

/** Runs the page as the frame does: its markup and styles in the document, then its script. */
function openPage(data: unknown = SHOP, motion = false) {
  document.head.innerHTML = parsed.head.innerHTML;
  document.body.innerHTML = parsed.body.innerHTML;
  saved = 0;
  // happy-dom lays nothing out; the garden needs a size to fit itself into.
  Object.defineProperties(el('garden'), {
    clientWidth: { get: () => 800 },
    clientHeight: { get: () => 600 },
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

/** Presses a key on the garden, or on the element given; says whether the page kept the press. */
function press(key: string, target: HTMLElement = el('garden')): boolean {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

function mouse(type: string, x: number, y: number) {
  el('garden').dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, bubbles: true }));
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

/** Where the ground runs and where the garden starts on it, in the window, as last drawn. */
function ground(update: (next: unknown) => void, data: unknown) {
  translate.mockClear();
  update(data);
  // The garden as a whole is moved into place outside any save(); its parts within one.
  const whole = translate.mock.calls.find(([, , depth]) => depth === 0);
  if (!whole) throw new Error('no garden was drawn');
  return { x: Number(whole[0]), y: Number(whole[1]) };
}

/** The outline round what is picked, as the last frame drew it, where it is in the window. */
function pickedBox() {
  const [x, y, w] = roundRect.mock.lastCall ?? [];
  const [shiftX, shiftY] = translate.mock.calls.findLast(([, , depth]) => depth === 0) ?? [];
  const [zoom] = scale.mock.lastCall ?? [];
  return {
    left: shiftX + x * zoom,
    right: shiftX + (x + w) * zoom,
    top: shiftY + y * zoom,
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

describe('the built-in Garden page', () => {
  it('steps along the garden with the arrow keys: a bed, its plants, the next bed', () => {
    openPage();
    expect(title()).toBeNull();
    const order = SHOP.tasks.length + SHOP.projects.length;
    const seen = Array.from({ length: order + 1 }, () => (press('ArrowRight'), title()));
    // A subtask is a seedling potted right after its parent; an empty project is a bed too.
    expect(seen).toEqual(['Shop', 'Fix login', 'Login tests', 'Add tests', 'Blog', 'Shop']);
    press('ArrowLeft');
    expect(title()).toBe('Blog');
  });

  it('starts at the far end when stepping backwards with nothing picked', () => {
    openPage();
    press('ArrowUp');
    expect(title()).toBe('Blog');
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
    // Fix login is working, so it can be stopped; its seedling is idle.
    expect(shown('stop')).toBe(true);
    el('open').click();
    expect(api.openTask).toHaveBeenCalledWith('t1');
    submit('message', 'Use the new form');
    expect(api.sendMessage).toHaveBeenCalledWith('t1', 'Use the new form');
    press('ArrowRight');
    expect(shown('stop')).toBe(false);
  });

  it('makes Finish the leading action for a plant in bloom, and Open for any other', () => {
    const bloom = task('Ship it', { id: 't3', status: 'done' });
    const { api } = openPage({ ...SHOP, tasks: [bloom, ...SHOP.tasks] });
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
    // Unseen, but keeping its box: the garden's room beside it does not change.
    expect(getComputedStyle(el('attention')).visibility).toBe('hidden');
    expect(shown('attention')).toBe(true);
  });

  it('keeps the garden where it is when the list of what needs you comes and goes', () => {
    // Add tests stops to ask something: the same plants, one more card in the list.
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

  it('shows the details beside the picked plant, and moves them with the view', () => {
    const projects = Array.from({ length: 30 }, (_, p) => ({ id: `p${p}`, name: `P${p}` }));
    const tasks = projects.map((project, p) => task(`T${p}`, { projectId: project.id }));
    const { flush } = openPage({ version: 1, projects, tasks });
    press('ArrowLeft');
    expect(title()).toBe('T29');
    for (const deltaY of [0, -100, 300]) {
      el('garden').dispatchEvent(new WheelEvent('wheel', { deltaY, cancelable: true }));
      roundRect.mockClear();
      scale.mockClear();
      translate.mockClear();
      flush();
      // happy-dom gives the details no size: right of the plant, 8px clear, level with its top.
      const plant = pickedBox();
      expect(panelAt().left).toBeCloseTo(plant.right + 8);
      expect(panelAt().top).toBeCloseTo(Math.max(12, plant.top));
    }
  });

  it('grows a plant taller with the lines its branch changed, up to 3000', () => {
    const tasks = [
      task('none'),
      // A page's data is documented for anyone to send: odd numbers count as none.
      task('odd', { lines: { added: -5, removed: Number.NaN } }),
      task('middle', { lines: { added: 40, removed: 14 } }),
      task('full', { lines: { added: 3000, removed: 0 } }),
      task('more', { lines: { added: 9000, removed: 1000 } }),
    ];
    const data = { ...SHOP, projects: [SHOP.projects[0]], tasks };
    const { update } = openPage(data);
    const { y: soil } = ground(update, data);
    // Where each plant stands, from clicks along the foot of the plants.
    const spans = new Map<string, number[]>();
    for (let x = 0; x < 800; x++) {
      const name = click(x, soil - 2);
      if (name) spans.set(name, [...(spans.get(name) ?? []), x]);
    }
    // How high each one reaches, from clicks straight up from its middle.
    const top = (name: string) => {
      const xs = spans.get(name) ?? [];
      const middle = (Math.min(...xs) + Math.max(...xs)) / 2;
      let y = soil - 2;
      while (y > 0 && click(middle, y - 1) === name) y--;
      return soil - y;
    };
    const [none, odd, middle, full, more] = tasks.map(({ name }) => top(name));
    expect(odd).toBe(none);
    expect(full).toBeGreaterThan(none);
    expect(more).toBe(full);
    // 54 lines sit half way up log10(1 + lines) / log10(3001): log10(55) / log10(3001) = 0.50.
    expect((middle - none) / (full - none)).toBeCloseTo(0.5, 1);
    // The details say how much, and nothing while nothing is known.
    press('ArrowRight');
    press('ArrowRight');
    expect([title(), el('facts').textContent]).toEqual(['none', 'idle']);
    press('ArrowRight');
    press('ArrowRight');
    expect(el('facts').textContent).toBe('idle · +40 −14 lines');
  });

  it('strolls along a garden wider than the window, and to a plant picked by keyboard', () => {
    const projects = Array.from({ length: 30 }, (_, p) => ({ id: `p${p}`, name: `P${p}` }));
    const tasks = projects.map((project, p) => task(`T${p}`, { projectId: project.id }));
    const data = { version: 1, projects, tasks };
    const { update, flush } = openPage(data);
    const start = ground(update, data).x;
    el('garden').dispatchEvent(new WheelEvent('wheel', { deltaY: 300, cancelable: true }));
    flush();
    const strolled = ground(update, data).x;
    expect(strolled).toBeLessThan(start);
    // Back to the far end of the garden: the last plant comes into sight.
    press('ArrowLeft');
    expect(title()).toBe('T29');
    flush();
    const { x, y: soil } = ground(update, data);
    expect(x).toBeLessThan(strolled);
    const along = Array.from({ length: 800 }, (_, at) => at);
    expect(along.some((at) => click(at, soil - 2) === 'T29')).toBe(true);

    // A garden that fits stays where it is.
    const small = ground(update, SHOP).x;
    el('garden').dispatchEvent(new WheelEvent('wheel', { deltaY: 300, cancelable: true }));
    flush();
    expect(ground(update, SHOP).x).toBe(small);
  });

  it('draws only while something moves', () => {
    const calm = { ...SHOP, tasks: SHOP.tasks.map((one) => ({ ...one, status: 'idle' })) };
    const { update, pending } = openPage(calm, true);
    expect(pending()).toBe(0);
    update(SHOP);
    // Fix login is working: its stem sways and its bees fly.
    expect(pending()).toBe(1);
    update(calm);
    expect(pending()).toBe(0);
    // Add tests stops to ask something: its lantern breathes.
    const tasks = calm.tasks.map((one) =>
      one.id === 't2' ? { ...one, status: 'needs-you' } : one,
    );
    update({ ...calm, tasks });
    expect(pending()).toBe(1);
  });

  it('grows a new plant in about 200ms, also when the garden had been still', () => {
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

  it('draws every state, seedlings and bees, and puts the pen back as it found it', () => {
    const agents = ['working', 'idle', 'exited'].map((status, n) => ({
      id: `a${n}`,
      name: `A${n}`,
      status,
    }));
    const states = ['idle', 'working', 'needs-you', 'done', 'failed'];
    const tasks = states.map((status, n) =>
      task(`T${n}`, { status, agents, lines: { added: n * 300, removed: 0 } }),
    );
    const seedlings = states.map((status, n) =>
      task(`S${n}`, { status, agents, parentId: `T${n}` }),
    );
    openPage({ ...SHOP, tasks: [...tasks, ...seedlings] }, true);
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
