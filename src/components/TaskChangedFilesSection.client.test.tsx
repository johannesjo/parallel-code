import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Task } from '../store/types';
import { UNCOMMITTED_SELECTION } from './CommitNavBar';
import { createChangeTour } from '../lib/create-change-tour';
import { collapseStoreMock } from './test-helpers/collapse-store-mock';
import { TaskChangedFilesSection } from './TaskChangedFilesSection';

// The shared mock mirrors the real accessors over a real Solid store (owned
// by ./test-helpers/collapse-store-mock, one instance per test file) so a
// toggle click round-trips through panelUserSize reactively, exactly like
// ui.ts does.
vi.mock('../store/store', async () => {
  const { collapseStoreMock } = await import('./test-helpers/collapse-store-mock');
  return {
    store: {},
    getProject: () => undefined,
    setActiveTask: vi.fn(),
    setTaskFocusedPanel: vi.fn(),
    isPanelFocused: () => false,
    openCanvasDocument: vi.fn(),
    registerFocusFn: vi.fn(),
    unregisterFocusFn: vi.fn(),
    panelUserSize: collapseStoreMock.panelUserSize,
    setPanelUserSize: collapseStoreMock.setPanelUserSize,
    isTaskSectionCollapsed: collapseStoreMock.isTaskSectionCollapsed,
    setTaskSectionCollapsed: collapseStoreMock.setTaskSectionCollapsed,
  };
});
vi.mock('../store/taskStatus', () => ({ isTaskWorking: () => false }));
vi.mock('./ChangedFilesList', () => ({
  // The mock reports an (empty) file set through the section's callback, the
  // way the real component's createEffect does on mount — so tests can assert
  // the reporting path stays live even while the section is collapsed.
  ChangedFilesList: (props: { onFilesChange?: (files: unknown[]) => void }) => {
    // Deliberately outside a tracked scope: the real component reports from a
    // createEffect, and the point here is that the callback is live while the
    // section is collapsed.
    // eslint-disable-next-line solid/reactivity
    props.onFilesChange?.([]);
    return null;
  },
}));
vi.mock('./CommitTreeOverlay', () => ({ CommitTreeOverlay: () => null }));
vi.mock('./ChangeTourButton', () => ({ ChangeTourButton: () => <div class="test-tour" /> }));
vi.mock('./FeatureHint', () => ({ FeatureHint: () => null }));
vi.mock('./understanding/ask-code-label', () => ({ askCodeModelLabel: () => 'model' }));

const disposers: Array<() => void> = [];

afterEach(() => {
  while (disposers.length > 0) disposers.pop()?.();
  document.body.replaceChildren();
  collapseStoreMock.reset();
});

function makeTask(): Task {
  return {
    id: 'task-1',
    name: 'Task',
    projectId: 'project-1',
    branchName: 'task/changes',
    worktreePath: '/tmp/task',
    agentIds: [],
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
    gitIsolation: 'worktree',
  };
}

function renderFiles(
  selectedCommit: string | null = null,
  withTour = false,
  onFilesChange?: (files: unknown[]) => void,
) {
  const container = document.createElement('div');
  document.body.append(container);
  disposers.push(
    render(
      () => (
        <TaskChangedFilesSection
          task={makeTask()}
          isActive
          commitList={[]}
          selectedCommit={selectedCommit}
          onCommitNavigate={() => undefined}
          onDiffFileClick={() => undefined}
          onFilesChange={onFilesChange}
          tour={withTour ? createChangeTour() : undefined}
        />
      ),
      container,
    ),
  );
  const toggle = container.querySelector<HTMLButtonElement>(
    '[aria-controls="task-1-changed-files-body"]',
  );
  if (!toggle) throw new Error('collapse toggle not rendered');
  return { container, toggle };
}

describe('TaskChangedFilesSection collapse', () => {
  it('keeps the heading summary and hides banners, list, and tour footer when collapsed', () => {
    const { container, toggle } = renderFiles(UNCOMMITTED_SELECTION, true);

    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.getAttribute('aria-label')).toBe('Hide changed files');
    expect(toggle.tagName).toBe('BUTTON');
    expect(toggle.getAttribute('type')).toBe('button');
    const body = container.querySelector('#task-1-changed-files-body');
    expect(body).not.toBeNull();
    expect((body as HTMLElement).style.display).toBe('contents');
    expect(container.textContent).toContain('Uncommitted changes only');
    expect(container.querySelector('.test-tour')).not.toBeNull();
    expect((container.firstElementChild as HTMLElement).style.minHeight).toBe('100px');

    toggle.click();

    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-label')).toBe('Show changed files');
    // The body stays mounted so ChangedFilesList keeps reporting counts to
    // TaskPanel (tour / walkthrough gating) while the section is collapsed;
    // it only contributes no layout.
    const hidden = container.querySelector('#task-1-changed-files-body');
    expect(hidden).not.toBeNull();
    expect((hidden as HTMLElement).style.display).toBe('none');
    // Hidden content is still in the DOM (textContent includes it).
    expect(container.textContent).toContain('Uncommitted changes only');
    // The heading row keeps its summary and its toggle.
    expect(container.textContent).toContain('No changes yet');
    expect(toggle.isConnected).toBe(true);
    expect((container.firstElementChild as HTMLElement).style.minHeight).toBe('');
    expect(collapseStoreMock.panelUserSize['task:task-1:collapsed:changed-files']).toBe(1);
  });

  it('restores the body in its old position and deletes the key when expanded', () => {
    const { container, toggle } = renderFiles(UNCOMMITTED_SELECTION, true);
    toggle.click();
    toggle.click();

    const body = container.querySelector('#task-1-changed-files-body');
    if (!body) throw new Error('changed-files body not restored');
    expect((body as HTMLElement).style.display).toBe('contents');
    // The heading row (with the toggle) sits before the body again; the banner
    // and the tour footer stay between them as before.
    expect(body.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    expect(container.textContent).toContain('Uncommitted changes only');
    expect(container.querySelector('.test-tour')).not.toBeNull();
    expect(collapseStoreMock.panelUserSize['task:task-1:collapsed:changed-files']).toBeUndefined();
  });

  it('keeps count callbacks flowing while collapsed (hidden, not unmounted)', () => {
    // The exact reported-bug scenario: a persisted-collapsed section must not
    // freeze TaskPanel's changedFileCount at 0 (it gates the tour and the
    // CardLine walkthrough). ChangedFilesList is hidden but mounted, so its
    // reporting callback fires on the hidden mount too.
    collapseStoreMock.setPanelUserSize('task:task-1:collapsed:changed-files', 1);
    const onFilesChange = vi.fn();
    renderFiles(null, false, onFilesChange);

    expect(onFilesChange).toHaveBeenCalled();
  });
});
