import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { createSignal } from 'solid-js';
import { produce } from 'solid-js/store';
import { IPC } from '../../electron/ipc/channels';
import type { MergeImpactResult } from '../../electron/ipc/shared-types';
import { setStore } from '../store/core';
import type { Task } from '../store/types';
import { MergeImpactLine } from './MergeImpactLine';
import { describeImpact, impactTitle, mergeImpactCandidates } from '../lib/merge-impact';

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock('../lib/ipc', () => ({ invoke: mockInvoke, Channel: vi.fn() }));

function task(id: string, fields: Partial<Task> = {}): Task {
  return {
    id,
    name: `Task ${id}`,
    projectId: 'proj',
    branchName: `task/${id}`,
    worktreePath: `/repo/.worktrees/${id}`,
    gitIsolation: 'worktree',
    ...fields,
  } as Task;
}

let host: HTMLDivElement;
let dispose: (() => void) | undefined;
let impact: MergeImpactResult;

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

function setTasks(...tasks: Task[]): void {
  setStore(
    produce((s) => {
      s.tasks = Object.fromEntries(tasks.map((t) => [t.id, t]));
    }),
  );
}

beforeEach(() => {
  impact = { status: 'ok', impacts: [] };
  mockInvoke.mockReset();
  mockInvoke.mockImplementation((channel: string) => {
    if (channel === IPC.GetMainBranch) return Promise.resolve('main');
    if (channel === IPC.GetMergeImpact) return Promise.resolve(impact);
    return Promise.resolve(undefined);
  });
  setStore(
    produce((s) => {
      s.projects = [{ id: 'proj', name: 'Acme', path: '/repo', color: '#fff' }];
    }),
  );
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  host.remove();
  setStore(
    produce((s) => {
      s.tasks = {};
      s.projects = [];
    }),
  );
});

function mount(open = true, base?: string, viaPullRequest = false) {
  const [isOpen, setOpen] = createSignal(open);
  dispose = render(
    () => (
      <MergeImpactLine
        task={task('a')}
        open={isOpen()}
        base={base}
        viaPullRequest={viaPullRequest}
      />
    ),
    host,
  );
  return setOpen;
}

const impactCalls = () =>
  mockInvoke.mock.calls.filter(([channel]) => channel === IPC.GetMergeImpact);

it('picks other open worktree tasks of the same project, not sub-tasks or closing ones', () => {
  const candidates = mergeImpactCandidates(task('a'), {
    a: task('a'),
    b: task('b', { baseBranch: 'develop' }),
    c: task('c', { projectId: 'other' }),
    d: task('d', { gitIsolation: 'direct' }),
    e: task('e', { closingStatus: 'closing' }),
    f: task('f', { coordinatedBy: 'b' }),
    'kanban-agent-proj': task('kanban-agent-proj'),
  });
  expect(candidates).toEqual([
    {
      taskId: 'b',
      branch: 'task/b',
      worktreePath: '/repo/.worktrees/b',
      baseBranch: 'develop',
    },
  ]);
});

it('says only conflicts get the warning colour', () => {
  expect(describeImpact({ taskId: 'b', newConflicts: ['x', 'y'], uncommittedOverlap: [] })).toEqual(
    { lead: 'Merging this gives ', tail: ' 2 new conflicts', tone: 'conflict' },
  );
  expect(describeImpact({ taskId: 'b', newConflicts: [], uncommittedOverlap: ['x'] })).toEqual({
    lead: '',
    tail: ' has uncommitted changes in 1 file this changes',
    tone: 'plain',
  });
});

it('keeps uncommitted overlap on a task that could not be checked', () => {
  const unknown = {
    taskId: 'b',
    newConflicts: [],
    uncommittedOverlap: ['src/a.ts'],
    unknown: 'task/b is not a commit',
  };
  expect(describeImpact(unknown).tail).toBe(
    ' could not be checked; it has uncommitted changes in 1 file this changes',
  );
  expect(impactTitle(unknown)).toContain('src/a.ts');
  expect(impactTitle(unknown)).toContain('task/b is not a commit');
});

it('shows a new check as checking, not the previous one’s error', async () => {
  setTasks(task('a'), task('b'));
  mockInvoke.mockImplementation((channel: string) => {
    if (channel === IPC.GetMainBranch) return Promise.resolve('main');
    if (channel === IPC.GetMergeImpact) return Promise.reject(new Error('git broke'));
    return Promise.resolve(undefined);
  });
  mount();
  await settle();
  expect(host.textContent).toContain('Could not check other open tasks');
  mockInvoke.mockImplementation((channel: string) => {
    if (channel === IPC.GetMainBranch) return Promise.resolve('main');
    if (channel === IPC.GetMergeImpact) return new Promise(() => {});
    return Promise.resolve(undefined);
  });
  // Another open task changes what is checked.
  setTasks(task('a'), task('b'), task('c'));
  await settle();
  expect(host.textContent).toContain('Checking other open tasks for conflicts');
});

it('shows nothing without other open tasks, and checks nothing', async () => {
  setTasks(task('a'));
  mount();
  await settle();
  expect(host.textContent).toBe('');
  expect(mockInvoke).not.toHaveBeenCalled();
});

it('checks tasks on the same base and names the ones that gain conflicts', async () => {
  setTasks(
    task('a'),
    task('b', { name: 'Fix auth' }),
    task('c', { baseBranch: 'develop' }),
    task('d', { baseBranch: 'main' }),
  );
  impact = {
    status: 'ok',
    impacts: [
      { taskId: 'b', newConflicts: ['src/auth.ts', 'src/token.ts'], uncommittedOverlap: [] },
    ],
  };
  mount();
  expect(host.textContent).toBe('Checking other open tasks for conflicts…');
  await settle();

  expect(impactCalls()).toEqual([
    [
      IPC.GetMergeImpact,
      {
        projectRoot: '/repo',
        branchName: 'task/a',
        baseBranch: 'main',
        viaPullRequest: false,
        candidates: [
          { taskId: 'b', branch: 'task/b', worktreePath: '/repo/.worktrees/b' },
          { taskId: 'd', branch: 'task/d', worktreePath: '/repo/.worktrees/d' },
        ],
      },
    ],
  ]);
  const line = host.querySelector<HTMLElement>('.merge-impact div');
  expect(line?.textContent?.trim()).toBe('Merging this gives Fix auth 2 new conflicts');
  expect(line?.title).toBe('Conflicts:\nsrc/auth.ts\nsrc/token.ts');
});

it('says "no conflicting files", never that the merge is safe', async () => {
  setTasks(task('a'), task('b'), task('c'));
  mount(true, 'main');
  await settle();
  expect(host.textContent).toBe('No conflicting files with the 2 other open tasks on main.');
});

it('says how many open tasks past the limit were not checked', async () => {
  const others = Array.from({ length: 32 }, (_, i) => task(`t${i}`));
  setTasks(task('a'), ...others);
  mount(true, 'main');
  await settle();
  const sent = impactCalls()[0]?.[1] as { candidates: unknown[] };
  expect(sent.candidates).toHaveLength(30);
  expect(host.textContent).toBe(
    'No conflicting files with the 30 other open tasks on main. 2 more open tasks were not checked.',
  );
});

it('reports why the check could not run', async () => {
  setTasks(task('a'), task('b'));
  impact = {
    status: 'unknown',
    reason: 'this task conflicts with main; rebase it first',
    impacts: [],
  };
  mount();
  await settle();
  expect(host.textContent).toBe(
    'Other open tasks not checked: this task conflicts with main; rebase it first.',
  );
});

it('checks again on each open, but not on unrelated task updates', async () => {
  setTasks(task('a'), task('b'));
  const setOpen = mount();
  await settle();
  expect(impactCalls()).toHaveLength(1);

  setStore('tasks', 'b', 'name', 'Renamed');
  await settle();
  expect(impactCalls()).toHaveLength(1);

  setOpen(false);
  setOpen(true);
  await settle();
  expect(impactCalls()).toHaveLength(2);
});

it('leaves the line out when no other task shares the base', async () => {
  setTasks(task('a'), task('b', { baseBranch: 'develop' }));
  mount(true, 'main');
  await settle();
  expect(host.textContent).toBe('');
  expect(impactCalls()).toHaveLength(0);
});

it('never shows the checking line for a merge no other task shares', async () => {
  // A sub-task merging into its parent's branch; the other tasks land on main.
  setTasks(
    task('parent'),
    task('a', { coordinatedBy: 'parent', baseBranch: 'task/parent' }),
    task('b'),
    task('c', { baseBranch: 'main' }),
  );
  mount(true, 'task/parent');
  expect(host.textContent).toBe('');
  await settle();
  expect(host.textContent).toBe('');
  expect(impactCalls()).toHaveLength(0);
});

it('leaves out another base at once once the main branch is known', async () => {
  setTasks(task('a'), task('b'));
  mount(true);
  await settle();
  dispose?.();
  host.replaceChildren();

  setTasks(task('a'), task('b', { baseBranch: 'develop' }));
  mount(true);
  expect(host.textContent).toBe('');
  await settle();
  expect(host.textContent).toBe('');
});
