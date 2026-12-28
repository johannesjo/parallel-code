import { Show, batch, createSignal, type JSX } from 'solid-js';
import { createStore } from 'solid-js/store';
import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { closeTaskNow } from './CloseTaskDialog';
import { FinishDialog } from './FinishDialog';
import { invoke } from '../lib/ipc';
import { setStore } from '../store/core';
import { showNotification } from '../store/notification';
import { runTaskGit } from '../store/task-git';
import { keepTaskAfterMerge } from '../store/tasks';
import {
  closesTaskOnMerge,
  getPrChecks,
  getProjectBaseBranch,
  getTaskChecks,
  mergeTask,
  pushTask,
  refreshBranchFacts,
  searchTaskPrs,
  sendPrompt,
  store,
  type TaskPrSearch,
} from '../store/store';
import {
  getPullRequestDetails,
  markPullRequestReadyForTask,
  mergePullRequestForTask,
  refreshPrChecks,
  stageFailedChecksPrompt,
} from '../store/github';
import { logInToGitHub } from '../store/github-login';
import { GH_LOGGED_OUT_MESSAGE } from '../../electron/shared/gh-login';
import { IPC } from '../../electron/ipc/channels';
import type { ChangeTourController } from '../lib/create-change-tour';
import { DialogHoldsContext } from '../lib/dialog-stack';
import type { PullRequestDetails, WorktreeStatus } from '../ipc/types';
import type { Task } from '../store/types';

vi.mock('../store/store', () => ({
  store: { agents: {}, tasks: {} },
  backgroundVerifyEnabled: () => false,
  enabledCards: () => [],
  runFinishCards: vi.fn(),
  runFinishCheckCards: vi.fn(async () => undefined),
  cancelTaskVerification: vi.fn(async () => true),
  getBackgroundVerifyHold: () => undefined,
  runBackgroundVerify: vi.fn(async () => undefined),
  runTaskVerification: vi.fn(async () => undefined),
  stageVerificationFailurePrompt: vi.fn(() => false),
  getProject: (id: string) => (id === 'project' ? { id, path: '/repo' } : undefined),
  closesTaskOnMerge: vi.fn(() => true),
  getProjectBaseBranch: vi.fn(async () => 'main'),
  getProjectPath: () => '/repo',
  getPrChecks: vi.fn(() => undefined),
  getVerifyCommand: () => undefined,
  searchTaskPrs: vi.fn(async () => 'done'),
  getTaskChecks: vi.fn(() => []),
  getCheckSuiteUiState: () => ({}),
  isCheckSuiteBusy: () => false,
  mergeTask: vi.fn(async () => {}),
  refreshBranchFacts: vi.fn(async () => undefined),
  pushTask: vi.fn(async () => {}),
  sendPrompt: vi.fn(),
  updateTaskBranch: vi.fn(),
}));
vi.mock('../lib/ipc', () => ({
  invoke: vi.fn(async (channel: string) => {
    if (channel === IPC.GetBranchLog) return '';
    if (channel === IPC.GetBranchCommits)
      return [
        { hash: 'a1', message: 'feat: add thing', body: 'Co-authored-by: Bot <bot@x>' },
        { hash: 'b2', message: 'fix: tweak thing', body: 'Because reasons.' },
      ];
    if (channel === IPC.CheckMergeStatus) return { conflicting_files: [], main_ahead_count: 0 };
    if (channel === IPC.GetNestedWork) return [];
    return {
      current_branch: 'task/parent',
      has_committed_changes: true,
      has_uncommitted_changes: false,
      head_sha: 'local',
    };
  }),
  Channel: class {
    onmessage: ((text: string) => void) | null = null;
    cleanup = vi.fn();
  },
}));
vi.mock('./ConfirmDialog', () => ({
  ConfirmDialog: (props: {
    open: boolean;
    message: JSX.Element;
    confirmLabel: string;
    confirmReserve?: string;
    confirmDisabled?: boolean;
    confirmFocusable?: boolean;
    extraActions?: JSX.Element;
    cancelLabel?: JSX.Element;
    footerNote?: string;
    footerNoteBlocks?: boolean;
    footerNoteAction?: JSX.Element;
    onConfirm: () => void;
    onCancel: () => void;
    onDismiss?: () => void;
  }) => (
    <div data-testid="finish" role="dialog" tabIndex={0} hidden={!props.open}>
      {props.message}
      <span data-testid="finish-cancel" onClick={() => props.onCancel()}>
        {props.cancelLabel}
      </span>
      <span data-testid="finish-escape" onClick={() => props.onDismiss?.()} />
      {props.extraActions}
      <span data-testid="footer-note" data-blocks={String(!!props.footerNoteBlocks)}>
        {props.footerNote}
      </span>
      <span data-testid="footer-note-action">{props.footerNoteAction}</span>
      <button
        data-testid="confirm"
        disabled={props.confirmDisabled}
        data-focusable={String(!!props.confirmFocusable)}
        data-reserve={props.confirmReserve}
        onClick={() => props.onConfirm()}
      >
        {props.confirmLabel}
      </button>
    </div>
  ),
}));
vi.mock('./ChangeTourButton', () => ({
  // Renders its extra segments, where the dialog puts Regenerate.
  ChangeTourButton: (props: { children?: JSX.Element; outdated?: boolean }) => (
    <span data-testid="tour" data-outdated={String(!!props.outdated)}>
      tour{props.children}
    </span>
  ),
}));
const refreshCodeFingerprint = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock('../store/task-diff', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../store/task-diff')>()),
  refreshCodeFingerprint,
}));
// Covered by its own tests; here only whether it shows and how it hands back.
vi.mock('./CreatePrDialog', () => ({
  CreatePrDialog: (props: {
    open: boolean;
    backLabel: string;
    onClose: () => void;
    onCreated: (created: { url: string; existed: boolean; draft: boolean }) => void;
  }) => (
    <Show when={props.open}>
      <div data-testid="create-pr">
        <button onClick={() => props.onClose()}>{props.backLabel}</button>
        <button
          onClick={() =>
            props.onCreated({ url: 'https://github.com/o/r/pull/7', existed: false, draft: false })
          }
        >
          Create PR
        </button>
      </div>
    </Show>
  ),
}));
vi.mock('./ChangedFilesList', () => ({
  ChangedFilesList: (props: { baseBranch?: string }) => (
    <div data-testid="changed-files" data-base={props.baseBranch} />
  ),
}));
// Covered by its own tests; its store imports reach past this file's mocks.
const reviewProps = vi.hoisted(() => ({
  current: undefined as
    | {
        verifyFailed: boolean;
        onReworkStaged: () => void;
        onOpenFile: (file: string, line?: number) => void;
      }
    | undefined,
}));
vi.mock('./ReviewSection', () => ({
  ReviewSection: (props: NonNullable<typeof reviewProps.current>) => {
    // eslint-disable-next-line solid/reactivity -- keeps the live props proxy for the test to read
    reviewProps.current = props;
    return <button onClick={() => props.onOpenFile('test.ts', 7)}>Open review finding</button>;
  },
}));
vi.mock('./MergeReadinessPanel', () => ({
  MergeReadinessPanel: (props: { children?: JSX.Element }) => <div>{props.children}</div>,
}));
vi.mock('../store/tasks', () => ({ sendPrompt: vi.fn(), keepTaskAfterMerge: vi.fn() }));
vi.mock('./CloseTaskDialog', () => ({ closeTaskNow: vi.fn() }));
vi.mock('../store/github-login', () => ({ logInToGitHub: vi.fn() }));
vi.mock('../store/notification', () => ({
  NOTIFICATION_ERROR_MS: 10_000,
  showNotification: vi.fn(),
}));
vi.mock('../store/github', () => ({
  getPullRequestDetails: vi.fn(),
  markPullRequestReadyForTask: vi.fn(),
  mergePullRequestForTask: vi.fn(),
  refreshPrChecks: vi.fn(),
  stageFailedChecksPrompt: vi.fn(),
  stageReviewFeedbackPrompt: vi.fn(),
}));
vi.mock('./DiffViewerDialog', async () => {
  const { ReviewProvider, useReview } = await import('./ReviewProvider');
  function ReviewEditor() {
    const review = useReview();
    return (
      <>
        <button
          onClick={() =>
            review.addAnnotation({
              id: 'comment',
              filePath: 'test.ts',
              startLine: 7,
              endLine: 7,
              selectedText: 'test()',
              comment: 'Keep this review comment',
            })
          }
        >
          Add review comment
        </button>
        <div data-testid="review-comments">
          {review
            .annotations()
            .map((item) => item.comment)
            .join('\n')}
        </div>
      </>
    );
  }
  return {
    DiffViewerDialog: (props: {
      scrollToFile: string | null;
      scrollToLine?: number;
      scrollToSide?: string;
      closeLabel: string;
      onClose: () => void;
    }) => (
      <ReviewProvider open={props.scrollToFile !== null} compilePrompt={() => ''}>
        <Show when={props.scrollToFile !== null}>
          <div
            data-testid="finding-diff"
            data-file={props.scrollToFile}
            data-line={props.scrollToLine}
            data-side={props.scrollToSide}
          >
            <ReviewEditor />
            <button onClick={() => props.onClose()}>{props.closeLabel}</button>
          </div>
        </Show>
      </ReviewProvider>
    ),
  };
});
vi.mock('../lib/merge-readiness', () => ({ buildMergeReadiness: () => ({ checks: [] }) }));
vi.mock('../lib/theme', () => ({
  theme: {},
  bannerStyle: () => ({}),
  dialogButtonStyle: () => ({}),
  linkButtonStyle: {},
  sectionLabelStyle: {},
}));

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  vi.clearAllMocks();
  vi.mocked(getPrChecks).mockReturnValue(undefined);
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const confirmButton = () => document.querySelector<HTMLButtonElement>('[data-testid="confirm"]');
/** Whether the footer note is styled as something to fix before confirming. */
const footerNoteBlocks = () =>
  document.querySelector('[data-testid="footer-note"]')?.getAttribute('data-blocks');
const footerNote = () => document.querySelector('[data-testid="footer-note"]')?.textContent;
const button = (text: string) =>
  [...document.querySelectorAll('button')].find((candidate) => candidate.textContent === text);
/** Picks how "Update branch" brings the base in, from its chevron menu. */
const pickUpdateRoute = (label: string) => {
  document.querySelector<HTMLButtonElement>('[aria-label="Update branch by"]')?.click();
  [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
    .find((row) => row.textContent === label)
    ?.click();
};

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: 'parent',
    name: 'Parent',
    projectId: 'project',
    branchName: 'task/parent',
    worktreePath: '/repo/.worktrees/parent',
    gitIsolation: 'worktree',
    agentIds: [],
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
    ...overrides,
  };
}

function tour(
  stops = 0,
  basis?: { generatedAt: number; fingerprint: string },
): ChangeTourController {
  return {
    stops: () => Array.from({ length: stops }),
    loading: () => false,
    basis: () => basis,
  } as unknown as ChangeTourController;
}

// Readiness shows once something backs it; an agent's own report is enough.
const reported = () =>
  task({ verification: { checks: [{ name: 'Tests', command: 'npm test', result: 'passed' }] } });

/** Lets the test end a git request it had started, as the main process would. */
function gitRequest() {
  let resolve: (value: unknown) => void = () => {};
  let reject: (error: Error) => void = () => {};
  const result = new Promise<unknown>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return {
    result,
    resolve,
    fail: (message: string) => reject(new Error(message)),
  };
}
/** Has the store's `mergeTask` wait for git the way it does. */
const mergeWaitsFor = (git: ReturnType<typeof gitRequest>) =>
  vi
    .mocked(mergeTask)
    .mockImplementationOnce((_id, _options) =>
      runTaskGit(task(), 'merge', () => git.result as Promise<string[]>),
    );
const press = (control: 'cancel' | 'escape') =>
  document.querySelector<HTMLElement>(`[data-testid="finish-${control}"]`)?.click();

function mount(
  options: {
    open?: () => boolean;
    task?: Task;
    tour?: ChangeTourController;
    initialCleanup?: boolean;
    initialCreatePr?: boolean;
  } = {},
) {
  const handlers = {
    onClose: vi.fn(),
    onCloseTask: vi.fn(),
    onOpenPullRequest: vi.fn(),
    onPushDone: vi.fn(),
    onRegenerateTour: vi.fn(),
    onConfigureChecks: vi.fn(),
  };
  dispose = render(
    () => (
      <DialogHoldsContext.Provider value={holds}>
        <FinishDialog
          open={options.open?.() ?? true}
          task={options.task ?? task()}
          initialCleanup={options.initialCleanup ?? true}
          initialCreatePr={options.initialCreatePr ?? false}
          tour={options.tour ?? tour()}
          onTourClick={() => {}}
          onPushStart={() => {}}
          onDiffFileClick={() => {}}
          {...handlers}
        />
      </DialogHoldsContext.Provider>
    ),
    document.body,
  );
  return handlers;
}

/** What holds the dialog open; its own dialog is mocked here. */
const holds = new Set<() => boolean>();
const holdsText = () => [...holds].some((held) => held());

describe('FinishDialog merge', () => {
  it.each([{ delegationParent: true }, { coordinatorMode: true }, {}])(
    'only allows merge cleanup without a parent relationship: %j',
    async (policy) => {
      const handlers = mount({ task: task(policy) });
      await flush();
      const cleanup = document.querySelector<HTMLInputElement>('input[type="checkbox"]');
      const parent = Object.keys(policy).length > 0;
      expect(cleanup?.disabled).toBe(parent);
      expect(cleanup?.checked).toBe(!parent);
      if (parent) expect(document.body.textContent).toContain('Merge first, then close this task');
      confirmButton()?.click();
      expect(mergeTask).toHaveBeenCalledWith(
        'parent',
        expect.objectContaining({ cleanup: !parent }),
      );
      await flush();
      expect(handlers.onClose).toHaveBeenCalled();
    },
  );

  describe('while git runs', () => {
    it('stops the merge with Cancel, stays open and says quietly that nothing was merged', async () => {
      const git = gitRequest();
      mergeWaitsFor(git);
      const handlers = mount();
      await flush();
      confirmButton()?.click();
      expect(confirmButton()?.textContent).toBe('Merging...');
      // Otherwise Push would move under a second click on Cancel once the merge has ended.
      expect(confirmButton()?.dataset.reserve).toBe('Merge into local main');

      press('cancel');
      press('cancel');
      expect(vi.mocked(invoke).mock.calls.filter(([c]) => c === IPC.CancelMerge)).toEqual([
        [IPC.CancelMerge, { worktreePath: '/repo/.worktrees/parent' }],
      ]);
      expect(confirmButton()?.textContent).toBe('Cancelling…');
      git.fail('Merge cancelled; nothing was merged.');
      await flush();
      expect(handlers.onClose).not.toHaveBeenCalled();
      expect(footerNote()).toBe('Merge cancelled; nothing was merged.');
      expect(footerNoteBlocks()).toBe('false');
      expect(confirmButton()?.textContent).toBe('Merge into local main');
      expect(confirmButton()?.disabled).toBe(false);

      // With nothing left to stop, it closes the dialog again.
      press('cancel');
      expect(handlers.onClose).toHaveBeenCalledTimes(1);
    });

    it('shows as an error what a cancelled merge could not put back', async () => {
      const git = gitRequest();
      mergeWaitsFor(git);
      mount();
      await flush();
      confirmButton()?.click();
      press('cancel');
      git.fail('Merge cancelled; nothing was merged. Your changes are in a stash.');
      await flush();
      expect(footerNote()).toBe('');
      expect(document.querySelector('[data-testid="finish"]')?.textContent).toContain(
        'Merge cancelled; nothing was merged. Your changes are in a stash.',
      );
    });

    it('leaves the merge running on Escape, and still shows and stops it when reopened', async () => {
      const [open, setOpen] = createSignal(true);
      const git = gitRequest();
      mergeWaitsFor(git);
      const handlers = mount({ open });
      await flush();
      confirmButton()?.click();
      press('escape');
      expect(handlers.onClose).toHaveBeenCalledTimes(1);
      expect(invoke).not.toHaveBeenCalledWith(IPC.CancelMerge, expect.anything());

      setOpen(false);
      setOpen(true);
      expect(confirmButton()?.textContent).toBe('Merging...');
      expect(confirmButton()?.disabled).toBe(true);
      await flush();
      vi.mocked(invoke).mockClear();
      press('cancel');
      git.fail('Merge cancelled; nothing was merged.');
      await flush();
      expect(footerNote()).toBe('Merge cancelled; nothing was merged.');
      // Read while git had the main checkout on another branch, so the facts are read again.
      expect(invoke).toHaveBeenCalledWith(IPC.CheckMergeStatus, expect.anything());
    });

    it('tells the user how it failed after they left the dialog', async () => {
      const [open, setOpen] = createSignal(true);
      const git = gitRequest();
      mergeWaitsFor(git);
      mount({ open });
      await flush();
      confirmButton()?.click();
      setOpen(false);
      git.fail('Merge failed: the disk is full');
      await flush();
      expect(showNotification).toHaveBeenCalledWith(
        'Parent was not merged: Merge failed: the disk is full',
        { tone: 'error' },
      );
    });

    it('shows a merge the finish card or the phone asked for, and reads again how it ended', async () => {
      mount();
      await flush();
      const git = gitRequest();
      const merging = runTaskGit(task(), 'merge', () => git.result);
      expect(confirmButton()?.textContent).toBe('Merging...');
      expect(confirmButton()?.disabled).toBe(true);
      vi.mocked(invoke).mockClear();
      git.resolve([]);
      await merging;
      expect(confirmButton()?.textContent).toBe('Merge into local main');
      expect(invoke).toHaveBeenCalledWith(IPC.CheckMergeStatus, expect.anything());
    });

    it.each([
      ['Rebase', 'Rebasing…', IPC.RebaseTask],
      ['Merge commit', 'Merging…', IPC.MergeBaseIntoTask],
    ])('stops an update of the branch by %s with Cancel', async (route, running, channel) => {
      const git = gitRequest();
      mockInvoke((asked) => {
        if (asked === channel) return git.result;
        if (asked === IPC.GetBranchLog) return '';
        if (asked === IPC.CancelMerge) return true;
        if (asked === IPC.CheckMergeStatus) return { conflicting_files: [], main_ahead_count: 2 };
        return { current_branch: 'task/parent', has_committed_changes: true };
      });
      const handlers = mount();
      await flush();
      pickUpdateRoute(route);
      button('Update branch')?.click();
      expect(button(running)).toBeDefined();
      press('cancel');
      expect(button('Cancelling…')).toBeDefined();
      expect(confirmButton()?.textContent).toBe('Merge into local main');
      git.fail('Cancelled; the branch is unchanged.');
      await flush();
      expect(button('Update branch')).toBeDefined();
      expect(footerNote()).toBe('Cancelled; the branch is unchanged.');
      expect(handlers.onClose).not.toHaveBeenCalled();
    });

    it('passes on what an update that went through leaves to tell', async () => {
      mockInvoke((channel) => {
        if (channel === IPC.RebaseTask) return 'Your uncommitted changes are in a stash.';
        if (channel === IPC.GetBranchLog) return '';
        if (channel === IPC.CheckMergeStatus) return { conflicting_files: [], main_ahead_count: 2 };
        return { current_branch: 'task/parent', has_committed_changes: true };
      });
      mount();
      await flush();
      button('Update branch')?.click();
      await flush();
      expect(document.body.textContent).toContain('Rebased onto main.');
      expect(showNotification).toHaveBeenCalledWith(
        'Parent: Your uncommitted changes are in a stash.',
        { durationMs: 10_000 },
      );
    });
  });

  it('merges a child under review like any task and folds its completion report', async () => {
    mount({
      task: task({
        integrationPolicy: 'review',
        coordinatedBy: 'coordinator',
        completion: {
          id: '11111111-1111-4111-8111-111111111111',
          completedAt: '2026-09-26T10:00:00.000Z',
          reviewRevision: 1,
          snapshotState: 'clean',
          result: { summary: 'Implemented the result' },
        },
      }),
    });
    await flush();
    const report = [...document.querySelectorAll('details')].find((d) =>
      d.querySelector('summary')?.textContent?.includes('Agent completion report'),
    );
    expect(report?.open).toBe(false);
    expect(report?.textContent).toContain('Implemented the result');
    expect(confirmButton()?.textContent).toBe('Merge into local main');
    confirmButton()?.click();
    expect(mergeTask).toHaveBeenCalled();
  });

  // A sub-task's base is its parent's long task branch, which overflowed the button.
  const parentBranch = 'task/for-finish-dialog-for-sub-tasks-the-f879f6';
  const withCoordinator = () => {
    store.tasks.coordinator = task({ id: 'coordinator', branchName: parentBranch });
    onTestFinished(() => {
      delete store.tasks.coordinator;
    });
  };
  const mainOption = () =>
    [...document.querySelectorAll('label')].find((l) =>
      l.textContent?.includes('Merge into the main branch instead'),
    );

  it.each([
    [parentBranch, 'Merge into parent task'],
    ['main', 'Merge into local main'],
  ])('names the parent only when a sub-task merges into it: %s', async (base, label) => {
    withCoordinator();
    mount({ task: task({ id: 'child', coordinatedBy: 'coordinator', baseBranch: base }) });
    await flush();
    expect(confirmButton()?.textContent).toBe(label);
    // Main is already the target of a main-based sub-task, so only a parent-based one offers it.
    expect(!!mainOption()).toBe(base === parentBranch);
  });

  it('lets a parent-based sub-task merge into main instead', async () => {
    withCoordinator();
    mount({ task: task({ id: 'child', coordinatedBy: 'coordinator', baseBranch: parentBranch }) });
    await flush();
    mainOption()?.querySelector('input')?.click();
    await flush();
    expect(confirmButton()?.textContent).toBe('Merge into local main');
    expect(document.body.textContent).toContain("Also brings the parent task's commits");
    expect(invoke).toHaveBeenCalledWith(
      IPC.CheckMergeStatus,
      expect.objectContaining({ baseBranch: 'main' }),
    );
    confirmButton()?.click();
    expect(mergeTask).toHaveBeenCalledWith(
      'child',
      expect.objectContaining({ baseBranch: 'main' }),
    );
  });

  it('compares files and updates the branch against main once chosen', async () => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus) return { conflicting_files: [], main_ahead_count: 2 };
      if (channel === IPC.MergeBaseIntoTask) return undefined;
      return { current_branch: 'task/parent', has_committed_changes: true };
    });
    withCoordinator();
    mount({ task: task({ id: 'child', coordinatedBy: 'coordinator', baseBranch: parentBranch }) });
    await flush();
    const files = () => document.querySelector<HTMLElement>('[data-testid="changed-files"]');
    expect(files()?.dataset.base).toBe(parentBranch);
    mainOption()?.querySelector('input')?.click();
    await flush();
    expect(files()?.dataset.base).toBe('main');
    pickUpdateRoute('Merge commit');
    button('Update branch')?.click();
    expect(invoke).toHaveBeenCalledWith(IPC.MergeBaseIntoTask, {
      worktreePath: '/repo/.worktrees/parent',
      baseBranch: 'main',
    });
  });

  it('offers no main option under a direct-mode coordinator working on main', async () => {
    store.tasks.coordinator = task({
      id: 'coordinator',
      branchName: 'main',
      gitIsolation: 'direct',
    });
    onTestFinished(() => {
      delete store.tasks.coordinator;
    });
    mount({ task: task({ id: 'child', coordinatedBy: 'coordinator', baseBranch: 'main' }) });
    await flush();
    expect(confirmButton()?.textContent).toBe('Merge into local main');
    expect(mainOption()).toBeUndefined();
  });

  it('drops an update outcome from the parent once main is chosen', async () => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus) return { conflicting_files: [], main_ahead_count: 2 };
      if (channel === IPC.MergeBaseIntoTask) return undefined;
      return { current_branch: 'task/parent', has_committed_changes: true };
    });
    withCoordinator();
    mount({ task: task({ id: 'child', coordinatedBy: 'coordinator', baseBranch: parentBranch }) });
    await flush();
    pickUpdateRoute('Merge commit');
    button('Update branch')?.click();
    await flush();
    await flush();
    expect(document.querySelector('[role="status"]')?.textContent).toContain('Merged');
    mainOption()?.querySelector('input')?.click();
    await flush();
    expect(document.querySelector('[role="status"]')?.textContent ?? '').not.toContain('Merged');
  });

  it('stays on the parent when the main branch cannot be found', async () => {
    vi.mocked(getProjectBaseBranch).mockRejectedValueOnce(new Error('no main branch'));
    withCoordinator();
    mount({ task: task({ id: 'child', coordinatedBy: 'coordinator', baseBranch: parentBranch }) });
    await flush();
    const box = mainOption()?.querySelector('input');
    box?.click();
    await flush();
    expect(box?.checked).toBe(false);
    expect(confirmButton()?.textContent).toBe('Merge into parent task');
    expect(document.body.textContent).toContain('no main branch');
  });

  it('prefills the squash description once commits load, if ticked before', async () => {
    mount();
    const squash = [...document.querySelectorAll('label')].find((l) =>
      l.textContent?.includes('Squash commits'),
    );
    squash?.querySelector('input')?.click();
    await flush();
    expect(
      document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Commit description"]')
        ?.value,
    ).toContain('* feat: add thing');
  });

  it('prefills a GitHub-style squash title and description', async () => {
    mount();
    await flush();
    const squash = [...document.querySelectorAll('label')].find((l) =>
      l.textContent?.includes('Squash commits'),
    );
    squash?.querySelector('input')?.click();
    const title = document.querySelector<HTMLInputElement>('input[aria-label="Commit title"]');
    const body = document.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Commit description"]',
    );
    expect(title?.value).toBe('Parent');
    expect(body?.value).toBe(
      '* feat: add thing\n\n* fix: tweak thing\n\nBecause reasons.\n\nCo-authored-by: Bot <bot@x>',
    );
    // Prefilled text comes back by itself; typed text would be lost with the dialog.
    expect(holdsText()).toBe(false);

    if (title) {
      title.value = ' ';
      title.dispatchEvent(new Event('input', { bubbles: true }));
    }
    expect(confirmButton()?.disabled).toBe(true);
    expect(document.querySelector('[data-testid="footer-note"]')?.textContent).toBe(
      'Add a commit title.',
    );
    // Stays beside the buttons: a row appearing mid-typing would move them.
    expect(footerNoteBlocks()).toBe('false');
    if (title) {
      title.value = 'feat: thing';
      title.dispatchEvent(new Event('input', { bubbles: true }));
    }
    expect(holdsText()).toBe(true);
    confirmButton()?.click();
    expect(mergeTask).toHaveBeenCalledWith(
      'parent',
      expect.objectContaining({ squash: true, message: `feat: thing\n\n${body?.value}` }),
    );
  });
});

describe('FinishDialog opened for Create PR', () => {
  const button = (name: string) =>
    [...document.querySelectorAll('button')].find((b) => b.textContent === name);
  const finish = () => document.querySelector<HTMLElement>('[data-testid="finish"]');
  const finishHidden = () => finish()?.hidden;

  it('shows only Create pull request, and cancelling it closes everything', () => {
    const handlers = mount({ initialCreatePr: true });
    expect(document.querySelector('[data-testid="create-pr"]')).not.toBeNull();
    expect(finishHidden()).toBe(true);
    button('Cancel')?.click();
    expect(handlers.onClose).toHaveBeenCalled();
  });

  it('closes everything once the PR is created', () => {
    const handlers = mount({ initialCreatePr: true });
    button('Create PR')?.click();
    expect(showNotification).toHaveBeenCalledWith('Created pull request #7', expect.anything());
    expect(handlers.onClose).toHaveBeenCalled();
  });

  it('opens Finish alone otherwise', () => {
    mount();
    expect(finishHidden()).toBe(false);
    expect(document.querySelector('[data-testid="create-pr"]')).toBeNull();
  });

  // Reopens the same dialog in another mode, as TaskPanel does.
  function mountSwitchable(initialCreatePr: boolean) {
    const [open, setOpen] = createSignal(true);
    const [createPr, setCreatePr] = createSignal(initialCreatePr);
    dispose = render(
      () => (
        <FinishDialog
          open={open()}
          task={task()}
          initialCleanup
          initialCreatePr={createPr()}
          tour={tour()}
          onTourClick={() => {}}
          onPushStart={() => {}}
          onDiffFileClick={() => {}}
          onClose={() => setOpen(false)}
          onCloseTask={() => {}}
          onOpenPullRequest={() => {}}
          onPushDone={() => {}}
          onRegenerateTour={() => {}}
          onConfigureChecks={() => {}}
        />
      ),
      document.body,
    );
    // Opened again the way TaskPanel does it: mode and open in one batch.
    const reopen = (asCreatePr: boolean) =>
      batch(() => {
        setCreatePr(asCreatePr);
        setOpen(true);
      });
    return { open, setOpen, reopen };
  }

  it('never shows Finish when reopened for Create PR after a plain Finish', () => {
    const { setOpen, reopen } = mountSwitchable(false);
    setOpen(false);
    // Any toggle of `hidden` means Finish was shown for a render before hiding again.
    const observer = new MutationObserver(() => {});
    observer.observe(document.body, { attributeFilter: ['hidden'], subtree: true });
    reopen(true);
    const toggles = observer.takeRecords().filter((r) => r.target === finish());
    observer.disconnect();
    expect(finishHidden()).toBe(true);
    expect(toggles).toEqual([]);
  });

  it('never shows Create PR when reopened as Finish after cancelling Create PR alone', () => {
    const { open, reopen } = mountSwitchable(true);
    button('Cancel')?.click();
    expect(open()).toBe(false);
    const observer = new MutationObserver(() => {});
    observer.observe(document.body, { childList: true, subtree: true });
    reopen(false);
    const mounted = observer
      .takeRecords()
      .flatMap((r) => [...r.addedNodes])
      .some((n) => n instanceof HTMLElement && n.dataset.testid === 'create-pr');
    observer.disconnect();
    expect(mounted).toBe(false);
    expect(finishHidden()).toBe(false);
  });
});

describe('FinishDialog push', () => {
  it('keeps Push beside Merge, usable only while origin lacks the branch head', async () => {
    let remote = 'pushed';
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus)
        return { conflicting_files: [], main_ahead_count: 0, remote };
      return { current_branch: 'task/parent', has_committed_changes: true, head_sha: 'local' };
    });
    mount();
    await flush();
    // Always in the footer, so the Tab count to Merge never changes.
    expect(button('Push')?.getAttribute('aria-disabled')).toBe('true');
    expect(button('Push')?.title).toBe('Already pushed.');
    dispose?.();
    document.body.replaceChildren();
    remote = 'unpushed';
    mount();
    await flush();
    // A local merge needs no push, so Merge stays the main action.
    expect(button('Push')?.className).toContain('btn-secondary');
    expect(button('Push')?.getAttribute('aria-disabled')).toBe('false');
    expect(confirmButton()?.textContent).toBe('Merge into local main');
  });

  it('shows the whole footer while the status is still loading', async () => {
    mockInvoke(() => new Promise(() => {}));
    mount();
    await flush();
    // Reachable by Tab though not ready, so Tab Tab Enter lands on Merge and does nothing yet.
    expect(button('Push')?.getAttribute('aria-disabled')).toBe('true');
    expect(button('Push')?.disabled).toBe(false);
    expect(confirmButton()?.textContent).toBe('Merge into local main');
    expect(confirmButton()?.disabled).toBe(true);
    expect(confirmButton()?.dataset.focusable).toBe('true');
  });

  it('keeps Push for conflicts, but not for a worktree on another branch or one still being read', async () => {
    let status: () => unknown = () => ({
      current_branch: 'task/parent',
      has_committed_changes: true,
      head_sha: 'local',
    });
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus)
        return { conflicting_files: ['src/a.ts'], main_ahead_count: 0, remote: 'unpushed' };
      return status();
    });
    mount();
    await flush();
    // Conflicts block the merge only; pushing is how a PR gets them resolved.
    expect(confirmButton()?.disabled).toBe(true);
    expect(button('Push')?.getAttribute('aria-disabled')).toBe('false');

    for (const [answer, reason] of [
      [
        () => ({ current_branch: 'other', has_committed_changes: true }),
        "not on this task's branch",
      ],
      [() => new Promise(() => {}), 'Checking the branch'],
    ] as const) {
      dispose?.();
      document.body.replaceChildren();
      status = answer;
      mount();
      await flush();
      expect(button('Push')?.getAttribute('aria-disabled')).toBe('true');
      expect(button('Push')?.title).toContain(reason);
    }
  });

  it('pushes the branch and keeps a failure on screen', async () => {
    vi.mocked(pushTask).mockRejectedValueOnce(new Error('rejected: non-fast-forward'));
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus)
        return { conflicting_files: [], main_ahead_count: 0, remote: 'differs' };
      return { current_branch: 'task/parent', has_committed_changes: true, head_sha: 'local' };
    });
    const handlers = mount();
    await flush();
    button('Push')?.click();
    expect(pushTask).toHaveBeenCalledWith('parent', expect.anything());
    await flush();
    expect(handlers.onPushDone).toHaveBeenCalledWith(false, false);
    expect(handlers.onClose).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('rejected: non-fast-forward');
  });

  it('keeps Push and Cancel their widths while the push runs, so the footer stays put', async () => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus)
        return { conflicting_files: [], main_ahead_count: 0, remote: 'differs' };
      return { current_branch: 'task/parent', has_committed_changes: true, head_sha: 'local' };
    });
    mount();
    await flush();
    const push = button('Push');
    const cancel = document.querySelector<HTMLElement>('[data-testid="finish-cancel"]');
    // Each label keeps the room of the wider text it switches to.
    expect(push?.querySelector<HTMLElement>('.stable-label')?.dataset.reserve).toBe('Pushing…');
    const cancelLabel = cancel?.querySelector<HTMLElement>('.stable-label');
    expect(cancelLabel?.textContent).toBe('Cancel');
    expect(cancelLabel?.dataset.reserve).toBe('Cancel');
    vi.mocked(pushTask).mockReturnValueOnce(new Promise(() => {}));
    push?.click();
    await flush();
    expect(button('Pushing…')).toBe(push);
    expect(cancel?.querySelector('.stable-label')).toBe(cancelLabel);
    expect(cancelLabel?.textContent).toBe('Close');
  });
});

function mockInvoke(answer: (channel: string) => unknown) {
  const original = vi.mocked(invoke).getMockImplementation();
  onTestFinished(() => {
    if (original) vi.mocked(invoke).mockImplementation(original);
  });
  vi.mocked(invoke).mockImplementation(async (channel: string) => {
    const value = await answer(channel);
    // These are always lists; answers written for other channels are not.
    const isList = channel === IPC.GetBranchCommits || channel === IPC.GetNestedWork;
    return isList && !Array.isArray(value) ? [] : value;
  });
}

describe('FinishDialog base sync', () => {
  it('offers rebase or a merge of the base when it moved on, before anything else', async () => {
    let synced = false;
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus)
        return {
          conflicting_files: [],
          main_ahead_count: synced ? 0 : 2,
          overlapping_files: ['src/a.ts'],
        };
      if (channel === IPC.MergeBaseIntoTask) {
        synced = true;
        return undefined;
      }
      return { current_branch: 'task/parent', has_committed_changes: true };
    });
    mount({ task: task({ baseBranch: 'main' }) });
    await flush();
    expect(document.body.textContent?.indexOf('main has 2 new commits')).toBeLessThan(
      document.body.textContent?.indexOf('Commits and changed files') ?? 0,
    );
    // Where the new base commits meet this branch, checks here never saw them.
    expect(document.body.textContent).toContain(
      "They also change 1 of this branch's files: src/a.ts. Test again afterwards.",
    );
    expect(button('Update branch')).toBeDefined();
    expect(confirmButton()?.textContent).toBe('Merge into local main');
    pickUpdateRoute('Merge commit');
    button('Update branch')?.click();
    expect(invoke).toHaveBeenCalledWith(IPC.MergeBaseIntoTask, {
      worktreePath: '/repo/.worktrees/parent',
      baseBranch: 'main',
    });
    await flush();
    await flush();
    // The base is in, so its notice is gone; the outcome must outlive it.
    expect(document.body.textContent).not.toContain('new commits');
    expect(document.querySelector('[role="status"]')?.textContent).toContain(
      'Merged main into this branch.',
    );
  });

  it('says on one line when the new base commits leave this branch alone', async () => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus)
        return { conflicting_files: [], main_ahead_count: 1, overlapping_files: [] };
      return { current_branch: 'task/parent', has_committed_changes: true };
    });
    mount({ task: task({ baseBranch: 'main' }) });
    await flush();
    expect(document.body.textContent).toContain('main has 1 new commit · no overlap');
  });

  it('claims no overlap when the merge check could not tell', async () => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus) return { conflicting_files: [], main_ahead_count: 1 };
      return { current_branch: 'task/parent', has_committed_changes: true };
    });
    mount({ task: task({ baseBranch: 'main' }) });
    await flush();
    expect(document.body.textContent).toContain('main has 1 new commit');
    expect(document.body.textContent).not.toContain('no overlap');
  });

  it('offers no base sync when the branch has nothing to merge', async () => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus) return { conflicting_files: [], main_ahead_count: 4 };
      // Uncommitted work: a branch with none at all offers Close task instead.
      return {
        current_branch: 'task/parent',
        has_committed_changes: false,
        has_uncommitted_changes: true,
      };
    });
    mount({ task: task({ baseBranch: 'main' }) });
    await flush();
    expect(document.body.textContent).toContain('Nothing to merge');
    expect(document.body.textContent).not.toContain('new commits');
    expect(button('Update branch')).toBeUndefined();
  });

  it('offers no base sync once the branch already landed in the base', async () => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus)
        return { conflicting_files: [], main_ahead_count: 2, already_landed: true };
      return { current_branch: 'task/parent', has_committed_changes: true };
    });
    mount({ task: task({ baseBranch: 'main' }) });
    await flush();
    expect(document.body.textContent).toContain('nothing is left to merge');
    expect(document.body.textContent).not.toContain('new commits');
  });

  it('brings the base in over uncommitted changes the base does not touch', async () => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus) return { conflicting_files: [], main_ahead_count: 2 };
      return {
        current_branch: 'task/parent',
        has_committed_changes: true,
        has_uncommitted_changes: true,
      };
    });
    mount({ task: task({ baseBranch: 'main' }) });
    await flush();
    expect(button('Update branch')?.disabled).toBe(false);
  });

  it('asks to commit uncommitted changes the base changed too', async () => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus)
        return {
          conflicting_files: [],
          main_ahead_count: 2,
          uncommitted_overlap: ['src/a.ts'],
        };
      return {
        current_branch: 'task/parent',
        has_committed_changes: true,
        has_uncommitted_changes: true,
      };
    });
    mount({ task: task({ baseBranch: 'main' }) });
    await flush();
    expect(document.body.textContent).toContain(
      'Commit or stash your changes to src/a.ts first: main changed them too.',
    );
    expect(button('Rebase')?.disabled).toBe(true);
    expect(button('Merge')?.disabled).toBe(true);
  });

  it('has the ignored files moved that the base would overwrite, by the agent too', async () => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus)
        return {
          conflicting_files: [],
          main_ahead_count: 1,
          ignored_overlap: { rebase: ['docs/plan.md'], merge: ['docs/plan.md'] },
        };
      return { current_branch: 'task/parent', has_committed_changes: true };
    });
    vi.mocked(sendPrompt).mockResolvedValue(undefined);
    store.agents = { agent: { status: 'running' } } as unknown as typeof store.agents;
    onTestFinished(() => {
      store.agents = {};
    });
    mount({ task: task({ baseBranch: 'main', agentIds: ['agent'] }) });
    await flush();
    expect(document.body.textContent).toContain(
      'This update would overwrite files in /repo/.worktrees/parent that Git does not track: docs/plan.md. ' +
        'Git has no copy of them. Move them elsewhere first.',
    );
    for (const name of ['Rebase', 'Merge']) {
      expect(button(name)?.disabled).toBe(true);
      expect(button(name)?.title).toBe(
        `Move the files in the way before you ${name.toLowerCase()}`,
      );
    }
    button('Rebase with AI')?.click();
    await flush();
    expect(sendPrompt).toHaveBeenCalledWith(
      'parent',
      'agent',
      'rebase on main branch. First move these out of the way, as git does not track them and the ' +
        'rebase would overwrite them: docs/plan.md. Do not commit them, and tell me where they are.',
    );
  });

  it('offers the merge alone while only a rebase would overwrite an ignored file', async () => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus)
        return {
          conflicting_files: [],
          main_ahead_count: 1,
          ignored_overlap: { rebase: ['build/out.js'], merge: [] },
        };
      return { current_branch: 'task/parent', has_committed_changes: true };
    });
    mount({ task: task({ baseBranch: 'main' }) });
    await flush();
    expect(document.body.textContent).toContain(
      'This rebase would overwrite files in /repo/.worktrees/parent that Git does not track: ' +
        'build/out.js. Git has no copy of them. Move them elsewhere first. ' +
        'A merge leaves them alone.',
    );
    expect(button('Rebase')?.disabled).toBe(true);
    expect(button('Rebase')?.title).toBe('Move the files in the way before you rebase');
    expect(button('Merge')?.disabled).toBe(false);
    expect(button('Merge')?.title).toContain('Add a merge commit');
  });

  it("lists the agent's loose ends under Before you merge", async () => {
    mount({
      task: task({ finishItems: { items: ['Remove the DEBUG_SYNC flag'], publishedAt: 1 } }),
    });
    await flush();
    const section = [...document.querySelectorAll('section')].find((el) =>
      el.querySelector('h3')?.textContent?.includes('Before you merge'),
    );
    expect(section?.textContent).toContain('Remove the DEBUG_SYNC flag');
  });

  it('asks the agent to resolve the conflicting files', async () => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus)
        return { conflicting_files: ['src/a.ts', 'src/b.ts'], main_ahead_count: 1 };
      return { current_branch: 'task/parent', has_committed_changes: true };
    });
    vi.mocked(sendPrompt).mockResolvedValue(undefined);
    store.agents = { agent: { status: 'running' } } as unknown as typeof store.agents;
    onTestFinished(() => {
      store.agents = {};
    });
    const handlers = mount({ task: task({ baseBranch: 'main', agentIds: ['agent'] }) });
    await flush();
    button('Rebase with AI')?.click();
    expect(handlers.onClose).toHaveBeenCalled();
    await flush();
    expect(sendPrompt).toHaveBeenCalledWith(
      'parent',
      'agent',
      'rebase on main branch and resolve the conflicts in src/a.ts, src/b.ts',
    );
  });

  it.each([
    ['conflicts', 'running', 'task/parent', true],
    ['conflicts without a running agent', 'exited', 'task/parent', false],
    ['conflicts behind another blocker', 'running', 'other', false],
  ])('offers the agent beside the footer note: %s', async (_name, status, branch, offered) => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus)
        return { conflicting_files: ['src/a.ts'], main_ahead_count: 1 };
      return { current_branch: branch, has_committed_changes: true };
    });
    vi.mocked(sendPrompt).mockResolvedValue(undefined);
    store.agents = { agent: { status } } as unknown as typeof store.agents;
    onTestFinished(() => {
      store.agents = {};
    });
    const handlers = mount({ task: task({ baseBranch: 'main', agentIds: ['agent'] }) });
    await flush();
    const action = document.querySelector<HTMLButtonElement>(
      '[data-testid="footer-note-action"] button',
    );
    expect(!!action).toBe(offered);
    if (!offered) return;
    expect(footerNote()).toBe('Resolve the conflicts with main first.');
    action?.click();
    expect(handlers.onClose).toHaveBeenCalled();
    await flush();
    expect(sendPrompt).toHaveBeenCalledWith(
      'parent',
      'agent',
      'rebase on main branch and resolve the conflicts in src/a.ts',
    );
  });

  it('updates the branch through the agent once picked from the menu', async () => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus) return { conflicting_files: [], main_ahead_count: 1 };
      return { current_branch: 'task/parent', has_committed_changes: true };
    });
    vi.mocked(sendPrompt).mockResolvedValue(undefined);
    store.agents = { agent: { status: 'running' } } as unknown as typeof store.agents;
    onTestFinished(() => {
      store.agents = {};
    });
    const handlers = mount({ task: task({ baseBranch: 'main', agentIds: ['agent'] }) });
    await flush();
    pickUpdateRoute('Rebase with AI');
    button('Update branch')?.click();
    expect(handlers.onClose).toHaveBeenCalled();
    await flush();
    expect(sendPrompt).toHaveBeenCalledWith('parent', 'agent', 'rebase on main branch');
    expect(invoke).not.toHaveBeenCalledWith(IPC.RebaseTask, expect.anything());
  });

  const KEEP_TIMES =
    'Rebase with `git rebase --merge --committer-date-is-author-date main`, which keeps the commit times.';
  const conflicted = 'rebase on main branch and resolve the conflicts in src/a.ts';
  it.each([
    ['setting off', false, null, ['src/a.ts'], conflicted],
    ['setting on', true, null, ['src/a.ts'], `${conflicted}. ${KEEP_TIMES}`],
    ['setting on, no conflicts', true, null, [], `rebase on main branch. ${KEEP_TIMES}`],
    ['setting on, git too old', true, 'Needs Git 2.29.2 or later', ['src/a.ts'], conflicted],
  ])('asks the agent to keep commit times: %s', async (_name, keep, unsupported, files, prompt) => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckKeepCommitTimes) return unsupported;
      if (channel === IPC.CheckMergeStatus)
        return { conflicting_files: files, main_ahead_count: 1, base_branch: 'main' };
      return { current_branch: 'task/parent', has_committed_changes: true };
    });
    vi.mocked(sendPrompt).mockResolvedValue(undefined);
    store.agents = { agent: { status: 'running' } } as unknown as typeof store.agents;
    setStore('keepCommitTimes', keep);
    onTestFinished(() => {
      store.agents = {};
      setStore('keepCommitTimes', false);
    });
    mount({ task: task({ baseBranch: 'main', agentIds: ['agent'] }) });
    await flush();
    if (files.length === 0) pickUpdateRoute('Rebase with AI');
    button(files.length ? 'Rebase with AI' : 'Update branch')?.click();
    await flush();
    expect(vi.mocked(sendPrompt).mock.calls).toEqual([['parent', 'agent', prompt]]);
  });

  it('rereads the branch facts after an update, which moves the branch off what origin has', async () => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus) return { conflicting_files: [], main_ahead_count: 1 };
      if (channel === IPC.RebaseTask) return undefined;
      return { current_branch: 'task/parent', has_committed_changes: true };
    });
    mount({ task: task({ baseBranch: 'main' }) });
    await flush();
    vi.mocked(refreshBranchFacts).mockClear();
    button('Update branch')?.click();
    await flush();
    expect(refreshBranchFacts).toHaveBeenCalledWith('parent');
  });

  it('offers a way out when a rebase stops on conflicts the merge check did not predict', async () => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus) return { conflicting_files: [], main_ahead_count: 1 };
      if (channel === IPC.RebaseTask)
        throw new Error(
          'Rebase stopped on conflicts in src/a.ts and was undone; the branch is unchanged.',
        );
      return { current_branch: 'task/parent', has_committed_changes: true };
    });
    vi.mocked(sendPrompt).mockResolvedValue(undefined);
    store.agents = { agent: { status: 'running' } } as unknown as typeof store.agents;
    onTestFinished(() => {
      store.agents = {};
    });
    mount({ task: task({ baseBranch: 'main', agentIds: ['agent'] }) });
    await flush();
    vi.mocked(refreshBranchFacts).mockClear();
    button('Update branch')?.click();
    await flush();
    expect(refreshBranchFacts).not.toHaveBeenCalled();
    const text = document.body.textContent ?? '';
    expect(text).toContain(
      'Rebase stopped on conflicts in src/a.ts and was undone; the branch is unchanged.',
    );
    // Replaying commit by commit can conflict where a single merge does not.
    expect(text).toContain('Merge main into the branch instead, or rebase with AI.');
    button('Rebase with AI')?.click();
    await flush();
    expect(sendPrompt).toHaveBeenCalledWith(
      'parent',
      'agent',
      'rebase on main branch and resolve the conflicts',
    );
  });

  it('offers no merge instead when the merge check could not run', async () => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus)
        return { conflicting_files: [], main_ahead_count: 1, conflicts_unknown: true };
      if (channel === IPC.RebaseTask)
        throw new Error(
          'Rebase stopped on conflicts in src/a.ts and was undone; the branch is unchanged.',
        );
      return { current_branch: 'task/parent', has_committed_changes: true };
    });
    mount({ task: task({ baseBranch: 'main' }) });
    await flush();
    button('Update branch')?.click();
    await flush();
    expect(document.body.textContent).toContain('Rebase stopped on conflicts');
    // Nothing says a merge commit would go through: the check did not run.
    expect(document.body.textContent).not.toContain('into the branch instead');
  });

  it('offers no merge instead when a rebase fails for another reason', async () => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus) return { conflicting_files: [], main_ahead_count: 1 };
      if (channel === IPC.RebaseTask) throw new Error('Rebase failed: index.lock exists');
      return { current_branch: 'task/parent', has_committed_changes: true };
    });
    mount({ task: task({ baseBranch: 'main' }) });
    await flush();
    button('Update branch')?.click();
    await flush();
    expect(document.body.textContent).toContain('Rebase failed: index.lock exists');
    expect(document.body.textContent).not.toContain('instead');
  });
});

describe('FinishDialog merge blocker', () => {
  it('warns about uncommitted changes in the base checkout and merges past them', async () => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus)
        return {
          conflicting_files: [],
          main_ahead_count: 0,
          target_uncommitted: { path: '/repo', files: ['notes.txt', 'b.txt'], overlap: [] },
        };
      return { current_branch: 'task/parent', has_committed_changes: true };
    });
    mount();
    await flush();
    expect(document.querySelector('[data-testid="target-uncommitted"]')?.textContent).toBe(
      '/repo has uncommitted changes in 2 files: notes.txt, b.txt. This merge does not touch them: merging sets them aside and puts them back afterwards.',
    );
    expect(confirmButton()?.disabled).toBe(false);
    confirmButton()?.click();
    expect(mergeTask).toHaveBeenCalledWith(
      'parent',
      expect.objectContaining({ allowDirtyTarget: true }),
    );
  });

  it('blocks the merge while base checkout changes touch files it merges', async () => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus)
        return {
          conflicting_files: [],
          main_ahead_count: 0,
          target_uncommitted: { path: '/repo', files: ['a.ts'], overlap: ['a.ts'] },
        };
      return { current_branch: 'task/parent', has_committed_changes: true };
    });
    mount();
    await flush();
    expect(document.querySelector('[data-testid="target-uncommitted"]')?.textContent).toBe(
      'Uncommitted changes in /repo touch files this merge changes: a.ts. Commit or stash them first.',
    );
    expect(confirmButton()?.disabled).toBe(true);
    expect(document.querySelector('[data-testid="footer-note"]')?.textContent).toBe(
      'Commit or stash the changes in main that this merge touches.',
    );
    expect(footerNoteBlocks()).toBe('true');
  });

  it('blocks the merge while it would overwrite an ignored file in the base checkout', async () => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus)
        return {
          conflicting_files: [],
          main_ahead_count: 0,
          target_uncommitted: { path: '/repo', files: [], overlap: [], ignored: ['docs/plan.md'] },
        };
      return { current_branch: 'task/parent', has_committed_changes: true };
    });
    mount();
    await flush();
    expect(document.querySelector('[data-testid="target-uncommitted"]')?.textContent).toBe(
      'This merge would overwrite files in /repo that Git ignores: docs/plan.md. ' +
        'Git has no copy of them. Move them elsewhere first.',
    );
    expect(confirmButton()?.disabled).toBe(true);
    expect(footerNote()).toBe('Move the ignored files in main that this merge would overwrite.');
    expect(footerNoteBlocks()).toBe('true');
  });

  it.each([
    ['docker', 'Commit or discard the changes in main first.'],
    ['operation', 'Finish or abort the Git operation in progress in main first.'],
    ['repository', 'The worktree belongs to another repository.'],
  ])('blocks the merge on changes it never sets aside (%s)', async (blocked, note) => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus)
        return {
          conflicting_files: [],
          main_ahead_count: 0,
          target_uncommitted: { path: '/repo', files: ['b.txt'], overlap: [], blocked },
        };
      return { current_branch: 'task/parent', has_committed_changes: true };
    });
    mount();
    await flush();
    expect(confirmButton()?.disabled).toBe(true);
    expect(document.querySelector('[data-testid="footer-note"]')?.textContent).toBe(note);
  });

  it('asks for a commit when the changes are not committed yet', async () => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus) return { conflicting_files: [], main_ahead_count: 0 };
      return {
        current_branch: 'task/parent',
        has_committed_changes: false,
        has_uncommitted_changes: true,
        has_commits_ahead: false,
      };
    });
    mount();
    await flush();
    expect(document.querySelector('[data-testid="footer-note"]')?.textContent).toBe(
      'Commit the changes to merge them.',
    );
    expect(confirmButton()?.textContent).not.toBe('Close task');
    expect(confirmButton()?.disabled).toBe(true);
    // Nothing to merge yet, so no merge options either.
    expect(document.body.textContent).not.toContain('Squash commits');
  });
});

describe('FinishDialog with uncommitted work', () => {
  const FILES: { path: string; status: string; previous_path?: string }[] = [
    { path: 'src/new.ts', status: '?' },
    { path: 'src/a.ts', status: 'M' },
  ];
  const text = () => document.body.textContent ?? '';
  const messageField = () =>
    document.querySelector<HTMLInputElement>('input[aria-label="Commit message"]');

  /**
   * A worktree with FILES on top of `commits` commits, and `others`, which no commit takes.
   * `commit` runs a commit: it may refuse it, or say which paths it took. `read` can hold every
   * other answer back.
   */
  function dirtyWorktree(options: {
    commits?: number;
    others?: typeof FILES;
    mainAhead?: number;
    remote?: string;
    commit?: () => unknown;
    read?: (channel: string) => unknown;
  }) {
    let commits = options.commits ?? 0;
    const files = [...FILES];
    const others = options.others ?? [];
    mockInvoke(async (channel) => {
      if (channel !== IPC.CommitAll) await options.read?.(channel);
      const hashes = Array.from({ length: commits }, (_, i) => `a${i + 1}`);
      if (channel === IPC.GetUncommittedChangedFiles) return [...files];
      if (channel === IPC.GetNestedRepos) return [];
      if (channel === IPC.GetBranchLog) return hashes.map((h) => `- ${h} work ${h}`).join('\n');
      if (channel === IPC.GetBranchCommits)
        return hashes.map((hash) => ({ hash, message: `work ${hash}`, body: '' }));
      if (channel === IPC.CheckMergeStatus)
        return {
          conflicting_files: [],
          main_ahead_count: options.mainAhead ?? 0,
          remote: options.remote,
        };
      if (channel === IPC.CommitAll) {
        const taken = await options.commit?.();
        const shown = files.splice(0).map((file) => file.path);
        commits++;
        return taken ?? shown;
      }
      return {
        current_branch: 'task/parent',
        has_commits_ahead: commits > 0,
        has_committed_changes: commits > 0,
        has_uncommitted_changes: files.length + others.length > 0,
        uncommitted_files: [...files, ...others],
      };
    });
    return files;
  }

  async function writeMessage(message?: string) {
    button('Commit 2 files…')?.click();
    const field = messageField();
    if (field && message !== undefined) {
      field.value = message;
      field.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return field;
  }
  const submit = async () => {
    messageField()?.form?.requestSubmit();
    await flush();
    await flush();
  };

  it('says how much is not committed and that nothing can be merged yet', async () => {
    dirtyWorktree({});
    mount();
    await flush();
    expect(text()).toContain(
      '2 uncommitted changed files (src/new.ts, src/a.ts), 1 of them new.Nothing to merge yet.',
    );
    expect(text()).not.toContain('part of this merge');
    expect(confirmButton()?.disabled).toBe(true);
  });

  it('says what a merge does to changes on top of commits', async () => {
    dirtyWorktree({ commits: 1 });
    mount();
    await flush();
    expect(text()).toContain(
      'They are not part of this merge and will be deleted with the worktree.',
    );
    // Kept with the worktree, they are only left out.
    document.querySelector<HTMLInputElement>('input[type="checkbox"]')?.click();
    expect(text()).toContain('They are not part of this merge.');
    expect(confirmButton()?.disabled).toBe(false);
  });

  it('names what no commit takes, and hands that over with the rest', async () => {
    // Staged and then deleted.
    const files = dirtyWorktree({ commits: 1, others: [{ path: 'src/gone.ts', status: 'A' }] });
    mount();
    await flush();
    expect(text()).toContain(
      '3 uncommitted changed files (src/new.ts, src/a.ts, src/gone.ts), 2 of them new.They are',
    );
    confirmButton()?.click();
    expect(vi.mocked(mergeTask).mock.lastCall?.[1]?.shown).toEqual({
      files: ['src/new.ts', 'src/a.ts', 'src/gone.ts'],
      repositories: [],
    });
    await flush();

    // The button counts what the commit takes.
    await writeMessage('Rest');
    await submit();
    expect(invoke).toHaveBeenCalledWith(
      IPC.CommitAll,
      expect.objectContaining({ shownPaths: ['src/new.ts', 'src/a.ts', 'src/gone.ts'] }),
    );
    expect(files).toEqual([]);
    expect(text()).toContain('Committed 2 files.');
    expect(text()).toContain('1 uncommitted changed file (src/gone.ts), a new file.It is');
    expect(text()).not.toMatch(/Commit \d+ file/);
  });

  it('says the changes are not in the base once the PR is merged', async () => {
    dirtyWorktree({ commits: 1 });
    vi.mocked(getPullRequestDetails).mockResolvedValue(prDetails({ state: 'MERGED' }));
    mount({ task: task({ prUrl: PR_URL }) });
    await flush();
    expect(text()).toContain('They are not in main.');
    expect(text()).not.toContain('part of this merge');
  });

  it('commits the files it names and then offers the merge, without reopening', async () => {
    let finishCommit = () => {};
    dirtyWorktree({ commit: () => new Promise<void>((resolve) => (finishCommit = resolve)) });
    const handlers = mount();
    await flush();
    expect((await writeMessage())?.value).toBe('Parent');
    expect(holdsText()).toBe(false);
    await writeMessage('feat: add the thing');
    expect(holdsText()).toBe(true);
    await submit();
    expect(invoke).toHaveBeenCalledWith(IPC.CommitAll, {
      worktreePath: '/repo/.worktrees/parent',
      message: 'feat: add the thing',
      shownPaths: ['src/new.ts', 'src/a.ts'],
    });
    expect(text()).toContain('Committing…');
    expect(messageField()?.readOnly).toBe(true);
    finishCommit();
    await flush();
    await flush();
    expect(text()).toContain('Committed 2 files.');
    expect(text()).not.toContain('uncommitted');
    expect(messageField()).toBeNull();
    expect(holdsText()).toBe(false);
    // The field went with the notice; the keyboard stays in the dialog.
    expect(document.activeElement?.getAttribute('role')).toBe('dialog');
    expect(confirmButton()?.disabled).toBe(false);
    expect(handlers.onClose).not.toHaveBeenCalled();
    // The branch moved without the agent, so what shows its state reads it again.
    expect(refreshBranchFacts).toHaveBeenCalledWith('parent');
  });

  it('counts the new commit and adds it to a squash message ticked before', async () => {
    dirtyWorktree({ commits: 1 });
    mount();
    await flush();
    expect(text()).toContain('(1 commit)');
    [...document.querySelectorAll('label')]
      .find((label) => label.textContent?.includes('Squash commits'))
      ?.querySelector('input')
      ?.click();
    const body = () =>
      document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Commit description"]');
    expect(body()?.value).toBe('');
    await writeMessage();
    await submit();
    expect(text()).toContain('(2 commits)');
    expect(body()?.value).toBe('* work a1\n\n* work a2');
  });

  it('merges nothing and moves nothing around the warning while it commits', async () => {
    let finishCommit = () => {};
    let hold = false;
    const held: { channel: string; release: () => void }[] = [];
    dirtyWorktree({
      commits: 1,
      mainAhead: 2,
      commit: () => new Promise<void>((resolve) => (finishCommit = resolve)),
      read: (channel) =>
        hold && new Promise<void>((resolve) => held.push({ channel, release: resolve })),
    });
    mount();
    await flush();
    await writeMessage();
    await submit();
    expect(confirmButton()?.disabled).toBe(true);
    expect(button('Update branch')?.disabled).toBe(true);
    // The commit is in, its effect is still being read.
    hold = true;
    finishCommit();
    await flush();
    expect(text()).toContain('main has 2 new commits');
    expect(text()).toContain('work a1');
    // All of it is in but one answer.
    const isLast = ({ channel }: { channel: string }) => channel === IPC.CheckMergeStatus;
    held.filter((read) => !isLast(read)).forEach((read) => read.release());
    await flush();
    expect(text()).toContain('2 uncommitted changed files');
    expect(text()).not.toContain('Committed');
    held.filter(isLast).forEach((read) => read.release());
    await flush();
    expect(text()).toContain('main has 2 new commits');
    expect(text()).toContain('Committed 2 files.');
    expect(confirmButton()?.disabled).toBe(false);
  });

  it('sends nothing anywhere while it commits, which would leave the commit behind', async () => {
    let finishCommit = () => {};
    dirtyWorktree({
      commits: 1,
      remote: 'unpushed',
      commit: () => new Promise<void>((resolve) => (finishCommit = resolve)),
    });
    mount();
    await flush();
    const pushOff = () => button('Push')?.getAttribute('aria-disabled');
    expect(pushOff()).toBe('false');
    expect(button('Create draft PR')?.disabled).toBe(false);
    await writeMessage();
    await submit();
    expect(pushOff()).toBe('true');
    expect(button('Push')?.title).toBe('Git is still working on this branch.');
    expect(button('Create draft PR')?.disabled).toBe(true);
    button('Push')?.click();
    expect(pushTask).not.toHaveBeenCalled();
    finishCommit();
    await flush();
    await flush();
    expect(pushOff()).toBe('false');
    expect(button('Create draft PR')?.disabled).toBe(false);
  });

  it('shows why a commit hook refused, and keeps the message for the next try', async () => {
    let refused = true;
    dirtyWorktree({
      commit: () => {
        if (refused)
          throw new Error(
            'Command failed: git commit --message=x\n' + 'src/a.ts\n  1:5  error  unused\n',
          );
      },
    });
    mount();
    await flush();
    await writeMessage('feat: add the thing');
    await submit();
    const alert = () => document.querySelector('[role="alert"]')?.textContent;
    expect(alert()).toBe('Commit failed:\nsrc/a.ts\n  1:5  error  unused');
    expect(messageField()?.value).toBe('feat: add the thing');
    expect(messageField()?.readOnly).toBe(false);
    expect(text()).toContain('2 uncommitted changed files');
    refused = false;
    await submit();
    expect(alert()).toBeUndefined();
    expect(text()).toContain('Committed 2 files.');
  });

  it('names a file that appeared meanwhile and takes it on the next try', async () => {
    const files = dirtyWorktree({
      commit: () => {
        if (files.length > 2) return;
        files.push({ path: 'late.ts', status: '?' });
        throw new Error('New files appeared since they were shown: late.ts');
      },
    });
    mount();
    await flush();
    await writeMessage();
    await submit();
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      'Commit failed: New files appeared since they were shown: late.ts. Commit again to include them.',
    );
    expect(text()).toContain('3 uncommitted changed files (src/new.ts, src/a.ts, late.ts)');
    await submit();
    expect(invoke).toHaveBeenCalledWith(
      IPC.CommitAll,
      expect.objectContaining({ shownPaths: ['src/new.ts', 'src/a.ts', 'late.ts'] }),
    );
    expect(text()).toContain('Committed 3 files.');
  });

  it('says so elsewhere when a commit fails after the dialog closed', async () => {
    let refuse = () => {};
    dirtyWorktree({
      commit: () => new Promise<void>((_, reject) => (refuse = () => reject(new Error('no')))),
    });
    const [open, setOpen] = createSignal(true);
    mount({ open });
    await flush();
    await writeMessage();
    await submit();
    setOpen(false);
    refuse();
    await flush();
    expect(showNotification).toHaveBeenCalledWith(
      'Commit failed for “Parent”. Open Finish to try again.',
      { tone: 'error' },
    );
  });

  it('goes back from the message to the buttons on Escape, which stays in the dialog', async () => {
    dirtyWorktree({});
    mount();
    await flush();
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    (await writeMessage())?.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    expect(messageField()).toBeNull();
    expect(document.activeElement).toBe(button('Commit 2 files…'));
  });

  it('still commits when the agent cannot be asked', async () => {
    dirtyWorktree({});
    mount({ task: task({ agentIds: ['stopped'] }) });
    await flush();
    expect(button('Ask the agent to commit')?.disabled).toBe(true);
    expect(text()).toContain('The agent is not running.');
    expect(button('Commit 2 files…')?.disabled).toBe(false);
  });

  it('leaves out the files of repositories inside the worktree', async () => {
    const files = dirtyWorktree({});
    const answer = vi.mocked(invoke).getMockImplementation();
    vi.mocked(invoke).mockImplementation(async (channel, args) => {
      if (channel === IPC.GetNestedRepos)
        return [{ name: 'libs/sync', path: '/repo/.worktrees/parent/libs/sync' }];
      // The worktree's own status does not have them.
      if (channel === IPC.GetUncommittedChangedFiles)
        return [...files, { path: 'libs/sync/b.ts', status: 'M' }];
      return answer?.(channel, args);
    });
    mount();
    await flush();
    expect(text()).toContain('2 uncommitted changed files (src/new.ts, src/a.ts)');
  });

  it('counts what the commit took, with a file edited since and a moved one once', async () => {
    const files = dirtyWorktree({
      commit: () => ['src/a.ts', 'src/edited-since.ts', 'src/moved.ts', 'src/new.ts'],
    });
    files[1] = { path: 'src/moved.ts', status: 'R', previous_path: 'src/a.ts' };
    mount();
    await flush();
    await writeMessage();
    await submit();
    expect(text()).toContain('Committed 3 files.');
  });

  it('keeps the message while it commits and while it looks at another base', async () => {
    let refuse = () => {};
    dirtyWorktree({
      commits: 1,
      commit: () => new Promise<void>((_, reject) => (refuse = () => reject(new Error('no')))),
    });
    store.tasks.coordinator = task({ id: 'coordinator', branchName: 'task/coordinator' });
    onTestFinished(() => {
      delete store.tasks.coordinator;
    });
    mount({ task: task({ coordinatedBy: 'coordinator', baseBranch: 'task/coordinator' }) });
    await flush();
    await writeMessage('feat: add the thing');
    const intoMain = [...document.querySelectorAll('label')]
      .find((label) => label.textContent?.includes('Merge into the main branch instead'))
      ?.querySelector('input');
    intoMain?.focus();
    intoMain?.click();
    await flush();
    await flush();
    expect(invoke).toHaveBeenCalledWith(
      IPC.CheckMergeStatus,
      expect.objectContaining({ baseBranch: 'main' }),
    );
    expect(messageField()?.value).toBe('feat: add the thing');
    expect(document.activeElement).toBe(intoMain);
    expect(holdsText()).toBe(true);

    await submit();
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    messageField()?.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    refuse();
    await flush();
    await flush();
    expect(messageField()?.value).toBe('feat: add the thing');
  });

  it('merges nothing before it has named what is not committed', async () => {
    let list = () => {};
    dirtyWorktree({
      commits: 1,
      read: (channel) =>
        channel === IPC.GetUncommittedChangedFiles &&
        new Promise<void>((resolve) => (list = resolve)),
    });
    mount();
    await flush();
    expect(footerNote()).toBe('Checking the branch…');
    expect(confirmButton()?.disabled).toBe(true);
    list();
    await flush();
    expect(text()).toContain('will be deleted with the worktree');
    expect(confirmButton()?.disabled).toBe(false);
  });

  it('offers no commit while another branch is checked out', async () => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.GetNestedRepos) return [];
      if (channel === IPC.GetUncommittedChangedFiles) return FILES;
      if (channel === IPC.CheckMergeStatus) return { conflicting_files: [], main_ahead_count: 0 };
      return {
        current_branch: 'other',
        has_committed_changes: true,
        has_uncommitted_changes: true,
      };
    });
    mount({ task: task({ agentIds: ['stopped'] }) });
    await flush();
    expect(text()).toContain('2 uncommitted changed files');
    expect(button('Commit 2 files…')).toBeUndefined();
    expect(button('Ask the agent to commit')).toBeUndefined();
  });

  it.each([
    ['nothing lists them', undefined, 'Uncommitted changes in the worktree.'],
    ['only the status does', FILES, '2 uncommitted changed files (src/new.ts, src/a.ts), 1 of'],
  ])('still warns, offering only the agent, when %s', async (_, listed, warning) => {
    dirtyWorktree({});
    const answer = vi.mocked(invoke).getMockImplementation();
    vi.mocked(invoke).mockImplementation(async (channel, args) => {
      if (channel === IPC.GetUncommittedChangedFiles) throw new Error('no');
      const said = await answer?.(channel, args);
      return channel === IPC.GetWorktreeStatus
        ? { ...(said as WorktreeStatus), uncommitted_files: listed }
        : said;
    });
    mount({ task: task({ agentIds: ['stopped'] }) });
    await flush();
    expect(text()).toContain(warning);
    expect(text()).toContain('Nothing to merge yet.');
    expect(button('Ask the agent to commit')).toBeDefined();
    expect(text()).not.toMatch(/Commit \d+ file/);
  });
});

describe('FinishDialog with a repository inside the worktree', () => {
  it('names the work in it, and says whether the merge deletes it', async () => {
    let find = () => {};
    mockInvoke(async (channel) => {
      if (channel === IPC.GetBranchLog) return '- a1 work';
      if (channel === IPC.CheckMergeStatus) return { conflicting_files: [], main_ahead_count: 0 };
      if (channel === IPC.GetNestedWork) {
        await new Promise<void>((resolve) => (find = resolve));
        return [{ path: 'web', work: { commits: 2, stashes: 0, files: [] } }];
      }
      if (channel === IPC.GetUncommittedChangedFiles)
        return [{ path: 'b.ts', previous_path: 'a.ts', status: 'R' }];
      if (channel === IPC.GetNestedRepos) return [];
      return {
        current_branch: 'task/parent',
        has_committed_changes: true,
        has_uncommitted_changes: true,
      };
    });
    mount();
    await flush();
    // Not before it is known what goes with the worktree.
    expect(footerNote()).toBe('Checking the branch…');
    const cleanup = document.querySelector<HTMLInputElement>('input[type="checkbox"]');
    cleanup?.click();
    expect(confirmButton()?.disabled).toBe(false);
    cleanup?.click();
    expect(confirmButton()?.disabled).toBe(true);
    find();
    await flush();
    const text = () => document.body.textContent;
    expect(text()).toContain(
      'The repository web in this worktree has 2 commits that are on no remote.' +
        'That work is not part of this merge and will be deleted with the worktree.',
    );
    cleanup?.click();
    expect(text()).toContain('That work is not part of this merge.');
    cleanup?.click();
    confirmButton()?.click();
    expect(mergeTask).toHaveBeenCalledWith(
      'parent',
      expect.objectContaining({
        cleanup: true,
        // What goes, for the main process to compare with: a moved file by both its names.
        shown: {
          files: ['b.ts', 'a.ts'],
          repositories: [
            'The repository web in this worktree has 2 commits that are on no remote.',
          ],
        },
      }),
    );
  });

  it('asks before closing once its pull request merged', async () => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus) return { conflicting_files: [], main_ahead_count: 0 };
      if (channel === IPC.GetNestedWork) return [{ path: 'web', work: null }];
      return { current_branch: 'task/parent', has_uncommitted_changes: false, head_sha: 'local' };
    });
    vi.mocked(getPullRequestDetails).mockResolvedValue(prDetails());
    vi.mocked(mergePullRequestForTask).mockResolvedValueOnce(true);
    const handlers = mount({ task: task({ prUrl: PR_URL }) });
    await flush();
    confirmButton()?.click();
    await flush();
    expect(closeTaskNow).not.toHaveBeenCalled();
    expect(handlers.onCloseTask).toHaveBeenCalled();
  });
});

describe('FinishDialog with the branch already on the base', () => {
  it('says nothing is left to merge and offers to close the task', async () => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus)
        return {
          conflicting_files: [],
          main_ahead_count: 0,
          already_landed: true,
          remote: 'unpushed',
          target_uncommitted: { path: '/repo', files: ['a.ts'], overlap: ['a.ts'] },
        };
      return { current_branch: 'task/parent', has_committed_changes: true };
    });
    const handlers = mount();
    await flush();
    expect(document.body.textContent).toContain(
      'Already in main: every commit on this branch is there, so nothing is left to merge.',
    );
    // No merge runs, so the base checkout's changes block nothing.
    expect(document.querySelector('[data-testid="target-uncommitted"]')).toBeNull();
    expect(document.body.textContent).not.toContain('Squash commits');
    // Pushing or opening a PR for work already in the base achieves nothing.
    expect(document.querySelector('section[aria-label="Pull request"]')).toBeNull();
    expect(button('Push')?.getAttribute('aria-disabled')).toBe('true');
    button('Push')?.click();
    expect(pushTask).not.toHaveBeenCalled();
    expect(confirmButton()?.textContent).toBe('Close task');
    expect(confirmButton()?.disabled).toBe(false);
    confirmButton()?.click();
    expect(mergeTask).not.toHaveBeenCalled();
    expect(handlers.onCloseTask).toHaveBeenCalled();
  });
});

describe('FinishDialog with no work on the branch', () => {
  it('says nothing is left to merge and offers to close the task', async () => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus)
        return {
          conflicting_files: [],
          main_ahead_count: 3,
          remote: 'unpushed',
          target_uncommitted: { path: '/repo', files: ['a.ts'], overlap: ['a.ts'] },
        };
      return {
        current_branch: 'task/parent',
        has_committed_changes: false,
        has_commits_ahead: false,
        has_uncommitted_changes: false,
      };
    });
    const handlers = mount();
    await flush();
    expect(invoke).toHaveBeenCalledWith(
      IPC.GetWorktreeStatus,
      expect.objectContaining({ forTaskClose: true }),
    );
    expect(document.body.textContent).toContain(
      'This branch has no commits ahead of its base and no uncommitted changes.',
    );
    expect(document.querySelector('[data-testid="target-uncommitted"]')).toBeNull();
    // The quiet notice says it all; no warning that the merge has nothing to bring in.
    expect(document.body.textContent).not.toContain('Nothing to merge:');
    // An empty branch has nothing to push or to open a PR with.
    expect(document.querySelector('section[aria-label="Pull request"]')).toBeNull();
    expect(button('Push')?.getAttribute('aria-disabled')).toBe('true');
    expect(button('Push')?.getAttribute('title')).toBe('Nothing to push.');
    button('Push')?.click();
    expect(pushTask).not.toHaveBeenCalled();
    expect(document.querySelector('[data-testid="footer-note"]')?.textContent).toBe('');
    expect(confirmButton()?.textContent).toBe('Close task');
    expect(confirmButton()?.disabled).toBe(false);
    confirmButton()?.click();
    expect(mergeTask).not.toHaveBeenCalled();
    expect(handlers.onCloseTask).toHaveBeenCalled();
  });

  it.each([
    { ahead: true, reason: 'Review the branch history before merging.' },
    { ahead: undefined, reason: 'Could not confirm whether this branch has commits to merge.' },
  ])('keeps the task open when commits ahead is $ahead', async ({ ahead, reason }) => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus) return { conflicting_files: [], main_ahead_count: 0 };
      return {
        current_branch: 'task/parent',
        has_committed_changes: false,
        has_commits_ahead: ahead,
        has_uncommitted_changes: false,
      };
    });
    mount();
    await flush();
    expect(confirmButton()?.textContent).not.toBe('Close task');
    expect(confirmButton()?.disabled).toBe(true);
    expect(document.querySelector('[data-testid="footer-note"]')?.textContent).toContain(reason);
  });

  it("does not offer to close while the worktree is off the task's branch", async () => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus) return { conflicting_files: [], main_ahead_count: 0 };
      // The other branch may hold the task's work.
      return {
        current_branch: 'task/other',
        has_commits_ahead: false,
        has_uncommitted_changes: false,
      };
    });
    mount();
    await flush();
    expect(document.body.textContent).not.toContain('nothing is left to merge');
    expect(confirmButton()?.textContent).not.toBe('Close task');
    expect(confirmButton()?.disabled).toBe(true);
  });
});

describe('FinishDialog with landed commits on another branch', () => {
  it("does not call the task landed while the worktree is off the task's branch", async () => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus)
        return { conflicting_files: [], main_ahead_count: 0, already_landed: true };
      return { current_branch: 'task/other', has_committed_changes: true };
    });
    mount();
    await flush();
    expect(document.body.textContent).not.toContain('nothing is left to merge');
    expect(confirmButton()?.textContent).not.toBe('Close task');
    expect(confirmButton()?.disabled).toBe(true);
  });
});

describe('FinishDialog readiness tip', () => {
  function mountWithTip(options: { task?: Task } = { task: reported() }) {
    vi.useFakeTimers();
    // An earlier test may have dismissed the tip.
    setStore('seenFeatureHints', []);
    // happy-dom lays nothing out; the tip needs its anchor on screen.
    const box = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(0, 0, 400, 40));
    onTestFinished(() => {
      dispose?.();
      dispose = undefined;
      vi.runAllTimers();
      box.mockRestore();
      vi.useRealTimers();
    });
    const handlers = mount(options);
    vi.advanceTimersByTime(650);
    return { handlers, note: document.querySelector('[role="note"]') };
  }
  const tipButton = (note: Element | null, text: string) =>
    [...(note?.querySelectorAll('button') ?? [])].find((b) => b.textContent === text);

  it('points first-time users at readiness and offers to configure checks', () => {
    const { handlers, note } = mountWithTip();
    expect(note?.textContent).toContain('Check what backs this change');
    expect(note?.textContent).toContain('Add a verify command');
    tipButton(note, 'Configure checks')?.click();
    expect(handlers.onConfigureChecks).toHaveBeenCalledOnce();
    expect(document.querySelector('[role="note"]')).toBeNull();
  });

  it('leaves readiness and its tip out when nothing is configured, run or reported', () => {
    const { note } = mountWithTip({});
    expect(note).toBeNull();
    expect(document.querySelector('[aria-label="Readiness and checks"]')).toBeNull();
    expect(document.body.textContent).not.toContain('No verify command');
  });

  it('offers no setup once the project has any check', () => {
    vi.mocked(getTaskChecks).mockReturnValue([
      { id: 'lint', name: 'Lint', kind: 'custom', command: 'npm run lint', run: 'on-demand' },
    ]);
    onTestFinished(() => {
      vi.mocked(getTaskChecks).mockReturnValue([]);
    });
    const { note } = mountWithTip();
    expect(note?.textContent).toContain('Check what backs this change');
    expect(note?.textContent).not.toContain('Add a verify command');
    expect(tipButton(note, 'Configure checks')).toBeUndefined();
  });
});

describe('FinishDialog tour', () => {
  it('offers to regenerate a ready tour', async () => {
    expect(mount().onRegenerateTour).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain('Regenerate');
    dispose?.();
    document.body.replaceChildren();
    const handlers = mount({ tour: tour(3) });
    const regenerate = [...document.querySelectorAll('button')].find(
      (button) => button.textContent === 'Regenerate',
    );
    regenerate?.click();
    expect(handlers.onRegenerateTour).toHaveBeenCalled();
  });

  it('marks a tour of code that changed since as out of date, after reading the code', async () => {
    const basis = { generatedAt: 100, fingerprint: 'a' };
    refreshCodeFingerprint.mockClear();
    mount({ tour: tour(2, basis), task: task({ codeFingerprint: { fingerprint: 'b', at: 200 } }) });
    expect(document.querySelector<HTMLElement>('[data-testid="tour"]')?.dataset.outdated).toBe(
      'true',
    );
    expect(refreshCodeFingerprint).toHaveBeenCalledWith('parent');
    dispose?.();
    document.body.replaceChildren();
    mount({ tour: tour(2, basis), task: task({ codeFingerprint: { fingerprint: 'a', at: 200 } }) });
    expect(document.querySelector<HTMLElement>('[data-testid="tour"]')?.dataset.outdated).toBe(
      'false',
    );
  });

  it('does not read the code for a dialog without a tour', () => {
    refreshCodeFingerprint.mockClear();
    mount();
    expect(refreshCodeFingerprint).not.toHaveBeenCalled();
  });

  it("offers the tour from the dialog's own status, not the task panel", async () => {
    mount();
    await flush();
    expect(document.body.textContent).toContain('tour');
  });

  it('leaves the tour out when the branch has no changes', async () => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus) return { conflicting_files: [], main_ahead_count: 0 };
      return { current_branch: 'task/parent', has_committed_changes: false };
    });
    mount();
    await flush();
    expect(document.body.textContent).not.toContain('tour');
  });
});

it('opens the cited side and line above the finish dialog and returns without closing it', () => {
  const handlers = mount({ task: reported() });
  button('Open review finding')?.click();
  const diff = document.querySelector<HTMLElement>('[data-testid="finding-diff"]');
  expect(diff?.dataset).toMatchObject({ file: 'test.ts', line: '7', side: 'new' });
  expect(handlers.onClose).not.toHaveBeenCalled();
  button('Back to Finish')?.click();
  expect(document.querySelector('[data-testid="finding-diff"]')).toBeNull();
  expect(button('Open review finding')).toBeDefined();
  expect(handlers.onClose).not.toHaveBeenCalled();
});

it('preserves unsent diff comments when returning to Finish and reopening a finding', () => {
  mount({ task: reported() });
  button('Open review finding')?.click();
  button('Add review comment')?.click();
  expect(document.querySelector('[data-testid="review-comments"]')?.textContent).toBe(
    'Keep this review comment',
  );
  button('Back to Finish')?.click();
  expect(document.querySelector('[data-testid="finding-diff"]')).toBeNull();
  button('Open review finding')?.click();
  expect(document.querySelector('[data-testid="review-comments"]')?.textContent).toBe(
    'Keep this review comment',
  );
});

describe('FinishDialog GitHub', () => {
  it('leaves the PR section out without a PR, not taking an issue for one', () => {
    mount({ task: task({ githubUrl: 'https://github.com/o/r/issues/2' }) });
    expect(document.querySelector('section[aria-label="Pull request"]')).toBeNull();
    expect(button('PR #2 details…')).toBeUndefined();
    expect(refreshPrChecks).not.toHaveBeenCalled();
  });

  it('re-checks the PR on GitHub when opened, so the board learns of a merge too', () => {
    mount({ task: task({ id: 't-pr', prUrl: 'https://github.com/o/r/pull/42' }) });
    expect(refreshPrChecks).toHaveBeenCalledWith('t-pr');
  });

  it.each(['prUrl', 'githubUrl'] as const)(
    'opens a PR from %s with its CI and review status',
    (field) => {
      vi.mocked(getPrChecks).mockReturnValue({
        overall: 'failure',
        passing: 0,
        pending: 0,
        failing: 1,
        checks: [{ name: 'Unit tests', bucket: 'fail' }],
        checkedAt: '',
        isDraft: true,
        reviewDecision: 'CHANGES_REQUESTED',
        mergeable: 'CONFLICTING',
      });
      const url = 'https://github.com/o/r/pull/42';
      const handlers = mount({ task: task({ [field]: url }) });
      expect(document.body.textContent).toContain('Unit tests: fail');
      expect(document.body.textContent).toContain('Draft · changes requested');
      expect(document.body.textContent).toContain('PR has conflicts');
      button('Details…')?.click();
      expect(handlers.onOpenPullRequest).toHaveBeenCalledWith(url);
    },
  );

  it.each([
    [0, '✓ 2 checks passed', false],
    [1, '✗ 1 of 2 checks failed', true],
  ])('folds the CI list unless a check failed (%i failing)', (failing, summary, open) => {
    vi.mocked(getPrChecks).mockReturnValue({
      overall: failing ? 'failure' : 'success',
      passing: 2 - failing,
      pending: 0,
      failing,
      checks: [
        { name: 'lint', bucket: 'pass' },
        { name: 'unit', bucket: failing ? 'fail' : 'pass' },
      ],
      checkedAt: '',
    });
    mount({ task: task({ prUrl: 'https://github.com/o/r/pull/42' }) });
    const list = document.querySelector('[aria-label="GitHub CI checks"]')?.closest('details');
    expect(list?.querySelector('summary')?.textContent).toBe(summary);
    expect(list?.open).toBe(open);
  });
});

const PR_URL = 'https://github.com/o/r/pull/42';
const bypassCheckbox = () =>
  document.querySelector<HTMLInputElement>('[data-testid="bypass-protection"]');
const closeAfterMergeCheckbox = () =>
  [...document.querySelectorAll('label')]
    .find((label) => label.textContent === 'Close task after merge')
    ?.querySelector('input');
// Keeps the task open after the PR merges, so the footer offers Close task.
const optOutOfClose = () => closeAfterMergeCheckbox()?.click();

function prDetails(overrides: Partial<PullRequestDetails> = {}): PullRequestDetails {
  return {
    number: 42,
    title: 'Parent',
    url: PR_URL,
    state: 'OPEN',
    isDraft: false,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    baseRefName: 'main',
    headRefName: 'task/parent',
    headRefOid: 'local',
    mergeMethods: ['squash', 'merge'],
    authoredByViewer: true,
    createdAt: null,
    ...overrides,
  };
}

describe('FinishDialog base sync with an open PR', () => {
  const baseMovedOn = (conflicting_files: string[] = []) =>
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus)
        return { conflicting_files, main_ahead_count: 3, overlapping_files: [] };
      return { current_branch: 'task/parent', has_committed_changes: true, head_sha: 'local' };
    });

  it('leaves a moved base alone while GitHub can still merge the PR', async () => {
    vi.mocked(getPullRequestDetails).mockResolvedValue(prDetails());
    baseMovedOn();
    mount({ task: task({ baseBranch: 'main', prUrl: PR_URL }) });
    await flush();
    expect(document.body.textContent).not.toContain('new commits');
    expect(button('Rebase')).toBeUndefined();
  });

  it.each([
    ['GitHub wants the branch updated', { mergeStateStatus: 'BEHIND' }],
    ['GitHub sees conflicts', { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' }],
  ] as const)('offers to bring the base in when %s', async (_, overrides) => {
    vi.mocked(getPullRequestDetails).mockResolvedValue(prDetails(overrides));
    baseMovedOn();
    mount({ task: task({ baseBranch: 'main', prUrl: PR_URL }) });
    await flush();
    expect(document.body.textContent).toContain('main has 3 new commits');
    // Rebasing a branch behind a PR would need a force-push.
    button('Update branch')?.click();
    expect(invoke).toHaveBeenCalledWith(IPC.MergeBaseIntoTask, expect.anything());
    expect(invoke).not.toHaveBeenCalledWith(IPC.RebaseTask, expect.anything());
  });

  it('leaves a moved base alone once the PR merged', async () => {
    vi.mocked(getPullRequestDetails).mockResolvedValue(prDetails({ state: 'MERGED' }));
    baseMovedOn();
    mount({ task: task({ baseBranch: 'main', prUrl: PR_URL }) });
    await flush();
    expect(document.body.textContent).not.toContain('new commits');
  });

  it('offers to bring the base in when a closed PR leaves the merge local', async () => {
    vi.mocked(getPullRequestDetails).mockResolvedValue(prDetails({ state: 'CLOSED' }));
    baseMovedOn();
    mount({ task: task({ baseBranch: 'main', prUrl: PR_URL }) });
    await flush();
    expect(document.body.textContent).toContain('main has 3 new commits');
  });

  // GitHub merges against its own base; the local one may hold commits it never saw.
  it.each([
    ['MERGEABLE' as const, false],
    ['UNKNOWN' as const, true],
  ])('shows local conflicts with the base while GitHub says %s: %s', async (mergeable, shown) => {
    vi.mocked(getPullRequestDetails).mockResolvedValue(prDetails({ mergeable }));
    baseMovedOn(['src/a.ts']);
    mount({ task: task({ baseBranch: 'main', prUrl: PR_URL }) });
    await flush();
    expect(document.body.textContent?.includes('Conflicts with main in 1 file')).toBe(shown);
  });
});

describe('FinishDialog with an open PR', () => {
  it('merges the PR on GitHub and closes the task', async () => {
    vi.mocked(getPullRequestDetails).mockResolvedValue(prDetails());
    vi.mocked(mergePullRequestForTask).mockResolvedValueOnce(true);
    const handlers = mount({ task: task({ prUrl: PR_URL }) });
    await flush();
    expect(closeAfterMergeCheckbox()?.checked).toBe(true);
    confirmButton()?.click();
    await flush();
    expect(handlers.onClose).toHaveBeenCalled();
    expect(closeTaskNow).toHaveBeenCalledWith('parent', 'merged', 'local');
    expect(handlers.onCloseTask).not.toHaveBeenCalled();
    expect(keepTaskAfterMerge).not.toHaveBeenCalled();
  });

  it('closes after the merge even where branches are kept on close', async () => {
    vi.mocked(getPullRequestDetails).mockResolvedValue(prDetails());
    vi.mocked(mergePullRequestForTask).mockResolvedValueOnce(true);
    mount({ task: task({ prUrl: PR_URL }), initialCleanup: false });
    await flush();
    expect(closeAfterMergeCheckbox()?.checked).toBe(true);
    confirmButton()?.click();
    await flush();
    expect(closeTaskNow).toHaveBeenCalledWith('parent', 'merged', 'local');
  });

  it('leaves the task open by default where the project keeps merged tasks open', async () => {
    vi.mocked(closesTaskOnMerge).mockReturnValue(false);
    vi.mocked(getPullRequestDetails).mockResolvedValue(prDetails());
    vi.mocked(mergePullRequestForTask).mockResolvedValueOnce(true);
    mount({ task: task({ prUrl: PR_URL }), initialCleanup: false });
    await flush();
    expect(closeAfterMergeCheckbox()?.checked).toBe(false);
    confirmButton()?.click();
    await flush();
    expect(closeTaskNow).not.toHaveBeenCalled();
    vi.mocked(closesTaskOnMerge).mockReturnValue(true);
  });

  it('asks before closing when the worktree status cannot be read', async () => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus) return { conflicting_files: [], main_ahead_count: 0 };
      if (
        channel === IPC.GetWorktreeStatus &&
        vi.mocked(mergePullRequestForTask).mock.calls.length > 0
      )
        throw new Error('worktree gone');
      return { current_branch: 'task/parent', has_committed_changes: true, head_sha: 'local' };
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(getPullRequestDetails).mockResolvedValue(prDetails());
    vi.mocked(mergePullRequestForTask).mockResolvedValueOnce(true);
    const handlers = mount({ task: task({ prUrl: PR_URL }) });
    await flush();
    confirmButton()?.click();
    await flush();
    expect(closeTaskNow).not.toHaveBeenCalled();
    expect(handlers.onCloseTask).toHaveBeenCalled();
  });

  it.each([
    { current_branch: null, head_sha: null },
    { current_branch: 'another-branch', head_sha: 'local' },
    { current_branch: 'task/parent', head_sha: 'new-commit' },
  ])(
    'asks before closing when the checkout changes during the PR merge ($head_sha, $current_branch)',
    async (afterMerge) => {
      mockInvoke((channel) => {
        if (channel === IPC.GetBranchLog) return '';
        if (channel === IPC.CheckMergeStatus) return { conflicting_files: [], main_ahead_count: 0 };
        const checkout = vi.mocked(mergePullRequestForTask).mock.calls.length
          ? afterMerge
          : { current_branch: 'task/parent', head_sha: 'local' };
        return { ...checkout, has_uncommitted_changes: false };
      });
      vi.mocked(getPullRequestDetails).mockResolvedValue(prDetails());
      vi.mocked(mergePullRequestForTask).mockResolvedValueOnce(true);
      const handlers = mount({ task: task({ prUrl: PR_URL }) });
      await flush();
      confirmButton()?.click();
      await flush();
      expect(closeTaskNow).not.toHaveBeenCalled();
      expect(handlers.onCloseTask).toHaveBeenCalledOnce();
    },
  );

  it('asks before closing a task that started a sub-task during the PR merge', async () => {
    onTestFinished(() => setStore('tasks', 'parent', undefined as never));
    vi.mocked(getPullRequestDetails).mockResolvedValue(prDetails());
    vi.mocked(mergePullRequestForTask).mockImplementationOnce(async () => {
      setStore('tasks', 'parent', task({ delegationParent: true }));
      return true;
    });
    const handlers = mount({ task: task({ prUrl: PR_URL }) });
    await flush();
    confirmButton()?.click();
    await flush();
    expect(closeTaskNow).not.toHaveBeenCalled();
    expect(handlers.onCloseTask).toHaveBeenCalledOnce();
  });

  it('asks before closing a merged task with uncommitted changes', async () => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus) return { conflicting_files: [], main_ahead_count: 0 };
      return {
        current_branch: 'task/parent',
        has_committed_changes: true,
        head_sha: 'local',
        has_uncommitted_changes: true,
      };
    });
    vi.mocked(getPullRequestDetails).mockResolvedValue(prDetails());
    vi.mocked(mergePullRequestForTask).mockResolvedValueOnce(true);
    const handlers = mount({ task: task({ prUrl: PR_URL }) });
    await flush();
    confirmButton()?.click();
    await flush();
    expect(closeTaskNow).not.toHaveBeenCalled();
    expect(handlers.onCloseTask).toHaveBeenCalled();
  });

  it('offers no close opt-out for a parent, which closes separately', async () => {
    vi.mocked(getPullRequestDetails).mockResolvedValue(prDetails());
    vi.mocked(mergePullRequestForTask).mockResolvedValueOnce(true);
    mount({ task: task({ prUrl: PR_URL, coordinatorMode: true }) });
    await flush();
    expect(closeAfterMergeCheckbox()).toBeUndefined();
    confirmButton()?.click();
    await flush();
    expect(closeTaskNow).not.toHaveBeenCalled();
  });

  it('merges the PR on GitHub, then offers to close the task when opted out', async () => {
    vi.mocked(getPullRequestDetails).mockResolvedValueOnce(prDetails());
    vi.mocked(getPullRequestDetails).mockResolvedValueOnce(prDetails({ state: 'MERGED' }));
    vi.mocked(mergePullRequestForTask).mockResolvedValueOnce(true);
    const handlers = mount({ task: task({ prUrl: PR_URL }) });
    await flush();
    expect(confirmButton()?.textContent).toBe('Squash and merge on GitHub');
    // Local merge options would describe a merge that will not happen.
    expect(document.body.textContent).not.toContain('Squash commits');
    optOutOfClose();
    confirmButton()?.click();
    await flush();
    await flush();
    expect(mergePullRequestForTask).toHaveBeenCalledWith('parent', {
      prUrl: PR_URL,
      method: 'squash',
      headSha: 'local',
    });
    expect(mergeTask).not.toHaveBeenCalled();
    // Nor does it close by itself later.
    expect(keepTaskAfterMerge).toHaveBeenCalledWith('parent');
    expect(handlers.onClose).not.toHaveBeenCalled();
    expect(confirmButton()?.textContent).toBe('Close task');
    confirmButton()?.click();
    expect(handlers.onClose).toHaveBeenCalled();
    expect(handlers.onCloseTask).toHaveBeenCalled();
  });

  it('quiets a footer note that only waits on a check', async () => {
    vi.mocked(getPullRequestDetails).mockReturnValue(new Promise(() => {}));
    mount({ task: task({ prUrl: PR_URL }) });
    await flush();
    expect(document.querySelector('[data-testid="footer-note"]')?.textContent).toBe(
      'Checking the pull request…',
    );
    expect(footerNoteBlocks()).toBe('false');
  });

  it('keeps Merge the main action, waiting on Push, while the PR lacks the latest local commit', async () => {
    vi.mocked(getPullRequestDetails).mockResolvedValue(prDetails({ headRefOid: 'older' }));
    mount({ task: task({ prUrl: PR_URL }) });
    await flush();
    // A main button that turned into Push would push on a key meant to merge.
    expect(confirmButton()?.textContent).toBe('Squash and merge on GitHub');
    expect(confirmButton()?.disabled).toBe(true);
    expect(button('Push')?.getAttribute('aria-disabled')).toBe('false');
    expect(button('Merge as is')?.disabled).toBe(false);
    expect(document.querySelector('[data-testid="footer-note"]')?.textContent).toBe(
      'The PR is missing your latest commits. Push first.',
    );
    expect(footerNoteBlocks()).toBe('true');
  });

  it('holds the push to the PR while the worktree is on another branch', async () => {
    vi.mocked(getPullRequestDetails).mockResolvedValue(prDetails({ headRefOid: 'older' }));
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus)
        return { conflicting_files: [], main_ahead_count: 0, remote: 'differs' };
      return { current_branch: 'other', has_committed_changes: true, head_sha: 'local' };
    });
    mount({ task: task({ prUrl: PR_URL }) });
    await flush();
    expect(button('Push')?.getAttribute('aria-disabled')).toBe('true');
    expect(confirmButton()?.disabled).toBe(true);
    expect(document.querySelector('[data-testid="footer-note"]')?.textContent).toContain(
      "not on this task's branch",
    );
  });

  it('merges the PR as is without closing the task, which still has unpushed work', async () => {
    vi.mocked(getPullRequestDetails).mockResolvedValue(prDetails({ headRefOid: 'older' }));
    vi.mocked(mergePullRequestForTask).mockResolvedValueOnce(true);
    const handlers = mount({ task: task({ prUrl: PR_URL }) });
    await flush();
    button('Merge as is')?.click();
    await flush();
    expect(mergePullRequestForTask).toHaveBeenCalled();
    expect(handlers.onCloseTask).not.toHaveBeenCalled();
  });

  it('offers no bypass when GitHub does not block the merge', async () => {
    vi.mocked(getPullRequestDetails).mockResolvedValue(prDetails());
    mount({ task: task({ prUrl: PR_URL }) });
    await flush();
    expect(bypassCheckbox()).toBeNull();
  });

  it('keeps a conflict blocking when bypassing', async () => {
    vi.mocked(getPullRequestDetails).mockResolvedValueOnce(
      prDetails({ mergeStateStatus: 'BLOCKED', mergeable: 'CONFLICTING' }),
    );
    mount({ task: task({ prUrl: PR_URL }) });
    await flush();
    bypassCheckbox()?.click();
    expect(confirmButton()?.disabled).toBe(true);
    expect(document.querySelector('[data-testid="footer-note"]')?.textContent).toContain(
      'conflicts',
    );
  });

  it('keeps the draft note quiet while another PR action runs', async () => {
    vi.mocked(getPullRequestDetails).mockResolvedValue(
      prDetails({ isDraft: true, mergeStateStatus: 'DRAFT' }),
    );
    vi.mocked(markPullRequestReadyForTask).mockReturnValueOnce(new Promise(() => {}));
    mount({ task: task({ prUrl: PR_URL }) });
    await flush();
    button('Mark ready for review')?.click();
    await flush();
    expect(confirmButton()?.disabled).toBe(true);
    expect(document.querySelector('[data-testid="footer-note"]')?.textContent).toBe(
      'Marks the draft ready for review first.',
    );
    // Nothing to fix: it says what Merge also does, so it must not jump to a warning row.
    expect(footerNoteBlocks()).toBe('false');
  });

  it('marks a draft PR ready for review without merging it', async () => {
    vi.mocked(getPullRequestDetails).mockResolvedValueOnce(
      prDetails({ isDraft: true, mergeStateStatus: 'DRAFT' }),
    );
    vi.mocked(getPullRequestDetails).mockResolvedValueOnce(prDetails());
    vi.mocked(markPullRequestReadyForTask).mockResolvedValueOnce(undefined);
    mount({ task: task({ prUrl: PR_URL }) });
    await flush();
    button('Mark ready for review')?.click();
    await flush();
    await flush();
    expect(markPullRequestReadyForTask).toHaveBeenCalledWith('parent', PR_URL);
    expect(button('Mark ready for review')).toBeUndefined();
    expect(document.querySelector('[data-testid="footer-note"]')?.textContent ?? '').not.toContain(
      'Marks the draft ready',
    );
    expect(mergePullRequestForTask).not.toHaveBeenCalled();
  });

  it('marks a draft PR ready for review when merging it', async () => {
    vi.mocked(getPullRequestDetails).mockResolvedValueOnce(
      prDetails({ isDraft: true, mergeStateStatus: 'DRAFT' }),
    );
    vi.mocked(getPullRequestDetails).mockResolvedValueOnce(prDetails());
    vi.mocked(markPullRequestReadyForTask).mockResolvedValueOnce(undefined);
    vi.mocked(mergePullRequestForTask).mockResolvedValueOnce(false);
    mount({ task: task({ prUrl: PR_URL }) });
    await flush();
    expect(document.querySelector('[data-testid="footer-note"]')?.textContent).toContain(
      'Marks the draft ready for review first',
    );
    // Says what Merge also does; nothing to fix first.
    expect(footerNoteBlocks()).toBe('false');
    confirmButton()?.click();
    await flush();
    await flush();
    expect(markPullRequestReadyForTask).toHaveBeenCalledWith('parent', PR_URL);
    expect(mergePullRequestForTask).toHaveBeenCalledWith('parent', {
      prUrl: PR_URL,
      method: 'squash',
      headSha: 'local',
    });
  });

  it('stops after marking a draft ready when GitHub then blocks the merge', async () => {
    vi.mocked(getPullRequestDetails).mockResolvedValueOnce(
      prDetails({ isDraft: true, mergeStateStatus: 'DRAFT' }),
    );
    // Once after marking ready, once more after the merge is refused.
    vi.mocked(getPullRequestDetails).mockResolvedValueOnce(
      prDetails({ mergeStateStatus: 'BLOCKED' }),
    );
    vi.mocked(getPullRequestDetails).mockResolvedValueOnce(
      prDetails({ mergeStateStatus: 'BLOCKED' }),
    );
    vi.mocked(markPullRequestReadyForTask).mockResolvedValueOnce(undefined);
    mount({ task: task({ prUrl: PR_URL }) });
    await flush();
    confirmButton()?.click();
    await flush();
    await flush();
    expect(markPullRequestReadyForTask).toHaveBeenCalled();
    expect(mergePullRequestForTask).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Marked ready for review, but not merged');
    expect(bypassCheckbox()).not.toBeNull();
  });

  it('refetches a draft marked ready whose merge GitHub then rejects', async () => {
    vi.mocked(getPullRequestDetails).mockResolvedValueOnce(
      prDetails({ isDraft: true, mergeStateStatus: 'DRAFT' }),
    );
    // GitHub computes the merge state lazily, so right after `gh pr ready` it may be unknown.
    vi.mocked(getPullRequestDetails).mockResolvedValueOnce(
      prDetails({ mergeStateStatus: 'UNKNOWN' }),
    );
    vi.mocked(getPullRequestDetails).mockResolvedValueOnce(
      prDetails({ mergeStateStatus: 'BLOCKED' }),
    );
    vi.mocked(markPullRequestReadyForTask).mockResolvedValueOnce(undefined);
    vi.mocked(mergePullRequestForTask).mockRejectedValueOnce(new Error('protected branch'));
    mount({ task: task({ prUrl: PR_URL }) });
    await flush();
    confirmButton()?.click();
    await flush();
    await flush();
    expect(document.body.textContent).toContain(
      'Marked ready for review, but not merged: protected branch',
    );
    expect(bypassCheckbox()).not.toBeNull();
  });

  it('says a draft was marked ready when reloading it then fails', async () => {
    vi.mocked(getPullRequestDetails).mockResolvedValueOnce(
      prDetails({ isDraft: true, mergeStateStatus: 'DRAFT' }),
    );
    vi.mocked(getPullRequestDetails).mockRejectedValueOnce(new Error('offline'));
    vi.mocked(getPullRequestDetails).mockRejectedValueOnce(new Error('offline'));
    vi.mocked(markPullRequestReadyForTask).mockResolvedValueOnce(undefined);
    mount({ task: task({ prUrl: PR_URL }) });
    await flush();
    confirmButton()?.click();
    await flush();
    await flush();
    expect(mergePullRequestForTask).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Marked ready for review, but not merged');
  });

  it('does not merge a draft that could not be marked ready', async () => {
    vi.mocked(getPullRequestDetails).mockResolvedValueOnce(
      prDetails({ isDraft: true, mergeStateStatus: 'DRAFT' }),
    );
    vi.mocked(markPullRequestReadyForTask).mockRejectedValueOnce(new Error('gh failed'));
    mount({ task: task({ prUrl: PR_URL }) });
    await flush();
    confirmButton()?.click();
    await flush();
    expect(mergePullRequestForTask).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('gh failed');
    expect(document.body.textContent).not.toContain('Marked ready for review');
  });

  it('merges a protection-blocked PR only after opting into the admin bypass', async () => {
    vi.mocked(getPullRequestDetails).mockResolvedValue(prDetails({ mergeStateStatus: 'BLOCKED' }));
    vi.mocked(mergePullRequestForTask).mockResolvedValueOnce(false);
    mount({ task: task({ prUrl: PR_URL }) });
    await flush();
    expect(confirmButton()?.disabled).toBe(true);
    expect(document.querySelector('[data-testid="footer-note"]')?.textContent).toContain(
      'GitHub blocks merging',
    );
    bypassCheckbox()?.click();
    expect(confirmButton()?.disabled).toBe(false);
    expect(confirmButton()?.textContent).toBe('Squash and merge on GitHub as admin');
    confirmButton()?.click();
    await flush();
    expect(mergePullRequestForTask).toHaveBeenCalledWith('parent', {
      prUrl: PR_URL,
      method: 'squash',
      headSha: 'local',
      admin: true,
    });
  });

  it('offers no local merge while the PR is open', async () => {
    vi.mocked(getPullRequestDetails).mockResolvedValue(prDetails());
    mount({ task: task({ prUrl: PR_URL }) });
    await flush();
    expect(confirmButton()?.textContent).toBe('Squash and merge on GitHub');
    expect(button('Merge locally instead')).toBeUndefined();
  });

  it('keeps the PR merge when the PR cannot be loaded, and retries', async () => {
    vi.mocked(getPullRequestDetails).mockRejectedValueOnce(new Error('gh: not logged in'));
    mount({ task: task({ prUrl: PR_URL }) });
    await flush();
    await flush();
    expect(confirmButton()?.textContent).toBe('Merge on GitHub');
    expect(confirmButton()?.disabled).toBe(true);
    expect(document.body.textContent).toContain('gh: not logged in');
    expect(document.querySelector('[data-testid="footer-note"]')?.textContent).toBe(
      'Could not load the pull request.',
    );
    confirmButton()?.click();
    expect(mergeTask).not.toHaveBeenCalled();

    button('Merge locally anyway')?.click();
    expect(confirmButton()?.textContent).toBe('Merge into local main');
    confirmButton()?.click();
    expect(mergeTask).toHaveBeenCalled();
  });

  it('offers the GitHub login when that is why the PR cannot be loaded', async () => {
    vi.mocked(getPullRequestDetails).mockRejectedValueOnce(new Error(GH_LOGGED_OUT_MESSAGE));
    mount({ task: task({ prUrl: PR_URL }) });
    await flush();
    await flush();
    button('Log in')?.click();
    expect(logInToGitHub).toHaveBeenCalledWith('parent');
  });

  it('stages a Fix CI prompt and closes so it can be reviewed', async () => {
    vi.mocked(getPullRequestDetails).mockResolvedValue(prDetails());
    vi.mocked(stageFailedChecksPrompt).mockResolvedValueOnce(true);
    vi.mocked(getPrChecks).mockReturnValue({
      overall: 'failure',
      passing: 0,
      pending: 0,
      failing: 1,
      checks: [{ name: 'Unit tests', bucket: 'fail' }],
      checkedAt: '',
    });
    const handlers = mount({ task: task({ prUrl: PR_URL }) });
    await flush();
    button('Fix CI')?.click();
    await flush();
    expect(stageFailedChecksPrompt).toHaveBeenCalledWith('parent', { number: 42, url: PR_URL });
    expect(handlers.onClose).toHaveBeenCalled();
  });

  it('stays on Close task when the refetch after a merge fails', async () => {
    vi.mocked(getPullRequestDetails).mockResolvedValueOnce(prDetails());
    vi.mocked(getPullRequestDetails).mockRejectedValueOnce(new Error('rate limited'));
    vi.mocked(mergePullRequestForTask).mockResolvedValueOnce(true);
    mount({ task: task({ prUrl: PR_URL }) });
    await flush();
    optOutOfClose();
    confirmButton()?.click();
    await flush();
    await flush();
    expect(confirmButton()?.textContent).toBe('Close task');
    expect(button('Merge locally instead')).toBeUndefined();
    expect(document.body.textContent).not.toContain('merges locally');
  });

  it('closes when GitHub only queued the merge', async () => {
    vi.mocked(getPullRequestDetails).mockResolvedValue(prDetails());
    vi.mocked(mergePullRequestForTask).mockResolvedValueOnce(false);
    const handlers = mount({ task: task({ prUrl: PR_URL }) });
    await flush();
    confirmButton()?.click();
    await flush();
    expect(handlers.onClose).toHaveBeenCalled();
    expect(handlers.onCloseTask).not.toHaveBeenCalled();
  });

  it('keeps the dialog open with the error when the PR merge fails', async () => {
    vi.mocked(getPullRequestDetails).mockResolvedValue(prDetails());
    vi.mocked(mergePullRequestForTask).mockRejectedValueOnce(new Error('head moved'));
    const handlers = mount({ task: task({ prUrl: PR_URL }) });
    await flush();
    confirmButton()?.click();
    await flush();
    expect(handlers.onClose).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('head moved');
  });

  // Such as a contributor's PR the task started from, or the task's own work an
  // agent pushed under another branch name: its head is the worktree's HEAD.
  it.each([
    [{}, 'Squash and merge on GitHub'],
    [{ state: 'MERGED' as const }, 'Close task'],
  ])("takes another branch's PR holding exactly this task's work: %j", async (overrides, label) => {
    vi.mocked(getPullRequestDetails).mockResolvedValue(
      prDetails({ headRefName: 'fix/elsewhere', ...overrides }),
    );
    mount({ task: task({ prUrl: PR_URL }) });
    await flush();
    expect(confirmButton()?.textContent).toBe(label);
    expect(document.body.textContent).not.toContain('merges locally');
  });

  it("offers a local merge beside another branch's PR, and a push of the task branch", async () => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus)
        return { conflicting_files: [], main_ahead_count: 0, remote: 'unpushed' };
      return { current_branch: 'task/parent', has_committed_changes: true, head_sha: 'local' };
    });
    vi.mocked(getPullRequestDetails).mockResolvedValue(prDetails({ headRefName: 'fix/elsewhere' }));
    mount({ task: task({ prUrl: PR_URL }) });
    await flush();
    expect(confirmButton()?.disabled).toBe(false);
    expect(document.body.textContent).toContain(
      "PR #42 is on fix/elsewhere, not this task's branch.",
    );
    expect(button('Push')?.getAttribute('aria-disabled')).toBe('false');
    button('Merge locally instead')?.click();
    expect(confirmButton()?.textContent).toBe('Merge into local main');
  });

  it("holds another branch's PR until the worktree HEAD is known", async () => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.GetWorktreeStatus) return new Promise(() => {});
      return { conflicting_files: [], main_ahead_count: 0 };
    });
    vi.mocked(getPullRequestDetails).mockResolvedValue(prDetails({ headRefName: 'fix/elsewhere' }));
    mount({ task: task({ prUrl: PR_URL }) });
    await flush();
    expect(confirmButton()?.textContent).toBe('Squash and merge on GitHub');
    expect(confirmButton()?.disabled).toBe(true);
    expect(document.querySelector('[data-testid="footer-note"]')?.textContent).toBe(
      'Checking the branch…',
    );
  });

  it('merges locally when the PR is closed', async () => {
    vi.mocked(getPullRequestDetails).mockResolvedValue(prDetails({ state: 'CLOSED' }));
    mount({ task: task({ githubUrl: PR_URL }) });
    await flush();
    expect(confirmButton()?.textContent).toBe('Merge into local main');
    expect(document.body.textContent).toContain('PR #42 is closed');
  });

  // Push updates this task's branch, never the PR's, so the PR cannot get the
  // newer commits from here; it stays the route, and a local merge is a choice.
  it("keeps another branch's PR the route while it lacks the latest commits", async () => {
    vi.mocked(getPullRequestDetails).mockResolvedValue(
      prDetails({ headRefName: 'someone/else', headRefOid: 'older' }),
    );
    mount({ task: task({ githubUrl: PR_URL }) });
    await flush();
    expect(confirmButton()?.textContent).toBe('Squash and merge on GitHub');
    expect(confirmButton()?.disabled).toBe(true);
    // Push stays on offer for the task's branch, so the note says where it goes.
    expect(document.querySelector('[data-testid="footer-note"]')?.textContent).toBe(
      'PR #42 is missing your latest commits; Push updates task/parent, not someone/else.',
    );
    expect(footerNoteBlocks()).toBe('true');
    expect(document.body.textContent).toContain(
      "Push updates only this task's branch, not the PR's. Merge without them",
    );
    expect(button('Merge as is')?.disabled).toBe(false);
    button('Merge locally instead')?.click();
    expect(confirmButton()?.textContent).toBe('Merge into local main');
    button('Use PR #42 instead')?.click();
    expect(confirmButton()?.textContent).toBe('Squash and merge on GitHub');
  });

  it('clears the push-first blocker once a push lands on the PR', async () => {
    vi.mocked(getPullRequestDetails).mockResolvedValueOnce(prDetails({ headRefOid: 'older' }));
    vi.mocked(getPullRequestDetails).mockResolvedValueOnce(prDetails());
    mount({ task: task({ prUrl: PR_URL }) });
    await flush();
    button('Push')?.click();
    await flush();
    await flush();
    expect(confirmButton()?.disabled).toBe(false);
    expect(confirmButton()?.textContent).toBe('Squash and merge on GitHub');
  });

  it('retries loading the PR after a failure', async () => {
    vi.mocked(getPullRequestDetails).mockRejectedValueOnce(new Error('offline'));
    vi.mocked(getPullRequestDetails).mockResolvedValueOnce(prDetails());
    mount({ task: task({ prUrl: PR_URL }) });
    await flush();
    button('Retry')?.click();
    await flush();
    expect(confirmButton()?.textContent).toBe('Squash and merge on GitHub');
  });

  it('offers agent hand-offs only when CI fails or changes are requested', async () => {
    vi.mocked(getPullRequestDetails).mockResolvedValue(prDetails());
    mount({ task: task({ prUrl: PR_URL }) });
    await flush();
    expect(button('Fix CI')).toBeUndefined();
    expect(button('Address review')).toBeUndefined();
  });

  it.each(['task/parent', 'fix/elsewhere'])(
    'offers a local merge for commits made after the PR on %s merged',
    async (headRefName) => {
      vi.mocked(getPullRequestDetails).mockResolvedValue(
        prDetails({ state: 'MERGED', headRefOid: 'older', headRefName }),
      );
      mount({ task: task({ prUrl: PR_URL }) });
      await flush();
      expect(confirmButton()?.textContent).toBe('Close task');
      expect(document.body.textContent).toContain('commits that are not in PR #42');
      button('Merge locally instead')?.click();
      expect(confirmButton()?.textContent).toBe('Merge into local main');
    },
  );
});

describe('FinishDialog without a known PR', () => {
  it('holds the local merge until GitHub was asked for a PR', async () => {
    let answer: (result: TaskPrSearch) => void = () => {};
    vi.mocked(searchTaskPrs).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    mount();
    await flush();
    expect(searchTaskPrs).toHaveBeenCalledWith('parent');
    expect(confirmButton()?.disabled).toBe(true);
    expect(footerNote()).toBe('Checking GitHub for a pull request…');
    confirmButton()?.click();
    expect(mergeTask).not.toHaveBeenCalled();

    answer('done');
    await flush();
    expect(confirmButton()?.disabled).toBe(false);
    expect(confirmButton()?.textContent).toBe('Merge into local main');
  });

  it('switches to the GitHub merge when the check finds a PR', async () => {
    const [current, setCurrent] = createStore(task());
    vi.mocked(searchTaskPrs).mockImplementationOnce(async () => {
      setCurrent('prUrl', PR_URL);
      return 'done';
    });
    vi.mocked(getPullRequestDetails).mockResolvedValue(prDetails());
    mount({ task: current });
    await flush();
    await flush();
    expect(confirmButton()?.textContent).toBe('Squash and merge on GitHub');
    expect(mergeTask).not.toHaveBeenCalled();
  });

  it('merges locally after a failed check only by explicit choice', async () => {
    vi.mocked(searchTaskPrs).mockResolvedValueOnce('failed');
    mount();
    await flush();
    expect(confirmButton()?.disabled).toBe(true);
    expect(footerNote()).toBe('Could not check GitHub for a pull request.');

    vi.mocked(searchTaskPrs).mockResolvedValueOnce('failed');
    button('Retry')?.click();
    await flush();
    expect(searchTaskPrs).toHaveBeenCalledTimes(2);
    expect(confirmButton()?.disabled).toBe(true);

    button('Merge locally anyway')?.click();
    expect(confirmButton()?.disabled).toBe(false);
    confirmButton()?.click();
    expect(mergeTask).toHaveBeenCalled();
  });

  it('offers to log in when that is why the check failed', async () => {
    mount();
    await flush();
    expect(button('Log in')).toBeUndefined();
    dispose?.();
    document.body.replaceChildren();

    vi.mocked(searchTaskPrs).mockResolvedValueOnce('logged-out');
    mount();
    await flush();
    expect(document.body.textContent).toContain(
      'Could not check GitHub for a pull request on this branch: GitHub CLI is not logged in.',
    );
    expect(confirmButton()?.disabled).toBe(true);
    expect(button('Retry')).toBeDefined();
    button('Log in')?.click();
    expect(logInToGitHub).toHaveBeenCalledWith('parent');
  });
});

describe('FinishDialog review', () => {
  it('passes a failed verify to the review, and closes once rework is staged', async () => {
    const handlers = mount({
      task: task({
        verificationRun: {
          command: 'npm run check',
          status: 'failed',
          exitCode: 1,
          headSha: 'local',
          dirty: false,
          startedAt: '2026-10-25T00:00:00Z',
          finishedAt: '2026-10-25T00:01:00Z',
          outputTail: '',
        },
      }),
    });
    await flush();
    expect(reviewProps.current?.verifyFailed).toBe(true);
    reviewProps.current?.onReworkStaged();
    expect(showNotification).toHaveBeenCalledWith(
      'Rework prompt staged in the task input. Review it, then send.',
    );
    expect(handlers.onClose).toHaveBeenCalled();
  });

  it('does not count a verify failure from an older commit', async () => {
    mount({
      task: task({
        verificationRun: {
          command: 'npm run check',
          status: 'failed',
          exitCode: 1,
          headSha: 'older',
          dirty: false,
          startedAt: '2026-10-25T00:00:00Z',
          finishedAt: '2026-10-25T00:01:00Z',
          outputTail: '',
        },
      }),
    });
    await flush();
    expect(reviewProps.current?.verifyFailed).toBe(false);
  });

  it('leaves the review out when it is turned off in Settings', async () => {
    reviewProps.current = undefined;
    setStore('finishReview', false);
    try {
      mount({ task: task() });
      await flush();
      expect(reviewProps.current).toBeUndefined();
      // The tour keeps its place in the follow-ups without the review.
      expect(document.body.textContent).toContain('Before you merge');
    } finally {
      setStore('finishReview', true);
    }
  });

  it('leads "Before you merge" with the verify result, with or without the review', async () => {
    vi.mocked(getTaskChecks).mockReturnValue([
      { id: 'lint', name: 'Lint', kind: 'custom', command: 'npm run lint', run: 'on-demand' },
    ]);
    onTestFinished(() => {
      vi.mocked(getTaskChecks).mockReturnValue([]);
      setStore('finishReview', true);
    });
    const readinessInSection = () =>
      document
        .querySelector('[aria-label="Readiness and checks"]')
        ?.closest('section[aria-labelledby]')
        ?.querySelector('h3')?.textContent;
    mount({ task: task() });
    await flush();
    expect(readinessInSection()).toBe('Before you merge');
    dispose?.();
    setStore('finishReview', false);
    mount({ task: task() });
    await flush();
    expect(readinessInSection()).toBe('Before you merge');
  });

  it('lists the review before the tour, each step with its own result below it', async () => {
    mount({ task: task() });
    await flush();
    const steps = document.querySelector('.finish-followups')?.textContent ?? '';
    expect(steps.indexOf('Open review finding')).toBeGreaterThan(-1);
    expect(steps.indexOf('Open review finding')).toBeLessThan(steps.indexOf('tour'));
  });
});

describe('FinishDialog base upstream', () => {
  it('explains a base that diverged from origin and resets it on confirm', async () => {
    let diverged = true;
    const head = 'b'.repeat(40);
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus)
        return {
          conflicting_files: diverged ? ['guide.md'] : [],
          main_ahead_count: diverged ? 1 : 0,
          ...(diverged && {
            base_upstream: {
              upstream: 'origin/main',
              head,
              behind: 3,
              local_count: 1,
              local_commits: [{ hash: 'e1ff6d7', subject: 'docs: add guide' }],
              differing_files: ['guide.md'],
            },
          }),
        };
      if (channel === IPC.ResetBaseToUpstream) {
        diverged = false;
        return head;
      }
      return { current_branch: 'task/parent', has_committed_changes: true };
    });
    mount({ task: task({ baseBranch: 'main' }) });
    await flush();
    const text = () => document.body.textContent ?? '';
    expect(text()).toContain(
      'Local main has 1 commit not on origin/main and is 3 behind it. ' +
        'That is the likely cause of the conflicts in guide.md.',
    );
    expect(text()).toContain('e1ff6d7 docs: add guide');
    // It explains the conflict, so it opens on its own.
    expect(document.querySelector<HTMLDetailsElement>('[data-testid="base-upstream"]')?.open).toBe(
      true,
    );

    button('Reset main to origin/main…')?.click();
    await flush();
    // The confirm names what the reset loses before it runs.
    expect(text()).toContain("guide.md will take origin/main's version");
    expect(invoke).not.toHaveBeenCalledWith(IPC.ResetBaseToUpstream, expect.anything());
    button('Drop 1 commit')?.click();
    await flush();
    await flush();
    expect(invoke).toHaveBeenCalledWith(IPC.ResetBaseToUpstream, {
      projectRoot: '/repo',
      baseBranch: 'main',
      expectedHead: head,
    });
    expect(document.querySelector('[data-testid="base-upstream"]')).toBeNull();
    expect(text()).toContain('Reset main to its upstream. It was at bbbbbbbbbb.');
  });

  it('keeps a diverged base folded when it explains no conflict, even with nothing to merge', async () => {
    mockInvoke((channel) => {
      if (channel === IPC.GetBranchLog) return '';
      if (channel === IPC.CheckMergeStatus)
        return {
          conflicting_files: [],
          main_ahead_count: 0,
          base_upstream: {
            upstream: 'origin/main',
            head: 'b'.repeat(40),
            behind: 3,
            local_count: 4,
            local_commits: [{ hash: 'e1ff6d7', subject: 'docs: add guide' }],
            differing_files: [],
          },
        };
      return { current_branch: 'task/parent', has_committed_changes: false };
    });
    mount({ task: task({ baseBranch: 'main' }) });
    await flush();
    const notice = document.querySelector<HTMLDetailsElement>('[data-testid="base-upstream"]');
    expect(notice?.open).toBe(false);
    expect(notice?.querySelector('summary')?.textContent).toBe(
      'Local main has 4 commits not on origin/main and is 3 behind it.',
    );
    expect(button('Reset main to origin/main…')).toBeDefined();
  });
});

describe('FinishDialog memory proposals', () => {
  const proposal = {
    id: 'mem_00000000000000a1',
    text: 'Tokens refresh five minutes early.',
    summary: 'Tokens refresh early',
    kind: 'fact',
    status: 'proposed',
    source: { kind: 'agent', taskId: 'parent', taskName: 'Parent' },
    createdAt: new Date(0).toISOString(),
  };

  it('accepts ticked entries only once the merge succeeds', async () => {
    setStore('projects', [{ id: 'project', name: 'Project', path: '/repo', color: '#fff' }]);
    const original = vi.mocked(invoke).getMockImplementation();
    vi.mocked(invoke).mockImplementation(async (channel: string, args?: Record<string, unknown>) =>
      channel === IPC.MemoryRead
        ? { entries: [proposal], staleness: {}, base: 'main' }
        : original?.(channel, args),
    );
    onTestFinished(() => {
      if (original) vi.mocked(invoke).mockImplementation(original);
      setStore('projects', []);
    });
    vi.mocked(mergeTask).mockRejectedValueOnce(new Error('Merge conflict'));
    const handlers = mount();
    await flush();
    await flush();

    const box = [...document.querySelectorAll('label')]
      .find((label) => label.textContent?.includes('Tokens refresh early'))
      ?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    if (!box) throw new Error('no proposal');
    box.click();
    confirmButton()?.click();
    await flush();
    const accepted = () =>
      vi.mocked(invoke).mock.calls.filter(([channel]) => channel === IPC.MemoryChange);
    expect(handlers.onClose).not.toHaveBeenCalled();
    expect(accepted()).toEqual([]);

    confirmButton()?.click();
    await flush();
    expect(handlers.onClose).toHaveBeenCalled();
    expect(accepted()).toEqual([
      [
        IPC.MemoryChange,
        {
          projectId: 'project',
          projectPath: '/repo',
          change: { action: 'accept', id: proposal.id },
        },
      ],
    ]);
  });

  it('accepts two ticked entries that replace the same one, the first replacing it', async () => {
    const old = { ...proposal, id: 'mem_00000000000000a0', status: 'active', summary: 'Old' };
    const first = { ...proposal, supersedes: [old.id] };
    const second = {
      ...proposal,
      id: 'mem_00000000000000a2',
      summary: 'Tokens rotate daily',
      supersedes: [old.id],
    };
    setStore('projects', [{ id: 'project', name: 'Project', path: '/repo', color: '#fff' }]);
    const original = vi.mocked(invoke).getMockImplementation();
    vi.mocked(invoke).mockImplementation(async (channel: string, args?: Record<string, unknown>) =>
      channel === IPC.MemoryRead
        ? { entries: [old, first, second], staleness: {}, base: 'main' }
        : original?.(channel, args),
    );
    onTestFinished(() => {
      if (original) vi.mocked(invoke).mockImplementation(original);
      setStore('projects', []);
    });
    mount();
    await flush();
    await flush();
    for (const summary of ['Tokens refresh early', 'Tokens rotate daily'])
      [...document.querySelectorAll('label')]
        .find((label) => label.textContent?.includes(summary))
        ?.querySelector<HTMLInputElement>('input[type="checkbox"]')
        ?.click();
    confirmButton()?.click();
    await flush();
    await flush();
    const changes = vi
      .mocked(invoke)
      .mock.calls.filter(([channel]) => channel === IPC.MemoryChange)
      .map(([, args]) => (args as { change: unknown }).change);
    expect(changes).toEqual([
      { action: 'accept', id: first.id },
      { action: 'accept', id: second.id, edits: { supersedes: [] } },
    ]);
  });
});
