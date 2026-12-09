import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MacTitleBar } from './MacTitleBar';

// Stand-ins for the real controls: the test is about where the bar places
// them, not how they look. The real overlays span the whole bar.
vi.mock('./WorkspaceControls', () => ({
  WorkspaceControls: () => (
    <div class="workspace-controls">
      <button type="button">Settings</button>
    </div>
  ),
}));
vi.mock('./FocusModeTaskIndicators', () => ({
  FocusModeTaskIndicators: () => <div class="focus-mode-task-indicators" />,
}));
vi.mock('./TaskBoardControls', () => ({
  TaskBoardControls: () => <div class="task-board-controls" />,
}));

const DRAG_REGION = '[data-tauri-drag-region]';

describe('MacTitleBar', () => {
  let container: HTMLDivElement;
  let dispose: (() => void) | undefined;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    dispose = render(() => <MacTitleBar />, container);
  });

  afterEach(() => {
    dispose?.();
    container.remove();
  });

  // Chromium passes app-region: drag down to descendants, and Electron lets
  // the later of two overlapping regions win. A full-width overlay inside the
  // drag region therefore re-covered the workspace controls before it, and
  // on macOS their clicks dragged the window instead.
  it('keeps the full-width overlays out of the window-drag region', () => {
    for (const selector of ['.focus-mode-task-indicators', '.task-board-controls']) {
      const overlay = container.querySelector(selector);
      expect(overlay, selector).not.toBeNull();
      expect(overlay?.closest(DRAG_REGION), selector).toBeNull();
    }
  });

  // The drag region covers the whole bar, so it must come before the
  // controls for their no-drag carve-out to win.
  it('puts the window-drag region before the workspace controls', () => {
    const dragRegion = container.querySelector(DRAG_REGION);
    const controls = container.querySelector('.workspace-controls');
    expect(dragRegion).not.toBeNull();
    expect(controls).not.toBeNull();
    if (!dragRegion || !controls) return;
    expect(
      dragRegion.compareDocumentPosition(controls) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
  });
});
