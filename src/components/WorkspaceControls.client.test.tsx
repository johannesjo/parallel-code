import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setStore, store } from '../store/core';
import { takeVisualizationsStopped } from '../store/visualizations';
import { WorkspaceControls } from './WorkspaceControls';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(async () => ({})) }));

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
});
