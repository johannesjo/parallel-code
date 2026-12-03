// Tracks the open-dialog stack so only the topmost panel claims
// `aria-modal="true"`. The stack is module-scoped (the renderer is
// single-window in this app) and ordered: the last entry is the top.
// A hidden dialog (its task is in the background) keeps its place, so it
// regains its rank on return, but nothing counts it while hidden.

import { createSignal } from 'solid-js';

interface StackEntry {
  id: string;
  hidden: () => boolean;
}

const [stack, setStack] = createSignal<readonly StackEntry[]>([]);
const never = () => false;

export function pushDialog(id: string, hidden: () => boolean = never): void {
  setStack((s) => (s.some((e) => e.id === id) ? s : [...s, { id, hidden }]));
}

export function popDialog(id: string): void {
  setStack((s) => s.filter((e) => e.id !== id));
}

export function topDialog(): string | null {
  const s = stack();
  for (let i = s.length - 1; i >= 0; i--) if (!s[i].hidden()) return s[i].id;
  return null;
}

export function isTopmost(id: string): boolean {
  return topDialog() === id;
}

/** For tests: empty the stack. Not exported to consumers under normal use. */
export function _resetForTests(): void {
  setStack([]);
}
