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

function setWidth(selector: string, prop: 'clientWidth' | 'offsetWidth', read: () => number) {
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

// Needed width = title + 8 + (branch - fill) + 16 + actions + 8.
it('moves the branch bar into the title row when everything fits', () => {
  // 200 + 8 + 400 + 16 + 300 + 8 = 932, with 24 to spare in 1000.
  mount({ bar: 1000, title: 200, branch: 1000, fill: 600, actions: 300 });
  expect(branchParent()).toBe('task-title-branch-slot');
  expect(header().dataset.oneRow).toBe('true');
});

it('keeps the branch bar in its own row when the content is too wide', () => {
  // 500 + 8 + 400 + 16 + 300 + 8 = 1232 in 1000.
  mount({ bar: 1000, title: 500, branch: 1000, fill: 600, actions: 300 });
  expect(branchParent()).toBe('task-branch-row');
  expect(header().dataset.oneRow).toBeUndefined();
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
  mount({ bar: 1000, title: 200, branch: 1000, fill: 600, actions: 300 });
  layout = { ...layout, title: 400 };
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
