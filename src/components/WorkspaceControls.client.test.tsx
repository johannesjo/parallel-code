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
