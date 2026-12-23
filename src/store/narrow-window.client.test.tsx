// Runs against the real media query: the test window is resized as a user would.
import { createRoot } from 'solid-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setStore, store } from './core';
import { registerFocusFn, unregisterFocusFn } from './focused-panel';
import { followWindowWidth } from './narrow-window';
import { sidebarOpen, sidebarShown } from './project-pages';
import { resizeWindow } from './test-helpers';
import type { Task } from './types';
import { toggleSidebar } from './ui';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock('./persistence', () => ({ saveState: vi.fn() }));

const WIDE = 1120;
const NARROW = 1119;

let dispose: () => void;

beforeEach(() => {
  resizeWindow({ width: WIDE });
  setStore({
    sidebarVisible: true,
    sidebarInNarrowWindow: false,
    sidebarFocused: false,
    focusMode: false,
    boardView: false,
    boardPeek: false,
    showNewTaskPanel: false,
    projects: [],
    tasks: { t1: { id: 't1', agentIds: ['agent'], shellAgentIds: [] } as unknown as Task },
    taskOrder: ['t1'],
    activeTaskId: 't1',
    focusedPanel: { t1: 'notes' },
  });
  dispose = createRoot((stop) => {
    followWindowWidth();
    return stop;
  });
});

afterEach(() => {
  dispose();
  document.body.replaceChildren();
  resizeWindow({ width: 1400 });
});

describe('the sidebar in a narrow window', () => {
  it('hides by itself and comes back in a wide one, keeping the saved choice', () => {
    expect(sidebarShown()).toBe(true);
    resizeWindow({ width: NARROW });
    expect(sidebarShown()).toBe(false);
    expect(store.sidebarVisible).toBe(true);
    resizeWindow({ width: WIDE });
    expect(sidebarShown()).toBe(true);
  });

  it('stays once the user opens it there, until the window has been wide again', () => {
    resizeWindow({ width: NARROW });
    toggleSidebar();
    expect(sidebarShown()).toBe(true);
    resizeWindow({ width: 640 });
    expect(sidebarShown()).toBe(true);
    resizeWindow({ width: WIDE });
    expect(sidebarShown()).toBe(true);
    resizeWindow({ width: NARROW });
    expect(sidebarShown()).toBe(false);
  });

  it('has a choice of its own, which leaves the one for a wide window alone', () => {
    toggleSidebar();
    expect(sidebarOpen()).toBe(false);
    resizeWindow({ width: NARROW });
    toggleSidebar();
    expect(sidebarOpen()).toBe(true);
    resizeWindow({ width: WIDE });
    expect(sidebarOpen()).toBe(false);
  });

  // At start the state arrives while the window still has its size without the saved zoom.
  it('keeps a choice restored before the zoom makes the window narrow', () => {
    setStore('sidebarInNarrowWindow', true);
    resizeWindow({ width: NARROW });
    expect(sidebarShown()).toBe(true);
  });
});

describe('the keyboard when the sidebar hides by itself', () => {
  const focused: string[] = [];
  const keys = ['t1:notes', 'task-board'];

  beforeEach(() => {
    focused.length = 0;
    for (const key of keys) registerFocusFn(key, () => focused.push(key));
  });

  afterEach(() => {
    for (const key of keys) unregisterFocusFn(key);
  });

  it('goes on to the active task', async () => {
    setStore('sidebarFocused', true);
    resizeWindow({ width: NARROW });
    await Promise.resolve();
    expect(store.sidebarFocused).toBe(false);
    expect(focused).toEqual(['t1:notes']);
  });

  it('goes on to the board', async () => {
    setStore({ boardView: true, sidebarFocused: true });
    resizeWindow({ width: NARROW });
    await Promise.resolve();
    expect(focused).toEqual(['task-board']);
  });

  // A click on a task in the sidebar leaves the sidebar's claim while the task takes the keyboard.
  it('stays in a field that has it, also when the sidebar comes back', async () => {
    const field = document.body.appendChild(document.createElement('textarea'));
    field.focus();
    setStore('sidebarFocused', true);
    resizeWindow({ width: NARROW });
    await Promise.resolve();
    expect(store.sidebarFocused).toBe(false);
    expect(focused).toEqual([]);
    expect(document.activeElement).toBe(field);
  });

  it('stays in a sidebar the user opened in the narrow window', () => {
    resizeWindow({ width: NARROW });
    toggleSidebar();
    setStore('sidebarFocused', true);
    resizeWindow({ width: WIDE });
    expect(store.sidebarFocused).toBe(true);
  });
});
