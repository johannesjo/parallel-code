import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { createHeaderOneRow } from './create-header-fit';

/** Widths the fake layout reports; happy-dom has no layout of its own. */
interface Layout {
  bar: number;
  title: number;
  branch: number;
  fill: number;
  actions: number;
  /** The branch name's full width; the branch bar's width above includes it. */
  name?: number;
}

let layout: Layout;
let resize: () => void;
let dispose: (() => void) | undefined;
let stackEl: HTMLDivElement | undefined;
let setTitle: (text: string) => void;

function header(): HTMLDivElement {
  if (!stackEl) throw new Error('header not mounted');
  return stackEl;
}

function setWidth(
  selector: string,
  prop: 'clientWidth' | 'offsetWidth' | 'scrollWidth',
  read: () => number,
) {
  const el = header().querySelector(selector);
  if (!el) throw new Error(`missing ${selector}`);
  Object.defineProperty(el, prop, { configurable: true, get: read });
}

function Header() {
  const [title, setTitleText] = createSignal('Fix the sync');
  setTitle = setTitleText;
  const oneRow = createHeaderOneRow(
    () => stackEl,
    () => title(),
  );
  return (
    <div ref={stackEl} data-one-row={oneRow() ? 'true' : undefined}>
      <div class="task-title-bar">
        <span class="editable-text">{title()}</span>
        <div class="task-title-branch-slot" />
        <div class="task-title-actions" />
      </div>
      <div class="task-branch-row">
        <div class="task-branch-info-bar">
          <span class="task-branch-name-label" />
          <span class="task-branch-fill" />
        </div>
      </div>
    </div>
  );
}

function mount(widths: Layout) {
  layout = widths;
  dispose = render(() => <Header />, document.body);
  setWidth('.task-title-bar', 'clientWidth', () => layout.bar);
  setWidth('.task-branch-info-bar', 'offsetWidth', () => layout.branch);
  setWidth('.task-branch-fill', 'offsetWidth', () => layout.fill);
  setWidth('.task-title-actions', 'offsetWidth', () => layout.actions);
  // Two rows: the name shows whole, so its box is as wide as its text.
  setWidth('.task-branch-name-label', 'offsetWidth', () => layout.name ?? 0);
  setWidth('.task-branch-name-label', 'scrollWidth', () => layout.name ?? 0);
  resize();
}

const branchBar = () => header().querySelector('.task-branch-info-bar');
const branchParent = () => branchBar()?.parentElement?.className;

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(Range.prototype, 'getBoundingClientRect').mockImplementation(
    () => new DOMRect(0, 0, layout.title, 16),
  );
});

afterEach(() => {
  dispose?.();
  stackEl = undefined;
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// Needed width = min(title, 210) + 8 + (branch - fill) + 16 + actions + 8, with
// the branch name counting at most 176 of the branch bar's width.
it('moves the branch bar into the title row when everything fits', () => {
  // 200 + 8 + 400 + 16 + 300 + 8 = 932, with 24 to spare in 1000.
  mount({ bar: 1000, title: 200, branch: 1000, fill: 600, actions: 300 });
  expect(branchParent()).toBe('task-title-branch-slot');
  expect(header().dataset.oneRow).toBe('true');
});

it('keeps the branch bar in its own row when the content is too wide', () => {
  // 210 + 8 + 500 + 16 + 300 + 8 = 1042 in 1000.
  mount({ bar: 1000, title: 500, branch: 1000, fill: 500, actions: 300 });
  expect(branchParent()).toBe('task-branch-row');
  expect(header().dataset.oneRow).toBeUndefined();
});

it('lets a long title give way so the header fits in one row', () => {
  // The 500px title counts as 210: 210 + 8 + 400 + 16 + 300 + 8 = 942, plus 24 to spare.
  mount({ bar: 1000, title: 500, branch: 1000, fill: 600, actions: 300 });
  expect(branchParent()).toBe('task-title-branch-slot');
});

it('counts a long branch name at the width the title row cuts it to', () => {
  // Branch bar content 700 with a 400px name, counted as 476:
  // 200 + 8 + 476 + 16 + 300 + 8 = 1008, plus 24 to spare in 1100.
  mount({ bar: 1100, title: 200, branch: 1000, fill: 300, actions: 300, name: 400 });
  expect(branchParent()).toBe('task-title-branch-slot');
});

it('keeps two rows in a narrow column even when the content would fit', () => {
  // 100 + 8 + 100 + 16 + 100 + 8 = 332 in 700, below the 760 floor.
  mount({ bar: 700, title: 100, branch: 700, fill: 600, actions: 100 });
  expect(branchParent()).toBe('task-branch-row');
});

it('returns the same branch bar to its own row when the column shrinks', () => {
  mount({ bar: 1000, title: 200, branch: 1000, fill: 600, actions: 300 });
  const bar = branchBar();
  layout = { ...layout, bar: 900 };
  resize();
  expect(branchParent()).toBe('task-branch-row');
  expect(branchBar()).toBe(bar);
  layout = { ...layout, bar: 1000 };
  resize();
  expect(branchParent()).toBe('task-title-branch-slot');
  expect(header().querySelectorAll('.task-branch-info-bar').length).toBe(1);
});

it('goes back to two rows when a rename makes the title too long', async () => {
  // 100 + 8 + 500 + 16 + 300 + 8 = 932 fits; at 200 the title makes it 1032.
  mount({ bar: 1000, title: 100, branch: 1000, fill: 500, actions: 300 });
  expect(branchParent()).toBe('task-title-branch-slot');
  layout = { ...layout, title: 200 };
  setTitle('Fix the sync for accounts that changed their email twice');
  await Promise.resolve();
  expect(branchParent()).toBe('task-branch-row');
});

it('leaves the header alone while the title is being edited', () => {
  mount({ bar: 1000, title: 200, branch: 1000, fill: 600, actions: 300 });
  header().querySelector('.editable-text')?.remove();
  layout = { ...layout, bar: 800 };
  resize();
  expect(branchParent()).toBe('task-title-branch-slot');
});
