import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import type { ChangedFile, CoverageSummary } from '../ipc/types';
import type { CoverageComparison } from '../lib/coverage-comparison';
import { invoke } from '../lib/ipc';
import type { UnderstandingTourState } from '../lib/create-understanding-tour';
import { startWindowVisibilityTracking } from '../lib/windowVisibility';
import { setStore } from '../store/core';
import { UNCOMMITTED_SELECTION } from './CommitNavBar';
import { ChangedFilesList } from './ChangedFilesList';
import { changedFileMenuItems } from './changed-file-menu';
import { tabTo } from './understanding/hint-test-helpers';

vi.mock('../lib/ipc', () => ({
  invoke: vi.fn(),
}));

const disposers: Array<() => void> = [];

afterEach(() => {
  while (disposers.length > 0) disposers.pop()?.();
  document.body.replaceChildren();
  vi.mocked(invoke).mockReset();
});

function coverageSummary(repoRoot: string, pct: number): CoverageSummary {
  return {
    format: 'istanbul-summary',
    generatedAt: '2026-08-01T12:00:00.000Z',
    reportPath: `${repoRoot}/coverage/coverage-summary.json`,
    totals: {
      lines: { total: 100, covered: pct, skipped: 0, pct },
      statements: { total: 100, covered: pct, skipped: 0, pct },
      functions: { total: 10, covered: Math.round(pct / 10), skipped: 0, pct },
      branches: { total: 20, covered: Math.round(pct / 5), skipped: 0, pct },
    },
    files: {
      'src/example.ts': {
        path: 'src/example.ts',
        lines: { total: 100, covered: pct, skipped: 0, pct },
        statements: { total: 100, covered: pct, skipped: 0, pct },
        functions: { total: 10, covered: Math.round(pct / 10), skipped: 0, pct },
        branches: { total: 20, covered: Math.round(pct / 5), skipped: 0, pct },
      },
    },
  };
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error('Timed out waiting for mounted ChangedFilesList state');
}

describe('ChangedFilesList markdown canvas button', () => {
  it('shows the canvas button on markdown rows only and opens the file on click', async () => {
    const files: ChangedFile[] = [
      { path: 'docs/notes.md', status: 'M', lines_added: 1, lines_removed: 0, committed: false },
      { path: 'src/example.ts', status: 'M', lines_added: 1, lines_removed: 0, committed: false },
      { path: 'docs/old.md', status: 'D', lines_added: 0, lines_removed: 3, committed: false },
    ];
    const onOpenMarkdownClick = vi.fn();
    vi.mocked(invoke).mockImplementation(((channel: string) => {
      if (channel === IPC.GetUncommittedChangedFiles) return Promise.resolve(files);
      return Promise.reject(new Error(`Unexpected IPC call: ${channel}`));
    }) as typeof invoke);

    const container = document.createElement('div');
    document.body.append(container);
    disposers.push(
      render(
        () => (
          <ChangedFilesList
            worktreePath="/task"
            isActive
            selectedCommit={UNCOMMITTED_SELECTION}
            onOpenMarkdownClick={onOpenMarkdownClick}
          />
        ),
        container,
      ),
    );

    await waitFor(() => container.querySelector('.changed-files-open-canvas-btn') !== null);

    const canvasButton = container.querySelector<HTMLButtonElement>(
      '.changed-files-open-canvas-btn',
    );
    const mdRow = canvasButton?.closest('.file-row');
    expect(mdRow?.querySelector('span[title="docs/notes.md"]')).not.toBeNull();
    const tsRow = [...container.querySelectorAll('.file-row')].find((row) =>
      row.querySelector('span[title="src/example.ts"]'),
    );
    expect(tsRow?.querySelector('.changed-files-open-canvas-btn')).toBeNull();
    expect(tsRow?.querySelector('.changed-files-open-editor-btn')).not.toBeNull();
    const deletedRow = [...container.querySelectorAll('.file-row')].find((row) =>
      row.querySelector('span[title="docs/old.md"]'),
    );
    expect(deletedRow?.querySelector('.changed-files-open-canvas-btn')).toBeNull();

    canvasButton?.click();
    expect(onOpenMarkdownClick).toHaveBeenCalledTimes(1);
    expect(onOpenMarkdownClick.mock.calls[0][0]).toMatchObject({ path: 'docs/notes.md' });
  });

  it('hides the canvas button without a handler', async () => {
    const files: ChangedFile[] = [
      { path: 'docs/notes.md', status: 'M', lines_added: 1, lines_removed: 0, committed: false },
    ];
    vi.mocked(invoke).mockImplementation(((channel: string) => {
      if (channel === IPC.GetUncommittedChangedFiles) return Promise.resolve(files);
      return Promise.reject(new Error(`Unexpected IPC call: ${channel}`));
    }) as typeof invoke);

    const container = document.createElement('div');
    document.body.append(container);
    disposers.push(
      render(
        () => (
          <ChangedFilesList worktreePath="/task" isActive selectedCommit={UNCOMMITTED_SELECTION} />
        ),
        container,
      ),
    );

    await waitFor(() => container.querySelector('.file-row') !== null);
    expect(container.querySelector('.changed-files-open-canvas-btn')).toBeNull();
    expect(container.querySelector('.changed-files-open-editor-btn')).not.toBeNull();
  });

  it('reports line totals and leaves them out of the footer when the owner shows them', async () => {
    const files: ChangedFile[] = [
      { path: 'docs/a.md', status: 'M', lines_added: 2, lines_removed: 1, committed: false },
      { path: 'docs/b.md', status: 'A', lines_added: 3, lines_removed: 0, committed: false },
    ];
    vi.mocked(invoke).mockImplementation(((channel: string) => {
      if (channel === IPC.GetUncommittedChangedFiles) return Promise.resolve(files);
      return Promise.reject(new Error(`Unexpected IPC call: ${channel}`));
    }) as typeof invoke);
    const onTotalsChange = vi.fn();
    const mount = (hideTotals: boolean) => {
      const container = document.createElement('div');
      document.body.append(container);
      disposers.push(
        render(
          () => (
            <ChangedFilesList
              worktreePath="/task"
              isActive
              selectedCommit={UNCOMMITTED_SELECTION}
              onTotalsChange={onTotalsChange}
              hideTotals={hideTotals}
            />
          ),
          container,
        ),
      );
      return container;
    };

    const plain = mount(false);
    const owned = mount(true);
    await waitFor(() => owned.querySelector('.file-row') !== null);
    await waitFor(() => plain.querySelector('.file-row') !== null);
    expect(onTotalsChange).toHaveBeenLastCalledWith({ added: 5, removed: 1 });
    expect(plain.querySelector('[title="5 added lines"]')).not.toBeNull();
    expect(owned.querySelector('[title="5 added lines"]')).toBeNull();
  });
});

describe('ChangedFilesList understand button', () => {
  const files: ChangedFile[] = [
    { path: 'src/example.ts', status: 'M', lines_added: 1, lines_removed: 0, committed: false },
    { path: 'src/gone.ts', status: 'D', lines_added: 0, lines_removed: 4, committed: false },
    { path: 'docs/shot.png', status: 'A', lines_added: 0, lines_removed: 0, committed: false },
    { path: 'docs/demo.MP4', status: 'M', lines_added: 0, lines_removed: 0, committed: false },
  ];

  function showHint(button: HTMLElement): HTMLElement {
    tabTo(button);
    const hint = document.querySelector<HTMLElement>('[role="tooltip"]');
    if (!hint) throw new Error('No tour hint shown');
    return hint;
  }

  function mountList(options: {
    onUnderstandClick?: (file: ChangedFile) => void;
    onFileClick?: () => void;
    understanding?: UnderstandingTourState;
  }) {
    vi.mocked(invoke).mockImplementation(((channel: string) => {
      if (channel === IPC.GetUncommittedChangedFiles) return Promise.resolve(files);
      return Promise.reject(new Error(`Unexpected IPC call: ${channel}`));
    }) as typeof invoke);
    const container = document.createElement('div');
    document.body.append(container);
    disposers.push(
      render(
        () => (
          <ChangedFilesList
            worktreePath="/task"
            isActive
            selectedCommit={UNCOMMITTED_SELECTION}
            onUnderstandClick={options.onUnderstandClick}
            onFileClick={options.onFileClick}
            understanding={options.understanding}
          />
        ),
        container,
      ),
    );
    return container;
  }

  /** Only src/example.ts survives the deleted and binary filters, so it owns the only button. */
  const understandButton = (container: HTMLElement) => {
    const button = container.querySelector<HTMLButtonElement>('.changed-files-understand-btn');
    if (!button) throw new Error('Understand button is missing');
    return button;
  };

  it('offers a tour on existing text files only and does not open the diff', async () => {
    const onUnderstandClick = vi.fn();
    const onFileClick = vi.fn();
    const container = mountList({ onUnderstandClick, onFileClick });

    await waitFor(() => container.querySelector('.changed-files-understand-btn') !== null);

    const buttons = container.querySelectorAll('.changed-files-understand-btn');
    expect(buttons.length).toBe(1);
    const button = buttons[0] as HTMLButtonElement;
    expect(
      button.closest('.file-row')?.querySelector('span[title="src/example.ts"]'),
    ).not.toBeNull();
    expect(button.getAttribute('aria-label')).toBe('Understand src/example.ts');
    expect(button.title).toBe('');

    button.click();
    expect(onUnderstandClick).toHaveBeenCalledTimes(1);
    expect(onUnderstandClick.mock.calls[0][0]).toMatchObject({ path: 'src/example.ts' });
    expect(onFileClick).not.toHaveBeenCalled();
  });

  it('hides the understand button without a handler', async () => {
    const container = mountList({});
    await waitFor(() => container.querySelector('.file-row') !== null);
    expect(container.querySelector('.changed-files-understand-btn')).toBeNull();
  });

  it('shows the spinner only on the row whose tour is generating', async () => {
    const container = mountList({
      onUnderstandClick: vi.fn(),
      understanding: {
        isLoading: (kind, subject) => kind === 'file' && subject === 'src/other.ts',
        isReady: () => false,
      },
    });
    await waitFor(() => container.querySelector('.changed-files-understand-btn') !== null);

    const button = understandButton(container);
    expect(button.getAttribute('aria-busy')).toBe('false');
    expect(button.querySelector('.inline-spinner')).toBeNull();
    expect(button.querySelector('svg')).not.toBeNull();
    const hint = showHint(button);
    expect(hint.textContent).toContain('src/example.ts');
    expect(hint.textContent).toContain('reads the file and its direct imports');
  });

  it('replaces the icon with a spinner while its own tour generates', async () => {
    const container = mountList({
      onUnderstandClick: vi.fn(),
      understanding: {
        isLoading: (kind, subject) => kind === 'file' && subject === 'src/example.ts',
        isReady: () => false,
      },
    });
    await waitFor(() => container.querySelector('.changed-files-understand-btn') !== null);

    const button = understandButton(container);
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.querySelector('.inline-spinner')).not.toBeNull();
    expect(button.querySelector('svg')).toBeNull();
    expect(showHint(button).textContent).toContain('Click to cancel.');
  });

  it('marks a finished tour as ready to open on its own row', async () => {
    const container = mountList({
      onUnderstandClick: vi.fn(),
      understanding: {
        isLoading: () => false,
        isReady: (kind, subject) => kind === 'file' && subject === 'src/example.ts',
      },
    });
    await waitFor(() => container.querySelector('.changed-files-understand-btn') !== null);

    const button = understandButton(container);
    expect(showHint(button).textContent).toContain('Click to open it.');
    // The row keeps a ready tour visible without hover; CSS keys on this.
    expect(button.dataset.ready).toBe('true');
    expect(button.parentElement?.classList.contains('changed-files-understand-anchor')).toBe(true);
    expect(button.style.color).not.toBe('');
  });
});

describe('ChangedFilesList coverage inventory fallbacks', () => {
  it('uses a tour inventory without polling live files or coverage', () => {
    const file: ChangedFile = {
      path: 'captured.ts',
      status: 'M',
      lines_added: 1,
      lines_removed: 1,
      committed: false,
    };
    const onFileClick = vi.fn();
    const container = document.createElement('div');
    document.body.append(container);
    disposers.push(
      render(
        () => (
          <ChangedFilesList
            worktreePath="/task"
            isActive
            filesOverride={[file]}
            onFileClick={onFileClick}
          />
        ),
        container,
      ),
    );
    expect(container.textContent).toContain('captured.ts');
    (container.querySelector('.file-row') as HTMLElement).click();
    expect(onFileClick).toHaveBeenCalledWith(file);
    expect(invoke).not.toHaveBeenCalled();
  });
  it.each(['loading', 'failed'] as const)(
    'suppresses per-file comparison output while inventory is %s',
    async (inventoryState) => {
      const changedFile: ChangedFile = {
        path: 'src/example.ts',
        lines_added: 1,
        lines_removed: 0,
        status: 'M',
        committed: false,
      };
      const taskCoverage = coverageSummary('/task', 60);
      const baseCoverage = coverageSummary('/base', 80);

      vi.mocked(invoke).mockImplementation(((channel: string, args?: Record<string, unknown>) => {
        if (channel === IPC.GetUncommittedChangedFiles) {
          return Promise.resolve([changedFile]);
        }
        if (channel === IPC.GetChangedFiles) {
          return inventoryState === 'loading'
            ? new Promise<ChangedFile[]>(() => undefined)
            : Promise.reject(new Error('inventory unavailable'));
        }
        if (channel === IPC.GetBranchWorktreePath) {
          const branchName = args?.branchName;
          return Promise.resolve(
            branchName === 'main'
              ? { path: '/base', headCommittedAt: '2026-08-01T11:00:00.000Z' }
              : { path: '/task', headCommittedAt: '2026-08-01T11:00:00.000Z' },
          );
        }
        if (channel === IPC.GetCoverageSummary) {
          return Promise.resolve(args?.repoRoot === '/base' ? baseCoverage : taskCoverage);
        }
        return Promise.reject(new Error(`Unexpected IPC call: ${channel}`));
      }) as typeof invoke);

      const container = document.createElement('div');
      document.body.append(container);
      const state: { latestComparison: CoverageComparison | null } = { latestComparison: null };
      disposers.push(
        render(
          () => (
            <ChangedFilesList
              worktreePath="/task"
              projectRoot="/project"
              branchName="task"
              baseBranch="main"
              isActive
              selectedCommit={UNCOMMITTED_SELECTION}
              onCoverageComparisonChange={(comparison) => {
                state.latestComparison = comparison;
              }}
            />
          ),
          container,
        ),
      );

      await waitFor(
        () =>
          state.latestComparison?.inventoryState === inventoryState &&
          container.textContent.includes('base 80%'),
      );

      expect(state.latestComparison?.aggregate.delta).toBe(-20);
      expect(Object.keys(state.latestComparison?.files ?? {})).toEqual([]);
      expect(state.latestComparison?.impactedUnchangedFiles).toEqual([]);
      expect(container.textContent).toContain('base 80% → task 60% (-20pp)');
      expect(container.querySelector('[title^="Lines 60%"]')).not.toBeNull();
      expect(container.textContent).not.toContain('↕');
    },
  );
});

describe('ChangedFilesList polling', () => {
  it('keeps unchanged coverage, refreshes a same-timestamp replacement and clears a missing report', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const first = { ...coverageSummary('/task', 60), revision: 'first' };
      const second = { ...coverageSummary('/task', 90), revision: 'second' };
      let report: typeof first | null = first;
      const revisions: unknown[] = [];
      vi.mocked(invoke).mockImplementation(((channel: string, args?: Record<string, unknown>) => {
        if (channel === IPC.GetCoverageSummary) {
          revisions.push(args?.knownRevision);
          return Promise.resolve(
            report && report.revision === args?.knownRevision ? 'unchanged' : report,
          );
        }
        return Promise.resolve([]);
      }) as typeof invoke);
      const container = document.createElement('div');
      document.body.append(container);
      const observed: Array<number | null> = [];
      disposers.push(
        render(
          () => (
            <ChangedFilesList
              worktreePath="/task"
              isActive
              onCoverageComparisonChange={(value) =>
                observed.push(value?.aggregate.task.pct ?? null)
              }
            />
          ),
          container,
        ),
      );
      await waitFor(() => observed.at(-1) === 60);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(observed.at(-1)).toBe(60);
      report = second;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(observed.at(-1)).toBe(90);
      report = null;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(observed.at(-1)).toBeNull();
      expect(revisions).toEqual([undefined, 'first', 'first', 'second']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips polls while the window is hidden and resumes once it is shown', async () => {
    let emitVisibility: ((visible: unknown) => void) | undefined;
    vi.stubGlobal('electron', {
      ipcRenderer: {
        on: (channel: string, listener: (visible: unknown) => void) => {
          if (channel === IPC.WindowVisibilityChanged) emitVisibility = listener;
          return () => undefined;
        },
      },
    });
    const stopTracking = startWindowVisibilityTracking();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const polls = () =>
        vi.mocked(invoke).mock.calls.filter(([ch]) => ch === IPC.GetUncommittedChangedFiles).length;
      vi.mocked(invoke).mockImplementation(((channel: string) => {
        if (channel === IPC.GetUncommittedChangedFiles) return Promise.resolve([]);
        return Promise.reject(new Error(`Unexpected IPC call: ${channel}`));
      }) as typeof invoke);
      const container = document.createElement('div');
      document.body.append(container);
      disposers.push(
        render(
          () => (
            <ChangedFilesList
              worktreePath="/task"
              isActive
              selectedCommit={UNCOMMITTED_SELECTION}
            />
          ),
          container,
        ),
      );
      await waitFor(() => polls() === 1);
      // Let the first refresh settle; an in-flight refresh drops later ticks.
      await new Promise((resolve) => setTimeout(resolve, 0));

      emitVisibility?.(false);
      vi.advanceTimersByTime(15_000);
      expect(polls()).toBe(1);

      emitVisibility?.(true);
      vi.advanceTimersByTime(5_000);
      expect(polls()).toBe(2);
    } finally {
      emitVisibility?.(true);
      stopTracking();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('refetches on a new commit while the task is not active', async () => {
    let listed: ChangedFile[] = [];
    vi.mocked(invoke).mockImplementation(((channel: string) => {
      if (channel === IPC.GetChangedFiles) return Promise.resolve(listed);
      return Promise.resolve([]);
    }) as typeof invoke);
    const [headCommit, setHeadCommit] = createSignal<string | undefined>(undefined);
    const container = document.createElement('div');
    document.body.append(container);
    disposers.push(
      render(
        () => <ChangedFilesList worktreePath="/task" isActive={false} headCommit={headCommit()} />,
        container,
      ),
    );
    await waitFor(
      () => vi.mocked(invoke).mock.calls.filter(([ch]) => ch === IPC.GetChangedFiles).length === 1,
    );
    expect(container.querySelector('.file-row')).toBeNull();

    listed = [
      { path: 'src/child.ts', status: 'A', lines_added: 4, lines_removed: 0, committed: true },
    ];
    setHeadCommit('abc123');
    await waitFor(() => container.querySelector('span[title="src/child.ts"]') !== null);
  });

  it('names the worktree as it reads the branch instead, so that its repository is checked', async () => {
    const listed: ChangedFile[] = [
      { path: 'src/branch.ts', status: 'A', lines_added: 1, lines_removed: 0, committed: true },
    ];
    vi.mocked(invoke).mockImplementation(((channel: string) => {
      if (channel === IPC.GetChangedFiles) return Promise.reject(new Error('worktree is gone'));
      if (channel === IPC.GetChangedFilesFromBranch) return Promise.resolve(listed);
      return Promise.resolve([]);
    }) as typeof invoke);
    const container = document.createElement('div');
    document.body.append(container);
    disposers.push(
      render(
        () => (
          <ChangedFilesList
            worktreePath="/task"
            projectRoot="/project"
            branchName="task"
            baseBranch="main"
            isActive={false}
          />
        ),
        container,
      ),
    );
    await waitFor(() => container.querySelector('span[title="src/branch.ts"]') !== null);
    expect(invoke).toHaveBeenCalledWith(IPC.GetChangedFilesFromBranch, {
      worktreePath: '/task',
      projectRoot: '/project',
      branchName: 'task',
      baseBranch: 'main',
    });
  });

  // Every task's panel mounts at startup, most of them behind the board.
  it('reads nothing while hidden and lists the files once shown', async () => {
    const listed: ChangedFile[] = [
      { path: 'src/seen.ts', status: 'M', lines_added: 1, lines_removed: 0, committed: true },
    ];
    vi.mocked(invoke).mockImplementation(((channel: string) => {
      if (channel === IPC.GetChangedFiles) return Promise.resolve(listed);
      // No coverage report, so a refresh reads the changed files once.
      if (channel === IPC.GetCoverageSummary) return Promise.resolve(null);
      return Promise.resolve([]);
    }) as typeof invoke);
    const reads = () =>
      vi.mocked(invoke).mock.calls.filter(([channel]) => channel === IPC.GetChangedFiles).length;
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const [hidden, setHidden] = createSignal(true);
      const container = document.createElement('div');
      document.body.append(container);
      disposers.push(
        render(
          () => <ChangedFilesList worktreePath="/task" isActive hidden={hidden()} />,
          container,
        ),
      );
      // Active but out of sight: neither the first read nor the 5s poll runs.
      vi.advanceTimersByTime(15_000);
      await Promise.resolve();
      expect(reads()).toBe(0);

      setHidden(false);
      await waitFor(() => container.querySelector('span[title="src/seen.ts"]') !== null);
      const shownReads = reads();

      // Scrolled away again: what it listed stays, and polling stops.
      setHidden(true);
      vi.advanceTimersByTime(15_000);
      await Promise.resolve();
      expect(reads()).toBe(shownReads);
      expect(container.querySelector('span[title="src/seen.ts"]')).not.toBeNull();

      // Back in sight: it reads again at once rather than waiting for a poll.
      setHidden(false);
      await waitFor(() => reads() > shownReads);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('ChangedFilesList nested repositories', () => {
  it('labels a nested repository folder with its branch', async () => {
    const files: ChangedFile[] = [
      { path: 'readme.md', status: 'M', lines_added: 1, lines_removed: 0, committed: false },
      { path: 'api/src/login.ts', status: 'A', lines_added: 3, lines_removed: 0, committed: true },
      { path: 'docs/notes.md', status: 'M', lines_added: 1, lines_removed: 0, committed: false },
    ];
    vi.mocked(invoke).mockImplementation(((channel: string) => {
      if (channel === IPC.GetChangedFiles) return Promise.resolve(files);
      if (channel === IPC.GetNestedRepos) {
        return Promise.resolve([{ name: 'api', branch: 'feature/login' }]);
      }
      return Promise.reject(new Error(`Unexpected IPC call: ${channel}`));
    }) as typeof invoke);

    const container = document.createElement('div');
    document.body.append(container);
    disposers.push(render(() => <ChangedFilesList worktreePath="/task" isActive />, container));

    await waitFor(() => container.textContent?.includes('feature/login') === true);

    const rows = [...container.querySelectorAll('.file-row')];
    const apiRow = rows.find((row) => row.querySelector('span[title="api/src"]'));
    expect(apiRow?.textContent).toContain('feature/login');
    const docsRow = rows.find((row) => row.querySelector('span[title="docs"]'));
    expect(docsRow?.textContent).not.toContain('feature/login');
  });
});

describe('ChangedFilesList commit state', () => {
  const files: ChangedFile[] = [
    { path: 'src/dirty.ts', status: 'M', lines_added: 1, lines_removed: 0, committed: false },
    { path: 'src/clean.ts', status: 'M', lines_added: 2, lines_removed: 1, committed: true },
    { path: 'docs/notes.md', status: 'A', lines_added: 4, lines_removed: 0, committed: true },
  ];

  async function mountRows(
    selectedCommit?: string,
    onUncommittedCountChange?: (count: number | null) => void,
  ): Promise<Element[]> {
    vi.mocked(invoke).mockImplementation(((channel: string) => {
      if (channel === IPC.GetChangedFiles) return Promise.resolve(files);
      if (channel === IPC.GetCommitChangedFiles) return Promise.resolve(files);
      if (channel === IPC.GetUncommittedChangedFiles) {
        return Promise.resolve(files.map((file) => ({ ...file, committed: false })));
      }
      if (channel === IPC.GetNestedRepos) return Promise.resolve([]);
      return Promise.reject(new Error(`Unexpected IPC call: ${channel}`));
    }) as typeof invoke);
    const container = document.createElement('div');
    document.body.append(container);
    disposers.push(
      render(
        () => (
          <ChangedFilesList
            worktreePath="/task"
            isActive
            selectedCommit={selectedCommit}
            onUncommittedCountChange={onUncommittedCountChange}
          />
        ),
        container,
      ),
    );
    await waitFor(() => container.querySelectorAll('.file-row').length === 5);
    return [...container.querySelectorAll('.file-row')];
  }

  const rowFor = (rows: Element[], title: string) =>
    rows.find((row) => row.querySelector(`span[title="${title}"]`)) as HTMLElement | undefined;
  const hasMark = (row: Element | undefined) =>
    row?.querySelector('.changed-files-uncommitted-mark') !== null;

  it('marks uncommitted files and folders that contain them, and dims fully committed ones', async () => {
    const rows = await mountRows();

    for (const title of ['src', 'src/dirty.ts']) {
      expect(hasMark(rowFor(rows, title)), title).toBe(true);
      expect(rowFor(rows, title)?.style.opacity, title).toBe('1');
    }
    for (const title of ['docs', 'docs/notes.md', 'src/clean.ts']) {
      expect(hasMark(rowFor(rows, title)), title).toBe(false);
      expect(rowFor(rows, title)?.style.opacity, title).toBe('0.7');
    }
  });

  it.each([
    ['a single commit', 'abc1234'],
    ['uncommitted changes only', UNCOMMITTED_SELECTION],
  ])('shows no commit state while viewing %s', async (_label, selection) => {
    const rows = await mountRows(selection);

    for (const row of rows) {
      expect(hasMark(row)).toBe(false);
      expect((row as HTMLElement).style.opacity).toBe('1');
    }
  });

  it.each([
    ['all changes', undefined, 1],
    ['uncommitted changes only', UNCOMMITTED_SELECTION, 3],
    ['a single commit', 'abc1234', null],
  ])('reports the uncommitted count for %s', async (_label, selection, expected) => {
    const onUncommittedCountChange = vi.fn();
    await mountRows(selection, onUncommittedCountChange);

    expect(onUncommittedCountChange).toHaveBeenLastCalledWith(expected);
  });
});

describe('ChangedFilesList row context menu', () => {
  const files: ChangedFile[] = [
    { path: 'src/kept.ts', status: 'M', lines_added: 1, lines_removed: 0, committed: false },
    { path: 'src/gone.ts', status: 'D', lines_added: 0, lines_removed: 2, committed: false },
  ];

  afterEach(() => {
    setStore('editorCommand', '');
    vi.unstubAllGlobals();
  });

  /** Live files come from a worktree on disk; a snapshot does not. */
  async function renderList(opts: { live: boolean; onFileClick?: (file: ChangedFile) => void }) {
    vi.mocked(invoke).mockImplementation(((channel: string) => {
      if (channel === IPC.GetUncommittedChangedFiles) return Promise.resolve(files);
      if (channel === IPC.GetNestedRepos) return Promise.resolve([]);
      return Promise.reject(new Error(`Unexpected IPC call: ${channel}`));
    }) as typeof invoke);
    const container = document.createElement('div');
    document.body.append(container);
    disposers.push(
      render(
        () => (
          <ChangedFilesList
            worktreePath="/task"
            isActive
            selectedCommit={UNCOMMITTED_SELECTION}
            filesOverride={opts.live ? undefined : files}
            onFileClick={opts.onFileClick}
          />
        ),
        container,
      ),
    );
    await waitFor(() => container.textContent?.includes('kept.ts') ?? false);
    return container;
  }

  function rightClick(container: HTMLElement, name: string) {
    const label = [...container.querySelectorAll<HTMLElement>('.file-row span[title]')].find(
      (el) => el.textContent === name,
    );
    label?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 5, clientY: 5 }));
  }

  const menuLabels = () =>
    [...document.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent);
  const menuItem = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (b) => b.textContent === label,
    );

  it('offers open, reveal and copy actions for a file on disk and opens its diff', async () => {
    setStore('editorCommand', 'code');
    const onFileClick = vi.fn();
    const container = await renderList({ live: true, onFileClick });
    rightClick(container, 'kept.ts');
    expect(menuLabels()).toEqual([
      // The same entries a terminal, chat or card link to the changed file offers.
      'Open in changes',
      // With an editor set, a source file opens there, as from a terminal link.
      'Open in editor',
      'Show in folder',
      'Copy path',
      'Copy relative path',
    ]);
    menuItem('Open in changes')?.click();
    expect(onFileClick).toHaveBeenCalledWith(files[0]);
    expect(document.querySelector('[role="menuitem"]')).toBeNull();
  });

  it('leaves out the editor entry when no editor is configured', async () => {
    const container = await renderList({ live: true });
    rightClick(container, 'kept.ts');
    expect(menuLabels()).not.toContain('Open in editor');
    expect(menuLabels()).toContain('Open with default app');
  });

  it('copies the absolute and relative path', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const container = await renderList({ live: true });
    rightClick(container, 'kept.ts');
    menuItem('Copy path')?.click();
    rightClick(container, 'kept.ts');
    menuItem('Copy relative path')?.click();
    expect(writeText.mock.calls).toEqual([['/task/src/kept.ts'], ['src/kept.ts']]);
  });

  it('disables on-disk actions for a deleted file', async () => {
    const container = await renderList({ live: true });
    rightClick(container, 'gone.ts');
    expect(menuItem('Open with default app')?.disabled).toBe(true);
    expect(menuItem('Show in folder')?.disabled).toBe(true);
    expect(menuItem('Copy path')?.disabled).toBe(false);
  });

  it('offers open and copy actions for a folder', async () => {
    const container = await renderList({ live: true });
    rightClick(container, 'src/');
    expect(menuLabels()).toEqual(['Open folder', 'Copy path', 'Copy relative path']);
  });

  it("opens the selected row's menu with Shift+F10", async () => {
    const container = await renderList({ live: true });
    const panel = container.querySelector<HTMLElement>('.changed-files-list-panel');
    const press = (init: KeyboardEventInit) =>
      panel?.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init }));
    press({ key: 'ArrowDown' });
    press({ key: 'ArrowDown' });
    press({ key: 'F10', shiftKey: true });
    expect(menuLabels()).toContain('Copy relative path');
    menuItem('Copy relative path')?.click();
  });

  it('never offers the default app for a script', () => {
    const labels = changedFileMenuItems({
      worktreePath: '/task',
      path: 'scripts/run.sh',
      isDir: false,
      onDisk: true,
      openDialog: vi.fn(),
    }).map((item) => item.label);
    expect(labels).not.toContain('Open with default app');
  });

  it('offers editing a Markdown or HTML file as a document when document workspaces are on', async () => {
    const labels = (path: string, status?: string) =>
      changedFileMenuItems({
        worktreePath: '/task',
        path,
        isDir: false,
        onDisk: true,
        status,
        openDialog: vi.fn(),
      });
    expect(labels('docs/spec.md').map((i) => i.label)).not.toContain('Edit as document');
    setStore('documentWorkspacesEnabled', true);
    try {
      expect(labels('src/a.ts').map((i) => i.label)).not.toContain('Edit as document');
      expect(labels('page.HTML').map((i) => i.label)).toContain('Edit as document');
      const gone = labels('old.md', 'D').find((i) => i.label === 'Edit as document');
      expect(gone?.disabled).toBe(true);
      vi.mocked(invoke).mockReturnValue(new Promise(() => {}));
      labels('docs/spec.md')
        .find((i) => i.label === 'Edit as document')
        ?.run?.();
      // Opening waits a tick for any document still being left.
      await vi.waitFor(() =>
        expect(invoke).toHaveBeenCalledWith(IPC.OpenQuickEdit, {
          sourcePath: '/task/docs/spec.md',
          create: false,
        }),
      );
    } finally {
      setStore('documentWorkspacesEnabled', false);
    }
  });

  it('offers a Markdown file the reading dialog and its text, as a terminal link does', () => {
    const openDialog = vi.fn();
    const items = changedFileMenuItems({
      worktreePath: '/task',
      path: 'docs/spec.md',
      isDir: false,
      onDisk: true,
      openDialog,
    });
    expect(items.map((item) => item.label)).toEqual([
      'Open in dialog',
      'Open with default app',
      'Show in folder',
      'Copy Markdown',
      'Copy path',
      'Copy relative path',
    ]);
    items.find((item) => item.label === 'Open in dialog')?.run?.();
    expect(openDialog).toHaveBeenCalledWith('/task/docs/spec.md');
  });

  it('copies a folder path without a trailing separator', () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    changedFileMenuItems({
      worktreePath: '/task',
      path: 'src',
      isDir: true,
      onDisk: true,
      openDialog: vi.fn(),
    })
      .find((item) => item.label === 'Copy path')
      ?.run?.();
    expect(writeText).toHaveBeenCalledWith('/task/src');
  });

  it('copies a Windows path with backslashes', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const items = changedFileMenuItems({
      worktreePath: 'C:\\wt',
      path: 'src/a.ts',
      isDir: false,
      onDisk: true,
      openDialog: vi.fn(),
    });
    const copy = items.find((item) => item.label === 'Copy path');
    copy?.run?.();
    expect(writeText).toHaveBeenCalledWith('C:\\wt\\src\\a.ts');
  });

  it('offers the side panel and image viewer a terminal link offers', () => {
    const openInSidePanel = vi.fn();
    const openImage = vi.fn();
    const items = (path: string) =>
      changedFileMenuItems({
        worktreePath: '/task',
        path,
        isDir: false,
        onDisk: true,
        openDiff: vi.fn(),
        openDialog: vi.fn(),
        openInSidePanel,
        openImage,
      });
    items('docs/spec.md')
      .find((item) => item.label === 'Open in side panel')
      ?.run?.();
    expect(openInSidePanel).toHaveBeenCalled();
    // A diff can't show an image, so the viewer leads and the diff follows.
    const image = items('shot.png');
    expect(image.map((item) => item.label).slice(0, 3)).toEqual([
      'Open in viewer',
      'Open with default app',
      'Open in changes',
    ]);
    expect(items('src/a.ts').find((item) => item.label === 'Open in changes')?.title).toBe(
      "This file's diff in the changes dialog",
    );
    image.find((item) => item.label === 'Open in viewer')?.run?.();
    expect(openImage).toHaveBeenCalledWith('/task/shot.png');
  });

  it("keeps a deleted file's diff and paths", () => {
    const items = changedFileMenuItems({
      worktreePath: '/task',
      path: 'gone.ts',
      isDir: false,
      status: 'D',
      onDisk: true,
      openDiff: vi.fn(),
      openDialog: vi.fn(),
    });
    const enabled = items.filter((item) => !item.disabled).map((item) => item.label);
    expect(enabled).toEqual(['Open in changes', 'Copy path', 'Copy relative path']);
  });

  it('keeps the diff and relative path on a Windows worktree', () => {
    const labels = changedFileMenuItems({
      worktreePath: 'C:\\wt',
      path: 'src/a.ts',
      isDir: false,
      onDisk: true,
      openDiff: vi.fn(),
      openDialog: vi.fn(),
    }).map((item) => item.label);
    expect(labels[0]).toBe('Open in changes');
    expect(labels.filter((label) => label === 'Copy relative path')).toHaveLength(1);
  });

  it('offers only the diff and relative path for files not on disk', async () => {
    const container = await renderList({ live: false, onFileClick: vi.fn() });
    rightClick(container, 'kept.ts');
    expect(menuLabels()).toEqual(['Open in changes', 'Copy relative path']);
  });
});
