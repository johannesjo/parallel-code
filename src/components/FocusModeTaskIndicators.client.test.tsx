import { render } from 'solid-js/web';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../store/store', () => ({
  store: {
    tasks: { 'doc-agent-p1': { id: 'doc-agent-p1' } },
    boardView: false,
    activeTaskId: null,
  },
  getTaskAttentionState: () => 'idle',
  getTaskDotStatus: () => 'busy',
  activateTaskFromPointer: vi.fn(),
}));
vi.mock('../store/navigation', () => ({
  openPanelOrder: () => ['doc-agent-p1'],
  openItemName: () => 'Brief',
}));
vi.mock('./DocStatusGlyph', () => ({
  heldDocState: (id: string) => `state-of-${id}`,
  DocStatusGlyph: (props: { state: string }) => <span data-testid="glyph">{props.state}</span>,
}));
vi.mock('./StatusDot', () => ({ StatusDot: () => <span data-testid="task-dot" /> }));

import { FocusModeTaskIndicators } from './FocusModeTaskIndicators';

describe('FocusModeTaskIndicators', () => {
  it('shows the document glyph, not the task dot, for a document item', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const dispose = render(() => <FocusModeTaskIndicators />, host);
    expect(host.querySelector('[data-testid="glyph"]')?.textContent).toBe('state-of-p1');
    expect(host.querySelector('[data-testid="task-dot"]')).toBeNull();
    dispose();
    host.remove();
  });
});
