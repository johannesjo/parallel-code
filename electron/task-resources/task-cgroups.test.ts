import { mkdirSync, mkdtempSync, readFileSync, rmSync, watch, writeFileSync } from 'node:fs';
import { freemem, totalmem, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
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
