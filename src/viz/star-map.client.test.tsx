import { afterEach, describe, expect, it, vi } from 'vitest';
import starMap from './star-map.html?raw';
import { VIZ_UI_KIT } from '../../electron/shared/viz-ui-kit';

const parsed = new DOMParser().parseFromString(starMap, 'text/html');
const script = parsed.querySelector('script')?.textContent ?? '';
parsed.querySelector('script')?.remove();

const SHOP = {
  version: 1,
  projects: [{ id: 'p1', name: 'Shop', color: '#ffd27a' }],
  tasks: [
    { id: 't1', name: 'Fix login', projectId: 'p1', status: 'working', agents: [] },
    { id: 't2', name: 'Add tests', projectId: 'p1', status: 'idle', agents: [] },
  ],
};

// Nothing is drawn here: every call on the canvas is taken and answered with the pen
// itself. Only where the map is drawn is kept, to read it back: its shift, its zoom
// and its circles.
const scale = vi.fn();
const translate = vi.fn();
const arc = vi.fn();
const fillText = vi.fn();
const answers: Record<string | symbol, unknown> = {
  measureText: () => ({ width: 50 }),
  scale,
  translate,
  arc,
  fillText,
};
const pen: unknown = new Proxy(() => pen, {
  get: (_, key) => answers[key] ?? (() => pen),
  set: () => true,
});
const zoom = () => Number(scale.mock.lastCall?.[0]);

const el = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as unknown as T;
const shown = (id: string) => getComputedStyle(el(id)).display !== 'none';
const title = () => (shown('panel') ? el('title').textContent : null);

// Nothing in it is working, so with motion on the map moves only when the camera does.
const CALM = { ...SHOP, tasks: [SHOP.tasks[1]] };

let size = { width: 800, height: 600 };
let cleanup = () => {};
afterEach(() => cleanup());

/** Runs the page as the frame does: its markup and styles in the document, then its script. */
function openPage(data: unknown = SHOP, motion = false) {
  document.head.innerHTML = parsed.head.innerHTML;
  document.body.innerHTML = parsed.body.innerHTML;
  // happy-dom lays nothing out; the map needs a size to fit itself into.
  size = { width: 800, height: 600 };
  Object.defineProperties(el('map'), {
    clientWidth: { get: () => size.width },
    clientHeight: { get: () => size.height },
  });
  const frames: FrameRequestCallback[] = [];
  const flush = (time = performance.now()) =>
    frames.splice(0).forEach((callback) => callback(time));
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
  // Reduced motion unless asked: the camera does not glide, so one frame settles everything.
  vi.stubGlobal('matchMedia', () => ({ matches: !motion }));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(pen as never);
  let push: (next: unknown) => void = () => {};
  let latest: { projects?: unknown[] } = {};
  const openTask = vi.fn(async () => undefined);
  // The app's own cards, as the frame builds them.
  const kit = new Function(`return ${VIZ_UI_KIT}`)() as (deps: unknown) => unknown;
  const api = {
    onData: (listener: (next: unknown) => void) =>
      (push = (next) => listener((latest = next as typeof latest))),
    openTask,
    finishTask: vi.fn(async () => undefined),
    stopAgent: vi.fn(async () => undefined),
    sendMessage: vi.fn(async () => undefined),
    newTask: vi.fn(async () => ({ taskId: 'new' })),
    openNewTask: vi.fn(async () => undefined),
    ui: kit({ openTask, projects: () => latest.projects ?? [], css: () => '' }),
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
  return { api, update, flush };
}

/** Presses a key on the map, or on the element given; says whether the page kept the press. */
function press(key: string, target: HTMLElement = el('map')): boolean {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

/** What the mouse does on the map, at a point of the window. */
function mouse(type: string, x: number, y: number) {
  el('map').dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, bubbles: true }));
}

function submit(formId: string, text: string) {
  const form = el<HTMLFormElement>(formId);
  const input = form.querySelector('input');
  if (!input) throw new Error(`${formId} has no field`);
  input.value = text;
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

describe('the built-in Star map page', () => {
  it('steps through suns and planets with the arrow keys, round and round', () => {
    openPage();
    expect(title()).toBeNull();
    press('ArrowRight');
    expect(title()).toBe('Shop');
    press('ArrowDown');
    expect(title()).toBe('Fix login');
    press('ArrowRight');
    expect(title()).toBe('Add tests');
    press('ArrowRight');
    expect(title()).toBe('Shop');
    press('ArrowLeft');
    expect(title()).toBe('Add tests');
    press('ArrowUp');
    expect(title()).toBe('Fix login');
  });

  it('starts at the far end when stepping backwards with nothing picked', () => {
    openPage();
    press('ArrowLeft');
    expect(title()).toBe('Add tests');
  });

  it('offers a project only the new-task field, and a task only its own actions', () => {
    openPage();
    press('ArrowRight');
    expect([shown('new-task'), shown('task-actions')]).toEqual([true, false]);
    press('ArrowRight');
    expect([shown('new-task'), shown('task-actions')]).toEqual([false, true]);
    // Fix login is working, so it can be stopped; Add tests is idle.
    expect(shown('stop')).toBe(true);
    press('ArrowRight');
    expect(shown('stop')).toBe(false);
  });

  it('closes the details on Escape and leaves the next press to the view', () => {
    openPage();
    press('ArrowRight');
    // Kept: the frame closes the view on an Escape press the page did not keep.
    expect(press('Escape')).toBe(true);
    expect(title()).toBeNull();
    expect(press('Escape')).toBe(false);
  });

  it('keeps an Escape pressed in a field of the details, too', () => {
    openPage();
    press('ArrowRight');
    expect(press('Escape', el('new-task').querySelector('input') ?? undefined)).toBe(true);
    expect(title()).toBeNull();
  });

  it('does not keep Escape for a picked task that has since been closed', () => {
    const { update } = openPage();
    press('ArrowRight');
    press('ArrowRight');
    expect(title()).toBe('Fix login');
    update({ ...SHOP, tasks: [SHOP.tasks[1]] });
    expect(title()).toBeNull();
    expect(press('Escape')).toBe(false);
  });

  it('takes the keys wherever focus is in the page, as after tabbing into it', () => {
    openPage();
    press('ArrowRight', document.body);
    expect(title()).toBe('Shop');
  });

  it('zooms with + and -, towards what is picked, and shows everything again on 0', () => {
    const { flush } = openPage();
    const whole = zoom();
    const after = (key: string) => {
      press(key);
      flush();
      return zoom();
    };
    expect(after('+')).toBeGreaterThan(whole);
    expect(after('-')).toBeCloseTo(whole);
    expect(after('-')).toBeLessThan(whole);
    expect(after('0')).toBe(whole);
  });

  it('leaves the keys of a field alone', () => {
    openPage();
    press('ArrowRight');
    const field = el('new-task').querySelector('input') ?? undefined;
    expect(press('ArrowRight', field)).toBe(false);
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
  });

  it('hands what was typed to the app’s New Task panel, for the picked project', () => {
    const { api } = openPage();
    press('ArrowRight');
    (el('new-task').querySelector('input') as HTMLInputElement).value = 'Add a cart';
    el('draft').click();
    expect(api.openNewTask).toHaveBeenCalledWith({ projectId: 'p1', prompt: 'Add a cart' });
    press('ArrowRight');
    expect(shown('draft')).toBe(false);
  });

  it('lists what needs you as the app’s task cards, which open the task', () => {
    const asking = { id: 't3', name: 'Pick a font', projectId: 'p1', status: 'needs-you' };
    const { api, update } = openPage({ ...SHOP, tasks: [...SHOP.tasks, asking] });
    const cards = el('attention-list').querySelectorAll<HTMLElement>('.pc-card');
    expect([...cards].map((card) => card.dataset.taskId)).toEqual(['t3']);
    expect(cards[0]?.querySelector('.pc-card-meta')?.textContent).toBe('Shop');
    cards[0]?.querySelector<HTMLButtonElement>('.pc-card-action')?.click();
    expect(api.openTask).toHaveBeenCalledWith('t3');

    // Unchanged data keeps the same cards, and with them where focus is.
    update({ ...SHOP, tasks: [...SHOP.tasks, asking] });
    expect(el('attention-list').querySelector('.pc-card')).toBe(cards[0]);
    update(SHOP);
    expect(shown('attention')).toBe(false);
  });

  it('drops a half-typed message when another task is picked, so it cannot reach the wrong agent', () => {
    openPage();
    press('ArrowRight');
    press('ArrowRight');
    const field = el('message').querySelector('input') as HTMLInputElement;
    field.value = 'Use the new form';
    press('ArrowRight');
    expect(title()).toBe('Add tests');
    expect(field.value).toBe('');
  });

  it('zooms out, never in, on a map of many projects', () => {
    const projects = Array.from({ length: 40 }, (_, p) => ({ id: `p${p}`, name: `P${p}` }));
    const tasks = projects.flatMap((project) =>
      Array.from({ length: 8 }, (_, t) => ({
        id: `${project.id}t${t}`,
        name: 'Task',
        projectId: project.id,
        status: 'idle',
        agents: [],
      })),
    );
    const { flush } = openPage({ version: 1, projects, tasks });
    const whole = zoom();
    press('-');
    flush();
    expect(zoom()).toBeLessThan(whole);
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

  it('sizes each planet and moon by the lines its branch changed', () => {
    const task = (id: string, lines?: { added: number; removed: number }, parentId?: string) => ({
      id,
      name: id,
      projectId: 'p1',
      status: 'idle',
      agents: [],
      ...(lines ? { lines } : {}),
      ...(parentId ? { parentId } : {}),
    });
    const tasks = [
      task('unknown'),
      task('empty', { added: 0, removed: 0 }),
      task('middle', { added: 40, removed: 14 }),
      task('huge', { added: 9000, removed: 1000 }),
      task('moon', { added: 0, removed: 0 }, 'huge'),
    ];
    const { update } = openPage({ ...SHOP, tasks });
    // One frame's circles only.
    arc.mockClear();
    update({ ...SHOP, tasks });
    // The sun's core is 6 across too: only circles away from the sun's middle are bodies.
    const [sunX, sunY] = arc.mock.calls.find(([, , radius]) => radius === 46) ?? [];
    const bodies = arc.mock.calls.filter(([x, y]) => x !== sunX || y !== sunY);
    const radii = new Set(bodies.map(([, , radius]) => Number(radius)));
    // Unknown and empty are the smallest planet, 6; 3000 lines or more the largest, 14;
    // 54 lines, half way up log10(1 + lines) / log10(3001), sits half way between them.
    // A ball is drawn twice, its colour and then its shading: count places, not circles.
    const smallest = bodies.filter(([, , radius]) => radius === 6).map(([x, y]) => `${x},${y}`);
    expect(new Set(smallest).size).toBe(2);
    expect(radii.has(14)).toBe(true);
    expect([...radii].some((radius) => Math.abs(radius - 10) < 0.05)).toBe(true);
    // A moon runs from 3 to 6: one with nothing changed is the smallest.
    expect(radii.has(3)).toBe(true);
    // The details say how much, and say nothing while it is unknown.
    press('ArrowRight');
    press('ArrowRight');
    expect(el('facts').textContent).toBe('idle');
    // Nothing changed yet says nothing either, as on the task board.
    press('ArrowRight');
    expect([title(), el('facts').textContent]).toEqual(['empty', 'idle']);
    press('ArrowRight');
    expect(el('facts').textContent).toBe('idle · +40 −14 lines');
  });

  it('spaces orbits by what circles there, so neighbours never touch as they travel', () => {
    const big = { added: 3000, removed: 0 };
    const ship = { id: 's', name: 'Codex', status: 'idle' };
    const tasks = [
      { id: 'a', name: 'a', projectId: 'p1', status: 'idle', agents: [] },
      { id: 'b', name: 'b', projectId: 'p1', status: 'idle', agents: [], lines: big },
      { id: 'b1', name: 'b1', projectId: 'p1', parentId: 'b', status: 'idle', agents: [] },
      { id: 'b2', name: 'b2', projectId: 'p1', parentId: 'b', status: 'idle', agents: [ship] },
      { id: 'c', name: 'c', projectId: 'p1', status: 'idle', agents: [] },
    ];
    const { update } = openPage({ ...SHOP, tasks });
    arc.mockClear();
    update({ ...SHOP, tasks });
    const [sunX, sunY] = arc.mock.calls.find(([, , radius]) => radius === 46) ?? [];
    const rings = arc.mock.calls
      .filter(([x, y, radius]) => x === sunX && y === sunY && radius > 46)
      .map(([, , radius]) => radius);
    // A small planet takes 15 either side of its orbit: radius 6, ships 7 out and 2 wide.
    // The big one takes 45: radius 14, its second moon 10 + 9 out, 3 wide with nothing
    // changed, and that moon's own ship 9 past it. 4 more between neighbours, and the
    // first orbit 64 out as before.
    expect([...new Set(rings)]).toEqual([64, 64 + 15 + 45 + 4, 64 + 15 + 45 + 4 + 45 + 15 + 4]);
  });

  it('writes a name where no planet or moon is', () => {
    const moon = (id: string) => ({ id, name: id, projectId: 'p1', parentId: 'hub' });
    const tasks = [
      { id: 'hub', name: 'Hub', projectId: 'p1', status: 'needs-you', agents: [] },
      ...['m1', 'm2', 'm3', 'm4', 'm5'].map(moon),
    ].map((task) => ({ status: 'idle', agents: [], ...task }));
    const { update } = openPage({ ...SHOP, tasks });
    arc.mockClear();
    fillText.mockClear();
    update({ ...SHOP, tasks });
    const [shiftX, shiftY] = translate.mock.lastCall ?? [];
    const [sunX, sunY] = arc.mock.calls.find(([, , radius]) => radius === 46) ?? [];
    // Planets and moons, on screen: rings are wider, ships smaller, and the sun is left out.
    const balls = arc.mock.calls
      .filter(([x, y, r]) => r >= 3 && r <= 14 && (x !== sunX || y !== sunY))
      .map(([x, y, r]) => [shiftX + x * zoom(), shiftY + y * zoom(), r * zoom()]);
    const [, x, y] = fillText.mock.calls.find(([text]) => text === 'Hub') ?? [];
    // The name's box: half the measured width and 3 more across, 8 up and down.
    const nearX = (cx: number) => Math.min(Math.max(cx, x - 28), x + 28);
    const nearY = (cy: number) => Math.min(Math.max(cy, y - 8), y + 8);
    const covered = balls.filter(([cx, cy, r]) => Math.hypot(nearX(cx) - cx, nearY(cy) - cy) < r);
    expect(x).toEqual(expect.any(Number));
    expect(balls.length).toBeGreaterThan(0);
    expect(covered).toEqual([]);
  });

  it('picks the planet that is clicked from far away, not the moon beside it', () => {
    const BIG = { added: 3000, removed: 0 };
    const tasks = [
      // The largest a planet gets, which no other circle on this map is.
      { id: 't1', name: 'Parent', projectId: 'p1', status: 'idle', agents: [], lines: BIG },
      { id: 't2', name: 'Child', projectId: 'p1', parentId: 't1', status: 'idle', agents: [] },
    ];
    const { flush } = openPage({ ...SHOP, tasks });
    // Far enough out that a click on the planet reaches its moon as well.
    for (let presses = 0; presses < 6; presses++) press('-');
    flush();
    const [shiftX, shiftY] = translate.mock.lastCall ?? [];
    const [x, y] = arc.mock.calls.filter(([, , radius]) => radius === 14).at(-1) ?? [];
    mouse('pointerdown', shiftX + x * zoom(), shiftY + y * zoom());
    mouse('pointerup', shiftX + x * zoom(), shiftY + y * zoom());
    expect(title()).toBe('Parent');
  });

  it('lets go of the map when a press is cancelled', () => {
    const { flush } = openPage();
    const before = translate.mock.lastCall;
    mouse('pointerdown', 400, 300);
    mouse('pointercancel', 400, 300);
    mouse('pointermove', 500, 300);
    flush();
    expect(translate.mock.lastCall).toEqual(before);
  });

  it('shows the hand only while something is under the mouse', () => {
    const { update, flush } = openPage();
    // The only sun sits in the middle of the map.
    mouse('pointermove', 400, 300);
    flush();
    expect(el('map').style.cursor).toBe('pointer');
    update({ ...SHOP, projects: [], tasks: [] });
    expect(el('map').style.cursor).toBe('grab');
  });

  it('stays put when stepping through a map that is all in view', () => {
    const projects = Array.from({ length: 100 }, (_, p) => ({ id: `p${p}`, name: `P${p}` }));
    const { flush } = openPage({ version: 1, projects, tasks: [] });
    const whole = [translate.mock.lastCall, zoom()];
    projects.forEach(() => {
      press('ArrowRight');
      flush();
      expect([translate.mock.lastCall, zoom()]).toEqual(whole);
    });
  });

  it('glides to a new zoom over a few frames, then rests', () => {
    const { flush } = openPage(CALM, true);
    const whole = zoom();
    vi.spyOn(performance, 'now').mockReturnValue(1000);
    press('-');
    flush(1090);
    const halfway = zoom();
    expect(halfway).toBeLessThan(whole);
    flush(1180);
    expect(zoom()).toBeLessThan(halfway);
    // Arrived: nothing is drawn again until something moves.
    scale.mockClear();
    flush(1200);
    expect(scale).not.toHaveBeenCalled();
  });

  it('fits a resized window at once, without a glide', () => {
    const { flush } = openPage(CALM, true);
    const whole = zoom();
    size = { width: 400, height: 300 };
    window.dispatchEvent(new Event('resize'));
    flush();
    expect(zoom()).toBeLessThan(whole);
    scale.mockClear();
    flush();
    expect(scale).not.toHaveBeenCalled();
  });

  it('says so when there is nothing open in a project', () => {
    openPage({ ...SHOP, tasks: [] });
    press('ArrowRight');
    expect(el('facts').textContent).toBe('No open tasks');
  });
});
