import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { Show } from 'solid-js';
import { render } from 'solid-js/web';
import { reconcile } from 'solid-js/store';
import { initShortcuts } from '../lib/shortcuts';
import { setStore, store } from '../store/core';
import { followWindowWidth } from '../store/narrow-window';
import { sidebarShown } from '../store/project-pages';
import {
  activateTaskFromPointer,
  focusSidebar,
  registerFocusFn,
  setProjectTasksCollapsed,
  toggleSidebar,
  unregisterFocusFn,
} from '../store/store';
import { resizeWindow } from '../store/test-helpers';
import type { Task } from '../store/types';
import { Sidebar } from './Sidebar';
import { WorkspaceControls } from './WorkspaceControls';

vi.mock('../lib/ipc', () => ({
  invoke: vi.fn(() => Promise.resolve(undefined)),
  fireAndForget: vi.fn(),
  Channel: vi.fn(),
}));

let host: HTMLDivElement;
let outside: HTMLButtonElement;
let dispose: (() => void) | undefined;

const task = (id: string, extra: Partial<Task> = {}): Task => ({
  id,
  name: id,
  projectId: 'web',
  branchName: `task/${id}`,
  worktreePath: `/repo/${id}`,
  agentIds: [],
  shellAgentIds: [],
  notes: '',
  lastPrompt: '',
  gitIsolation: 'worktree',
  baseBranch: 'main',
  ...extra,
});

function find<T extends HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`No ${selector}`);
  return element;
}
const list = () => find('[role="group"][aria-label="Tasks"]');
const groupToggle = () => find('[role="group"] .projects-toggle');
/** The task whose row has the ring, as a screen reader and the eye get it. */
const ringed = () => {
  const row = document.querySelector('[data-kbd-focused="true"]');
  expect(list().getAttribute('aria-activedescendant')).toBe(row?.id ?? null);
  return row?.querySelector('.task-item-name')?.textContent ?? null;
};

function press(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  document.activeElement?.dispatchEvent(event);
  return event;
}

/** Focus that came from a mouse press, which the browser does not mark :focus-visible. */
function stubPointerFocus(): void {
  const matches = Element.prototype.matches;
  vi.spyOn(Element.prototype, 'matches').mockImplementation(function (
    this: Element,
    selector: string,
  ) {
    return selector === ':focus-visible' ? false : matches.call(this, selector);
  });
}

beforeEach(() => {
  setStore('projects', [{ id: 'web', name: 'Website', path: '/repo', color: '#0af' }]);
  setStore('tasks', {
    one: task('one'),
    two: task('two', { coordinatorMode: true }),
    'two-a': task('two-a', { coordinatedBy: 'two' }),
    three: task('three'),
  });
  setStore('taskOrder', ['one', 'two', 'two-a', 'three']);
  setStore('activeTaskId', 'two');
  setStore('projectsCollapsed', true);
  host = document.createElement('div');
  outside = document.createElement('button');
  document.body.append(host, outside);
  dispose = render(() => <Sidebar />, host);
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  vi.restoreAllMocks();
  vi.useRealTimers();
  document.body.replaceChildren();
  setStore('tasks', reconcile({}));
  setStore('taskOrder', []);
  setStore('collapsedTaskOrder', []);
  setStore('activeTaskId', null);
  setStore('projectsCollapsed', false);
});

describe('Sidebar task list by keyboard', () => {
  it('shows the ring on the current task when Tab reaches the list, and moves it with the arrows', () => {
    list().focus();
    expect(ringed()).toBe('two');

    expect(press('ArrowDown').defaultPrevented).toBe(true);
    expect(ringed()).toBe('two-a');
    press('ArrowDown');
    expect(ringed()).toBe('three');
    press('ArrowUp');
    press('ArrowUp');
    press('ArrowUp');
    expect(ringed()).toBe('one');
    expect(store.activeTaskId).toBe('two');
  });

  it.each(['Enter', ' '])('opens the task with the ring on %j', (key) => {
    list().focus();
    press('ArrowUp');

    expect(press(key).defaultPrevented).toBe(true);

    expect(store.activeTaskId).toBe('one');
    expect(store.sidebarFocused).toBe(false);
  });

  // The opened task may show an approval, and Enter answers it.
  it.each([
    ['the list', () => list().focus()],
    ['a minimized row', () => find('.task-item[tabindex]').focus()],
  ])('keeps a held Enter on %s out of what it opens', (_from, focusRow) => {
    setStore('tasks', 'three', 'collapsed', true);
    setStore('taskOrder', ['one', 'two', 'two-a']);
    setStore('collapsedTaskOrder', ['three']);
    onTestFinished(initShortcuts());
    const pressed = vi.fn();
    outside.addEventListener('keydown', pressed);
    focusRow();
    press('Enter');
    outside.focus();

    expect(press('Enter', { repeat: true }).defaultPrevented).toBe(true);
    expect(pressed).not.toHaveBeenCalled();

    outside.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
    expect(press('Enter').defaultPrevented).toBe(false);
    press('Enter', { repeat: true });
    expect(pressed).toHaveBeenCalledTimes(2);
  });

  // A click leaves the keyboard on the list, so text meant for the task can end up here.
  it('does not open a task at a space in typed text', () => {
    vi.useFakeTimers({ toFake: ['performance'] });
    list().focus();
    press('ArrowUp');

    for (const key of 'I said no.  Stop ') {
      press(key, { shiftKey: /[A-Z]/.test(key) });
      vi.advanceTimersByTime(300);
    }
    expect(store.activeTaskId).toBe('two');
    expect(ringed()).toBe('one');

    vi.advanceTimersByTime(1000);
    press(' ');
    expect(store.activeTaskId).toBe('one');
  });

  it('scrolls to the ring, on a subtask too', () => {
    list().focus();
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    press('ArrowDown');
    expect(scrolled.mock.contexts).toEqual([document.querySelector('[data-kbd-focused="true"]')]);
  });

  it('leaves the pane shortcuts and the keys of its own buttons alone', () => {
    list().focus();
    expect(press('ArrowDown', { altKey: true }).defaultPrevented).toBe(false);
    expect(ringed()).toBe('two');

    groupToggle().focus();
    expect(press('ArrowDown').defaultPrevented).toBe(false);
    expect(ringed()).toBeNull();
  });

  it('shows no ring for a press between the rows until an arrow is used', () => {
    stubPointerFocus();
    list().focus();
    expect(ringed()).toBeNull();
    expect(store.sidebarFocused).toBe(false);

    press('Enter');
    expect(store.activeTaskId).toBe('two');
    press('ArrowDown');
    expect(ringed()).toBe('two');
  });

  it('does not pull the keyboard back once Tab has moved on', () => {
    focusSidebar();
    // A press in the current task's pane leaves the row marked in the store.
    activateTaskFromPointer('two');
    outside.focus();
    focusSidebar();

    groupToggle().focus();

    expect(document.activeElement).toBe(groupToggle());
  });

  // The next keys would act on the current task, or ask to close it.
  it.each(['one', 'website'])(
    'keeps the ring on %s while a question about it is up',
    async (name) => {
      // Without a worktree, closing asks git nothing.
      for (const id of ['one', 'two', 'two-a', 'three']) {
        setStore('tasks', id, 'gitIsolation', 'none');
      }
      const items = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
      list().focus();
      press('ArrowUp');
      if (name === 'website') press('ArrowUp');
      const id = list().getAttribute('aria-activedescendant');
      document
        .getElementById(id ?? '')
        ?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      items()
        .find((item) => /^(Close|Remove project…)$/.test(item.textContent ?? ''))
        ?.click();
      await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull());
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(document.activeElement?.closest('[role="dialog"]')).not.toBeNull();
      expect(list().getAttribute('aria-activedescendant')).toBe(id);

      press('Escape');
      await vi.waitFor(() => expect(document.activeElement).toBe(list()));
      await Promise.resolve();
      expect(list().getAttribute('aria-activedescendant')).toBe(id);
    },
  );

  it('is no stop for Tab while it has no row to put the ring on', () => {
    expect(list().tabIndex).toBe(0);
    setProjectTasksCollapsed('web', true);
    expect(list().tabIndex).toBe(-1);
  });
});

describe.each([
  ['Tab', () => list().focus()],
  ['the pane shortcut', focusSidebar],
])('Sidebar task list reached by %s', (_way, arrive) => {
  beforeEach(() => {
    arrive();
    press('ArrowDown');
    expect(ringed()).toBe('two-a');
  });

  it('gives up the ring to another control of the sidebar, and the keyboard outside it', () => {
    groupToggle().focus();
    expect(ringed()).toBeNull();
    expect(store.sidebarFocused).toBe(true);

    outside.focus();
    expect(store.sidebarFocused).toBe(false);
  });

  it('starts again from the current task when the keyboard comes back', () => {
    outside.focus();
    list().focus();
    expect(ringed()).toBe('two');
  });

  it('keeps the ring in place behind a menu or dialog', () => {
    for (const role of ['menu', 'dialog']) {
      const layer = document.createElement('div');
      layer.setAttribute('role', role);
      const inside = document.createElement('button');
      layer.append(inside);
      document.body.append(layer);
      inside.focus();
      expect(ringed()).toBe('two-a');
      list().focus();
      layer.remove();
      expect(ringed()).toBe('two-a');
    }
  });

  it('opens the menu of the row with the ring at the menu key, not at a press beside the rows', () => {
    const ask = (button: number) =>
      list().dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button }),
      );
    const menu = () => document.querySelector('[role="menu"]')?.getAttribute('aria-label');
    ask(2);
    expect(menu()).toBeUndefined();
    ask(-1);
    expect(menu()).toBe('Task two-a');
    press('Escape');
    expect(menu()).toBeUndefined();
    expect(ringed()).toBe('two-a');

    setStore('projectsCollapsed', false);
    for (const _above of ['two', 'one', 'Website']) press('ArrowUp');
    ask(-1);
    expect(menu()).toBe('Website actions');
  });

  it('drops the ring on a press beside every control, not when the window loses focus', async () => {
    list().dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    await Promise.resolve();
    expect(ringed()).toBe('two-a');

    list().blur();
    await Promise.resolve();
    expect(ringed()).toBeNull();
  });

  it('lets go of the keyboard when the sidebar is hidden', () => {
    dispose?.();
    dispose = undefined;
    expect(store.sidebarFocused).toBe(false);
  });
});

describe('the keyboard in a sidebar that hides', () => {
  const taken: string[] = [];
  const targets = ['two:notes', 'task-board', 'new-task'];
  const narrow = () => resizeWindow({ width: 1000 });
  const settled = () => new Promise((done) => setTimeout(done));

  beforeEach(() => {
    dispose?.();
    taken.length = 0;
    for (const key of targets) registerFocusFn(key, () => taken.push(key));
    setStore('focusedPanel', { two: 'notes' });
    dispose = render(() => {
      followWindowWidth();
      return (
        <Show when={sidebarShown()}>
          <Sidebar />
        </Show>
      );
    }, host);
  });

  afterEach(() => {
    for (const key of targets) unregisterFocusFn(key);
    resizeWindow({ width: 1400 });
    setStore({
      sidebarVisible: true,
      boardView: false,
      showNewTaskPanel: false,
      newTaskPanelFocused: false,
    });
  });

  it('goes on to the current task when a narrow window hides it', async () => {
    list().focus();
    narrow();
    await settled();
    expect(document.querySelector('.sidebar-panel')).toBeNull();
    expect(store.sidebarFocused).toBe(false);
    expect(taken).toEqual(['two:notes']);
  });

  // From a task's text field or terminal, the shortcut that hid the sidebar would not show it.
  it.each([
    ['the list', list],
    ['another control', groupToggle],
  ])('goes to the button that shows it again when the user hides it from %s', async (_from, at) => {
    const titleBar = document.body.appendChild(document.createElement('div'));
    const disposeControls = render(() => <WorkspaceControls />, titleBar);
    try {
      at().focus();
      toggleSidebar();
      await settled();
      expect(document.querySelector('.sidebar-panel')).toBeNull();
      expect(document.activeElement?.getAttribute('aria-label')).toContain('Show sidebar');
      expect(taken).toEqual([]);
    } finally {
      disposeControls();
    }
  });

  it('goes on to the draft of a new task that is open', async () => {
    setStore('showNewTaskPanel', true);
    groupToggle().focus();
    narrow();
    await settled();
    expect(taken).toEqual(['new-task']);
  });

  it('goes on to the board that covers the tasks', async () => {
    setStore('boardView', true);
    groupToggle().focus();
    narrow();
    await settled();
    expect(taken).toEqual(['task-board']);
  });

  it('stays in a field that has it, also when the sidebar comes back', async () => {
    outside.focus();
    // A click on a task leaves the sidebar's claim while the task takes the keyboard.
    setStore('sidebarFocused', true);
    outside.focus();
    narrow();
    resizeWindow({ width: 1400 });
    await settled();
    expect(taken).toEqual([]);
    expect(document.activeElement).toBe(outside);
  });

  it('is left alone when it was not in the sidebar', async () => {
    toggleSidebar();
    await settled();
    expect(taken).toEqual([]);
  });
});
