import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import type { ExtraFolderChanges } from '../ipc/types';
import { invoke } from '../lib/ipc';
import type { Task } from '../store/types';
import { UNCOMMITTED_SELECTION } from './CommitNavBar';
import { createChangeTour } from '../lib/create-change-tour';
import { collapseStoreMock } from './test-helpers/collapse-store-mock';
import { TaskChangedFilesSection } from './TaskChangedFilesSection';

vi.mock('../lib/ipc', () => ({
  invoke: vi.fn(),
}));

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
// The task's own list has its own tests; here it only needs to be in the page
// and to report an (empty) file set the way the real component's createEffect
// does on mount, so tests can assert the reporting path stays live even while
// the section is collapsed.
vi.mock('./ChangedFilesList', () => ({
  ChangedFilesList: (props: { onFilesChange?: (files: unknown[]) => void }) => {
    // Deliberately outside a tracked scope: the real component reports from a
    // createEffect, and the point here is that the callback is live while the
    // section is collapsed.
    // eslint-disable-next-line solid/reactivity
    props.onFilesChange?.([]);
    return <div data-testid="task-file-list" />;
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
  vi.mocked(invoke).mockReset();
  collapseStoreMock.reset();
});

function makeTask(extraFolders?: string[]): Task {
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
    extraFolders,
  };
}

function renderSection(task: Task): HTMLElement {
  vi.mocked(invoke).mockImplementation(((channel: string, args?: { folder?: string }) => {
    if (channel === IPC.GetExtraFolderChanges && args?.folder && args.folder in FOLDER_CHANGES) {
      return Promise.resolve(FOLDER_CHANGES[args.folder]);
    }
    return Promise.reject(new Error(`Unexpected IPC call: ${channel}`));
  }) as typeof invoke);
  const container = document.createElement('div');
  document.body.append(container);
  disposers.push(
    render(
      () => (
        <TaskChangedFilesSection
          task={task}
          isActive
          isShown
          commitList={[]}
          selectedCommit={UNCOMMITTED_SELECTION}
          onCommitNavigate={() => {}}
          onDiffFileClick={() => {}}
        />
      ),
      container,
    ),
  );
  return container;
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
          isShown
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

const FOLDER_CHANGES: Record<string, ExtraFolderChanges> = {
  '/home/me/notes': {
    kind: 'changes',
    files: [
      { path: 'todo.md', status: 'M', lines_added: 3, lines_removed: 1, committed: false },
      { path: 'ideas/new.md', status: '?', lines_added: 2, lines_removed: 0, committed: false },
    ],
  },
  '/home/me/clean-lib/': { kind: 'changes', files: [] },
  '/home/me/plain': { kind: 'not-git' },
  '/home/me/gone': { kind: 'missing' },
};

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error('Timed out waiting for the extra-folder section');
}

describe('TaskChangedFilesSection extra folders', () => {
  it('lists each extra folder by name with its uncommitted changes or a note', async () => {
    const container = renderSection(makeTask(Object.keys(FOLDER_CHANGES)));
    const section = container.querySelector('section[aria-label="Extra folder changes"]');
    expect(section).not.toBeNull();
    await waitFor(() => section?.textContent?.includes('Folder not found') ?? false);

    // Labelled as shared, since other tasks edit the same folders.
    expect(section?.textContent).toContain('shared by all tasks');
    const folders = [...(section?.querySelectorAll('[data-extra-folder]') ?? [])].map((el) =>
      el.textContent?.replace(/\s+/g, ' ').trim(),
    );
    expect(folders).toEqual([
      'notes2 filesMtodo.md+3-1?ideas/new.md+2-0',
      'clean-libNo uncommitted changes',
      'plainNot a git repository',
      'goneFolder not found',
    ]);
    // Read-only: nothing in the section commits, merges or opens a diff.
    expect(section?.querySelector('button')).toBeNull();
  });

  it('shows no extra-folder section for a task without extra folders', () => {
    const container = renderSection(makeTask());
    expect(container.querySelector('[data-testid="task-file-list"]')).not.toBeNull();
    expect(container.querySelector('section[aria-label="Extra folder changes"]')).toBeNull();
    expect(invoke).not.toHaveBeenCalledWith(IPC.GetExtraFolderChanges, expect.anything());
  });
});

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
