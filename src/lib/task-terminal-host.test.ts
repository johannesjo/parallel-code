// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import {
  borrowTaskTerminal,
  isTaskTerminalBorrowed,
  registerTaskTerminal,
  releaseTaskTerminal,
  terminalBorrow,
} from './task-terminal-host';

function slot(): { element: HTMLElement; home: HTMLElement } {
  const home = document.createElement('div');
  const element = document.createElement('div');
  home.append(element);
  return { element, home };
}

afterEach(() => releaseTaskTerminal());

describe('task terminal host', () => {
  it('moves the terminal into the container and back home', () => {
    const { element, home } = slot();
    const container = document.createElement('div');
    registerTaskTerminal('t1', element, home);

    borrowTaskTerminal('t1', container, 'notes.md');
    expect(container.contains(element)).toBe(true);
    expect(isTaskTerminalBorrowed('t1')).toBe(true);
    expect(terminalBorrow()?.label).toBe('notes.md');

    releaseTaskTerminal();
    expect(home.firstChild).toBe(element);
    expect(isTaskTerminalBorrowed('t1')).toBe(false);
  });

  it('lets one borrower at a time: a second borrow returns the first terminal', () => {
    const a = slot();
    const b = slot();
    registerTaskTerminal('a', a.element, a.home);
    registerTaskTerminal('b', b.element, b.home);
    const container = document.createElement('div');

    borrowTaskTerminal('a', container, 'one');
    borrowTaskTerminal('b', container, 'two');

    expect(a.home.contains(a.element)).toBe(true);
    expect(container.contains(b.element)).toBe(true);
  });

  it('gives the terminal back when its task unregisters', () => {
    const { element, home } = slot();
    const unregister = registerTaskTerminal('t1', element, home);
    borrowTaskTerminal('t1', document.createElement('div'), 'x');

    unregister();

    expect(home.contains(element)).toBe(true);
    expect(isTaskTerminalBorrowed('t1')).toBe(false);
  });

  it('ignores a borrow for a task without a registered terminal', () => {
    borrowTaskTerminal('none', document.createElement('div'), 'x');
    expect(terminalBorrow()).toBeNull();
  });
});
