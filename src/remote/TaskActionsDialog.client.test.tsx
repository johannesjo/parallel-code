import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { TaskActionsDialog } from './TaskActionsDialog';
import {
  closeTask,
  fetchMergeReadiness,
  mergeTask,
  type MergeReadiness,
  type ReadinessCheck,
} from './api';

// The dialog is driven entirely by the readiness resource; hand it a fixed
// payload so the rows below render deterministically.
vi.mock('./api', () => ({
  fetchMergeReadiness: vi.fn(() =>
    Promise.resolve({
      readiness: {
        overall: 'ready',
        checks: [
          { label: 'Working tree clean', detail: 'Nothing uncommitted.', status: 'pass' },
          { label: 'Verify passed', detail: 'All checks green.', status: 'pass' },
          { label: 'Up to date', detail: 'No conflicts with the base.', status: 'pass' },
        ] satisfies ReadinessCheck[],
      },
      canMerge: true,
      baseBranch: 'main',
      deleteBranchOnClose: undefined,
    }),
  ),
  mergeTask: vi.fn(() => Promise.resolve({ kept: [] })),
  closeTask: vi.fn(() => Promise.resolve({ warnings: [] })),
  ApiError: class ApiError extends Error {},
}));

const disposers: Array<() => void> = [];

afterEach(() => {
  while (disposers.length > 0) disposers.pop()?.();
  document.body.replaceChildren();
});

describe('TaskActionsDialog readiness symbols', () => {
  it('gives every row of the same status its own icon node', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(
      render(
        () => (
          <TaskActionsDialog
            taskId="task-1"
            taskName="Demo"
            canAct
            onClose={() => {}}
            onNeedsPairing={() => {}}
            onDone={() => {}}
            onContinueInCloud={() => {}}
          />
        ),
        host,
      ),
    );

    // Wait for the resource to resolve and the rows to render.
    await vi.waitFor(() => {
      expect(host.querySelectorAll('.mobile-readiness-row').length).toBe(3);
    });

    // Regression: a module-level JSX element is moved between <For> rows by
    // Solid, so only the last row kept its svg. Each row now builds its own.
    const rows = Array.from(host.querySelectorAll('.mobile-readiness-row'));
    expect(rows.length).toBe(3);
    for (const row of rows) {
      expect(
        row.querySelector('.mobile-readiness-symbol svg'),
        row.textContent ?? '',
      ).not.toBeNull();
    }
    expect(host.querySelectorAll('.mobile-readiness-symbol svg').length).toBe(3);
  });
});

function withTarget(targetChanges: 'set-aside' | 'blocked'): MergeReadiness {
  const blocked = targetChanges === 'blocked';
  return {
    readiness: {
      overall: blocked ? 'blocked' : 'attention',
      checks: [
        {
          label: 'Merge target',
          status: blocked ? 'blocked' : 'warning',
          detail: '/repo has uncommitted changes in 1 file: notes.txt.',
        },
      ],
    },
    canMerge: !blocked,
    targetChanges,
    baseBranch: 'main',
    branchName: 'task/demo',
  };
}

function mount(canAct: boolean, startOnClose = false) {
  const host = document.createElement('div');
  document.body.append(host);
  const done = vi.fn();
  const cloud = vi.fn();
  const pair = vi.fn();
  disposers.push(
    render(
      () => (
        <TaskActionsDialog
          taskId="task-1"
          taskName="Demo"
          canAct={canAct}
          onClose={() => {}}
          onNeedsPairing={pair}
          onDone={done}
          onContinueInCloud={cloud}
          startOnClose={startOnClose}
        />
      ),
      host,
    ),
  );
  const button = (label: string) =>
    [...host.querySelectorAll('button')].find((b) => b.textContent === label);
  return { host, done, cloud, pair, button };
}

describe('TaskActionsDialog as Finish', () => {
  it('merges from one screen with the options set there, like desktop Finish', async () => {
    vi.mocked(mergeTask).mockClear();
    const { host, done, button } = mount(true);
    expect(host.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('Finish task');
    expect(host.querySelector('.mobile-dialog-title')?.textContent).toBe('Finish Demo');
    await vi.waitFor(() => expect(button('Merge')?.disabled).toBe(false));
    expect(host.textContent).toContain('Merge into main');
    const squash = [...host.querySelectorAll('label')].find((l) =>
      l.textContent?.includes('Squash'),
    );
    squash?.querySelector('input')?.click();
    button('Merge')?.click();
    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
    expect(mergeTask).toHaveBeenCalledWith('task-1', {
      squash: true,
      cleanup: false,
      setAside: false,
    });
  });

  it('names what kept the task open after the merge, and asks before closing it', async () => {
    vi.mocked(closeTask).mockClear();
    const work = 'The worktree has 1 uncommitted changed file (a.ts).';
    vi.mocked(mergeTask).mockResolvedValue({ kept: [work] });
    onTestFinished(() => void vi.mocked(mergeTask).mockResolvedValue({ kept: [] }));
    const { host, done, button } = mount(true);
    await vi.waitFor(() => expect(button('Merge')?.disabled).toBe(false));
    button('Merge')?.click();
    await vi.waitFor(() => expect(host.textContent).toContain(work));
    expect(host.querySelector('.mobile-dialog-title')?.textContent).toBe('Close Demo?');
    expect(host.querySelector('[role="status"]')?.textContent).toBe(
      'Merged into main. The task is still open.',
    );
    expect(done).not.toHaveBeenCalled();
    host.querySelector<HTMLInputElement>('input[type="checkbox"]')?.click();
    button('Close task')?.click();
    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
    expect(closeTask).toHaveBeenCalledWith('task-1', true);
  });

  it('speaks of lost work only once the desktop refused to close the task', async () => {
    const stays = 'It has sub-tasks. Close it to detach them.';
    const work = 'The branch has 1 commit that is not in the merge.';
    vi.mocked(mergeTask).mockResolvedValueOnce({ kept: [stays] });
    vi.mocked(closeTask).mockResolvedValueOnce({ warnings: [work] });
    const { host, button } = mount(true);
    await vi.waitFor(() => expect(button('Merge')?.disabled).toBe(false));
    const alert = () => host.querySelector('[role="alert"]')?.textContent;
    button('Merge')?.click();
    await vi.waitFor(() => expect(alert()).toBe(`Why it is still open:${stays}`));
    button('Close task')?.click();
    await vi.waitFor(() => expect(alert()).toBe(`Closing would lose work:${work}`));
  });

  it('leaves a merged task open without offering the merge again', async () => {
    vi.mocked(closeTask).mockClear();
    vi.mocked(mergeTask).mockResolvedValueOnce({ kept: ['The worktree has uncommitted changes.'] });
    const { done, button } = mount(true);
    await vi.waitFor(() => expect(button('Merge')?.disabled).toBe(false));
    button('Merge')?.click();
    await vi.waitFor(() => expect(button('Keep open')).toBeDefined());
    button('Keep open')?.click();
    expect(done).toHaveBeenCalledOnce();
    expect(closeTask).not.toHaveBeenCalled();
  });

  it('names edits that appeared where it merges, then merges past them on the next tap', async () => {
    vi.mocked(mergeTask).mockClear();
    vi.mocked(mergeTask).mockRejectedValueOnce(new Error('/repo has uncommitted changes'));
    const { host, done, button } = mount(true);
    await vi.waitFor(() => expect(button('Merge')?.disabled).toBe(false));
    vi.mocked(fetchMergeReadiness).mockResolvedValueOnce(withTarget('set-aside'));
    button('Merge')?.click();
    await vi.waitFor(() => expect(button('Set aside and merge')?.disabled).toBe(false));
    expect(host.textContent).toContain('notes.txt');
    expect(done).not.toHaveBeenCalled();
    button('Set aside and merge')?.click();
    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
    expect(vi.mocked(mergeTask).mock.calls.map(([, options]) => options.setAside)).toEqual([
      false,
      true,
    ]);
  });

  it('waits for edits the merge touches, and checks again without losing the options', async () => {
    vi.mocked(fetchMergeReadiness).mockResolvedValueOnce(withTarget('blocked'));
    const { host, button } = mount(true);
    await vi.waitFor(() => expect(button('Check again')).toBeDefined());
    expect(button('Merge')?.disabled).toBe(true);
    const squash = host.querySelector<HTMLInputElement>('input[type="checkbox"]');
    squash?.click();
    button('Check again')?.click();
    // The checks stay while it looks again.
    expect(host.textContent).toContain('notes.txt');
    await vi.waitFor(() => expect(button('Merge')?.disabled).toBe(false));
    expect(button('Check again')).toBeUndefined();
    expect(host.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(true);
  });

  it('keeps the checks and the choices when it cannot look again', async () => {
    vi.mocked(fetchMergeReadiness).mockResolvedValueOnce(withTarget('blocked'));
    vi.mocked(fetchMergeReadiness).mockRejectedValueOnce(new Error('offline'));
    const { host, button } = mount(true);
    await vi.waitFor(() => expect(button('Check again')).toBeDefined());
    button('Check again')?.click();
    await vi.waitFor(() => expect(host.querySelector('[role="alert"]')).not.toBeNull());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('offline');
    expect(host.textContent).toContain('notes.txt');
    // Its error goes with the next look.
    button('Check again')?.click();
    await vi.waitFor(() => expect(button('Merge')?.disabled).toBe(false));
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it('can still merge after a merge and the look after it both failed', async () => {
    vi.mocked(mergeTask).mockRejectedValueOnce(new Error('connection lost'));
    const { host, button } = mount(true);
    await vi.waitFor(() => expect(button('Merge')?.disabled).toBe(false));
    vi.mocked(fetchMergeReadiness).mockRejectedValueOnce(new Error('offline'));
    button('Merge')?.click();
    await vi.waitFor(() => expect(host.textContent).toContain('connection lost'));
    await vi.waitFor(() => expect(button('Merge')?.disabled).toBe(false));
    expect(host.textContent).not.toContain('offline');
  });

  it('still confirms before closing the task', async () => {
    vi.mocked(closeTask).mockClear();
    const { done, button } = mount(true);
    button('Close task…')?.click();
    expect(closeTask).not.toHaveBeenCalled();
    button('Close task')?.click();
    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
    expect(closeTask).toHaveBeenCalledWith('task-1', false);
  });

  it('still closes the task when the readiness check fails', async () => {
    vi.mocked(closeTask).mockClear();
    vi.mocked(fetchMergeReadiness).mockRejectedValueOnce(new Error('offline'));
    const { host, done, button } = mount(true);
    await vi.waitFor(() => expect(host.textContent).toContain('Could not check merge readiness.'));
    expect(button('Merge')?.disabled).toBe(true);
    button('Close task…')?.click();
    button('Close task')?.click();
    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
    expect(closeTask).toHaveBeenCalledWith('task-1', false);
  });

  it('hands off to the cloud dialog without finishing the task', () => {
    const { done, cloud, button } = mount(true);
    button('Continue in cloud…')?.click();
    expect(cloud).toHaveBeenCalledOnce();
    expect(done).not.toHaveBeenCalled();
  });

  it('shows a view-only phone the checks and the way to act on them', async () => {
    const { host, pair, button } = mount(false);
    await vi.waitFor(() => expect(host.querySelectorAll('.mobile-readiness-row').length).toBe(3));
    expect(button('Merge')).toBeUndefined();
    expect(button('Close task…')).toBeUndefined();
    expect(button('Continue in cloud…')).toBeUndefined();
    expect(host.textContent).toContain('Enable replies to merge or close tasks from this phone.');
    expect(button('Done')).toBeDefined();
    button('Enable replies')?.click();
    expect(pair).toHaveBeenCalledOnce();
  });

  it('says the readiness check failed instead of checking forever', async () => {
    vi.mocked(fetchMergeReadiness).mockRejectedValueOnce(new Error('offline'));
    const { host, button } = mount(true);
    await vi.waitFor(() => expect(host.textContent).toContain('Could not check merge readiness.'));
    expect(host.textContent).not.toContain('Checking merge readiness…');
    expect(button('Merge')?.disabled).toBe(true);
  });

  it("opens a Done card's Close on the confirmation, or on the pairing hint when view-only", () => {
    expect(mount(true, true).host.textContent).toContain('Close Demo?');
    const viewOnly = mount(false, true);
    expect(viewOnly.host.textContent).not.toContain('Close Demo?');
    expect(viewOnly.button('Enable replies')).toBeDefined();
  });
});
