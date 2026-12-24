import { describe, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import type { NestedRepo } from '../ipc/types';
import { invoke } from './ipc';
import { readUncommittedFiles } from './uncommitted-files';

vi.mock('./ipc', () => ({ invoke: vi.fn() }));

describe('readUncommittedFiles', () => {
  it('asks for what a commit takes, without the repositories inside the worktree', async () => {
    const nested: NestedRepo[] = [{ name: 'web', branch: 'main' }];
    const files = ['a.ts', 'libs/sync/', 'web', 'web/b.ts', 'web.ts'].map((path) => ({ path }));
    vi.mocked(invoke).mockImplementation(async (channel: string) =>
      channel === IPC.GetNestedRepos ? nested : files,
    );
    const paths = (await readUncommittedFiles('/repo/task')).map((file) => file.path);
    expect(paths).toEqual(['a.ts', 'web.ts']);
    // Without this a submodule is there for any change inside it.
    expect(invoke).toHaveBeenCalledWith(IPC.GetUncommittedChangedFiles, {
      worktreePath: '/repo/task',
      forCommit: true,
    });
  });
});
