import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { createInterface } from 'node:readline';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseProcStat } from '../ipc/process-stats.js';
import { TaskCpuController } from './controller.js';
import { createLinuxTaskCpuBackend } from './linux.js';

vi.mock('node:child_process', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:child_process')>();
  return { ...original, spawn: vi.fn(original.spawn) };
});

describe.skipIf(process.platform !== 'linux')('Linux task CPU quota', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('leaves commands untouched by default and reports missing user-systemd support on enable', async () => {
    vi.stubEnv('XDG_RUNTIME_DIR', '/dev/null');
    vi.stubEnv('DBUS_SESSION_BUS_ADDRESS', 'unix:path=/dev/null');
    const backend = createLinuxTaskCpuBackend(vi.fn());
    try {
      await backend.setPercent(null);
      const spec = { command: '/bin/echo', args: ['a b', '$HOME'] };
      expect(backend.wrapCommand?.(spec.command, spec.args)).toEqual(spec);
      await expect(backend.setPercent(7)).rejects.toThrow(/requires.*cgroup v2/);
      expect(backend.wrapCommand?.(spec.command, spec.args)).toEqual(spec);
    } finally {
      backend.dispose();
    }
  });

  it.skipIf(!existsSync('/sys/fs/cgroup/cgroup.controllers'))(
    'rejects an unusable scope before enabling with no running tasks',
    async () => {
      const backend = createLinuxTaskCpuBackend(vi.fn());
      // Simulate a user manager reporting a delegated path that the app's own
      // session cannot write. The enrollment probe itself runs as a real child.
      let closed: Promise<unknown> | undefined;
      vi.mocked(spawn).mockImplementationOnce((_cmd, args) => {
        const unit = Array.isArray(args) && args.find((arg: string) => arg.startsWith('--unit='));
        if (!unit) throw new Error('Expected the systemd scope unit.');
        const holder = spawn('/bin/sh', [
          '-c',
          'echo "/sys/fs/cgroup/$1/tasks"; read -r ignored',
          'test',
          unit.slice(7),
        ]);
        closed = once(holder, 'close');
        return holder;
      });
      try {
        await expect(backend.setPercent(7)).rejects.toThrow(/cannot enter the task CPU cgroup/);
        expect(backend.wrapCommand?.('/bin/true', [])).toEqual({ command: '/bin/true', args: [] });
        expect(closed).toBeDefined();
        await closed;
      } finally {
        backend.dispose();
      }
    },
  );

  it.skipIf(process.env.RUN_TASK_CPU_LINUX_TEST !== '1')(
    'adopts reparented workers in a live task session on initial enable and re-enable',
    async () => {
      const backend = createLinuxTaskCpuBackend(vi.fn());
      const sibling = spawn('/bin/sleep', ['30']);
      const sharedSessionRoot = spawn('/bin/sleep', ['30']);
      const membership = (pid: number) => readFileSync(`/proc/${pid}/cgroup`, 'utf8');
      const original = membership(process.pid);
      let parkedGroup: string | undefined;
      try {
        if (!sibling.pid || !sharedSessionRoot.pid)
          throw new Error('Failed to launch test processes.');
        for (const percent of [5, 7]) {
          // The intermediary exits before the task reports the worker. The worker
          // keeps the private session but no longer has the task as its parent.
          const shell = spawn(
            '/bin/sh',
            [
              '-c',
              `worker=$(sh -c 'sleep 30 >/dev/null 2>&1 & echo "$!"'); echo "$worker"; read -r done`,
            ],
            { detached: true },
          );
          try {
            const [line] = await once(createInterface({ input: shell.stdout }), 'line');
            const worker = Number(line);
            if (!shell.pid) throw new Error('Failed to launch a private session.');
            const workerStat = parseProcStat(readFileSync(`/proc/${worker}/stat`, 'utf8'));
            expect(workerStat?.sessionId).toBe(shell.pid);
            expect(workerStat?.ppid).not.toBe(shell.pid);
            expect(membership(worker)).toBe(original);
            backend.setRoots([shell.pid, sharedSessionRoot.pid]);
            await backend.setPercent(percent);
            const limited = membership(shell.pid);
            expect(limited).not.toBe(original);
            expect(membership(worker)).toBe(limited);
            expect(membership(sharedSessionRoot.pid)).toBe(limited);
            expect(membership(sibling.pid)).toBe(original);
            expect(membership(process.pid)).toBe(original);
            if (parkedGroup) expect(limited).toBe(parkedGroup);
            parkedGroup = limited;
            await backend.setPercent(null);
            expect(membership(worker)).toBe(limited);
          } finally {
            backend.setRoots([]);
            if (shell.pid && shell.exitCode === null) process.kill(-shell.pid, 'SIGTERM');
          }
        }
      } finally {
        backend.dispose();
        sharedSessionRoot.kill();
        sibling.kill();
      }
      const path = parkedGroup?.match(/^0::(.*)$/m)?.[1];
      expect(path).toBeTruthy();
      await vi.waitFor(() => expect(existsSync(`/sys/fs/cgroup${path}`)).toBe(false), {
        timeout: 3000,
      });
    },
  );

  // Requires the real user's systemd manager and a writable delegated cgroup v2 hierarchy.
  it.skipIf(process.env.RUN_TASK_CPU_LINUX_TEST !== '1')(
    'restores the shared quota for an orphan worker after the scope keeper dies',
    async () => {
      const controller = new TaskCpuController(async (onError) =>
        createLinuxTaskCpuBackend(onError),
      );
      controller.onFailure = vi.fn();
      const membership = (pid: number) => readFileSync(`/proc/${pid}/cgroup`, 'utf8');
      const original = membership(process.pid);
      let shellPid: number | undefined;
      try {
        expect(await controller.set({ enabled: true, percent: 10 })).toEqual({
          enabled: true,
          percent: 10,
        });
        const [launch] = vi.mocked(spawn).mock.results.slice(-1);
        if (
          launch?.type !== 'return' ||
          launch.value.spawnfile !== 'systemd-run' ||
          !launch.value.pid
        )
          throw new Error('Missing test scope keeper');
        const keeper = launch.value;
        const keeperGroup = membership(launch.value.pid);
        const spec = controller.command('/bin/sh', [
          '-c',
          'sleep 30 </dev/null >/dev/null 2>&1 & echo "$!"',
        ]);
        const shell = spawn(spec.command, spec.args, { detached: true });
        shellPid = shell.pid;
        const release = controller.track(shellPid);
        const [exit, [line]] = await Promise.all([
          once(shell, 'exit'),
          once(createInterface({ input: shell.stdout }), 'line'),
        ]);
        release();
        expect(exit[0]).toBe(0);
        const worker = Number(line);
        expect(membership(worker)).toBe(keeperGroup);
        const path = keeperGroup.match(/^0::(.*)$/m)?.[1];
        expect(path).toMatch(/\/parallel-code-tasks-.*\.scope\/tasks$/);
        expect(keeper.kill('SIGKILL')).toBe(true);
        await vi.waitFor(() => expect(controller.onFailure).toHaveBeenCalledOnce());
        expect(readFileSync(`/sys/fs/cgroup${path}/cpu.max`, 'utf8').trim()).toBe('max 100000');
        expect(await controller.set({ enabled: true, percent: 3 })).toEqual({
          enabled: true,
          percent: 3,
        });
        const probe = controller.command('/bin/cat', ['/proc/self/cgroup']);
        const limited = execFileSync(probe.command, probe.args, { encoding: 'utf8' });
        expect(membership(worker)).toBe(keeperGroup);
        expect(limited).toBe(keeperGroup);
        expect(readFileSync(`/sys/fs/cgroup${path}/cpu.max`, 'utf8').trim()).toBe(
          `${cpus().length * 3000} 100000`,
        );
        expect(membership(process.pid)).toBe(original);
      } finally {
        controller.dispose();
        if (shellPid) process.kill(-shellPid, 'SIGTERM');
      }
    },
  );

  it.skipIf(process.env.RUN_TASK_CPU_LINUX_TEST !== '1')(
    'adopts a running tree, shares the quota across launches, and uncaps survivors',
    async () => {
      const onError = vi.fn();
      const backend = createLinuxTaskCpuBackend(onError);
      const workers: ChildProcess[] = [];
      const tree = spawn('/bin/sh', ['-c', 'sleep 30 & echo "$!"; wait'], { detached: true });
      const unrelated = spawn('/bin/sleep', ['30']);
      const membership = (pid: number | undefined) => readFileSync(`/proc/${pid}/cgroup`, 'utf8');
      const original = membership(process.pid);
      try {
        const [grandchildPid] = await once(createInterface({ input: tree.stdout }), 'line');
        if (!tree.pid || !unrelated.pid || !backend.wrapCommand)
          throw new Error('Failed to launch test processes');
        backend.setRoots([tree.pid]);
        await backend.setPercent(1);
        const limited = membership(tree.pid);
        expect(limited).not.toEqual(original);
        expect(membership(Number(grandchildPid))).toEqual(limited);
        expect(membership(unrelated.pid)).toEqual(original);
        expect(membership(process.pid)).toEqual(original);
        const group = '/sys/fs/cgroup' + limited.match(/^0::(.*)$/m)?.[1];
        const quota = () => readFileSync(`${group}/cpu.max`, 'utf8').trim();
        expect(quota()).toBe(`${cpus().length * 1000} 100000`);

        const literal = 'spaces "quotes" $HOME; *';
        const echo = backend.wrapCommand('/bin/printf', ['%s', literal]);
        expect(execFileSync(echo.command, echo.args, { encoding: 'utf8' })).toBe(literal);
        const pty = await import('node-pty');
        const shell = backend.wrapCommand('/bin/sh', [
          '-c',
          'echo "$$"; tty; cat /proc/self/cgroup',
        ]);
        const terminal = pty.spawn(shell.command, shell.args, {});
        let screen = '';
        terminal.onData((data) => {
          screen += data;
        });
        await new Promise<void>((resolve) => terminal.onExit(() => resolve()));
        expect(screen).toContain(String(terminal.pid));
        expect(screen).toContain('/dev/pts/');
        expect(screen).toContain(limited.trim());

        const busy = backend.wrapCommand('/bin/sh', ['-c', 'while :; do :; done']);
        for (let i = 0; i < Math.ceil(cpus().length / 100) + 1; i++) {
          workers.push(spawn(busy.command, busy.args));
        }
        await vi.waitFor(
          () => {
            for (const worker of workers) expect(membership(worker.pid)).toBe(limited);
            expect(readFileSync(`${group}/cpu.stat`, 'utf8')).toMatch(/nr_throttled [1-9]/);
          },
          { timeout: 5000 },
        );

        await Promise.all([backend.setPercent(3), backend.setPercent(5)]);
        expect(quota()).toBe(`${cpus().length * 5000} 100000`);
        await backend.setPercent(null);
        expect(quota()).toBe('max 100000');
        expect(membership(tree.pid)).toEqual(limited);
        expect(backend.wrapCommand('/bin/true', [])).toEqual({ command: '/bin/true', args: [] });
        await backend.setPercent(2);
        backend.dispose();
        expect(quota()).toBe('max 100000');
        expect(membership(Number(grandchildPid))).toEqual(limited);
        expect(onError).not.toHaveBeenCalled();
      } finally {
        backend.dispose();
        for (const worker of workers) worker.kill();
        unrelated.kill();
        if (tree.pid && tree.exitCode === null) process.kill(-tree.pid, 'SIGTERM');
      }
    },
  );
});
