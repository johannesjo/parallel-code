import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { constants, getPriority, setPriority } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawnTask, TaskResources } from './controller.js';
import type { TaskGroupEvents } from './linux.js';

// The pids here are made up: lowering one would lower a process of the user's.
vi.mock('node:os', async (original) => ({
  ...(await original<typeof import('node:os')>()),
  setPriority: vi.fn(),
}));

const BELOW_NORMAL = constants.priority.PRIORITY_BELOW_NORMAL;
const platform = Object.getOwnPropertyDescriptor(process, 'platform');

function onPlatform(name: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: name });
}

beforeEach(() => {
  vi.mocked(setPriority).mockReset();
});

afterEach(() => {
  if (platform) Object.defineProperty(process, 'platform', platform);
  vi.restoreAllMocks();
});

function fixture() {
  const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const groups = { adopt: vi.fn(), dispose: vi.fn() };
  const open = vi.fn(async (_events: TaskGroupEvents) => groups);
  return { groups, open, warnings, resources: new TaskResources(open) };
}

it('groups the tasks that already run and each later one', async () => {
  const { groups, open, resources } = fixture();
  resources.track(21, 'task-a');
  resources.track(22, 'task-b')();
  resources.track(23);
  expect(open).not.toHaveBeenCalled();

  await resources.start();
  await resources.start();
  resources.track(24, 'task-c');
  expect(open).toHaveBeenCalledOnce();
  expect(groups.adopt.mock.calls).toEqual([
    [
      new Map([
        [21, 'task-a'],
        [23, 'no-task'],
      ]),
    ],
    [new Map([[24, 'task-c']])],
  ]);
});

it('keeps a process that reuses the pid of an exited one', async () => {
  const { groups, resources } = fixture();
  const exited = resources.track(21, 'task-a');
  resources.track(21, 'task-b');
  exited();
  await resources.start();
  expect(groups.adopt).toHaveBeenCalledExactlyOnceWith(new Map([[21, 'task-b']]));
});

it('tries again with the next task and warns once about the same problem', async () => {
  const { groups, open, warnings, resources } = fixture();
  open.mockRejectedValueOnce(new Error('No user session'));
  open.mockRejectedValueOnce(new Error('No user session'));
  await resources.start();
  resources.track(21, 'task-a');
  resources.track(22, 'task-b');
  await resources.start();
  expect(open).toHaveBeenCalledTimes(2);
  expect(warnings).toHaveBeenCalledOnce();

  resources.track(23, 'task-c');
  await resources.start();
  expect(open).toHaveBeenCalledTimes(3);
  expect(groups.adopt).toHaveBeenCalledExactlyOnceWith(
    new Map([
      [21, 'task-a'],
      [22, 'task-b'],
      [23, 'task-c'],
    ]),
  );
});

it.each(['stop', 'refuse a process'])('opens new groups after they %s', async (failure) => {
  const { groups, open, warnings, resources } = fixture();
  await resources.start();
  if (failure === 'stop') open.mock.calls[0][0].onStop('The task scope closed.');
  else {
    groups.adopt.mockImplementationOnce(() => {
      throw new Error('EACCES');
    });
    resources.track(21, 'task-a');
  }
  expect(warnings).toHaveBeenCalledOnce();
  expect(groups.dispose).toHaveBeenCalledOnce();

  resources.track(22, 'task-b');
  await resources.start();
  expect(open).toHaveBeenCalledTimes(2);
  expect(groups.adopt.mock.lastCall?.[0].get(22)).toBe('task-b');
});

it('says which task ran out of memory', async () => {
  const { open, resources } = fixture();
  resources.onOutOfMemory = vi.fn();
  await resources.start();
  open.mock.calls[0][0].onOutOfMemory('task-a');
  expect(resources.onOutOfMemory).toHaveBeenCalledExactlyOnceWith('task-a');
});

it('closes groups that open while the app quits and starts no others', async () => {
  const { groups, open, resources } = fixture();
  const starting = resources.start();
  resources.dispose();
  await starting;
  expect(groups.dispose).toHaveBeenCalledOnce();
  expect(groups.adopt).not.toHaveBeenCalled();
  resources.track(21, 'task-a');
  await resources.start();
  expect(open).toHaveBeenCalledOnce();
});

describe('task priority', () => {
  const launch = vi.fn((..._args: Parameters<typeof spawn>) =>
    Object.assign(new EventEmitter(), { pid: 31 }),
  );
  const spawnWith = launch as unknown as typeof spawn;
  beforeEach(() => {
    launch.mockClear();
  });

  it.each(['darwin', 'win32'] as const)('is lower for each process of a task on %s', (name) => {
    onPlatform(name);
    const { resources } = fixture();
    resources.track(21, 'task-a');
    resources.track(22);
    resources.track(process.pid);
    expect(vi.mocked(setPriority).mock.calls).toEqual([
      [21, BELOW_NORMAL],
      [22, BELOW_NORMAL],
    ]);
  });

  it('is left to the task groups on Linux', () => {
    onPlatform('linux');
    fixture().resources.track(21, 'task-a');
    expect(setPriority).not.toHaveBeenCalled();
  });

  it('ignores a process that has ended before it is lowered', () => {
    onPlatform('darwin');
    vi.mocked(setPriority).mockImplementation(() => {
      throw new Error('uv_os_setpriority returned ESRCH (no such process)');
    });
    const { resources } = fixture();
    expect(() => resources.track(21, 'task-a')).not.toThrow();
    expect(setPriority).toHaveBeenCalledOnce();
  });

  it('is lower from the start on macOS for a command that forks at once', () => {
    onPlatform('darwin');
    spawnTask('/bin/sh', ['-c', 'npm test'], { cwd: '/w', forksAtOnce: true }, spawnWith);
    expect(launch).toHaveBeenCalledExactlyOnceWith(
      '/usr/bin/nice',
      ['-n', String(BELOW_NORMAL), '/bin/sh', '-c', 'npm test'],
      { cwd: '/w' },
    );
    expect(setPriority).not.toHaveBeenCalled();
  });

  it.each([
    ['win32', [[31, BELOW_NORMAL]]],
    ['linux', []],
  ] as const)('leaves the command line alone on %s', (name, lowered) => {
    onPlatform(name);
    spawnTask('/bin/sh', ['-c', 'npm test'], { forksAtOnce: true }, spawnWith);
    expect(launch).toHaveBeenCalledExactlyOnceWith('/bin/sh', ['-c', 'npm test'], {});
    expect(vi.mocked(setPriority).mock.calls).toEqual(lowered);
  });

  it('is lowered right after spawn on macOS for other commands', () => {
    onPlatform('darwin');
    spawnTask('claude', ['-p', 'hello'], {}, spawnWith);
    expect(launch).toHaveBeenCalledExactlyOnceWith('claude', ['-p', 'hello'], {});
    expect(setPriority).toHaveBeenCalledExactlyOnceWith(31, BELOW_NORMAL);
  });

  it.runIf(process.platform === 'darwin')(
    'is lower on macOS for what a shell forks first',
    async () => {
      // The forked `sh` reports the niceness it took from the shell as it forked.
      const script = "/bin/sh -c 'exec /bin/ps -o nice= -p $$' & wait";
      const child = spawnTask('/bin/sh', ['-c', script], {
        stdio: ['ignore', 'pipe', 'inherit'],
        forksAtOnce: true,
      });
      let output = '';
      child.stdout?.on('data', (data: Buffer) => (output += data));
      await once(child, 'close');
      // 20 is the highest niceness macOS has.
      expect(Number(output)).toBe(Math.min(getPriority() + BELOW_NORMAL, 20));
    },
  );
});
