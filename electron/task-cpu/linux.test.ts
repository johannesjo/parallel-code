import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline';
import type { IPty } from 'node-pty';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseProcStat } from '../ipc/process-stats.js';
import { TaskCpuController } from './controller.js';
import { createLinuxTaskCpuBackend } from './linux.js';

vi.mock('node:child_process', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:child_process')>();
  return { ...original, spawn: vi.fn(original.spawn) };
});

const membership = (pid: number | undefined) =>
  readFileSync(`/proc/${pid}/cgroup`, 'utf8').match(/^0::(.*)$/m)?.[1] ?? '';
const readGroup = (group: string, file: string) =>
  readFileSync(`/sys/fs/cgroup${group}/${file}`, 'utf8').trim();
// The limit belongs to the parent of the tasks' own cgroups.
const quota = (group: string) => readGroup(dirname(group), 'cpu.max');

describe.skipIf(process.platform !== 'linux')('Linux task CPU quota', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    [
      'no user session',
      { XDG_RUNTIME_DIR: '/dev/null', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/dev/null' },
    ],
    ['no systemd', { PATH: '/nonexistent' }],
  ])('reports missing support and leaves tasks alone with %s', async (_case, env) => {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    const onError = vi.fn();
    const backend = createLinuxTaskCpuBackend(onError);
    const task = spawn('/bin/sleep', ['30']);
    try {
      if (!task.pid) throw new Error('Failed to launch the test task.');
      const original = membership(task.pid);
      await expect(backend.setPercent(null)).rejects.toThrow(/requires.*cgroup v2/);
      await expect(backend.setPercent(7)).rejects.toThrow(/requires.*cgroup v2/);
      backend.setRoots(new Map([[task.pid, 'task']]));
      expect(membership(task.pid)).toBe(original);
      expect(onError).not.toHaveBeenCalled();
    } finally {
      backend.dispose();
      task.kill();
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
        // systemd-run 259 fills in ${…} itself and would break the script.
        expect(args.join(' ')).not.toContain('${');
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
        expect(closed).toBeDefined();
        await closed;
      } finally {
        backend.dispose();
      }
    },
  );

  it.skipIf(process.env.RUN_TASK_CPU_LINUX_TEST !== '1')(
    'adopts reparented workers in a live task session when it opens and for later tasks',
    async () => {
      const backend = createLinuxTaskCpuBackend(vi.fn());
      const sibling = spawn('/bin/sleep', ['30']);
      const sharedSessionRoot = spawn('/bin/sleep', ['30']);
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
            backend.setRoots(
              new Map([
                [shell.pid, 'task'],
                [sharedSessionRoot.pid, 'task'],
              ]),
            );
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
            backend.setRoots(new Map());
            if (shell.pid && shell.exitCode === null) process.kill(-shell.pid, 'SIGTERM');
          }
        }
      } finally {
        backend.dispose();
        sharedSessionRoot.kill();
        sibling.kill();
      }
      expect(parkedGroup).toBeTruthy();
      await vi.waitFor(() => expect(existsSync(`/sys/fs/cgroup${parkedGroup}`)).toBe(false), {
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
      const original = membership(process.pid);
      const later = spawn('/bin/sleep', ['30']);
      let shellPid: number | undefined;
      try {
        expect(await controller.set({ enabled: true, percent: 10 })).toEqual({
          enabled: true,
          percent: 10,
        });
        const [launch] = vi
          .mocked(spawn)
          .mock.results.filter(
            (result) => result.type === 'return' && result.value.spawnfile === 'systemd-run',
          )
          .slice(-1);
        if (launch?.type !== 'return') throw new Error('Missing test scope keeper');
        const keeper = launch.value;
        const shell = spawn(
          '/bin/sh',
          ['-c', 'read -r go; sleep 30 </dev/null >/dev/null 2>&1 & echo "$!"'],
          { detached: true },
        );
        shellPid = shell.pid;
        const release = controller.track(shellPid);
        shell.stdin.end('go\n');
        const [exit, [line]] = await Promise.all([
          once(shell, 'exit'),
          once(createInterface({ input: shell.stdout }), 'line'),
        ]);
        release();
        expect(exit[0]).toBe(0);
        const worker = Number(line);
        const group = membership(worker);
        expect(group).toMatch(/\/parallel-code-tasks-.*\.scope\/tasks\/task-no-task$/);
        expect(keeper.kill('SIGKILL')).toBe(true);
        await vi.waitFor(() => expect(controller.onFailure).toHaveBeenCalledOnce());
        expect(quota(group)).toBe('max 100000');
        expect(await controller.set({ enabled: true, percent: 3 })).toEqual({
          enabled: true,
          percent: 3,
        });
        controller.track(later.pid);
        expect(membership(later.pid)).toBe(group);
        expect(membership(worker)).toBe(group);
        expect(quota(group)).toBe(`${cpus().length * 3000} 100000`);
        expect(membership(process.pid)).toBe(original);
      } finally {
        controller.dispose();
        later.kill();
        if (shellPid) process.kill(-shellPid, 'SIGTERM');
      }
    },
  );

  it.skipIf(process.env.RUN_TASK_CPU_LINUX_TEST !== '1')(
    'adopts a running tree, shares the quota across tasks, and uncaps survivors',
    async () => {
      const onError = vi.fn();
      const backend = createLinuxTaskCpuBackend(onError);
      const tree = spawn('/bin/sh', ['-c', 'sleep 30 & echo "$!"; wait'], { detached: true });
      const busy = spawn('/bin/sh', ['-c', 'while :; do :; done']);
      const unrelated = spawn('/bin/sleep', ['30']);
      let terminal: IPty | undefined;
      const original = membership(process.pid);
      try {
        const [grandchildPid] = await once(createInterface({ input: tree.stdout }), 'line');
        if (!tree.pid || !busy.pid) throw new Error('Failed to launch test processes');
        const pty = await import('node-pty');
        terminal = pty.spawn('/bin/sleep', ['30'], {});
        backend.setRoots(
          new Map([
            [tree.pid, 'one'],
            [terminal.pid, 'one'],
          ]),
        );
        await backend.setPercent(1);
        const limited = membership(tree.pid);
        expect(limited).toMatch(/\/tasks\/task-one$/);
        expect(membership(terminal.pid)).toBe(limited);
        expect(membership(Number(grandchildPid))).toBe(limited);
        expect(membership(unrelated.pid)).toBe(original);
        expect(membership(process.pid)).toBe(original);
        expect(quota(limited)).toBe(`${cpus().length * 1000} 100000`);

        backend.setRoots(
          new Map([
            [tree.pid, 'one'],
            [busy.pid, 'two'],
          ]),
        );
        expect(membership(busy.pid)).toBe(limited.replace(/one$/, 'two'));
        // One busy process can only exceed 1% of the computer with fewer than 100 cores.
        if (cpus().length < 100)
          await vi.waitFor(
            () => expect(readGroup(dirname(limited), 'cpu.stat')).toMatch(/nr_throttled [1-9]/),
            { timeout: 5000 },
          );

        await Promise.all([backend.setPercent(3), backend.setPercent(5)]);
        expect(quota(limited)).toBe(`${cpus().length * 5000} 100000`);
        await backend.setPercent(null);
        expect(quota(limited)).toBe('max 100000');
        expect(membership(tree.pid)).toBe(limited);
        await backend.setPercent(2);
        backend.dispose();
        expect(quota(limited)).toBe('max 100000');
        expect(membership(Number(grandchildPid))).toBe(limited);
        expect(onError).not.toHaveBeenCalled();
      } finally {
        backend.dispose();
        busy.kill();
        unrelated.kill();
        terminal?.kill();
        if (tree.pid && tree.exitCode === null) process.kill(-tree.pid, 'SIGTERM');
      }
    },
  );

  it.skipIf(process.env.RUN_TASK_CPU_LINUX_TEST !== '1')(
    'gives a small task as much CPU as a heavy one without a limit',
    async () => {
      const backend = createLinuxTaskCpuBackend(vi.fn());
      // On one core the five loops would get 20% each if every process counted the same.
      const loops = (count: number) =>
        spawn(
          'taskset',
          ['-c', '0', '/bin/sh', '-c', `${'(while :; do :; done) & '.repeat(count)} wait`],
          { detached: true },
        );
      const heavy = loops(4);
      const light = loops(1);
      try {
        if (!heavy.pid || !light.pid) throw new Error('Failed to launch test tasks');
        backend.setRoots(
          new Map([
            [heavy.pid, 'heavy'],
            [light.pid, 'light'],
          ]),
        );
        await backend.setPercent(null);
        const groups = [heavy, light].map(({ pid }) => membership(pid));
        const used = () =>
          groups.map((group) =>
            Number(readGroup(group, 'cpu.stat').match(/^usage_usec (\d+)/)?.[1]),
          );
        const before = used();
        await new Promise((resolve) => setTimeout(resolve, 2000));
        const [heavyUse, lightUse] = used().map((value, i) => value - before[i]);
        const share = lightUse / (heavyUse + lightUse);
        expect(share).toBeGreaterThan(0.4);
        expect(share).toBeLessThan(0.6);
      } finally {
        backend.dispose();
        for (const { pid } of [heavy, light]) if (pid) process.kill(-pid, 'SIGKILL');
      }
    },
  );

  // Keep last: it leaves the test process in another cgroup.
  it.skipIf(process.env.RUN_TASK_CPU_LINUX_TEST !== '1')(
    'still groups tasks after Electron moved the app to its own scope',
    async () => {
      const onError = vi.fn();
      const backend = createLinuxTaskCpuBackend(onError);
      const early = spawn('/bin/sleep', ['30']);
      let late: ChildProcess | undefined;
      try {
        if (!early.pid) throw new Error('Failed to launch the early task');
        await backend.setPercent(null);
        const original = membership(process.pid);
        // The call Chromium makes while it starts.
        const unit = `app-parallel-code-test-${process.pid}.scope`;
        const manager = 'org.freedesktop.systemd1';
        execFileSync('busctl', [
          ...['--user', 'call', manager, '/org/freedesktop/systemd1', `${manager}.Manager`],
          ...['StartTransientUnit', 'ssa(sv)a(sa(sv))', unit, 'replace'],
          ...['1', 'PIDs', 'au', '1', String(process.pid), '0'],
        ]);
        await vi.waitFor(() => expect(membership(process.pid)).not.toBe(original));
        late = spawn('/bin/sleep', ['30']);
        if (!late.pid) throw new Error('Failed to launch the late task');
        backend.setRoots(
          new Map([
            [early.pid, 'early'],
            [late.pid, 'late'],
          ]),
        );
        expect(membership(early.pid)).toMatch(/\/tasks\/task-early$/);
        expect(membership(late.pid)).toMatch(/\/tasks\/task-late$/);
        expect(onError).not.toHaveBeenCalled();
      } finally {
        backend.dispose();
        early.kill();
        late?.kill();
      }
    },
  );
});
