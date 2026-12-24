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
// and its circles, each with the opacity it was drawn at as its result.
let alpha = 1;
const scale = vi.fn();
const translate = vi.fn();
const arc = vi.fn((..._circle: number[]) => alpha);
const fillText = vi.fn();
let nameWidth = 50; // how wide every name measures
const answers: Record<string | symbol, unknown> = {
  measureText: () => ({ width: nameWidth }),
  scale,
  translate,
  arc,
  fillText,
};
const pen: unknown = new Proxy(() => pen, {
  get: (_, key) => answers[key] ?? (() => pen),
  set: (_, key, value) => {
    if (key === 'globalAlpha') alpha = Number(value);
    return true;
  },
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
afterEach(() => {
  cleanup();
  nameWidth = 50;
});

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
  return { api, update, flush };
}

/** The ring round what is picked in the last frame drawn, where it is in the window. */
function pickedRing() {
  const call = arc.mock.results.findIndex((result) => result.value === 0.9);
  const [x, y, r] = arc.mock.calls[call] ?? [];
  const [shiftX, shiftY] = translate.mock.lastCall ?? [];
  return { x: shiftX + Number(x) * zoom(), y: shiftY + Number(y) * zoom(), r: Number(r) * zoom() };
}

/** Where the details are, as the page placed them. */
const panelAt = () => ({
  left: parseFloat(el('panel').style.left),
  top: parseFloat(el('panel').style.top),
});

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

  it('acts on what is picked on Enter: a task opens, a project takes a new task', () => {
    const { api } = openPage();
    press('ArrowRight');
    expect(press('Enter')).toBe(true);
    expect(document.activeElement).toBe(el('new-task').querySelector('input'));
    press('ArrowRight', document.body);
    press('Enter', document.body);
    expect(api.openTask).toHaveBeenCalledWith('t1');
  });

  it('leaves Enter to a button or card that has focus, and to nothing picked', () => {
    const { api } = openPage();
    expect(press('Enter')).toBe(false);
    press('ArrowRight');
    press('ArrowRight');
    expect(press('Enter', el('finish'))).toBe(false);
    expect(api.openTask).not.toHaveBeenCalled();
  });

  it('opens a task once for an Enter held down, and not for Enter with a modifier', () => {
    const { api } = openPage();
    press('ArrowRight');
    press('ArrowRight');
    const enter = (init: KeyboardEventInit) =>
      el('map').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, ...init }),
      );
    enter({ ctrlKey: true });
    enter({ metaKey: true });
    enter({});
    enter({ repeat: true });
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

  it('hands what was typed to the app’s New task panel, for the picked project', () => {
    const { api } = openPage();
    press('ArrowRight');
    (el('new-task').querySelector('input') as HTMLInputElement).value = 'Add a cart';
    el('draft').click();
    expect(api.openNewTask).toHaveBeenCalledWith({ projectId: 'p1', prompt: 'Add a cart' });
    press('ArrowRight');
    expect(shown('draft')).toBe(false);
  });

  it('answers a waiting agent over the page, from the details and from its card', () => {
    const question = { kind: 'question', label: 'Approve request' };
    const waiting = (one: (typeof SHOP.tasks)[number]) =>
      one.id === 't1' ? { ...one, status: 'needs-you', attention: question } : one;
    const { api, update, flush } = openPage({ ...SHOP, tasks: SHOP.tasks.map(waiting) });
    press('ArrowRight');
    press('ArrowRight');
    arc.mockClear();
    flush();
    expect(title()).toBe('Fix login');
    expect(shown('answer')).toBe(true);
    // One main action: the answer, not the task.
    expect(el('open').classList.contains('pc-button-primary')).toBe(false);
    el('answer').click();
    // The question opens beside the planet, where its ring is.
    const ring = pickedRing();
    expect(api.answerTask).toHaveBeenCalledWith('t1', {
      near: {
        left: expect.closeTo(ring.x - ring.r),
        top: expect.closeTo(ring.y - ring.r),
        width: expect.closeTo(ring.r * 2),
        height: expect.closeTo(ring.r * 2),
      },
    });
    el('attention-list').querySelector<HTMLButtonElement>('.pc-card-action')?.click();
    expect(api.answerTask).toHaveBeenCalledTimes(2);
    expect(api.openTask).not.toHaveBeenCalled();

    // Answered: back to opening the task.
    update(SHOP);
    expect(title()).toBe('Fix login');
    expect(shown('answer')).toBe(false);
    expect(el('open').classList.contains('pc-button-primary')).toBe(true);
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

  it('lists every task the app’s Needs you list has, the most pressing first', () => {
    const waiting = (id: string, status: string, kind?: string, since?: number) => ({
      id,
      name: id,
      projectId: 'p1',
      status,
      agents: [],
      ...(kind ? { attention: { kind, label: kind, since } } : {}),
    });
    openPage({
      ...SHOP,
      tasks: [
        waiting('review', 'done', 'review'),
        waiting('quiet', 'done'),
        waiting('problem', 'failed', 'problem'),
        waiting('asking', 'needs-you', 'question', 1000),
        waiting('asking-too', 'needs-you'),
        waiting('asking-last', 'needs-you', 'question', 2000),
      ],
    });
    const cards = el('attention-list').querySelectorAll<HTMLElement>('.pc-card');
    // As in the app: an agent blocked on a question first, the longest wait of them first, then
    // a problem, reviews last.
    expect([...cards].map((card) => card.dataset.taskId)).toEqual([
      'asking',
      'asking-last',
      'asking-too',
      'problem',
      'review',
    ]);
    expect(el('attention').querySelector('h2')?.textContent).toBe('Needs you 5');
  });

  it('rings a task’s planet while the mouse or focus is on its card', () => {
    const asking = { id: 't3', name: 'Pick a font', projectId: 'p1', status: 'needs-you' };
    const { flush } = openPage({ ...SHOP, tasks: [...SHOP.tasks, { ...asking, agents: [] }] });
    // The ring of what a click would pick is the one drawn at 0.35.
    const ringed = () => {
      arc.mockClear();
      flush();
      return arc.mock.results.filter((result) => result.value === 0.35).length;
    };
    const card = el('attention-list').querySelector<HTMLElement>('.pc-card-title');
    if (!card) throw new Error('no card');
    expect(ringed()).toBe(0);
    card.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
    expect(ringed()).toBe(1);
    el('attention').dispatchEvent(new MouseEvent('pointerleave'));
    expect(ringed()).toBe(0);
    card.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    expect(ringed()).toBe(1);
    card.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    expect(ringed()).toBe(0);
  });

  it('takes the ring off when the card pointed at goes, as when its question is answered', () => {
    const asking = {
      id: 't3',
      name: 'Pick a font',
      projectId: 'p1',
      status: 'needs-you',
      agents: [],
    };
    const { update } = openPage({ ...SHOP, tasks: [...SHOP.tasks, asking] });
    // The ring of what a click would pick is the one drawn at 0.35.
    const rings = (change: () => void) => {
      arc.mockClear();
      change();
      return arc.mock.results.filter((result) => result.value === 0.35).length;
    };
    const card = el('attention-list').querySelector('.pc-card-title');
    card?.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
    expect(rings(() => update({ ...SHOP, tasks: [...SHOP.tasks, asking] }))).toBe(1);
    // Answered: still on the map, no longer on the list, and no pointer or focus event says so.
    expect(
      rings(() => update({ ...SHOP, tasks: [...SHOP.tasks, { ...asking, status: 'working' }] })),
    ).toBe(0);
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

  it('shows sub-agents and background commands as moons that grow the longer they run', () => {
    const NOW = 10_000_000;
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
    const busy = {
      id: 't1',
      name: 'Fix login',
      projectId: 'p1',
      status: 'working',
      agents: [
        {
          id: 'a1',
          name: 'Claude',
          status: 'working',
          work: [
            { id: 's1', kind: 'subagent', since: NOW },
            { id: 's2', kind: 'subagent', since: NOW - 2 * 3_600_000 },
            { id: 'b1', kind: 'process', since: NOW - 60_000 },
          ],
        },
        // Its work never ended, but an exited agent runs nothing.
        {
          id: 'a2',
          name: 'Codex',
          status: 'exited',
          work: [{ id: 'x', kind: 'process', since: 0 }],
        },
      ],
    };
    openPage({ ...SHOP, tasks: [busy] });
    const radii = arc.mock.calls.map(([, , radius]) => Number(radius));
    // Just started is the smallest, 1.5; an hour or more the largest, 4; one minute,
    // log10(2) / log10(61) of the way, about 2.0.
    expect(radii).toContain(1.5);
    expect(radii).toContain(4);
    expect(radii.some((radius) => Math.abs(radius - 1.92) < 0.01)).toBe(true);
    // Each moon is a ball, two circles; the exited agent's work draws none.
    expect(radii.filter((radius) => radius === 4)).toHaveLength(2);
    press('ArrowRight');
    press('ArrowRight');
    expect(el('facts').textContent).toBe('working · 2 sub-agents · 1 background command');
  });

  it('keeps a work moon where it is when another starts beside it', () => {
    const NOW = 10_000_000;
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
    const old = { id: 's1', kind: 'subagent', since: NOW - 2 * 3_600_000 };
    const fresh = { id: 'b1', kind: 'process', since: NOW };
    const task = (work: unknown[]) => ({
      id: 't1',
      name: 'Fix login',
      projectId: 'p1',
      status: 'idle',
      agents: [{ id: 'a1', name: 'Claude', status: 'idle', work }],
    });
    // The full-size moon is the only circle 4 across.
    const oldMoon = () =>
      arc.mock.calls.filter(([, , radius]) => radius === 4).map(([x, y]) => [x, y]);
    // With a work moon on both maps, the planet's ring and so the layout stay the same.
    const { update } = openPage({ ...SHOP, tasks: [task([old])] });
    // The page settles its layout after the first frame, so compare where the moon ends up.
    const before = oldMoon().at(-1);
    arc.mockClear();
    update({ ...SHOP, tasks: [task([old, fresh])] });
    expect(before).toBeDefined();
    expect(oldMoon().at(-1)).toEqual(before);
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

  /** Each sun's middle and its outermost orbit, from one frame's circles. */
  function systemsDrawn() {
    const suns = arc.mock.calls.filter(([, , radius]) => radius === 46);
    return suns.map(([x, y]) => {
      const rings = arc.mock.calls.filter(([rx, ry, r]) => rx === x && ry === y && r > 46);
      return { x: Number(x), y: Number(y), outer: Math.max(0, ...rings.map(([, , r]) => r)) };
    });
  }

  it('sets a small project beside a big one, not a big one’s width away', () => {
    const BIG = { added: 3000, removed: 0 };
    const task = (id: string, projectId: string, lines?: typeof BIG) => ({
      id,
      name: id,
      projectId,
      status: 'idle',
      agents: [],
      ...(lines ? { lines } : {}),
    });
    const data = {
      version: 1,
      projects: [
        { id: 'big', name: 'Big' },
        { id: 'small', name: 'Small' },
      ],
      tasks: [
        task('a', 'big', BIG),
        task('b', 'big', BIG),
        task('c', 'big', BIG),
        task('d', 'small'),
      ],
    };
    const { update } = openPage(data);
    arc.mockClear();
    update(data);
    const [big, small] = systemsDrawn();
    // Big: planets of radius 14 with ships 23 either side, orbits 72, 122 and 172 out,
    // reaching 172 + 23 + 19 for names = 214. Small: one planet of radius 6 at 64, reaching
    // 64 + 15 + 19 = 98. Side by side, 48 apart: 214 + 98 + 48.
    expect(Math.hypot(big.x - small.x, big.y - small.y)).toBeCloseTo(360);
  });

  it('keeps every project clear of the others however many there are', () => {
    const projects = Array.from({ length: 12 }, (_, p) => ({ id: `p${p}`, name: `P${p}` }));
    const tasks = projects.flatMap((project, p) =>
      Array.from({ length: (p * 5) % 7 }, (_, t) => ({
        id: `${project.id}t${t}`,
        name: 'Task',
        projectId: project.id,
        status: 'idle',
        agents: [],
        lines: { added: 10 ** (t % 4), removed: 0 },
      })),
    );
    const { update } = openPage({ version: 1, projects, tasks });
    arc.mockClear();
    update({ version: 1, projects, tasks });
    const systems = systemsDrawn();
    expect(systems).toHaveLength(12);
    for (const [i, a] of systems.entries())
      for (const b of systems.slice(i + 1))
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(a.outer + b.outer);
  });

  it('fits the map beside the Needs you list, not under it', () => {
    const asking = { id: 't3', name: 'Pick a font', projectId: 'p1', status: 'needs-you' };
    const data = { ...SHOP, tasks: [...SHOP.tasks, { ...asking, agents: [] }] };
    const { update } = openPage(data);
    // happy-dom lays nothing out: the list as a window of 800 by 600 shows it.
    const list = { left: 12, top: 12, right: 292, bottom: 250, width: 280, height: 238 };
    vi.spyOn(el('attention'), 'getBoundingClientRect').mockReturnValue(list as DOMRect);
    arc.mockClear();
    update(data);
    const [shiftX, shiftY] = translate.mock.lastCall ?? [];
    const [sun] = systemsDrawn();
    const x = shiftX + sun.x * zoom();
    const y = shiftY + sun.y * zoom();
    const reach = sun.outer * zoom();
    const nearX = Math.min(Math.max(x, list.left), list.right);
    const nearY = Math.min(Math.max(y, list.top), list.bottom);
    expect(Math.hypot(nearX - x, nearY - y)).toBeGreaterThan(reach);
  });

  it('brings a planet picked with the keys out from under the Needs you list', () => {
    const asking = { id: 't3', name: 'Pick a font', projectId: 'p1', status: 'needs-you' };
    const { flush } = openPage({ ...SHOP, tasks: [...SHOP.tasks, { ...asking, agents: [] }] });
    // Zoomed in, the map no longer fits itself round the list: picking has to clear it.
    press('+');
    flush();
    // The list as a band over the lower part of the map, where two planets now are:
    // where it lies matters here, not where the real list goes.
    const band = { left: 0, top: 350, right: 800, bottom: 600, width: 800, height: 250 };
    vi.spyOn(el('attention'), 'getBoundingClientRect').mockReturnValue(band as DOMRect);
    for (const picked of ['Shop', 'Fix login', 'Add tests', 'Pick a font']) {
      press('ArrowRight');
      arc.mockClear();
      flush();
      expect(title()).toBe(picked);
      expect(pickedRing().y).toBeLessThan(band.top);
    }
  });

  it('shows the details beside what is picked, and moves them with the map', () => {
    const { flush } = openPage();
    for (const picked of ['Shop', 'Fix login', 'Add tests']) {
      press('ArrowRight');
      arc.mockClear();
      flush();
      expect(title()).toBe(picked);
      // happy-dom gives the details no size: right of the ring, 8px clear, level with its top.
      const ring = pickedRing();
      expect(panelAt().left).toBeCloseTo(ring.x + ring.r + 8);
      expect(panelAt().top).toBeCloseTo(Math.max(12, ring.y - ring.r));
    }
    press('+');
    arc.mockClear();
    flush();
    const ring = pickedRing();
    expect(panelAt().left).toBeCloseTo(ring.x + ring.r + 8);
  });

  it('holds a picked planet still, so its details stay put, while the others travel on', () => {
    const { flush } = openPage(SHOP, true);
    let time = performance.now();
    const next = () => {
      arc.mockClear();
      flush((time += 1000));
    };
    press('ArrowRight');
    press('ArrowRight');
    expect(title()).toBe('Fix login');
    // Long frames: the camera settles on what is picked.
    for (let i = 0; i < 5; i++) next();
    const held = pickedRing();
    const panel = panelAt();
    next();
    next();
    expect(pickedRing()).toEqual(held);
    expect(panelAt()).toEqual(panel);

    // Another picked, the working planet travels on.
    press('ArrowRight');
    expect(title()).toBe('Add tests');
    // Where the planets are: balls of their size, away from the sun's core of the same size.
    const planets = () => {
      next();
      const [sunX, sunY] = arc.mock.calls.find(([, , r]) => r === 46) ?? [];
      return arc.mock.calls.filter(([x, y, r]) => r === 6 && (x !== sunX || y !== sunY));
    };
    expect(planets()).not.toEqual(planets());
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

  it('never writes a name over a sun', () => {
    // A long name, which reaches back across the orbit, on a big planet anywhere round its
    // sun: where a planet rests turns with its project.
    nameWidth = 200;
    const over = Array.from({ length: 40 }, (_, n) => `p${n}`).filter((projectId) => {
      cleanup(); // the page before, which would draw too
      const project = { id: projectId, name: 'Shop', color: '#ffd27a' };
      const lines = { added: 5000, removed: 0 };
      const task = { id: 't1', name: 'Fix', projectId, status: 'needs-you', lines, agents: [] };
      const { flush } = openPage({ version: 1, projects: [project], tasks: [task] });
      // Out to about life size, where the orbit is shorter than the name.
      while (zoom() > 1.2) {
        arc.mockClear();
        fillText.mockClear();
        press('-');
        flush();
      }
      const [shiftX, shiftY] = translate.mock.lastCall ?? [];
      const [sunX, sunY] = arc.mock.calls.find(([, , radius]) => radius === 46) ?? [];
      const [x, y] = [shiftX + sunX * zoom(), shiftY + sunY * zoom()];
      const [, cx, cy] = fillText.mock.calls.find(([text]) => text === 'Fix') ?? [];
      // The name's box: half the measured width and 3 more across, 8 up and down. The sun
      // is as wide as the ring round it when picked.
      const nearX = Math.min(Math.max(x, cx - 103), cx + 103);
      const nearY = Math.min(Math.max(y, cy - 8), cy + 8);
      return !(Math.hypot(nearX - x, nearY - y) >= 12 * zoom());
    });
    expect(over).toEqual([]);
  });

  it('picks the planet that is clicked from far away, not the moon beside it', () => {
    const BIG = { added: 3000, removed: 0 };
    const tasks = [
      // The largest a planet gets, which no other circle on this map is.
      { id: 't1', name: 'Parent', projectId: 'p1', status: 'idle', agents: [], lines: BIG },
      { id: 't2', name: 'Child', projectId: 'p1', parentId: 't1', status: 'idle', agents: [] },
    ];
    const { api, flush } = openPage({ ...SHOP, tasks });
    // Far enough out that a click on the planet reaches its moon as well.
    for (let presses = 0; presses < 6; presses++) press('-');
    flush();
    const [shiftX, shiftY] = translate.mock.lastCall ?? [];
    const [x, y] = arc.mock.calls.filter(([, , radius]) => radius === 14).at(-1) ?? [];
    mouse('pointerdown', shiftX + x * zoom(), shiftY + y * zoom());
    mouse('pointerup', shiftX + x * zoom(), shiftY + y * zoom());
    expect(api.openTask.mock.calls).toEqual([['t1']]);
  });

  it('opens a clicked planet beside the map, and its details only to say why the app refused', async () => {
    const { api, flush } = openPage();
    press('ArrowRight');
    press('ArrowRight');
    flush();
    const planet = pickedRing();
    press('Escape');
    const click = () => {
      mouse('pointerdown', planet.x, planet.y);
      mouse('pointerup', planet.x, planet.y);
    };
    click();
    expect(api.openTask.mock.calls).toEqual([['t1']]);
    // The task beside the map shows all its details would.
    expect(title()).toBeNull();
    api.openTask.mockRejectedValueOnce(new Error('Task not found.'));
    click();
    await vi.waitFor(() => expect(title()).toBe('Fix login'));
    expect(el('status').textContent).toBe('Task not found.');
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

  it('glides a project that is pushed aside, and grows a new planet from nothing', () => {
    const projects = [
      { id: 'a', name: 'A' },
      { id: 'b', name: 'B' },
    ];
    const { update, flush } = openPage({ version: 1, projects, tasks: [] }, true);
    const BIG = { added: 3000, removed: 0 };
    const tasks = ['t1', 't2', 't3'].map((id) => ({
      ...{ id, name: id, projectId: 'a', status: 'idle', agents: [], lines: BIG },
    }));
    vi.spyOn(performance, 'now').mockReturnValue(1000);
    const at = (time: number) => {
      arc.mockClear();
      flush(time);
      const [a, b] = systemsDrawn();
      // Circles away from both suns' middles; none of those at all is size 0.
      const off = ([x, y]: number[]) => [a, b].every((sun) => x !== sun.x || y !== sun.y);
      const planets = arc.mock.calls.filter((circle) => off(circle) && Number(circle[2]) <= 14);
      return {
        apart: Math.round(Math.hypot(a.x - b.x, a.y - b.y)),
        size: Math.max(0, ...planets.map(([, , r]) => Number(r))),
      };
    };
    update({ version: 1, projects, tasks });
    // Side by side, 48 apart: 64 + 64 + 48 while A is empty, 214 + 64 + 48 once it is full.
    expect(at(1000)).toEqual({ apart: 176, size: 0 });
    const halfway = at(1100);
    expect(halfway.apart).toBeGreaterThan(176);
    expect(halfway.apart).toBeLessThan(326);
    expect(halfway.size).toBeGreaterThan(0);
    expect(halfway.size).toBeLessThan(14);
    const done = at(1200);
    expect(done.apart).toBe(326);
    expect(done.size).toBe(14);
    // Arrived: nothing is drawn again until something moves.
    scale.mockClear();
    flush(1220);
    expect(scale).not.toHaveBeenCalled();
  });

  it('draws what is there when the page opens at once, without growing it', () => {
    const BIG = { added: 3000, removed: 0 };
    const tasks = [
      { id: 't1', name: 't1', projectId: 'p1', status: 'idle', agents: [], lines: BIG },
    ];
    arc.mockClear();
    openPage({ ...SHOP, tasks }, true);
    expect(arc.mock.calls.some(([, , r]) => r === 14)).toBe(true);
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

  it('says why a picked task waits on you, and names its agents on a line of their own', () => {
    const asking = {
      id: 't1',
      name: 'Fix login',
      projectId: 'p1',
      status: 'needs-you',
      lines: { added: 10, removed: 2 },
      attention: { kind: 'question', label: 'Approve request', since: 0 },
      agents: [
        { id: 'a1', name: 'Claude', status: 'working' },
        { id: 'a2', name: 'Codex', status: 'exited' },
      ],
    };
    openPage({ ...SHOP, tasks: [asking] });
    press('ArrowRight');
    press('ArrowRight');
    expect(el('facts').textContent).toBe('needs you · Approve request · +10 −2 lines');
    expect(el('roster').textContent).toBe('Claude working · Codex exited');
  });

  it('counts a picked project’s tasks by state', () => {
    const task = (id: string, status: string) => ({
      id,
      name: id,
      projectId: 'p1',
      status,
      agents: [],
    });
    openPage({
      ...SHOP,
      tasks: [
        task('a', 'working'),
        task('b', 'done'),
        task('c', 'working'),
        task('d', 'needs-you'),
      ],
    });
    press('ArrowRight');
    expect(el('facts').textContent).toBe('4 open tasks');
    // In the order of the key in the corner.
    expect(el('roster').textContent).toBe('2 working · 1 needs you · 1 done');
  });

  it('closes the details from their close button and hands focus back to the map', () => {
    openPage();
    press('ArrowRight');
    el('close').focus();
    el('close').click();
    expect(title()).toBeNull();
    expect(document.activeElement).toBe(el('map'));
  });

  it('says so when there is nothing open in a project', () => {
    openPage({ ...SHOP, tasks: [] });
    press('ArrowRight');
    expect(el('facts').textContent).toBe('No open tasks');
  });
});
