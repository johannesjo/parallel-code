import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { performVizAction, showNotification } = vi.hoisted(() => ({
  performVizAction: vi.fn(async (): Promise<unknown> => undefined),
  showNotification: vi.fn(),
}));
vi.mock('./actions', () => ({ performVizAction }));
vi.mock('./live-snapshot', () => ({
  liveVizSnapshot: () => ({ version: 1, projects: [], tasks: [] }),
}));
vi.mock('./star-map.html?raw', () => ({ default: '<p>stars</p>' }));
vi.mock('./skyline.html?raw', () => ({ default: '<p>city</p>' }));
vi.mock('./garden.html?raw', () => ({ default: '<p>garden</p>' }));
vi.mock('./village.html?raw', () => ({ default: '<p>village</p>' }));
vi.mock('../store/notification', () => ({ showNotification }));
// Task t1's agent waits on a question, in a chat: its cards need no terminal to read.
vi.mock('../store/taskStatus', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../store/taskStatus')>()),
  getTaskOpenQuestion: (taskId: string) => (taskId === 't1' ? { agentId: 'a1', since: 0 } : null),
}));
vi.mock('../store/agent-chat', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../store/agent-chat')>()),
  isAgentChat: () => true,
}));

import { initShortcuts, matchesGlobalShortcut, registerShortcut } from '../lib/shortcuts';
import { setStore, store } from '../store/core';
import { openVisualizationsStopped, saveVisualization } from '../store/visualizations';
import { openVizAnswer, vizAnswer } from './answer-state';
import { VisualizationsOverlay } from './VisualizationsOverlay';

// SHA-256 of "<p>farm</p>", from `printf '<p>farm</p>' | sha256sum`.
const FARM_DIGEST = 'f25eea104d8cf755a2266c80dd9c39e2422a258be9458de9bcce23ab6b327a5b';
const farm = { id: 'v1', name: 'Farm', html: '<p>farm</p>' };
const stop = { pcViz: 1, type: 'action', id: 1, action: { action: 'stopAgent', taskId: 't1' } };

let dispose: (() => void) | undefined;
const onClose = vi.fn();

function mount(): void {
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <VisualizationsOverlay onClose={onClose} />, host);
}

const frame = () => document.querySelector('iframe') as HTMLIFrameElement;
const button = (label: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);

/** Stands in for the user picking a file in the Import dialog. */
function importFile(name: string, text: string): void {
  const input = document.querySelector('input[type=file]') as HTMLInputElement;
  Object.defineProperty(input, 'files', { value: [new File([text], name)], configurable: true });
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

/** A task shown beside the page, and in it a terminal's input, as the app's workspace has. */
function showTaskBeside(): HTMLTextAreaElement {
  setStore({ tasks: { t1: { id: 't1' } } as never, activeTaskId: 't1', vizSidePanel: true });
  const workspace = document.createElement('div');
  workspace.className = 'task-workspace viz-side-panel';
  const terminal = document.createElement('textarea');
  workspace.append(terminal);
  document.body.append(workspace);
  return terminal;
}

const sideTab = () => document.querySelector<HTMLButtonElement>('[aria-label="Close side panel"]');

/** Stands in for the page inside the frame saying something to the app. */
function fromFrame(data: unknown): void {
  const event = new MessageEvent('message', { data });
  Object.defineProperty(event, 'source', { value: frame().contentWindow });
  window.dispatchEvent(event);
}

beforeEach(() => {
  vi.clearAllMocks();
  // happy-dom loads no frame from an address, leaves it without a window and logs an
  // error for each. Reading an empty inline page instead gives every frame a window.
  const getAttribute = HTMLIFrameElement.prototype.getAttribute;
  vi.spyOn(HTMLIFrameElement.prototype, 'getAttribute').mockImplementation(function (
    this: HTMLIFrameElement,
    name: string,
  ) {
    return name === 'srcdoc' ? '' : getAttribute.call(this, name);
  });
  setStore({
    visualizations: [],
    activeVisualizationId: null,
    showVisualizations: true,
    vizSidePanel: false,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  dispose?.();
  document.body.replaceChildren();
});

describe('Visualizations view', () => {
  it('offers the built-in pages first, the star map leading, then the user’s own pages', () => {
    setStore('visualizations', [farm]);
    mount();
    const options = [...document.querySelectorAll('option')].map((o) => o.textContent);
    expect(options).toEqual(['Star map', 'Star map 3D', 'Skyline', 'Garden', 'Village', 'Farm']);
    expect(frame().title).toBe('Star map');
    expect(frame().contentWindow).not.toBeNull();
    expect(frame().getAttribute('sandbox')).toBe('allow-scripts allow-forms');
    expect(frame().getAttribute('src')).toBe('pc-viz://frame/');
  });

  it('shows the page the user picks, in a frame of its own', () => {
    setStore('visualizations', [farm]);
    mount();
    const first = frame();
    const select = document.querySelector('select') as HTMLSelectElement;
    select.value = 'v1';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(store.activeVisualizationId).toBe('v1');
    expect(frame().title).toBe('Farm');
    expect(frame()).not.toBe(first);
  });

  it('shows a page added while the view is open, and names it in the picker', () => {
    mount();
    const id = saveVisualization('Barn', '<p>barn</p>');
    const picked = [...document.querySelectorAll('option')].filter((option) => option.selected);
    expect(picked.map((option) => option.textContent)).toEqual(['Barn']);
    expect((document.querySelector('select') as HTMLSelectElement).value).toBe(id);
    expect(frame().title).toBe('Barn');
  });

  it('adds an imported file under its name and shows it', async () => {
    mount();
    importFile('Farm.html', '<p>farm</p>');
    await vi.waitFor(() => expect(frame().title).toBe('Farm'));
    expect(store.visualizations.map(({ name, html }) => ({ name, html }))).toEqual([
      { name: 'Farm', html: '<p>farm</p>' },
    ]);
    expect(showNotification).not.toHaveBeenCalled();
  });

  it('refuses a file that takes a built-in page’s name, which the question about agents shows', async () => {
    mount();
    importFile(' star MAP.htm', '<p>not the star map</p>');
    await vi.waitFor(() => expect(showNotification).toHaveBeenCalledTimes(1));
    expect(showNotification.mock.calls[0][0]).toContain('built-in visualization');
    expect(store.visualizations).toEqual([]);
  });

  it('keeps the built-in page, and removes one of the user’s after asking', () => {
    setStore({ visualizations: [farm], activeVisualizationId: null });
    mount();
    expect(button('Remove')?.disabled).toBe(true);

    setStore('activeVisualizationId', 'v1');
    expect(button('Remove')?.disabled).toBe(false);
    button('Remove')?.click();
    expect(store.visualizations).toEqual([farm]);
    [...document.querySelectorAll('button')].filter((b) => b.textContent === 'Remove')[1].click();
    expect(store.visualizations).toEqual([]);
    expect(frame().title).toBe('Star map');
  });

  it('restyles a running page’s cards when the app’s theme changes', async () => {
    mount();
    const post = vi.spyOn(frame().contentWindow as Window, 'postMessage');
    fromFrame({ pcViz: 1, type: 'ready' });
    const root = document.documentElement;
    try {
      // As the app applies a theme: its variables on the root, then the look named.
      root.style.setProperty('--warning', '#123456');
      root.dataset.look = 'test-look';
      await vi.waitFor(() =>
        expect(post).toHaveBeenCalledWith(
          expect.objectContaining({
            type: 'style',
            css: expect.stringContaining('--pc-needs-you: #123456;'),
          }),
          '*',
        ),
      );
    } finally {
      root.style.removeProperty('--warning');
      delete root.dataset.look;
    }
  });

  it('lets the built-in page act on agents without asking', async () => {
    mount();
    fromFrame(stop);
    await vi.waitFor(() => expect(performVizAction).toHaveBeenCalledWith(stop.action));
    expect(button('Allow')).toBeUndefined();
  });

  it('asks before one of the user’s pages acts, and does nothing when they decline', async () => {
    setStore({ visualizations: [farm], activeVisualizationId: 'v1' });
    mount();
    fromFrame(stop);
    await vi.waitFor(() => expect(button('Not now')).toBeDefined());
    expect(document.body.textContent).toContain('wants to stop an agent');
    button('Not now')?.click();
    await vi.waitFor(() => expect(button('Not now')).toBeUndefined());
    expect(performVizAction).not.toHaveBeenCalled();
    expect(store.visualizations[0].grantedDigest).toBeUndefined();
  });

  it('does not ask again after a no, until the page is opened again', async () => {
    setStore({ visualizations: [farm], activeVisualizationId: 'v1' });
    mount();
    fromFrame(stop);
    await vi.waitFor(() => expect(button('Not now')).toBeDefined());
    button('Not now')?.click();
    await vi.waitFor(() => expect(button('Not now')).toBeUndefined());

    fromFrame({ ...stop, id: 2 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(button('Not now')).toBeUndefined();

    dispose?.();
    mount();
    fromFrame({ ...stop, id: 3 });
    await vi.waitFor(() => expect(button('Not now')).toBeDefined());
    expect(performVizAction).not.toHaveBeenCalled();
  });

  it('lets an allowed page start ten tasks in a row, and no more', async () => {
    setStore({
      visualizations: [{ ...farm, grantedDigest: FARM_DIGEST }],
      activeVisualizationId: 'v1',
    });
    mount();
    const start = { action: 'newTask', projectId: 'p1', prompt: 'Plough the field' };
    for (let id = 1; id <= 12; id++) fromFrame({ pcViz: 1, type: 'action', id, action: start });
    await vi.waitFor(() => expect(performVizAction).toHaveBeenCalledTimes(10));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(performVizAction).toHaveBeenCalledTimes(10);
  });

  it('remembers an allowed page by its exact content and stops asking', async () => {
    setStore({ visualizations: [farm], activeVisualizationId: 'v1' });
    mount();
    fromFrame(stop);
    await vi.waitFor(() => expect(button('Allow')).toBeDefined());
    button('Allow')?.click();
    await vi.waitFor(() => expect(performVizAction).toHaveBeenCalledTimes(1));
    expect(store.visualizations[0].grantedDigest).toBe(FARM_DIGEST);

    fromFrame({ ...stop, id: 2 });
    await vi.waitFor(() => expect(performVizAction).toHaveBeenCalledTimes(2));
    expect(button('Allow')).toBeUndefined();
  });

  it('asks again when the permission on record is for different content', async () => {
    setStore({
      visualizations: [{ ...farm, grantedDigest: 'digest-of-an-older-version' }],
      activeVisualizationId: 'v1',
    });
    mount();
    fromFrame(stop);
    await vi.waitFor(() => expect(button('Allow')).toBeDefined());
    expect(performVizAction).not.toHaveBeenCalled();
  });

  it('stops a page that floods the app, leaves it removable, and runs it again when asked', () => {
    setStore({ visualizations: [farm], activeVisualizationId: 'v1' });
    mount();
    for (let count = 0; count < 201; count++) fromFrame('noise');
    expect(document.querySelector('iframe')).toBeNull();
    expect(document.body.textContent).toContain('“Farm” was stopped');
    expect(button('Remove')?.disabled).toBe(false);

    button('Run')?.click();
    expect(frame().title).toBe('Farm');
  });

  it('opens without running the page when asked to, for that one opening', () => {
    setStore({ visualizations: [farm], activeVisualizationId: 'v1' });
    openVisualizationsStopped();
    mount();
    expect(document.querySelector('iframe')).toBeNull();
    expect(document.body.textContent).toContain('“Farm” is not running');
    expect(button('Remove')?.disabled).toBe(false);

    // Another page was not held back, so picking it runs it.
    const select = document.querySelector('select') as HTMLSelectElement;
    select.value = 'built-in:star-map';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(frame().title).toBe('Star map');

    dispose?.();
    setStore('activeVisualizationId', 'v1');
    mount();
    expect(frame().title).toBe('Farm');
  });

  it('hands Build with an agent to a new task, named from its prompt rather than a stock name', () => {
    setStore({
      projects: [{ id: 'p1', name: 'Shop', path: '/shop' }],
      showNewTaskPanel: false,
      newTaskPrefillPrompt: null,
    } as never);
    mount();
    button('Build with an agent')?.click();
    expect(store.showVisualizations).toBe(false);
    expect(store.showNewTaskPanel).toBe(true);
    expect(store.newTaskPrefillPrompt).toMatchObject({ name: '', projectId: null });
    expect(store.newTaskPrefillPrompt?.prompt).toMatch(/^Build a visualization for Parallel Code/);
  });

  it('shows a task draft that is already open, rather than filling it with the instructions', () => {
    const draft = { prompt: 'Half typed', projectId: 'p1' };
    setStore({
      projects: [{ id: 'p1', name: 'Shop', path: '/shop' }],
      showNewTaskPanel: true,
      newTaskPrefillPrompt: draft,
    } as never);
    mount();
    button('Build with an agent')?.click();
    expect(store.showVisualizations).toBe(false);
    expect(store.newTaskPrefillPrompt).toEqual(draft);
    expect(showNotification).toHaveBeenCalledWith(
      'Finish or dismiss your open task draft before starting another',
    );
  });

  it('closes when the page passes on an Escape press, and from its Close button', () => {
    mount();
    fromFrame({ pcViz: 1, type: 'close' });
    button('Close')?.click();
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('closes an answer panel before itself, and with the page that opened it', async () => {
    setStore('visualizations', [farm]);
    mount();
    const answerPanel = () => document.querySelector('.viz-answer');
    openVizAnswer('t1');
    await vi.waitFor(() => expect(answerPanel()).not.toBeNull());
    fromFrame({ pcViz: 1, type: 'close' });
    await vi.waitFor(() => expect(answerPanel()).toBeNull());
    expect(onClose).not.toHaveBeenCalled();
    fromFrame({ pcViz: 1, type: 'close' });
    expect(onClose).toHaveBeenCalledTimes(1);

    openVizAnswer('t1');
    await vi.waitFor(() => expect(answerPanel()).not.toBeNull());
    const select = document.querySelector('select') as HTMLSelectElement;
    select.value = 'v1';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(answerPanel()).toBeNull();
    expect(vizAnswer()).toBeNull();
  });

  it('closes the task beside the page before itself, on Escape in the page and from its tab', () => {
    showTaskBeside();
    mount();
    const overlay = document.querySelector('.viz-overlay');
    expect(overlay?.classList.contains('has-side-panel')).toBe(true);
    // Not modal: the task beside it is for use.
    expect(overlay?.getAttribute('aria-modal')).toBeNull();
    fromFrame({ pcViz: 1, type: 'close' });
    expect(store.vizSidePanel).toBe(false);
    expect(sideTab()).toBeNull();
    expect(overlay?.getAttribute('aria-modal')).toBe('true');
    expect(onClose).not.toHaveBeenCalled();

    setStore('vizSidePanel', true);
    sideTab()?.click();
    expect(store.vizSidePanel).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
    fromFrame({ pcViz: 1, type: 'close' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('lets the task beside it keep focus and its keys, and takes focus back when it goes', () => {
    const terminal = showTaskBeside();
    const behind = vi.fn();
    const off = [
      initShortcuts(),
      registerShortcut({ key: 'F9', modifiers: {}, global: true, handler: behind }),
      registerShortcut({ key: 'Escape', modifiers: {}, dialogSafe: true, handler: vi.fn() }),
    ];
    const escape = () => new KeyboardEvent('keydown', { key: 'Escape' });
    try {
      mount();
      terminal.focus();
      expect(document.activeElement).toBe(terminal);
      // As in the workspace: the app's shortcuts work, and Escape is the agent's.
      terminal.dispatchEvent(new KeyboardEvent('keydown', { key: 'F9', bubbles: true }));
      expect(behind).toHaveBeenCalledTimes(1);
      expect(matchesGlobalShortcut(escape())).toBe(false);

      // Its task closed: focus must not stay in a terminal the view now covers.
      setStore('activeTaskId', null);
      expect(document.activeElement).toBe(frame());
      expect(matchesGlobalShortcut(escape())).toBe(true);
      // Nor does the next task that becomes active dock unasked.
      setStore('activeTaskId', 't1');
      expect(document.querySelector('.viz-overlay.has-side-panel')).toBeNull();
    } finally {
      off.forEach((stop) => stop());
    }
  });

  it('holds back app shortcuts that would act on the workspace behind it', () => {
    const behind = vi.fn();
    const ownUi = vi.fn();
    const off = [
      initShortcuts(),
      registerShortcut({ key: 'F9', modifiers: {}, global: true, handler: behind }),
      // What the app marks dialog-safe opens its own UI: Help, Settings, Escape, zoom.
      registerShortcut({ key: 'F8', modifiers: {}, dialogSafe: true, handler: ownUi }),
    ];
    const press = (key: string) =>
      window.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true }));
    try {
      press('F9');
      expect(behind).toHaveBeenCalledTimes(1);
      mount();
      press('F9');
      press('F8');
      expect(behind).toHaveBeenCalledTimes(1);
      expect(ownUi).toHaveBeenCalledTimes(1);
    } finally {
      off.forEach((stop) => stop());
    }
  });
});
