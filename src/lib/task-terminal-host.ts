/**
 * Lets the document workspace show a task's own terminal. The terminal is one
 * DOM subtree that owns the xterm instances and their scrollback, so it is
 * moved rather than recreated: a second mount would start a second agent
 * session and lose the scroll position and half-typed prompt.
 */
import { createSignal, untrack } from 'solid-js';

interface Registration {
  element: HTMLElement;
  /** The slot the task panel keeps the terminal in while nobody borrows it. */
  home: HTMLElement;
}

interface Borrow {
  taskId: string;
  /** Names the borrower for the task's placeholder, e.g. the document's file name. */
  label: string;
}

const registrations = new Map<string, Registration>();
// Bumped on every (un)registration: a borrower can be up before the task panel
// mounts (after a restart, say) and must take the terminal once it registers.
const [registryVersion, setRegistryVersion] = createSignal(0);
const bumpRegistry = () => setRegistryVersion((v) => v + 1);
// Only one document workspace is open, so one borrower at a time is enough.
const [borrow, setBorrow] = createSignal<Borrow | null>(null);
// Callers run these inside effects; reading the loan must not make them depend on it.
const currentLoan = () => untrack(borrow);

/** The current loan, or null. Reactive. */
export const terminalBorrow = borrow;

/** Whether the task's terminal currently sits in a borrower. Reactive. */
export function isTaskTerminalBorrowed(taskId: string): boolean {
  return borrow()?.taskId === taskId;
}

/** Whether the task's panel has registered its terminal. Reactive. */
export function hasTaskTerminal(taskId: string): boolean {
  registryVersion();
  return registrations.has(taskId);
}

/** Called by the task panel; the returned function unregisters and brings a loaned terminal home. */
export function registerTaskTerminal(
  taskId: string,
  element: HTMLElement,
  home: HTMLElement,
): () => void {
  registrations.set(taskId, { element, home });
  bumpRegistry();
  return () => {
    if (registrations.get(taskId)?.element !== element) return;
    if (currentLoan()?.taskId === taskId) releaseTaskTerminal();
    registrations.delete(taskId);
    bumpRegistry();
  };
}

/** Moves the task's terminal into `container`, returning any earlier loan first.
 *  False when the task has no terminal registered. */
export function borrowTaskTerminal(taskId: string, container: HTMLElement, label: string): boolean {
  const reg = registrations.get(taskId);
  if (!reg) return false;
  const loan = currentLoan();
  if (loan && loan.taskId !== taskId) releaseTaskTerminal();
  // Appending a node already there would move it again for nothing.
  if (reg.element.parentElement !== container) container.appendChild(reg.element);
  setBorrow({ taskId, label });
  return true;
}

/** Puts the loaned terminal back where the task panel keeps it. */
export function releaseTaskTerminal(): void {
  const current = currentLoan();
  if (!current) return;
  setBorrow(null);
  const reg = registrations.get(current.taskId);
  // Before the placeholder, so the slot reads as it did before the loan.
  if (reg) reg.home.insertBefore(reg.element, reg.home.firstChild);
}
