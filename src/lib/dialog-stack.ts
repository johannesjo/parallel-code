// Tracks the open-dialog stack so only the topmost panel claims
// `aria-modal="true"`. The stack is module-scoped (the renderer is
// single-window in this app) and ordered: the last entry is the top.
// A hidden dialog (its task is in the background) keeps its place, so it
// regains its rank on return, but nothing counts it while hidden.

import { createContext, createEffect, createSignal, on, onCleanup, useContext } from 'solid-js';

/**
 * True while the dialogs below belong to a task in the background. A task can
 * be switched away from under its open dialog (a notification click, for
 * instance); its dialogs then hide instead of covering the task now shown, and
 * stay mounted so typed text, review state or a running merge survive.
 */
export const DialogsHiddenContext = createContext<() => boolean>(() => false);

/**
 * Which view the user is on, as one value that changes when they go to another.
 * A dialog that fills the window leaves the title bar in reach, and with it the
 * other views. The phone provides none: it has no title bar.
 */
export const ShownViewContext = createContext<() => string>(() => '');

/** What holds the dialog around it open, one entry for each field that may have text in it. */
export const DialogHoldsContext = createContext<Set<() => boolean>>();

/**
 * For a field whose text goes with its dialog: while `holds()`, the dialog closes only when the
 * user closes it, not for a click beside it or for another view.
 */
export function useDialogHold(holds: () => boolean): void {
  const entries = useContext(DialogHoldsContext);
  if (!entries) return;
  entries.add(holds);
  onCleanup(() => entries.delete(holds));
}

interface StackEntry {
  id: string;
  hidden: () => boolean;
  fullWindow: boolean;
  giveWay?: () => boolean;
}

const [stack, setStack] = createSignal<readonly StackEntry[]>([]);
const never = () => false;

/**
 * `giveWay` closes the dialog for something the user has to see behind it, and returns false
 * when it stays for work it holds.
 */
export function pushDialog(
  id: string,
  hidden: () => boolean = never,
  fullWindow: boolean = false,
  giveWay?: () => boolean,
): void {
  setStack((s) => (s.some((e) => e.id === id) ? s : [...s, { id, hidden, fullWindow, giveWay }]));
}

export function popDialog(id: string): void {
  setStack((s) => s.filter((e) => e.id !== id));
}

export function topDialog(): string | null {
  const s = stack();
  for (let i = s.length - 1; i >= 0; i--) if (!s[i].hidden()) return s[i].id;
  return null;
}

/**
 * True when `el` sits in a dialog that another dialog is open over, so keys
 * belong to that one. Only the topmost dialog panel is aria-modal.
 */
export function isUnderAnotherDialog(el: Element | undefined): boolean {
  const panel = el?.closest('[role="dialog"]');
  return !!panel && panel.getAttribute('aria-modal') !== 'true';
}

export function isTopmost(id: string): boolean {
  return topDialog() === id;
}

function shownOver(id: string): readonly StackEntry[] {
  const s = stack();
  const at = s.findIndex((e) => e.id === id);
  return at < 0 ? [] : s.slice(at + 1).filter((e) => !e.hidden());
}

/** How many dialogs on screen were opened over this one. */
export function dialogsOver(id: string): number {
  return shownOver(id).length;
}

/** True while a dialog that fills the window is open over this one. */
export function isUnderFullWindow(id: string): boolean {
  return shownOver(id).some((e) => e.fullWindow);
}

/**
 * Closes the dialogs on screen, topmost first; those of tasks in the background stay. One that
 * holds work stays too, with the ones under it: closing what it was opened from would close it.
 * Returns whether none is left on screen.
 */
export function closeShownDialogs(): boolean {
  for (const dialog of [...stack()].reverse()) {
    // One that closed may have taken others with it.
    if (!stack().includes(dialog) || dialog.hidden()) continue;
    if (dialog.giveWay?.() === false) break;
  }
  return topDialog() === null;
}

/** Title-bar buttons that lead to the view already on screen: the pressed one, the current
 *  task, and the board's own controls, whose menus and drafts open in it. */
const CURRENT_VIEW_BUTTONS =
  '.workspace-controls [aria-pressed="true"], .focus-mode-task-indicator[aria-current], .task-board-controls';

/** Clicks that asked for the view under something that filled the window. */
const clicksForCoveredView = new WeakSet<Event>();

/**
 * True when the click was spent on going back to the view something covered, whether that left
 * or stayed for work it holds. The button it lands on must not also act on that view.
 */
export function wasForCoveredView(click: Event): boolean {
  return clicksForCoveredView.has(click);
}

/**
 * For something that fills the window below the title bar: calls `leave` when the user goes to
 * a view from there, or back to the one it covers.
 */
export function useViewWanted(filling: () => boolean, leave: () => void): void {
  const view = useContext(ShownViewContext);
  createEffect(() => {
    if (!filling()) return;
    createEffect(on(view, leave, { defer: true }));
    const onClick = (e: MouseEvent) => {
      if (!(e.target instanceof Element && e.target.closest(CURRENT_VIEW_BUTTONS))) return;
      clicksForCoveredView.add(e);
      leave();
    };
    document.addEventListener('click', onClick, true);
    onCleanup(() => document.removeEventListener('click', onClick, true));
  });
}

/** For tests: empty the stack. Not exported to consumers under normal use. */
export function _resetForTests(): void {
  setStack([]);
}
