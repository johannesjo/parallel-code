import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { getOwnedProcessRoots, type ProcessOwner } from '../ipc/process-owners.js';
import { runShellCommand } from './shell-command.js';

vi.mock('node:child_process', async (original) => {
  const actual = await original<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});

const run = (command: string, owner?: ProcessOwner) =>
  runShellCommand({
    command,
    cwd: tmpdir(),
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
    onOutput: () => undefined,
    owner,
  });

describe('runShellCommand', () => {
  it("counts the command toward its chat agent's row until it exits", async () => {
    const owner: ProcessOwner = { kind: 'task', taskId: 'task-1', agentId: 'agent-1' };
    const shell = run('sleep 0.2', owner);
    expect(getOwnedProcessRoots().map((root) => root.owner)).toEqual([owner]);
    await expect(shell.done).resolves.toBe(0);
    expect(getOwnedProcessRoots()).toEqual([]);
  });

  it('finishes when the shell exits, though a background job holds its output open', async () => {
    const shell = run('(sleep 3 &); echo done');
    const started = Date.now();
    await expect(shell.done).resolves.toBe(0);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(shell.output()).toBe('done\n');
    shell.kill();
  });

  it('kills a command that ignores SIGTERM', async () => {
    const shell = run("trap '' TERM; echo started; sleep 30");
    await vi.waitFor(() => expect(shell.output()).toContain('started'));
    shell.kill();
    await expect(shell.done).resolves.toBeUndefined();
    expect(shell.transcript(undefined)).toContain('Stopped by the user.');
  }, 10_000);

  it('records a command that ended before Stop as finished, and Stop still ends its job', async () => {
    const shell = run('(sleep 30 &); echo done');
    await vi.waitFor(() => expect(shell.output()).toBe('done\n'));
    // The shell has exited; its background job still holds the output open.
    await new Promise((resolve) => setTimeout(resolve, 100));
    shell.kill();
    await expect(shell.done).resolves.toBe(0);
    expect(shell.transcript(0)).not.toContain('Stopped by the user.');
    await shell.closed;
  });

  it('has Windows end the process tree, where signalling a group fails', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    vi.mocked(spawn).mockClear();
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      const shell = run('sleep 30');
      const child = vi.mocked(spawn).mock.results[0].value as ChildProcess;
      expect(vi.mocked(spawn).mock.calls[0][2]).toMatchObject({ detached: false });
      vi.mocked(spawn).mockImplementationOnce(() => {
        child.kill('SIGKILL');
        return new EventEmitter() as ChildProcess;
      });
      shell.kill();
      expect(spawn).toHaveBeenLastCalledWith(
        'taskkill',
        ['/pid', String(child.pid), '/T', '/F'],
        expect.any(Object),
      );
      await expect(shell.done).resolves.toBeUndefined();
      expect(shell.transcript(undefined)).toContain('Stopped by the user.');
    } finally {
      if (platform) Object.defineProperty(process, 'platform', platform);
    }
  });
});
