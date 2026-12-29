import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { availableParallelism, totalmem } from 'node:os';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline';
import type { IPty } from 'node-pty';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseProcStat } from '../ipc/process-stats.js';
import { TaskResources } from './controller.js';
import { openLinuxTaskGroups } from './linux.js';

vi.mock('node:child_process', { spy: true });
vi.mock('node:os', { spy: true });

const MB = 1024 ** 2;
const membership = (pid: number | undefined) =>
  readFileSync(`/proc/${pid}/cgroup`, 'utf8').match(/^0::(.*)$/m)?.[1] ?? '';
/** The group of the whole task that an agent, a terminal, or what they started belongs to. */
const taskOf = (pid: number | undefined) => dirname(membership(pid));
const readGroup = (group: string, file: string) =>
  readFileSync(`/sys/fs/cgroup${group}/${file}`, 'utf8').trim();

const cpuTime = (group: string) =>
  Number(readGroup(group, 'cpu.stat').match(/^usage_usec (\d+)/)?.[1]);

const events = () => ({ onStop: vi.fn(), onOutOfMemory: vi.fn() });

const cleanups: (() => void)[] = [];

/** Starts a task's process, whose whole session ends with the test. */
function launch(command: string, args: string[]) {
  const child = spawn(command, args, { detached: true });
  const { pid } = child;
  if (!pid) throw new Error(`Failed to launch ${command}`);
  cleanups.push(() => {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      // It has already ended.
    }
  });
  return Object.assign(child, { pid });
}

async function openGroups(listeners = events()) {
  const groups = await openLinuxTaskGroups(listeners);
  cleanups.push(() => groups.dispose());
  return groups;
}

async function firstLine({ stdout }: ChildProcess): Promise<string> {
  if (!stdout) throw new Error('Expected a process with output');
  const [line] = await once(createInterface({ input: stdout }), 'line');
  return line;
}

/** Makes the call that Chromium and Electron make while they start. */
async function moveToOwnScope(pid: number): Promise<string> {
  const manager = 'org.freedesktop.systemd1';
  const unit = `app-parallel-code-test-${pid}.scope`;
  execFileSync('busctl', [
    ...['--user', 'call', manager, '/org/freedesktop/systemd1', `${manager}.Manager`],
    ...['StartTransientUnit', 'ssa(sv)a(sa(sv))', unit],
    ...['replace', '1', 'PIDs', 'au', '1', String(pid), '0'],
  ]);
  await vi.waitFor(() => expect(membership(pid).split('/').pop()).toBe(unit), { interval: 5 });
  return membership(pid);
}

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.unstubAllEnvs();
});

describe.skipIf(process.platform !== 'linux')('Linux task groups', () => {
  it.each([
    [
      'no user session',
      { XDG_RUNTIME_DIR: '/dev/null', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/dev/null' },
    ],
    ['no systemd', { PATH: '/nonexistent' }],
  ])('reports missing support with %s', async (_case, env) => {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    const listeners = events();
    await expect(openLinuxTaskGroups(listeners)).rejects.toThrow(/require.*cgroup v2/);
    expect(listeners.onStop).not.toHaveBeenCalled();
  });

  it.skipIf(!existsSync('/sys/fs/cgroup/cgroup.controllers'))(
    'rejects a scope that tasks cannot enter, and closes it',
    async () => {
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
      await expect(openLinuxTaskGroups(events())).rejects.toThrow(/cannot enter the task cgroup/);
      expect(closed).toBeDefined();
      await closed;
    },
  );
});

// Requires the real user's systemd manager and a writable delegated cgroup v2 hierarchy.
describe.skipIf(process.env.RUN_TASK_GROUPS_TEST !== '1')('real Linux task groups', () => {
  it('keeps the whole tree of a task in its group until everything in it ended', async () => {
    const listeners = events();
    const groups = await openGroups(listeners);
    const original = membership(process.pid);
    const tree = launch('/bin/sh', ['-c', 'sleep 30 & echo "$!"; wait']);
    const other = launch('/bin/sleep', ['30']);
    const unrelated = launch('/bin/sleep', ['30']);
    const grandchild = Number(await firstLine(tree));
    const pty = await import('node-pty');
    const terminal: IPty = pty.spawn('/bin/sleep', ['30'], {});
    cleanups.push(() => terminal.kill());

    groups.adopt(
      new Map([
        [tree.pid, 'one'],
        [terminal.pid, 'one'],
      ]),
    );
    groups.adopt(new Map([[other.pid, 'two']]));

    const group = membership(tree.pid);
    expect(group).toMatch(/\/parallel-code-tasks-.*\.scope\/tasks\/task-one\/agents$/);
    expect(membership(terminal.pid)).toBe(group);
    expect(membership(grandchild)).toBe(group);
    expect(membership(other.pid)).toBe(group.replace('task-one', 'task-two'));
    expect(membership(unrelated.pid)).toBe(original);
    expect(membership(process.pid)).toBe(original);

    groups.dispose();
    expect(membership(grandchild)).toBe(group);
    for (const cleanup of cleanups.splice(0)) cleanup();
    await vi.waitFor(() => expect(existsSync(`/sys/fs/cgroup${group}`)).toBe(false), 3000);
    expect(listeners.onStop).not.toHaveBeenCalled();
  });

  it.each(['before', 'after'])(
    'finds an orphaned worker of a task that started %s the groups opened',
    async (order) => {
      const early = order === 'after' ? await openGroups() : undefined;
      // The intermediary exits before the task reports the worker. The worker
      // keeps the private session but no longer has the task as its parent.
      const task = launch('/bin/sh', [
        '-c',
        `worker=$(sh -c 'sleep 30 >/dev/null 2>&1 & echo "$!"'); echo "$worker"; read -r done`,
      ]);
      const worker = Number(await firstLine(task));
      const stat = parseProcStat(readFileSync(`/proc/${worker}/stat`, 'utf8'));
      expect(stat?.sessionId).toBe(task.pid);
      expect(stat?.ppid).not.toBe(task.pid);

      (early ?? (await openGroups())).adopt(new Map([[task.pid, 'task']]));
      expect(membership(task.pid)).toMatch(/\/task-task\/agents$/);
      expect(membership(worker)).toBe(membership(task.pid));
    },
  );

  it('leaves alone a process that is already ending', async () => {
    const groups = await openGroups();
    // Its first thread has ended. The kernel accepts a move of such a process, but
    // keeps listing it where it was.
    const ending = `import ctypes, threading, time
threading.Thread(target=time.sleep, args=(30,)).start()
print('ready', flush=True)
ctypes.CDLL(None).pthread_exit(None)`;
    const task = launch('/bin/sh', ['-c', 'python3 -c "$1" & wait', 'agent', ending]);
    await firstLine(task);
    await new Promise((resolve) => setTimeout(resolve, 500));
    groups.adopt(new Map([[task.pid, 'task']]));
    expect(membership(task.pid)).toMatch(/\/task-task\/agents$/);
  });

  it('gives a small task as much CPU as a heavy one', async () => {
    const groups = await openGroups();
    // On one core the five loops would get 20% each if every process counted the same.
    const loops = (count: number) =>
      launch('taskset', [
        ...['-c', '0', '/bin/sh', '-c'],
        `${'(while :; do :; done) & '.repeat(count)} wait`,
      ]);
    const tasks = [loops(4), loops(1)];
    groups.adopt(new Map(tasks.map(({ pid }, i) => [pid, `task-${i}`])));
    const used = () => tasks.map(({ pid }) => cpuTime(taskOf(pid)));
    const before = used();
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const [heavy, light] = used().map((value, i) => value - before[i]);
    const share = light / (heavy + light);
    expect(share).toBeGreaterThan(0.4);
    expect(share).toBeLessThan(0.6);
  });

  // Takes the 4 cores for the work, one for the agent, and one to spare.
  it.skipIf(availableParallelism() < 6)(
    'limits the work of a task, but does not slow its agent down with it',
    async () => {
      // As on a computer with 8 cores, where the work of one task may use 4 of them.
      vi.mocked(availableParallelism).mockReturnValue(8);
      cleanups.push(() => vi.mocked(availableParallelism).mockReset());
      const groups = await openGroups();
      const loop = 'while :; do :; done';
      const loops = `(${loop}) & `.repeat(6);
      const agent = launch('/bin/sh', ['-c', `${loops} echo started; read -r go; ${loop}`]);
      await firstLine(agent);
      groups.adopt(new Map([[agent.pid, 'task']]));
      const parts = [membership(agent.pid), `${taskOf(agent.pid)}/work`];
      await vi.waitFor(
        () => expect(readGroup(parts[0], 'cgroup.procs')).toBe(String(agent.pid)),
        3000,
      );
      agent.stdin.write('go\n');
      const before = parts.map(cpuTime);
      await new Promise((resolve) => setTimeout(resolve, 2000));
      const [ofAgent, ofWork] = parts.map((part, i) => (cpuTime(part) - before[i]) / 2_000_000);
      expect(ofAgent).toBeGreaterThan(0.8);
      // Not more, because on a busy computer the work doesn't get all it may use.
      expect(ofWork).toBeGreaterThan(1);
      expect(ofWork).toBeLessThan(4.5);
    },
  );

  it('takes back a browser that moved itself out of its task', async () => {
    const groups = await openGroups();
    const script = 'sh -c "sleep 30; :" browser --headless & echo "$!"; wait';
    const agent = launch('/bin/sh', ['-c', script]);
    const browser = Number(await firstLine(agent));
    const scope = await moveToOwnScope(browser);
    groups.adopt(new Map([[agent.pid, 'task']]));
    expect(membership(browser)).toBe(scope);
    await vi.waitFor(() => expect(membership(browser)).toBe(`${taskOf(agent.pid)}/work`), 3000);
    await vi.waitFor(() => expect(existsSync(`/sys/fs/cgroup${scope}`)).toBe(false), 3000);
  });

  it('stops only the process that uses too much memory, and says whose it was', async () => {
    // As on a computer with 400 MB, so that the test needs no more than that.
    vi.mocked(totalmem).mockReturnValue(400 * MB);
    cleanups.push(() => vi.mocked(totalmem).mockReset());
    const listeners = events();
    const groups = await openGroups(listeners);
    const hog = `const kept = []; setInterval(() => kept.push(Buffer.alloc(${10 * MB}, 1)), 5)`;
    const heavy = launch('/bin/sh', [
      '-c',
      `read -r go; "$1" -e "$2"; echo "$?"; read -r done`,
      ...['agent', process.execPath, hog],
    ]);
    const light = launch('/bin/sleep', ['30']);
    groups.adopt(
      new Map([
        [heavy.pid, 'heavy'],
        [light.pid, 'light'],
      ]),
    );
    const group = membership(heavy.pid);
    const task = taskOf(heavy.pid);
    expect(readGroup(task, 'memory.max')).toBe(String(200 * MB));
    expect(readGroup(task, 'memory.swap.max')).toBe(String(40 * MB));
    expect(readGroup(dirname(task), 'memory.max')).toBe(String(320 * MB));
    expect(readGroup(dirname(task), 'memory.swap.max')).toBe(String(80 * MB));

    heavy.stdin.write('go\n');
    const status = await firstLine(heavy);
    expect(status).toBe('137'); // ended by SIGKILL
    await vi.waitFor(() => expect(listeners.onOutOfMemory).toHaveBeenCalledWith('heavy'));
    expect(listeners.onOutOfMemory).toHaveBeenCalledOnce();
    expect(membership(heavy.pid)).toBe(group);
    expect(light.exitCode ?? light.signalCode).toBeNull();
    // systemd stops a whole unit after such a kill unless told otherwise.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(heavy.exitCode ?? heavy.signalCode).toBeNull();
    expect(listeners.onStop).not.toHaveBeenCalled();
  });

  it('stops what an agent started before the agent, even when the agent is larger', async () => {
    vi.mocked(totalmem).mockReturnValue(400 * MB);
    cleanups.push(() => vi.mocked(totalmem).mockReset());
    const listeners = events();
    const groups = await openGroups(listeners);
    const agentScript = `const kept = Buffer.alloc(${140 * MB}, 1);
      const worker = require('node:child_process').spawn(process.execPath, ['-e', process.argv[1]], {
        stdio: ['pipe', 'ignore', 'ignore'],
      });
      console.log(worker.pid);
      process.stdin.once('data', () => worker.stdin.write('go\\n'));
      worker.once('exit', (code, signal) => console.log(signal, kept.length));`;
    const workerScript = `process.stdin.once('data', () => {
      const kept = [];
      setInterval(() => kept.push(Buffer.alloc(${10 * MB}, 1)), 5);
    });`;
    // At once, as the app does: memory counts for the group the process was in when it took it.
    const agent = launch(process.execPath, ['-e', agentScript, workerScript]);
    groups.adopt(new Map([[agent.pid, 'task']]));
    const lines = createInterface({ input: agent.stdout })[Symbol.asyncIterator]();
    const worker = Number((await lines.next()).value);
    expect(taskOf(worker)).toBe(taskOf(agent.pid));
    const score = (pid: number) => readFileSync(`/proc/${pid}/oom_score_adj`, 'utf8').trim();
    await vi.waitFor(() => expect(score(worker)).toBe('1000'), 3000);
    expect(score(agent.pid)).toBe(score(process.pid));
    // More than half of what the task may use, 200 MB and 40 MB of swap, so the worker
    // reaches the limit while it is still the smaller of the two. Both also map the same
    // program file, which counts for neither the limit nor the difference.
    const status = readFileSync(`/proc/${agent.pid}/status`, 'utf8');
    expect(Number(status.match(/^RssAnon:\s+(\d+) kB$/m)?.[1]) * 1024).toBeGreaterThan(120 * MB);

    agent.stdin.write('go\n');
    expect((await lines.next()).value).toBe(`SIGKILL ${140 * MB}`);
    await vi.waitFor(() => expect(listeners.onOutOfMemory).toHaveBeenCalledWith('task'));
    expect(agent.exitCode ?? agent.signalCode).toBeNull();
    expect(listeners.onStop).not.toHaveBeenCalled();
  });

  it('opens new groups for the next task after the scope keeper died', async () => {
    const resources = new TaskResources(openLinuxTaskGroups);
    cleanups.push(() => resources.dispose());
    await resources.start();
    const keeper = vi.mocked(spawn).mock.results.slice(-1)[0].value as ChildProcess;
    expect(keeper.spawnfile).toBe('systemd-run');
    const survivor = launch('/bin/sleep', ['30']);
    resources.track(survivor.pid, 'task');
    const group = membership(survivor.pid);
    expect(group).toMatch(/\/tasks\/task-task\/agents$/);

    keeper.kill('SIGKILL');
    await once(keeper, 'close');
    expect(membership(survivor.pid)).toBe(group);
    const next = launch('/bin/sleep', ['30']);
    resources.track(next.pid, 'task');
    await vi.waitFor(
      () => expect(membership(next.pid)).toMatch(/\/tasks\/task-task\/agents$/),
      5000,
    );
    expect(membership(next.pid)).not.toBe(group);
  });

  // Keep last: it leaves the test process in another cgroup.
  it('still groups tasks after Electron moved the app to its own scope', async () => {
    const early = launch('/bin/sleep', ['30']);
    const groups = await openGroups();
    await moveToOwnScope(process.pid);
    const late = launch('/bin/sleep', ['30']);
    groups.adopt(
      new Map([
        [early.pid, 'early'],
        [late.pid, 'late'],
      ]),
    );
    expect(membership(early.pid)).toMatch(/\/tasks\/task-early\/agents$/);
    expect(membership(late.pid)).toMatch(/\/tasks\/task-late\/agents$/);
  });
});
