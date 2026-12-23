import { createRoot, createEffect } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('./ipc', () => ({ invoke }));

import { IPC } from '../../electron/ipc/channels';
import { createChatFileLookup } from './chat-file-lookup';

let exists: Set<string>;
let changed: Array<{ path: string; status: string }>;

beforeEach(() => {
  exists = new Set();
  changed = [];
  invoke.mockImplementation((cmd: string, args: { path?: string }) => {
    if (cmd === IPC.CheckPathExists) return Promise.resolve(exists.has(args.path ?? ''));
    if (cmd === IPC.GetChangedFiles) return Promise.resolve(changed);
    return Promise.reject(new Error(`Unexpected ${cmd}`));
  });
});
afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
});

// Each test uses its own worktree, so find-bare-file's changed-files cache never leaks.
it('finds a name in the worktree root and a path relative to it', async () => {
  exists.add('/wt1/random.html');
  exists.add('/wt1/src/app.ts');
  const files = createChatFileLookup(() => ({ worktreePath: '/wt1' }));
  expect(files.find('random.html')).toBeUndefined();
  expect(files.find('src/app.ts')).toBeUndefined();
  await vi.waitFor(() => expect(files.find('random.html')).toBe('random.html'));
  expect(files.find('src/app.ts')).toBe('src/app.ts');
});

it('finds a bare name as the only changed file of that name, relative to the worktree', async () => {
  changed = [{ path: 'docs/notes.md', status: 'A' }];
  const files = createChatFileLookup(() => ({ worktreePath: '/wt2' }));
  files.find('notes.md');
  await vi.waitFor(() => expect(files.find('notes.md')).toBe('docs/notes.md'));
});

it('re-runs a reactive reader once its file is found', async () => {
  exists.add('/wt3/random.html');
  const files = createChatFileLookup(() => ({ worktreePath: '/wt3' }));
  const seen: Array<string | undefined> = [];
  createRoot(() => createEffect(() => seen.push(files.find('random.html'))));
  await vi.waitFor(() => expect(seen).toEqual([undefined, 'random.html']));
});

it('looks a missing file up again only after a while, as the agent may create it', async () => {
  vi.useFakeTimers();
  const files = createChatFileLookup(() => ({ worktreePath: '/wt4' }));
  const checks = () =>
    invoke.mock.calls.filter(
      ([cmd, args]) => cmd === IPC.CheckPathExists && args.path === '/wt4/a/b.md',
    ).length;
  files.find('a/b.md');
  await vi.advanceTimersByTimeAsync(0);
  files.find('a/b.md');
  expect(checks()).toBe(1);
  exists.add('/wt4/a/b.md');
  await vi.advanceTimersByTimeAsync(5_000);
  files.find('a/b.md');
  await vi.advanceTimersByTimeAsync(0);
  expect(checks()).toBe(2);
  expect(files.find('a/b.md')).toBe('a/b.md');
});
