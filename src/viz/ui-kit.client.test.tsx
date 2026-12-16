import { afterEach, describe, expect, it, vi } from 'vitest';
import { VIZ_UI_KIT } from '../../electron/shared/viz-ui-kit';
import { placeBeside } from './place';
import { vizUiCss } from './ui-kit';

interface Card {
  title: string;
  status?: string;
  meta?: unknown[];
  label?: string;
  action?: { text: string; onClick: () => void };
  onClick?: () => void;
}
interface Kit {
  card(options: Card): HTMLElement;
  taskCard(task: unknown, options?: Partial<Card>): HTMLElement;
  place(element: HTMLElement, near: unknown): void;
}

const SHOP = { id: 'p1', name: 'Shop', color: '#ffd27a' };
const asking = {
  id: 't1',
  name: 'Fix login',
  projectId: 'p1',
  status: 'needs-you',
  agents: [{ name: 'Claude Code' }, { name: 'Claude Code' }, { name: 'Codex' }],
};

type Made = { ui: Kit; style(css?: string): void };

type Act = (taskId: string, options?: unknown) => Promise<unknown>;

/** The kit as the frame builds it, around stand-ins for the page's own actions and data. */
function makeKitWithStyle(openTask: Act, answerTask: Act = async () => undefined): Made {
  const create = new Function(`return ${VIZ_UI_KIT}`)() as (deps: unknown) => Made;
  const made = create({ openTask, answerTask, projects: () => [SHOP] });
  made.style('.pc-card { order: 1; }');
  return made;
}

function makeKit(openTask: Act = async () => undefined, answerTask?: Act): Kit {
  return makeKitWithStyle(openTask, answerTask).ui;
}

const text = (root: Element, selector: string) =>
  [...root.querySelectorAll(selector)].map((element) => element.textContent);

afterEach(() => {
  document.head.innerHTML = '';
  document.body.innerHTML = '';
});

describe('a card a visualization builds', () => {
  it('shows the page’s text as text, never as markup', () => {
    const card = makeKit().card({ title: '<img src=x onerror=alert(1)>', meta: ['<b>a</b>'] });
    expect(card.querySelector('img, b')).toBeNull();
    expect(text(card, '.pc-card-name')).toEqual(['<img src=x onerror=alert(1)>']);
    expect(text(card, '.pc-card-meta-text')).toEqual(['<b>a</b>']);
  });

  it('marks its state for styling and for a screen reader, and opens on a click', () => {
    const onClick = vi.fn();
    const answer = vi.fn();
    const card = makeKit().card({
      title: 'Checkout',
      status: 'needs-you',
      meta: [{ text: 'Shop', color: '#ffd27a' }, 'in 2 days', null],
      label: 'Due soon',
      action: { text: 'Plan', onClick: answer },
      onClick,
    });
    expect(card.dataset.status).toBe('needs-you');
    expect(card.querySelector('.pc-card-glyph')?.getAttribute('aria-label')).toBe('Needs you');
    expect(text(card, '.pc-card-meta-text')).toEqual(['Shop', 'in 2 days']);
    expect(card.querySelector<HTMLElement>('.pc-card-color')?.style.background).toBe('#ffd27a');
    expect(text(card, '.pc-card-label')).toEqual(['Due soon']);

    card.querySelector<HTMLButtonElement>('button.pc-card-title')?.click();
    expect(onClick).toHaveBeenCalledTimes(1);
    card.querySelector<HTMLButtonElement>('.pc-card-action')?.click();
    expect(answer).toHaveBeenCalledTimes(1);
  });

  it('is plain content without a click, a known state or anything to ask', () => {
    const card = makeKit().card({ title: 'Note', status: 'unknown' });
    expect(card.querySelector('button')).toBeNull();
    expect(card.dataset.status).toBeUndefined();
    expect(card.querySelector('.pc-card-glyph')?.getAttribute('aria-hidden')).toBe('true');
    expect(card.querySelector('.pc-card-meta, .pc-card-ask')).toBeNull();
  });

  it('adds its stylesheet once, ahead of the page’s own, and takes a new one in place', () => {
    document.head.innerHTML = '<style>.pc-card { order: 2; }</style>';
    const { ui, style } = makeKitWithStyle(async () => undefined);
    ui.card({ title: 'One' });
    ui.card({ title: 'Two' });
    expect(text(document.head, 'style')).toEqual([
      '.pc-card { order: 1; }',
      '.pc-card { order: 2; }',
    ]);
    style('.pc-card { order: 3; }');
    expect(text(document.head, 'style')).toEqual([
      '.pc-card { order: 3; }',
      '.pc-card { order: 2; }',
    ]);
  });
});

describe('a task card', () => {
  it('reads like the board’s card: project, agents once each, and what the task asks for', () => {
    const card = makeKit().taskCard(asking);
    expect(card.dataset.taskId).toBe('t1');
    expect(card.dataset.status).toBe('needs-you');
    expect(text(card, '.pc-card-name')).toEqual(['Fix login']);
    expect(text(card, '.pc-card-meta-text')).toEqual(['Shop', 'Claude Code, Codex']);
    expect(text(card, '.pc-card-label')).toEqual(['Needs input']);
    expect(text(card, '.pc-card-action')).toEqual(['Answer']);
  });

  it('says why the task waits on the user and for how long, in the app’s words', () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-01T12:00:00Z') });
    try {
      const since = Date.parse('2026-12-01T11:58:00Z');
      const attention = { kind: 'question', label: 'Approve request', since };
      const card = makeKit().taskCard({ ...asking, attention });
      document.body.append(card);
      expect(text(card, '.pc-card-label')).toEqual(['Approve request']);
      expect(text(card, '.pc-card-action')).toEqual(['Answer']);
      expect(text(card, '.pc-card-age')).toEqual(['2m']);
      expect(card.querySelector('time')?.dateTime).toBe('2026-12-01T11:58:00.000Z');
      // The age keeps counting while the page shows the same card.
      vi.advanceTimersByTime(60 * 60_000);
      expect(text(card, '.pc-card-age')).toEqual(['1h']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('names what a failed or finished task asks for, and asks nothing of a working one', () => {
    const kit = makeKit();
    const ask = (status: string) =>
      text(kit.taskCard({ ...asking, status }), '.pc-card-label, .pc-card-action');
    expect(ask('failed')).toEqual(['Failed', 'Show error']);
    expect(ask('done')).toEqual(['Ready for review', 'Review']);
    expect(ask('working')).toEqual([]);
    expect(ask('idle')).toEqual([]);
  });

  it('opens the task from its title and its action', () => {
    const openTask = vi.fn(async () => undefined);
    const card = makeKit(openTask).taskCard(asking);
    card.querySelector<HTMLButtonElement>('.pc-card-title')?.click();
    card.querySelector<HTMLButtonElement>('.pc-card-action')?.click();
    expect(openTask.mock.calls).toEqual([['t1'], ['t1']]);
  });

  it('answers a waiting agent over the page, and opens the task for anything else', () => {
    const openTask = vi.fn(async () => undefined);
    const answerTask = vi.fn(async () => undefined);
    const kit = makeKit(openTask, answerTask);
    const question = { kind: 'question', label: 'Approve request' };
    const card = kit.taskCard({ ...asking, attention: question });
    card.querySelector<HTMLButtonElement>('.pc-card-action')?.click();
    // The card is where the page shows the task, so the question opens beside it.
    expect(answerTask.mock.calls).toEqual([['t1', { near: card }]]);
    expect(openTask).not.toHaveBeenCalled();
    // The title still goes to the task, where the whole conversation is.
    card.querySelector<HTMLButtonElement>('.pc-card-title')?.click();
    expect(openTask.mock.calls).toEqual([['t1']]);

    const problem = { kind: 'problem', label: 'Launch failed' };
    kit
      .taskCard({ ...asking, attention: problem })
      .querySelector<HTMLButtonElement>('.pc-card-action')
      ?.click();
    expect(openTask.mock.calls).toEqual([['t1'], ['t1']]);
    expect(answerTask).toHaveBeenCalledTimes(1);
  });

  it('says on the card when there is nothing left to answer', async () => {
    const card = makeKit(undefined, async () =>
      Promise.reject(new Error('Nothing on this task waits for your answer.')),
    ).taskCard({ ...asking, attention: { kind: 'question', label: 'Answer question' } });
    card.querySelector<HTMLButtonElement>('.pc-card-action')?.click();
    await vi.waitFor(() =>
      expect(text(card, '[role="alert"]')).toEqual(['Nothing on this task waits for your answer.']),
    );
  });

  it('says on the card when the app could not open the task, in one line', async () => {
    const card = makeKit(async () => Promise.reject(new Error('Task not found.'))).taskCard(asking);
    card.querySelector<HTMLButtonElement>('.pc-card-action')?.click();
    card.querySelector<HTMLButtonElement>('.pc-card-action')?.click();
    await vi.waitFor(() => expect(text(card, '[role="alert"]')).toEqual(['Task not found.']));
  });

  it('takes the page’s own label and action over the task’s', () => {
    const card = makeKit().taskCard(asking, { label: 'Waiting 2 h', action: undefined });
    expect(text(card, '.pc-card-label')).toEqual(['Waiting 2 h']);
    expect(card.querySelector('.pc-card-action')).toBeNull();
  });
});

describe('a panel placed beside what the page drew', () => {
  /** A panel of a known size: happy-dom lays nothing out. */
  function panel(width: number, height: number): HTMLElement {
    const element = document.createElement('aside');
    Object.defineProperties(element, {
      offsetWidth: { get: () => width },
      offsetHeight: { get: () => height },
    });
    element.style.right = '12px';
    return element;
  }
  const at = (element: HTMLElement) => ({
    left: parseFloat(element.style.left),
    top: parseFloat(element.style.top),
  });
  const view = { width: window.innerWidth, height: window.innerHeight };

  it('goes where the app puts its own popups beside a task, inside the window', () => {
    const kit = makeKit();
    const near = [
      { left: 100, top: 100, width: 40, height: 40 },
      { left: view.width - 60, top: 100, width: 40, height: 40 },
      { left: 100, top: view.height - 20, width: 40, height: 40 },
      { left: -500, top: -500, width: 0, height: 0 },
    ];
    for (const box of near) {
      const element = panel(300, 200);
      kit.place(element, box);
      expect(at(element)).toEqual(placeBeside(box, { width: 300, height: 200 }, view));
      // The stylesheet's corner no longer pulls it, whichever side it went.
      expect(element.style.right).toBe('auto');
    }
  });

  it('reads where an element of the page is', () => {
    const kit = makeKit();
    const house = document.createElement('div');
    house.getBoundingClientRect = () => DOMRect.fromRect({ x: 100, y: 50, width: 40, height: 40 });
    const element = panel(300, 200);
    kit.place(element, house);
    expect(at(element)).toEqual({ left: 148, top: 50 });
  });

  it('stays where it is when the page does not say where', () => {
    const kit = makeKit();
    // happy-dom lays nothing out, so a plain element measures 0 × 0 at the
    // origin, as a hidden or detached one does in the app.
    const hidden = document.createElement('div');
    for (const near of [
      undefined,
      null,
      { left: 1 },
      { left: 1, top: 2, width: -3, height: 4 },
      hidden,
    ]) {
      const element = panel(300, 200);
      kit.place(element, near);
      expect(element.style.left).toBe('');
      expect(element.style.right).toBe('12px');
    }
  });
});

describe('the controls a page’s own panel can wear', () => {
  it('draw a routine button quiet and the panel’s main one in full-strength text', () => {
    makeKitWithStyle(async () => undefined).style(vizUiCss({ getPropertyValue: () => '' }));
    document.head.querySelector('style')?.append(':root { --pc-fg: #fff; --pc-fg-muted: #999; }');
    document.body.innerHTML =
      '<button class="pc-button">Cancel</button>' +
      '<button class="pc-button pc-button-primary">Save</button><input class="pc-input" />';
    const [cancel, save, field] = [...document.body.children].map((el) => getComputedStyle(el));
    expect(cancel.color).toBe('#999');
    expect(cancel.backgroundColor).toBe('transparent');
    expect(save.color).toBe('#fff');
    expect(field.color).toBe('#fff');
  });
});

describe('the cards’ stylesheet', () => {
  it('ends with the app’s theme, leaving the defaults where the app has no value', () => {
    const theme: Record<string, string> = {
      '--fg': ' #fff',
      '--bg-input': '#123',
      '--warning': '#fa0',
    };
    const css = vizUiCss({ getPropertyValue: (name) => theme[name] ?? '' });
    expect(css.startsWith('/*')).toBe(true);
    expect(
      css.endsWith(
        ':root {\n  --pc-fg: #fff;\n  --pc-input-bg: #123;\n  --pc-needs-you: #fa0;\n}\n',
      ),
    ).toBe(true);
  });
});
