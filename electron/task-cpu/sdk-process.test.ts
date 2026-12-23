import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it, vi } from 'vitest';
import { getChatProcessRoots, startAgentChat, stopAgentChat } from '../chat/sessions.js';
import { taskCpuLimit } from './controller.js';

it('waits for the task budget, tracks the SDK CLI, and leaves a concurrent app child alone', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'task-cpu-sdk-'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', directory);
  const release = vi.fn();
  const track = vi.spyOn(taskCpuLimit, 'track').mockReturnValue(release);
  let admit = () => {};
  const gate = vi.spyOn(taskCpuLimit, 'waitForLaunch').mockReturnValue(
    new Promise((resolve) => {
      admit = resolve;
    }),
  );
  try {
    const sdk = startAgentChat(
      {
        provider: 'claude',
        agentId: 'cpu-test',
        taskId: 'task',
        command: fileURLToPath(new URL('../chat/fixtures/claude-process.mjs', import.meta.url))
          .split(sep)
          .join('/'),
        cwd: directory,
        env: { CLAUDE_CONFIG_DIR: directory, PATH: process.env.PATH ?? '' },
      },
      () => {},
    );
    const other = spawn(process.execPath, ['-e', '']);
    await once(other, 'close');
    await vi.waitFor(() => expect(gate).toHaveBeenCalledOnce());
    expect(track).not.toHaveBeenCalled();
    admit();
    await sdk;
    // Windows has no task CPU limit, and there the SDK starts helper processes
    // around the CLI, so only the "unrelated child left alone" half holds.
    if (process.platform === 'win32') expect(track).toHaveBeenCalled();
    else expect(track).toHaveBeenCalledExactlyOnceWith(expect.any(Number), 'task');
    expect(track.mock.calls.map(([pid]) => pid)).not.toContain(other.pid);
    // The resource panel counts the CLI and everything it runs toward the task.
    expect(getChatProcessRoots()).toEqual([
      { agentId: 'cpu-test', taskId: 'task', isShell: false, pid: track.mock.calls[0][0] },
    ]);
    stopAgentChat('cpu-test', true);
    await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(track.mock.calls.length));
  } finally {
    admit();
    stopAgentChat('cpu-test', true);
    track.mockRestore();
    gate.mockRestore();
    vi.unstubAllEnvs();
    // Windows keeps the exited CLI's working folder locked briefly (EBUSY).
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
