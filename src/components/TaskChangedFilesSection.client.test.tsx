import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import type { ExtraFolderChanges } from '../ipc/types';
import { invoke } from '../lib/ipc';
import type { Task } from '../store/types';
import { UNCOMMITTED_SELECTION } from './CommitNavBar';
import { TaskChangedFilesSection } from './TaskChangedFilesSection';

vi.mock('../lib/ipc', () => ({
  invoke: vi.fn(),
}));
// The task's own list has its own tests; this file covers the extra-folder section beside it.
vi.mock('./ChangedFilesList', () => ({
  ChangedFilesList: () => <div data-testid="task-file-list" />,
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
