import { spawn } from 'node:child_process';
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  watch,
  writeFileSync,
} from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { availableParallelism, freemem, totalmem, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { warn } from '../log.js';
import { createTaskCgroups } from './task-cgroups.js';

vi.mock('node:fs', { spy: true });
vi.mock('node:fs/promises', { spy: true });
vi.mock('node:os', { spy: true });
vi.mock('node:timers/promises', { spy: true });
vi.mock('../log.js', { spy: true });

const GB = 1024 ** 3;

// Plain files stand in for the kernel's, which linux.test.ts uses where it can.
let slice = '';
let tasks = '';
const cleanups: (() => void)[] = [];

function writeGroup(name: string, files: Record<string, string>) {
  mkdirSync(join(tasks, name), { recursive: true });
  for (const [file, text] of Object.entries(files)) writeFileSync(join(tasks, name, file), text);
}

const read = (file: string) => readFileSync(join(tasks, file), 'utf8');

const listOf = (pids: number[]) => ({ 'cgroup.procs': pids.map((pid) => `${pid}\n`).join('') });
const processes = (name: string) => (read(`${name}/cgroup.procs`).match(/\d+/g) ?? []).map(Number);

/** As in the kernel, a process that enters a group leaves the one it was in. */
function enterGroup(file: string, pid: string) {
  for (const name of readdirSync(slice, { recursive: true, encoding: 'utf8' })) {
    if (!name.endsWith('/cgroup.procs')) continue;
    const list = join(slice, name);
    writeFileSync(list, readFileSync(list, 'utf8').replace(new RegExp(`^${pid}\n`, 'm'), ''));
  }
  appendFileSync(file, `${pid}\n`);
}

const NO_KILLS = 'max 0\noom 0\noom_kill 0\noom_group_kill 0\n';
const cpuFiles = { 'cpu.max': 'max 100000\n' };
const memoryFiles = { 'memory.max': 'max\n', 'memory.swap.max': 'max\n' };
const kernelFiles = { ...cpuFiles, ...memoryFiles };

function writeTask(name: string) {
  writeGroup(name, { ...memoryFiles, 'cgroup.subtree_control': '' });
  for (const part of ['agents', 'work']) writeGroup(`${name}/${part}`, cpuFiles);
}

function open(onOutOfMemory = vi.fn()) {
  const cgroups = createTaskCgroups(tasks, onOutOfMemory);
  cleanups.push(cgroups.close);
  return { ...cgroups, onOutOfMemory };
}

/** Starts a shell as the app starts an agent. It ends with the test, and so does what it started. */
function launch(script: string, ...args: string[]) {
  const child = spawn('/bin/sh', ['-c', script, ...args], { detached: true });
  const { pid } = child;
  if (!pid) throw new Error('Failed to launch /bin/sh');
  cleanups.push(() => {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      // It has already ended.
    }
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  return { pid, nextLine: async () => String((await lines.next()).value) };
}

/**
 * Stands in for the kernel's files with the out-of-memory scores. The tests may run in a
 * task themselves, and the app raises the real scores of the processes there.
 */
const scores = new Map<string, string>();
const isScore = (file: unknown) => /^\/proc\/\d+\/oom_score_adj$/.test(String(file));
const score = (pid: number) => scores.get(`/proc/${pid}/oom_score_adj`);

/** Waits until the app has looked at the tasks so many times. It pauses for a second after each. */
async function looks(count: number) {
  const done = () => vi.mocked(sleep).mock.calls.filter(([ms]) => ms === 1_000).length;
  const before = done();
  await vi.waitFor(() => expect(done()).toBeGreaterThanOrEqual(before + count), 3_000);
}

beforeEach(async () => {
  scores.clear();
  const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
  vi.mocked(readFileSync).mockImplementation((file, options) =>
    isScore(file) ? (scores.get(String(file)) ?? '0\n') : fs.readFileSync(file, options),
  );
  vi.mocked(writeFileSync).mockImplementation((file, data, options) => {
    if (isScore(file)) scores.set(String(file), String(data));
    else fs.writeFileSync(file, data, options);
  });
  slice = mkdtempSync(join(tmpdir(), 'task-cgroups-'));
  tasks = join(slice, 'parallel-code-tasks.scope', 'tasks');
  const { writeFile: write } =
    await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  vi.mocked(writeFile).mockImplementation(async (file, data, options) => {
    if (String(file).endsWith('/cgroup.procs')) enterGroup(String(file), String(data));
    else await write(file, data, options);
  });
  const { setTimeout: wait } =
    await vi.importActual<typeof import('node:timers/promises')>('node:timers/promises');
  // Real programs still get their time to start, but the looks don't wait for a second.
  vi.mocked(sleep).mockImplementation((ms = 0, ...rest) => wait(Math.min(ms, 200), ...rest));
  vi.mocked(availableParallelism).mockReturnValue(24);
  vi.mocked(totalmem).mockReturnValue(10 * GB);
});

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.resetAllMocks();
  rmSync(slice, { recursive: true });
});

describe.skipIf(process.platform !== 'linux')('createTaskCgroups', () => {
  it.each([
    // Three quarters of the cores, and a quarter.
    [24, '360000 20000', '120000 20000'],
    // At least 4 cores for one task.
    [8, '120000 20000', '80000 20000'],
    // But no more than for all.
    [4, '60000 20000', '60000 20000'],
  ])('leaves some of %i cores to the app and to other tasks', (cores, forAll, forOne) => {
    vi.mocked(availableParallelism).mockReturnValue(cores);
    writeGroup('.', { ...kernelFiles, 'memory.events': NO_KILLS });
    writeTask('task-one');
    open().ensure('one');

    expect(read('cpu.max')).toBe(forAll);
    expect(read('task-one/cgroup.subtree_control')).toBe('+cpu');
    expect(read('task-one/agents/cpu.max')).toBe(forOne);
    expect(read('task-one/work/cpu.max')).toBe(forOne);
    expect(warn).not.toHaveBeenCalled();
  });

  it('keeps what an agent starts out of the group of the agent, so as not to slow it', async () => {
    writeGroup('.', { ...kernelFiles, 'memory.events': NO_KILLS, 'memory.current': '0\n' });
    const agent = launch('sleep 30 & echo "$!"; sleep 30 & echo "$!"; wait');
    const realTime = Number(await agent.nextLine());
    const worker = Number(await agent.nextLine());
    const write = vi.mocked(writeFile).getMockImplementation();
    vi.mocked(writeFile).mockImplementation(async (file, data, options) => {
      // The kernel keeps a real-time program out of a group with a CPU limit.
      if (data === String(realTime))
        throw Object.assign(new Error('EINVAL: invalid argument'), { code: 'EINVAL' });
      await write?.(file, data, options);
    });
    open().ensure('one');
    writeGroup('task-one/agents', listOf([agent.pid, realTime, worker]));
    await vi.waitFor(() => expect(processes('task-one/work')).toEqual([worker]), 3_000);
    expect(processes('task-one/agents')).toEqual([agent.pid, realTime]);
    expect(warn).not.toHaveBeenCalled();
  });

  // npm installs both as a script, which starts a program with this name.
  it.each(['copilot', '.opencode'])('counts %s as an agent behind its script', async (name) => {
    writeGroup('.', { ...kernelFiles, 'memory.events': NO_KILLS, 'memory.current': '0\n' });
    const program = join(slice, name);
    symlinkSync('/bin/sh', program);
    // A process looks like the one that started it until its own program runs: here the
    // agent like its script, and the worker like an agent. Both run only once they are listed.
    const script = launch(
      `sh -c 'kill -STOP $$; exec "$0" -c "sleep 30; :"' "$0" & echo "$!"
      "$0" -c 'kill -STOP $$; exec sleep 30' & echo "$!"; wait`,
      program,
    );
    const agent = Number(await script.nextLine());
    const worker = Number(await script.nextLine());
    open().ensure('one');
    writeGroup('task-one/agents', listOf([script.pid, agent, worker]));
    const list = join(tasks, 'task-one/agents/cgroup.procs');
    await vi.waitFor(() => expect(readFileSync).toHaveBeenCalledWith(list, 'utf8'), {
      timeout: 3_000,
      interval: 5,
    });
    for (const pid of [agent, worker]) process.kill(pid, 'SIGCONT');
    await vi.waitFor(() => expect(processes('task-one/work')).toEqual([worker]), 3_000);
    expect(processes('task-one/agents')).toEqual([script.pid, agent]);
    expect([agent, worker].map(score)).toEqual([undefined, '1000']);
    expect(warn).not.toHaveBeenCalled();
  });

  // The scopes that Chromium and Electron ask systemd for when they start.
  const scopeOf = (app: string, pid: number) => `../../app-${app}-${pid}.scope`;

  it('takes back a browser that a task runs, with all that it starts meanwhile', async () => {
    writeGroup('.', { ...kernelFiles, 'memory.events': NO_KILLS, 'memory.current': '0\n' });
    const agent = launch('sh -c "sleep 30; :" browser --headless & echo "$!"; wait');
    const browser = Number(await agent.nextLine());
    const scope = scopeOf('org.chromium.Chromium', browser);
    writeGroup(scope, listOf([browser, 4194304]));
    open().ensure('one');
    writeGroup('task-one/agents', listOf([agent.pid]));
    await vi.waitFor(() => expect(processes('task-one/work')).toEqual([browser, 4194304]), 3_000);
    writeGroup(scope, listOf([4194305]));
    await vi.waitFor(() => expect(processes('task-one/work')).toContain(4194305), 3_000);
    expect(processes(scope)).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('takes back a browser whose starter has ended', async () => {
    writeGroup('.', { ...kernelFiles, 'memory.events': NO_KILLS, 'memory.current': '0\n' });
    // Chromium starts helpers before it asks for a scope, so these stay in the task.
    const browserScript = 'sleep 30 & echo "$$ $!"; wait';
    const agent = launch('(sh -c "$0" browser --headless &); sleep 30; :', browserScript);
    const [browser, helper] = (await agent.nextLine()).split(' ').map(Number);
    const scope = scopeOf('org.chromium.Chromium', browser);
    writeGroup(scope, listOf([browser]));
    open().ensure('one');
    writeGroup('task-one/agents', listOf([agent.pid, helper]));
    await vi.waitFor(() => expect(processes('task-one/work')).toEqual([helper, browser]), 3_000);
    expect(processes(scope)).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(['project/node_modules/electron/dist', '.cache/Cypress/15.0.0/Cypress'])(
    'takes back an app that runs from %s',
    async (folder) => {
      writeGroup('.', { ...kernelFiles, 'memory.events': NO_KILLS, 'memory.current': '0\n' });
      const program = join(slice, folder, 'electron');
      mkdirSync(dirname(program), { recursive: true });
      symlinkSync('/bin/sh', program);
      const agent = launch('"$0" -c "sleep 30; :" & echo "$!"; wait', program);
      const app = Number(await agent.nextLine());
      writeGroup(scopeOf('electron', app), listOf([app]));
      open().ensure('one');
      writeGroup('task-one/agents', listOf([agent.pid]));
      await vi.waitFor(() => expect(processes('task-one/work')).toEqual([app]), 3_000);
      expect(warn).not.toHaveBeenCalled();
    },
  );

  it('leaves alone the browsers of the user, even one that a task opened, and the app', async () => {
    writeGroup('.', { ...kernelFiles, 'memory.events': NO_KILLS, 'memory.current': '0\n' });
    const agent = launch(
      'sleep 30 & echo "$!"; sh -c "sleep 30; :" browser --headless & echo "$!"; wait',
    );
    const opened = Number(await agent.nextLine());
    const browser = Number(await agent.nextLine());
    const own = launch('sleep 30; :', '--headless').pid;
    // Development runs the app from its project, and the agents are its children.
    const { readFile: readReal } =
      await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.mocked(readFile).mockImplementation(async (file, options) =>
      file === `/proc/${process.pid}/cmdline`
        ? 'node_modules/electron/dist/electron\0'
        : readReal(file, options),
    );
    const scopes = {
      [scopeOf('electron', process.pid)]: process.pid,
      [scopeOf('com.google.Chrome', opened)]: opened,
      [scopeOf('com.google.Chrome', own)]: own,
      // Its first process ended, and the task's browser got the same pid.
      [scopeOf('com.example.Editor', browser)]: 4194304,
    };
    for (const [scope, pid] of Object.entries(scopes)) writeGroup(scope, listOf([pid]));
    open().ensure('one');
    writeGroup('task-one/agents', listOf([agent.pid, browser]));
    await looks(2);
    expect(processes('task-one/work')).toEqual([browser]);
    for (const [scope, pid] of Object.entries(scopes)) expect(processes(scope)).toEqual([pid]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('tries again after a failure, but reports it only once', async () => {
    writeGroup('.', { ...kernelFiles, 'memory.events': NO_KILLS, 'memory.current': '0\n' });
    const agent = launch('sleep 30 & echo "$!"; wait');
    const worker = Number(await agent.nextLine());
    const write = vi.mocked(writeFile).getMockImplementation();
    let failures = 0;
    vi.mocked(writeFile).mockImplementation(async (file, data, options) => {
      if (data === String(worker) && failures++ < 2)
        throw Object.assign(new Error('ENOMEM: not enough memory'), { code: 'ENOMEM' });
      await write?.(file, data, options);
    });
    open().ensure('one');
    writeGroup('task-one/agents', listOf([agent.pid, worker]));
    await vi.waitFor(() => expect(processes('task-one/work')).toEqual([worker]), 4_500);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      expect.stringMatching(/ENOMEM/),
    );
  });

  it('leaves memory for the app and other programs, and for the other tasks', () => {
    writeGroup('.', { ...kernelFiles, 'memory.events': NO_KILLS });
    writeTask('task-one');
    const group = open().ensure('one');

    expect(group).toBe(join(tasks, 'task-one', 'agents'));
    expect(read('memory.max')).toBe(String(8 * GB));
    expect(read('memory.swap.max')).toBe(String(2 * GB));
    expect(read('task-one/memory.max')).toBe(String(5 * GB));
    expect(read('task-one/memory.swap.max')).toBe(String(1 * GB));
    expect(warn).not.toHaveBeenCalled();
  });

  it('makes room for other programs, but never takes the agents their own memory', async () => {
    const limitBecomes = (limit: number) =>
      vi.waitFor(() => expect(read('memory.max')).toBe(String(limit)), { timeout: 3_000 });
    writeGroup('.', { ...kernelFiles, 'memory.events': NO_KILLS, 'memory.current': `${3 * GB}\n` });
    vi.mocked(freemem).mockReturnValue(2 * GB);
    open();
    // Of the 5 GB that the tasks use or could use, 1 GB stays free.
    await limitBecomes(4 * GB);
    vi.mocked(freemem).mockReturnValue(0);
    await limitBecomes(2.5 * GB);
    vi.mocked(freemem).mockReturnValue(7 * GB);
    await limitBecomes(8 * GB);
    expect(warn).not.toHaveBeenCalled();
  });

  it('lowers the limit of each task with the one for all', async () => {
    const limitsBecome = (forAll: number, forOne: number) =>
      vi.waitFor(
        () => {
          expect(read('memory.max')).toBe(String(forAll));
          expect(read('task-one/memory.max')).toBe(String(forOne));
        },
        { timeout: 3_000 },
      );
    writeGroup('.', { ...kernelFiles, 'memory.events': NO_KILLS, 'memory.current': `${3 * GB}\n` });
    writeTask('task-one');
    writeTask('task-two');
    vi.mocked(freemem).mockReturnValue(2 * GB);
    const { ensure } = open();
    ensure('one');
    // A task may use 5/8 of what all may use, as when other programs use little.
    await limitsBecome(4 * GB, 2.5 * GB);
    ensure('two');
    expect(read('task-two/memory.max')).toBe(String(2.5 * GB));
    vi.mocked(freemem).mockReturnValue(7 * GB);
    await limitsBecome(8 * GB, 5 * GB);
    expect(warn).not.toHaveBeenCalled();
  });

  it('lets a task lose what its agent started before the agent itself', async () => {
    writeGroup('.', { ...kernelFiles, 'memory.events': NO_KILLS, 'memory.current': '0\n' });
    const agent = launch('sleep 30 & echo "$!"; sleep 30 & echo "$!"; wait');
    const worker = Number(await agent.nextLine());
    const refusing = Number(await agent.nextLine());
    const write = vi.mocked(writeFileSync).getMockImplementation();
    vi.mocked(writeFileSync).mockImplementation((file, ...rest) => {
      if (file !== `/proc/${refusing}/oom_score_adj`) return write?.(file, ...rest);
      // As for a program that runs as another user, such as sudo.
      throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    });
    open().ensure('one');
    // No process can have the first pid: it stands for one that has ended.
    writeGroup('task-one/agents', listOf([4194304, refusing, agent.pid, worker]));
    await vi.waitFor(() => expect(score(worker)).toBe('1000'), { timeout: 3_000 });
    expect(score(agent.pid)).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });

  it('looks at each process only once, and still finds those that start later', async () => {
    writeGroup('.', { ...kernelFiles, 'memory.events': NO_KILLS, 'memory.current': '0\n' });
    const agent = launch('sleep 30 & echo "$!"; sleep 30 & echo "$!"; wait');
    const early = Number(await agent.nextLine());
    const late = Number(await agent.nextLine());
    const looksAt = (pid: number) =>
      vi.mocked(readFileSync).mock.calls.filter(([file]) => file === `/proc/${pid}/stat`).length;
    open().ensure('one');
    writeGroup('task-one/agents', listOf([agent.pid, early]));
    await vi.waitFor(() => expect(processes('task-one/work')).toEqual([early]), 3_000);
    writeGroup('task-one/agents', listOf([agent.pid, late]));
    await vi.waitFor(() => expect(processes('task-one/work')).toEqual([early, late]), 3_000);
    expect([early, late].map(score)).toEqual(['1000', '1000']);
    expect([agent.pid, early, late].map(looksAt)).toEqual([1, 1, 1]);
  });

  it('never makes the app wait for the command line of a program that is short of memory', async () => {
    writeGroup('.', { ...kernelFiles, 'memory.events': NO_KILLS, 'memory.current': '0\n' });
    const agent = launch(
      'sleep 30 & echo "$!"; sh -c "sleep 30; :" browser --headless & echo "$!"; wait',
    );
    const worker = Number(await agent.nextLine());
    const browser = Number(await agent.nextLine());
    writeGroup(scopeOf('org.chromium.Chromium', browser), listOf([browser]));
    open().ensure('one');
    writeGroup('task-one/agents', listOf([agent.pid, worker]));
    await vi.waitFor(() => expect(processes('task-one/work')).toEqual([worker, browser]), 3_000);
    // The kernel holds back these reads, and with a sync one the app stands still.
    const waitedFor = vi.mocked(readFileSync).mock.calls.map(([file]) => String(file));
    expect(waitedFor.filter((file) => file.endsWith('/cmdline'))).toEqual([]);
  });

  it('never lets a task id reach outside the scope', () => {
    writeGroup('.', { ...kernelFiles, 'memory.events': NO_KILLS });
    expect(dirname(dirname(open().ensure('../../elsewhere')))).toBe(tasks);
  });

  it('reports each task that lost a process, once per kill', async () => {
    writeGroup('.', { ...kernelFiles, 'memory.events': NO_KILLS });
    const { ensure, onOutOfMemory } = open();
    for (const task of ['one', 'two']) {
      ensure(task);
      writeGroup(`task-${task}`, { 'memory.events': NO_KILLS });
    }
    const kill = async (count: number) => {
      writeGroup('task-two', { 'memory.events': NO_KILLS.replace('kill 0', `kill ${count}`) });
      writeGroup('.', { 'memory.events': NO_KILLS.replace('kill 0', `kill ${count}`) });
      await vi.waitFor(() => expect(onOutOfMemory).toHaveBeenCalledTimes(count));
    };
    await kill(1);
    await kill(2);
    expect(onOutOfMemory.mock.calls).toEqual([['two'], ['two']]);
  });

  it('still limits the CPU where the kernel has no memory groups', async () => {
    writeGroup('.', cpuFiles);
    const agent = launch('sleep 30 & echo "$!"; wait');
    const worker = Number(await agent.nextLine());
    open().ensure('one');
    expect(read('cpu.max')).toBe('360000 20000');
    writeGroup('task-one/agents', listOf([agent.pid, worker]));
    await vi.waitFor(() => expect(processes('task-one/work')).toEqual([worker]), 3_000);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      expect.stringMatching(/memory/),
    );
  });

  it('still limits memory where systemd does not let users limit the CPU', () => {
    writeGroup('.', { 'memory.max': 'max\n', 'memory.events': NO_KILLS });
    open().ensure('one');
    expect(read('memory.max')).toBe(String(8 * GB));
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.stringMatching(/CPU/));
  });

  it('still limits tasks when the system has no file watchers left', () => {
    writeGroup('.', { ...kernelFiles, 'memory.events': NO_KILLS });
    vi.mocked(watch).mockImplementationOnce(() => {
      throw new Error('ENOSPC: System limit for number of file watchers reached');
    });
    open().ensure('one');
    expect(read('memory.max')).toBe(String(8 * GB));
    expect(warn).toHaveBeenCalledOnce();
  });
});
