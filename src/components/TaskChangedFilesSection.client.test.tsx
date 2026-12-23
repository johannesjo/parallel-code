import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import type { ChangedFile, CommitInfo, ExtraFolderChanges } from '../ipc/types';
import { invoke } from '../lib/ipc';
import type { Task } from '../store/types';
import { UNCOMMITTED_SELECTION, type CommitSelection } from './CommitNavBar';
import { TaskChangedFilesSection } from './TaskChangedFilesSection';

vi.mock('../lib/ipc', () => ({
  invoke: vi.fn(),
}));
// The task's own list has its own tests; this file covers the heading above it and the
// extra-folder section beside it. A click stands for the list reading one changed file.
const CHANGED: ChangedFile = {
  path: 'src/forecast.ts',
  status: 'M',
  lines_added: 5,
  lines_removed: 0,
  committed: false,
};
vi.mock('./ChangedFilesList', () => ({
  ChangedFilesList: (props: { onFilesChange?: (files: ChangedFile[]) => void }) => (
    <button data-testid="task-file-list" onClick={() => props.onFilesChange?.([CHANGED])} />
  ),
}));

const disposers: Array<() => void> = [];

afterEach(() => {
  while (disposers.length > 0) disposers.pop()?.();
  document.body.replaceChildren();
  vi.mocked(invoke).mockReset();
});

function makeTask(extraFolders?: string[]): Task {
  return {
    id: 'task-1',
    name: 'Task',
    projectId: 'project-1',
    branchName: 'task/extra',
    worktreePath: '/repo/.worktrees/task',
    agentIds: [],
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
    gitIsolation: 'worktree',
    extraFolders,
  };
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

describe('TaskChangedFilesSection heading', () => {
  const COMMIT = { hash: 'a1b2c3d', message: 'Add the forecast view' } as CommitInfo;

  function renderHeading() {
    const [commits, setCommits] = createSignal<CommitInfo[]>([]);
    const [selected, setSelected] = createSignal<CommitSelection>(null);
    const container = document.createElement('div');
    document.body.append(container);
    disposers.push(
      render(
        () => (
          <TaskChangedFilesSection
            task={makeTask()}
            isActive
            isShown
            commitList={commits()}
            selectedCommit={selected()}
            onCommitNavigate={setSelected}
            onDiffFileClick={() => {}}
          />
        ),
        container,
      ),
    );
    return {
      setCommits,
      setSelected,
      readFile: () =>
        container.querySelector<HTMLElement>('[data-testid="task-file-list"]')?.click(),
      label: () => container.querySelector('.changed-files-summary > span')?.textContent,
      steps: () => container.querySelectorAll('.commit-nav-previous, .commit-nav-next').length,
      pills: () =>
        [...container.querySelectorAll('.commit-nav-compact button')]
          .map((button) => button.textContent)
          .filter(Boolean),
    };
  }

  it('leaves the step buttons out while there is nothing to step through', () => {
    const heading = renderHeading();
    expect(heading.label()).toBe('No\u00a0changes yet');
    expect(heading.steps()).toBe(0);
    expect(heading.pills()).toEqual(['U', 'All']);

    heading.readFile();
    expect(heading.label()).toBe('1 file');
    expect(heading.steps()).toBe(2);
  });

  it('brings the step buttons with the first commit, before its files are read', () => {
    const heading = renderHeading();
    heading.setCommits([COMMIT]);
    expect(heading.label()).toBe('0 files');
    expect(heading.steps()).toBe(2);
  });

  it('keeps the way back in an empty view of the uncommitted changes', () => {
    const heading = renderHeading();
    heading.setSelected(UNCOMMITTED_SELECTION);
    expect(heading.label()).toBe('0 files');
    expect(heading.steps()).toBe(2);
  });
});
