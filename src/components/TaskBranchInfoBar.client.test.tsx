import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Task } from '../store/types';

const { mockStage, mockNotify, mockPrChecks, mockSpawnShell, mockFocusPanel, gitStatus } =
  vi.hoisted(() => ({
    mockStage: vi.fn(),
    mockSpawnShell: vi.fn(),
    mockFocusPanel: vi.fn(),
    mockNotify: vi.fn(),
    mockPrChecks: vi.fn(),
    gitStatus: { byTask: {} as Record<string, unknown> },
  }));

const failingChecks = {
  overall: 'failure',
  passing: 1,
  pending: 0,
  failing: 1,
  checks: [],
  checkedAt: '2026-08-04T10:00:00.000Z',
};

vi.mock('../store/store', () => ({
  store: {
    editorCommand: null,
    get taskGitStatus() {
      return gitStatus.byTask;
    },
  },
  getProject: vi.fn(() => undefined),
  showNotification: mockNotify,
  getPrChecks: mockPrChecks,
  getBranchDivergence: vi.fn(() => null),
  setActiveTask: vi.fn(),
  setTaskFocusedPanel: mockFocusPanel,
  shellPanelId: (i: number) => `shell:${i}`,
  spawnShellForTask: mockSpawnShell,
}));
vi.mock('../store/github', () => ({ stageFailedChecksPrompt: mockStage }));

import { TaskBranchInfoBar } from './TaskBranchInfoBar';
import { extraPrWatchId, setTaskExtraPrs } from '../store/pr-checks-state';

const task = {
  id: 'task-1',
  name: 'Fix CI',
  projectId: 'project-1',
  branchName: 'task/fix-ci',
  worktreePath: '/repo/.worktrees/fix-ci',
  agentIds: [],
  shellAgentIds: [],
  notes: '',
  lastPrompt: '',
  gitIsolation: 'worktree',
  prUrl: 'https://github.com/acme/app/pull/12',
} as Task;

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  vi.clearAllMocks();
  gitStatus.byTask = {};
});

function findButton(text: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll('button')].find((b) => b.textContent === text);
}

function clickFixCi(): void {
  mockPrChecks.mockReturnValue(failingChecks);
  dispose = render(() => <TaskBranchInfoBar task={task} onEditProject={vi.fn()} />, document.body);
  const found = findButton('Fix CI');
  if (!found) throw new Error('no Fix CI button');
  found.click();
}

describe('TaskBranchInfoBar Fix CI', () => {
  it('stages the failed checks prompt for the task PR', async () => {
    mockStage.mockResolvedValue(true);
    clickFixCi();

    expect(mockStage).toHaveBeenCalledWith('task-1', {
      number: 12,
      url: 'https://github.com/acme/app/pull/12',
    });
    await vi.waitFor(() =>
      expect(mockNotify).toHaveBeenCalledWith(
        'Prompt staged in the task input. Review it, then send.',
      ),
    );
  });

  it('reports when GitHub lists no failed checks', async () => {
    mockStage.mockResolvedValue(false);
    clickFixCi();

    await vi.waitFor(() => expect(mockNotify).toHaveBeenCalledWith('No failed checks found.'));
  });

  it('names the nested repository when fixing an additional PR', () => {
    const apiUrl = 'https://github.com/acme/api/pull/7';
    setTaskExtraPrs('task-1', [{ url: apiUrl, repo: 'api' }]);
    mockPrChecks.mockImplementation((id: string) =>
      id === extraPrWatchId('task-1', apiUrl) ? failingChecks : undefined,
    );
    mockStage.mockResolvedValue(true);
    try {
      dispose = render(
        () => <TaskBranchInfoBar task={task} onEditProject={vi.fn()} />,
        document.body,
      );
      findButton('Fix CI')?.click();
    } finally {
      setTaskExtraPrs('task-1', []);
    }

    expect(mockStage).toHaveBeenCalledWith('task-1', { number: 7, url: apiUrl, repo: 'api' });
  });
});

describe('TaskBranchInfoBar Merge', () => {
  const greenChecks = {
    ...failingChecks,
    overall: 'success',
    failing: 0,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
  };

  function renderBar(checks: object, onFinish?: () => void): void {
    mockPrChecks.mockReturnValue(checks);
    dispose = render(
      () => <TaskBranchInfoBar task={task} onEditProject={vi.fn()} onFinish={onFinish} />,
      document.body,
    );
  }

  it('opens the finish flow when CI is green', () => {
    const onFinish = vi.fn();
    renderBar(greenChecks, onFinish);

    expect(findButton('Fix CI')).toBeUndefined();
    findButton('Merge')?.click();
    expect(onFinish).toHaveBeenCalledOnce();
  });

  it.each([
    ['CI is failing', failingChecks],
    ['CI is running', { ...greenChecks, overall: 'pending' }],
    ['the PR is a draft', { ...greenChecks, isDraft: true }],
    ['the PR conflicts', { ...greenChecks, mergeable: 'CONFLICTING' }],
    ['changes are requested', { ...greenChecks, reviewDecision: 'CHANGES_REQUESTED' }],
    ['a review is required', { ...greenChecks, reviewDecision: 'REVIEW_REQUIRED' }],
    ['the PR is merged', { ...greenChecks, merged: true }],
  ])('hides Merge when %s', (_, checks) => {
    renderBar(checks, vi.fn());
    expect(findButton('Merge')).toBeUndefined();
  });

  it('hides Merge when the task cannot finish', () => {
    renderBar(greenChecks);
    expect(findButton('Merge')).toBeUndefined();
  });
});

describe('TaskBranchInfoBar Source link', () => {
  it('stays neutral instead of using the accent colour', () => {
    mockPrChecks.mockReturnValue(null);
    dispose = render(
      () => (
        <TaskBranchInfoBar
          task={{ ...task, githubUrl: 'https://github.com/acme/app/issues/3' }}
          onEditProject={vi.fn()}
        />
      ),
      document.body,
    );
    const source = document.querySelector<HTMLButtonElement>('button.task-branch-source');
    expect(source).not.toBeNull();
    expect(source?.getAttribute('style')).not.toContain('--accent');
  });
});

describe('TaskBranchInfoBar origin state', () => {
  const status = {
    has_committed_changes: true,
    has_uncommitted_changes: false,
    current_branch: 'task/fix-ci',
    base_branch: 'main',
  };
  function originLabel(): HTMLElement | null {
    mockPrChecks.mockReturnValue(null);
    dispose = render(
      () => <TaskBranchInfoBar task={task} onEditProject={vi.fn()} />,
      document.body,
    );
    return document.querySelector<HTMLElement>('.task-branch-origin');
  }

  it('flags commits origin does not have yet', () => {
    gitStatus.byTask[task.id] = {
      ...status,
      remote: 'differs',
      remote_divergence: { ahead: 2, behind: 0 },
    };
    const label = originLabel();
    expect(label?.textContent).toBe('↑2 unpushed');
    expect(label?.getAttribute('style')).toContain('--warning');
  });

  it('confirms a pushed branch without a warning', () => {
    gitStatus.byTask[task.id] = { ...status, remote: 'pushed' };
    const label = originLabel();
    expect(label?.textContent).toBe('✓ pushed');
    expect(label?.getAttribute('style')).not.toContain('--warning');
  });

  it('shows nothing before the git status is read', () => {
    expect(originLabel()).toBeNull();
  });
});

describe('TaskBranchInfoBar terminal button', () => {
  const terminalButton = () =>
    document.querySelector<HTMLButtonElement>('button[aria-label="Open terminal"]');

  it('opens a terminal while the task has no shell toolbar row', () => {
    dispose = render(
      () => <TaskBranchInfoBar task={task} onEditProject={vi.fn()} />,
      document.body,
    );
    terminalButton()?.click();
    expect(mockSpawnShell).toHaveBeenCalledWith('task-1');
    expect(mockFocusPanel).toHaveBeenCalledWith('task-1', 'shell:0');
  });

  it('leaves the terminal to the shell toolbar once the task has a shell', () => {
    dispose = render(
      () => (
        <TaskBranchInfoBar task={{ ...task, shellAgentIds: ['shell-1'] }} onEditProject={vi.fn()} />
      ),
      document.body,
    );
    expect(terminalButton()).toBeNull();
  });
});
