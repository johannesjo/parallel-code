import { afterEach, expect, it, vi } from 'vitest';
import { TaskResources } from './controller.js';
import type { TaskGroupEvents } from './linux.js';

afterEach(() => vi.restoreAllMocks());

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
