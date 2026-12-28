import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, watch, writeFileSync } from 'node:fs';
import { freemem, totalmem, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { warn } from '../log.js';
import { createTaskCgroups } from './task-cgroups.js';

vi.mock('node:fs', { spy: true });
vi.mock('node:os', { spy: true });
vi.mock('../log.js', { spy: true });

const GB = 1024 ** 3;

// Plain files stand in for the kernel's, which linux.test.ts uses where it can.
let tasks = '';
const cleanups: (() => void)[] = [];

function writeGroup(name: string, files: Record<string, string>) {
  mkdirSync(join(tasks, name), { recursive: true });
  for (const [file, text] of Object.entries(files)) writeFileSync(join(tasks, name, file), text);
}

const read = (file: string) => readFileSync(join(tasks, file), 'utf8');

const NO_KILLS = 'max 0\noom 0\noom_kill 0\noom_group_kill 0\n';
const kernelFiles = { 'cpu.weight': '100\n', 'memory.max': 'max\n', 'memory.swap.max': 'max\n' };

function open(onOutOfMemory = vi.fn()) {
  const cgroups = createTaskCgroups(tasks, onOutOfMemory);
  cleanups.push(cgroups.close);
  return { ...cgroups, onOutOfMemory };
}

/** Starts a shell as the app starts an agent. It ends with the test, and so does what it started. */
function launch(script: string) {
  // The tests may run in a task themselves, whose processes have the highest score already.
  // Not 0: many desktops don't let a program go below 200.
  const lowerScore = 'echo 500 > "/proc/$$/oom_score_adj"';
  const child = spawn('/bin/sh', ['-c', `${lowerScore}\n${script}`], { detached: true });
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

const score = (pid: number) => readFileSync(`/proc/${pid}/oom_score_adj`, 'utf8').trim();

beforeEach(() => {
  tasks = mkdtempSync(join(tmpdir(), 'task-cgroups-'));
  vi.mocked(totalmem).mockReturnValue(10 * GB);
  vi.mocked(warn).mockReset();
});

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.mocked(totalmem).mockReset();
  vi.mocked(freemem).mockReset();
  rmSync(tasks, { recursive: true });
});

describe.skipIf(process.platform !== 'linux')('createTaskCgroups', () => {
  it('leaves memory for the app and other programs, and for the other tasks', () => {
    writeGroup('.', { ...kernelFiles, 'memory.events': NO_KILLS });
    writeGroup('task-one', kernelFiles);
    const group = open().ensure('one');

    expect(group).toBe(join(tasks, 'task-one'));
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
    writeGroup('task-one', kernelFiles);
    writeGroup('task-two', kernelFiles);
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
    const { writeFileSync: write } = await vi.importActual<typeof import('node:fs')>('node:fs');
    vi.mocked(writeFileSync).mockImplementation((file, ...rest) => {
      if (file !== `/proc/${refusing}/oom_score_adj`) return write(file, ...rest);
      // As for a program that runs as another user, such as sudo.
      throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    });
    cleanups.push(() => vi.mocked(writeFileSync).mockReset());
    const before = score(agent.pid);
    open().ensure('one');
    // No process can have the first pid: it stands for one that has ended.
    writeGroup('task-one', { 'cgroup.procs': [4194304, refusing, agent.pid, worker].join('\n') });
    await vi.waitFor(() => expect(score(worker)).toBe('1000'), { timeout: 3_000 });
    expect(score(agent.pid)).toBe(before);
    expect(warn).not.toHaveBeenCalled();
  });

  it('looks at each process only once, and still finds those that start later', async () => {
    writeGroup('.', { ...kernelFiles, 'memory.events': NO_KILLS, 'memory.current': '0\n' });
    const agent = launch('sleep 30 & echo "$!"; sleep 30 & echo "$!"; wait');
    const early = Number(await agent.nextLine());
    const late = Number(await agent.nextLine());
    const processes = (...pids: number[]) =>
      writeGroup('task-one', { 'cgroup.procs': pids.join('\n') });
    const looksAt = (pid: number) =>
      vi.mocked(readFileSync).mock.calls.filter(([file]) => file === `/proc/${pid}/stat`).length;
    open().ensure('one');
    processes(agent.pid, early);
    await vi.waitFor(() => expect(looksAt(early)).toBeGreaterThan(0), { timeout: 3_000 });
    processes(agent.pid, early, late);
    await vi.waitFor(() => expect(looksAt(late)).toBeGreaterThan(0), { timeout: 3_000 });
    expect([early, late].map(score)).toEqual(['1000', '1000']);
    expect([agent.pid, early, late].map(looksAt)).toEqual([1, 1, 1]);
  });

  it('never lets a task id reach outside the scope', () => {
    writeGroup('.', { ...kernelFiles, 'memory.events': NO_KILLS });
    expect(dirname(open().ensure('../../elsewhere'))).toBe(tasks);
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

  it('still shares the CPU where the kernel has no memory groups', () => {
    writeGroup('.', { 'cpu.weight': '100\n' });
    expect(open().ensure('one')).toBe(join(tasks, 'task-one'));
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      expect.stringMatching(/memory/),
    );
  });

  it('still limits memory where systemd does not let users share the CPU', () => {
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
