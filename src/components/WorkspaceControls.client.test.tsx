import { createSignal, type JSX } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useViewWanted } from '../lib/dialog-stack';
import { setStore, store } from '../store/core';
import { resizeWindow } from '../store/test-helpers';
import { takeVisualizationsStopped } from '../store/visualizations';
import { Dialog } from './Dialog';
import { WorkspaceControls } from './WorkspaceControls';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(async () => ({})) }));

it('offers to widen the sidebar a narrow window narrows', () => {
  const host = document.body.appendChild(document.createElement('div'));
  const dispose = render(() => <WorkspaceControls />, host);
  const button = () => host.querySelector<HTMLButtonElement>('button[aria-label*="sidebar"]');
  const label = () => button()?.getAttribute('aria-label');
  try {
    expect(label()).toContain('Narrow the sidebar');
    resizeWindow({ width: 1000 });
    expect(label()).toContain('Widen the sidebar');
    button()?.click();
    expect(label()).toContain('Narrow the sidebar');
  } finally {
    dispose();
    host.remove();
    setStore('sidebarInNarrowWindow', false);
    resizeWindow({ width: 1400 });
  }
});

it('offers tiles only while they are turned on', () => {
  const host = document.body.appendChild(document.createElement('div'));
  const dispose = render(() => <WorkspaceControls />, host);
  const views = () =>
    [...host.querySelectorAll('[aria-label="Workspace view"] button')].map(
      (button) => button.getAttribute('aria-label')?.split(':')[0],
    );
  try {
    expect(views()).toEqual(['Focus', 'Tiles', 'Board']);
    setStore('tilesEnabled', false);
    expect(views()).toEqual(['Focus', 'Board']);
  } finally {
    dispose();
    host.remove();
    setStore('tilesEnabled', true);
  }
});

describe('WorkspaceControls visualizations button', () => {
  let host: HTMLDivElement;
  let dispose: () => void = () => undefined;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    setStore('showVisualizations', false);
    dispose = render(() => <WorkspaceControls />, host);
  });

  afterEach(() => {
    dispose();
    host.remove();
    setStore('showVisualizations', false);
    takeVisualizationsStopped();
  });

  const button = () =>
    host.querySelector<HTMLButtonElement>('button[aria-label^="Visualizations"]');

  it('opens the visualizations view, running its page', () => {
    button()?.click();
    expect(store.showVisualizations).toBe(true);
    expect(takeVisualizationsStopped()).toBe(false);
  });

  it('opens the view with its page held back on shift-click', () => {
    button()?.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
    expect(store.showVisualizations).toBe(true);
    expect(takeVisualizationsStopped()).toBe(true);
  });
});

describe('WorkspaceControls board button', () => {
  let host: HTMLDivElement;
  let dispose: () => void = () => undefined;

  const boardButton = (): HTMLButtonElement => {
    const button = host.querySelector<HTMLButtonElement>('[aria-label^="Board:"]');
    if (!button) throw new Error('missing board button');
    return button;
  };

  beforeEach(() => {
    setStore('boardView', true);
    setStore('boardPeek', true);
    setStore('showNewTaskPanel', false);
    setStore('githubIssuesProjectId', null);
    host = document.createElement('div');
    document.body.appendChild(host);
    dispose = render(() => <WorkspaceControls />, host);
  });

  afterEach(() => {
    dispose();
    host.remove();
  });

  it('closes the task open beside the board, keeping the board', () => {
    boardButton().click();
    expect(store.boardPeek).toBe(false);
    expect(store.boardView).toBe(true);
  });

  it('leaves a draft beside the board to its own Cancel', () => {
    setStore('showNewTaskPanel', true);
    boardButton().click();
    expect(store.boardPeek).toBe(true);
    expect(store.boardView).toBe(true);
  });

  describe('with the side panel covered', () => {
    let disposeCover: () => void = () => undefined;
    const [covered, setCovered] = createSignal(true);

    const cover = (component: () => JSX.Element) => {
      const root = host.appendChild(document.createElement('div'));
      setCovered(true);
      disposeCover = render(component, root);
    };

    afterEach(() => disposeCover());

    const expectOnePressEach = () => {
      boardButton().click();
      expect(covered()).toBe(false);
      expect(store.boardPeek).toBe(true);

      boardButton().click();
      expect(store.boardPeek).toBe(false);
    };

    it('closes a viewer first and the panel with the next press', () => {
      cover(() => (
        <Dialog open={covered()} fullWindow onClose={() => setCovered(false)}>
          changes
        </Dialog>
      ));
      expectOnePressEach();
    });

    it('leaves a fullscreen canvas first and the panel with the next press', () => {
      cover(() => {
        useViewWanted(covered, () => setCovered(false));
        return null;
      });
      expectOnePressEach();
    });

    it('keeps the panel while the viewer stays for work it holds', () => {
      cover(() => (
        <Dialog
          open={covered()}
          fullWindow
          closeOnBackdrop={false}
          onClose={() => setCovered(false)}
        >
          a half-written comment
        </Dialog>
      ));
      boardButton().click();
      expect(covered()).toBe(true);
      expect(store.boardPeek).toBe(true);
    });
  });
});
