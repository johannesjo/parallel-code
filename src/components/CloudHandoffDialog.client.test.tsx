import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { pushTask, startCloudSession } from '../store/store';
import type { Task } from '../store/types';
import { CloudHandoffDialog } from './CloudHandoffDialog';

vi.mock('../lib/ipc', () => ({
  invoke: vi.fn(async () => ({})),
  Channel: class {
    onmessage: ((text: string) => void) | undefined;
    cleanup() {}
  },
}));
vi.mock('../store/store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../store/store')>()),
  pushTask: vi.fn(() => Promise.resolve()),
  startCloudSession: vi.fn(),
}));

const task = {
  id: 't1',
  name: 'Fix login on Safari',
  branchName: 'task/fix-login',
  gitIsolation: 'worktree',
} as unknown as Task;

let dispose: (() => void) | undefined;

function button(label: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent?.trim() === label,
  );
}

let setOpen: (open: boolean) => void = () => undefined;

function openDialog(shown: Task = task) {
  const [open, setOpenSignal] = createSignal(true);
  setOpen = setOpenSignal;
  const onDone = vi.fn(() => setOpenSignal(false));
  const showTask = vi.fn();
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(
    () => <CloudHandoffDialog open={open()} task={shown} showTask={showTask} onDone={onDone} />,
    host,
  );
  return { onDone, showTask };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  vi.mocked(pushTask).mockReset().mockResolvedValue(undefined);
  vi.mocked(startCloudSession).mockClear();
  vi.mocked(invoke).mockClear();
});

it('names the task, since the cloud session has no conversation', () => {
  openDialog();
  expect(document.querySelector('textarea')?.value).toBe(
    'Continue this task: Fix login on Safari\n\nThe branch has the work so far.',
  );
});

it('waits for the branch facts before it can start', async () => {
  openDialog();
  expect(button('Start cloud session')?.disabled).toBe(true);
  button('Start cloud session')?.click();
  await flush();
  expect(button('Start cloud session')?.disabled).toBe(false);
  expect(pushTask).not.toHaveBeenCalled();
});

it('marks the title with the Claude icon', () => {
  openDialog();
  expect(document.querySelector('h2 svg')).not.toBeNull();
});

it('pushes the branch, then starts the cloud session and shows the task', async () => {
  const { onDone, showTask } = openDialog();
  await flush();
  button('Start cloud session')?.click();
  await flush();
  expect(pushTask).toHaveBeenCalledWith('t1', expect.anything());
  expect(startCloudSession).toHaveBeenCalledWith('t1', expect.stringContaining('Safari'));
  expect(showTask).toHaveBeenCalled();
  expect(onDone).toHaveBeenCalled();
});

it('starts nothing and shows the error when the push fails', async () => {
  vi.mocked(pushTask).mockRejectedValue(new Error('no upstream'));
  const { onDone } = openDialog();
  await flush();
  button('Start cloud session')?.click();
  await flush();
  expect(startCloudSession).not.toHaveBeenCalled();
  expect(onDone).not.toHaveBeenCalled();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('no upstream');
});

it('skips the push when unchecked', async () => {
  openDialog();
  await flush();
  document.querySelector<HTMLInputElement>('input[type="checkbox"]')?.click();
  button('Start cloud session')?.click();
  await flush();
  expect(pushTask).not.toHaveBeenCalled();
  expect(startCloudSession).toHaveBeenCalled();
});

it('starts nothing when cancelled while the push runs', async () => {
  let finishPush: () => void = () => undefined;
  vi.mocked(pushTask).mockReturnValue(new Promise<void>((resolve) => (finishPush = resolve)));
  openDialog();
  await flush();
  button('Start cloud session')?.click();
  await flush();
  button('Cancel')?.click();
  finishPush();
  await flush();
  expect(startCloudSession).not.toHaveBeenCalled();
});

it('closes on a click beside it only while nothing was typed and no push runs', async () => {
  vi.mocked(pushTask).mockReturnValue(new Promise<void>(() => undefined));
  const clickBeside = () => {
    const overlay = document.querySelector('.dialog-overlay');
    for (const type of ['mousedown', 'mouseup', 'click'])
      overlay?.dispatchEvent(new MouseEvent(type, { bubbles: true }));
  };
  const { onDone } = openDialog();
  await flush();
  clickBeside();
  expect(onDone).toHaveBeenCalledTimes(1);

  setOpen(true);
  await flush();
  const field = document.querySelector('textarea');
  if (!field) throw new Error('no prompt field');
  field.value = 'My own words';
  field.dispatchEvent(new Event('input', { bubbles: true }));
  clickBeside();
  expect(onDone).toHaveBeenCalledTimes(1);

  button('Cancel')?.click();
  setOpen(true);
  await flush();
  button('Start cloud session')?.click();
  await flush();
  clickBeside();
  expect(onDone).toHaveBeenCalledTimes(2);
});

it('does not let a push from a cancelled attempt start the reopened one', async () => {
  let finishPush: () => void = () => undefined;
  vi.mocked(pushTask).mockReturnValue(new Promise<void>((resolve) => (finishPush = resolve)));
  openDialog();
  await flush();
  button('Start cloud session')?.click();
  await flush();
  button('Cancel')?.click();
  setOpen(true);
  finishPush();
  await flush();
  expect(startCloudSession).not.toHaveBeenCalled();
  expect(document.querySelector('textarea')).not.toBeNull();
});

function gitWithUncommitted(calls: string[] = [], commitError?: Error, untracked = false) {
  vi.mocked(invoke).mockImplementation((channel: string) => {
    calls.push(channel);
    if (channel === IPC.CommitAll && commitError) return Promise.reject(commitError);
    if (channel === IPC.GetUncommittedChangedFiles)
      return Promise.resolve(
        untracked
          ? [
              { path: 'src/a.ts', status: 'M' },
              { path: '.env.local', status: '?' },
            ]
          : [
              { path: 'src/a.ts', status: 'M' },
              { path: 'notes.md', status: 'M' },
            ],
      );
    if (channel === IPC.GetBranchCommits)
      return Promise.resolve([{ hash: 'h', message: 'feat: safari fix' }]);
    return Promise.resolve([]);
  });
}

function checkbox(label: string): HTMLInputElement | undefined {
  return (
    [...document.querySelectorAll('label')]
      .find((l) => l.textContent?.includes(label))
      ?.querySelector<HTMLInputElement>('input[type="checkbox"]') ?? undefined
  );
}

describe('uncommitted changes', () => {
  afterEach(() => vi.mocked(invoke).mockImplementation(async () => ({})));

  it('names them and commits them before pushing', async () => {
    const calls: string[] = [];
    gitWithUncommitted(calls);
    vi.mocked(pushTask).mockImplementation(() => {
      calls.push('push');
      return Promise.resolve();
    });
    openDialog();
    await flush();
    expect(document.body.textContent).toContain(
      'Commit 2 uncommitted changed files (src/a.ts, notes.md) first',
    );
    expect(document.querySelector('textarea')?.value).toContain('- feat: safari fix');
    button('Start cloud session')?.click();
    await flush();
    expect(calls.indexOf(IPC.CommitAll)).toBeGreaterThan(-1);
    expect(calls.indexOf(IPC.CommitAll)).toBeLessThan(calls.indexOf('push'));
    expect(startCloudSession).toHaveBeenCalledTimes(1);
  });

  it('stops for new files that appeared since it opened, and shows them unticked', async () => {
    gitWithUncommitted();
    openDialog();
    await flush();
    expect(checkbox('uncommitted')?.checked).toBe(true);
    vi.mocked(pushTask).mockClear();
    gitWithUncommitted([], undefined, true);
    button('Start cloud session')?.click();
    await flush();
    expect(invoke).not.toHaveBeenCalledWith(IPC.CommitAll, expect.anything());
    expect(pushTask).not.toHaveBeenCalled();
    expect(startCloudSession).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('New file .env.local appeared since this opened');
    expect(document.body.textContent).toContain('(src/a.ts, .env.local), 1 of them new first');
    expect(checkbox('uncommitted')?.checked).toBe(false);
  });

  it('leaves new files out unless the user ticks the commit', async () => {
    gitWithUncommitted([], undefined, true);
    openDialog();
    await flush();
    expect(document.body.textContent).toContain('(src/a.ts, .env.local), 1 of them new first');
    expect(checkbox('uncommitted')?.checked).toBe(false);
    expect(document.querySelector('textarea')?.value).toContain('not committed');
    button('Start cloud session')?.click();
    await flush();
    expect(invoke).not.toHaveBeenCalledWith(IPC.CommitAll, expect.anything());
  });

  it('warns in the prompt when they stay behind', async () => {
    gitWithUncommitted();
    openDialog();
    await flush();
    expect(document.querySelector('textarea')?.value).not.toContain('not committed');
    checkbox('uncommitted')?.click();
    expect(document.querySelector('textarea')?.value).toContain('not committed');
    button('Start cloud session')?.click();
    await flush();
    expect(invoke).not.toHaveBeenCalledWith(IPC.CommitAll, expect.anything());
  });

  it('keeps what the user typed when the branch facts arrive', async () => {
    gitWithUncommitted();
    openDialog();
    const field = document.querySelector('textarea');
    if (!field) throw new Error('no prompt field');
    field.value = 'My own words';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    checkbox('uncommitted')?.click();
    expect(field.value).toBe('My own words');
  });

  it('starts nothing and explains when a hook refuses the commit', async () => {
    gitWithUncommitted([], new Error('commit-msg hook failed'));
    const { onDone } = openDialog();
    await flush();
    button('Start cloud session')?.click();
    await flush();
    expect(pushTask).not.toHaveBeenCalled();
    expect(startCloudSession).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      'Commit failed: commit-msg hook failed',
    );
  });
});
