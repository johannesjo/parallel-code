import { createEffect, createSignal, on, onCleanup, onMount, type Accessor } from 'solid-js';
import {
  fitsOneRow,
  ONE_ROW_BRANCH_NAME_MAX,
  ONE_ROW_TITLE_MIN,
  type HeaderWidths,
} from './header-fit';

/** The title row's grid gap, between the title and the branch bar. */
const TITLE_GAP = 8;
/** Clear space the branch bar keeps before the title actions; matches the last grid column in `styles.css`. */
const ACTIONS_GAP = 16;
/** The title actions' inset from the row's end. */
const ACTIONS_INSET = 8;

/** Elements whose size changes when the header's width or content does. */
const OBSERVED = [
  '.task-title-bar',
  '.task-title-actions',
  '.task-branch-info-bar',
  '.task-branch-fill',
];

/** Null while the header cannot be measured: hidden, or its title is being edited. */
function measureHeader(stack: HTMLElement): HeaderWidths | null {
  const bar = stack.querySelector<HTMLElement>('.task-title-bar');
  const title = bar?.querySelector<HTMLElement>(':scope > span.editable-text');
  const actions = bar?.querySelector<HTMLElement>('.task-title-actions');
  const branch = stack.querySelector<HTMLElement>('.task-branch-info-bar');
  const fill = branch?.querySelector<HTMLElement>('.task-branch-fill');
  if (!bar || !title || !actions || !branch || !fill) return null;
  const available = bar.clientWidth;
  if (available === 0) return null;
  // The title's box fills the two-row header and is cut short when the text
  // overflows; the text itself measures the same either way.
  const text = document.createRange();
  text.selectNodeContents(title);
  const titleWidth = Math.min(text.getBoundingClientRect().width, ONE_ROW_TITLE_MIN);
  return {
    available,
    needed:
      title.offsetLeft +
      titleWidth +
      TITLE_GAP +
      branchContentWidth(branch, fill) +
      ACTIONS_GAP +
      actions.offsetWidth +
      ACTIONS_INSET,
  };
}

/**
 * The branch bar's width in the title row. The fill holds the bar's free width,
 * so what is left is its content; the branch name counts at most at the width
 * the title row cuts it to.
 */
function branchContentWidth(branch: HTMLElement, fill: HTMLElement): number {
  const name = branch.querySelector<HTMLElement>('.task-branch-name-label');
  const nameExcess = name
    ? name.offsetWidth - Math.min(name.scrollWidth, ONE_ROW_BRANCH_NAME_MAX)
    : 0;
  return branch.offsetWidth - fill.offsetWidth - nameExcess;
}

/**
 * Puts the branch bar in the title row's slot, or back in its own row. Moved by
 * hand: two reactive insertion points for one node would leave it in whichever
 * updated last, and a second instance would lose its open menus on every flip.
 */
function placeBranchBar(stack: HTMLElement, oneRow: boolean): void {
  const branch = stack.querySelector('.task-branch-info-bar');
  const target = stack.querySelector(oneRow ? '.task-title-branch-slot' : '.task-branch-row');
  if (branch && target && branch.parentElement !== target) target.appendChild(branch);
}

/**
 * Whether the task header shows the branch bar in the title row. It does once
 * title, branch bar and actions fit side by side, and goes back to two rows
 * when they stop fitting.
 *
 * `titleText` re-measures after a rename: in the two-row header the title's
 * box keeps its width when its text changes, so no resize reports it.
 */
export function createHeaderOneRow(
  stack: Accessor<HTMLElement | undefined>,
  titleText: Accessor<string>,
): Accessor<boolean> {
  const [oneRow, setOneRow] = createSignal(false);
  const update = () => {
    const el = stack();
    const widths = el ? measureHeader(el) : null;
    if (widths) setOneRow((was) => fitsOneRow(widths, was));
  };
  onMount(() => {
    const el = stack();
    if (!el || typeof ResizeObserver === 'undefined') return;
    // Resize callbacks run after layout and before paint, so a wide header
    // opens in one row without first showing two.
    const observer = new ResizeObserver(update);
    for (const selector of OBSERVED) {
      const target = el.querySelector(selector);
      if (target) observer.observe(target);
    }
    onCleanup(() => observer.disconnect());
  });
  createEffect(on(titleText, () => queueMicrotask(update), { defer: true }));
  createEffect(() => {
    const el = stack();
    if (el) placeBranchBar(el, oneRow());
  });
  return oneRow;
}
