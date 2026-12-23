import { afterEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from './ipc';

const call = vi.fn();
vi.stubGlobal('window', { electron: { ipcRenderer: { invoke: call } } });

afterEach(() => call.mockReset());

describe('invoke', () => {
  it('passes the answer on', async () => {
    call.mockResolvedValue(['main']);
    await expect(invoke(IPC.GetBranches, { projectRoot: '/repo' })).resolves.toEqual(['main']);
    expect(call).toHaveBeenCalledWith(IPC.GetBranches, { projectRoot: '/repo' });
  });

  it('gives the reason of a failure without what Electron puts before it', async () => {
    const wrapped = new Error(
      "Error invoking remote method 'get_branches': Error: Command failed: git branch\nfatal: not a git repository",
    );
    call.mockRejectedValue(wrapped);
    await expect(invoke(IPC.GetBranches)).rejects.toMatchObject({
      message: 'Command failed: git branch\nfatal: not a git repository',
      cause: wrapped,
    });
  });

  it('keeps the name of an error that is not a plain one, and any other text', async () => {
    call.mockRejectedValueOnce(
      new Error("Error invoking remote method 'x': TypeError: a is not a function"),
    );
    await expect(invoke(IPC.GetBranches)).rejects.toThrow(/^TypeError: a is not a function$/);
    call.mockRejectedValueOnce(new Error('Could not reach the app'));
    await expect(invoke(IPC.GetBranches)).rejects.toThrow(/^Could not reach the app$/);
  });
});
