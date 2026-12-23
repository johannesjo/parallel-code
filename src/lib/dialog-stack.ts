// Tracks the open-dialog stack so only the topmost panel claims
// `aria-modal="true"`. The stack is module-scoped (the renderer is
// single-window in this app) and ordered: the last entry is the top.
// A hidden dialog (its task is in the background) keeps its place, so it
// regains its rank on return, but nothing counts it while hidden.

import { createContext, createSignal } from 'solid-js';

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

interface StackEntry {
  id: string;
  hidden: () => boolean;
  fullWindow: boolean;
  giveWay?: () => void;
}

const [stack, setStack] = createSignal<readonly StackEntry[]>([]);
const never = () => false;

/** `giveWay` closes the dialog for something the user has to see behind it. */
export function pushDialog(
  id: string,
  hidden: () => boolean = never,
  fullWindow: boolean = false,
  giveWay?: () => void,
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

/** True while a dialog that fills the window is open over this one. */
export function isUnderFullWindow(id: string): boolean {
  const s = stack();
  const at = s.findIndex((e) => e.id === id);
  return at >= 0 && s.slice(at + 1).some((e) => e.fullWindow && !e.hidden());
}

/** Closes the dialogs on screen, topmost first; those of tasks in the background stay. */
export function closeShownDialogs(): void {
  for (const dialog of [...stack()].reverse()) {
    // One that closed may have taken others with it.
    if (stack().includes(dialog) && !dialog.hidden()) dialog.giveWay?.();
  }
}

/** For tests: empty the stack. Not exported to consumers under normal use. */
export function _resetForTests(): void {
  setStack([]);
}
