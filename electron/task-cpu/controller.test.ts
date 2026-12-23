import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { TaskCpuController } from './controller.js';

const directories: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'task-cpu-'));
  directories.push(dir);
  const file = join(dir, 'task-cpu-limit.json');
  const backend = {
    setRoots: vi.fn(),
    setPercent: vi.fn(async (_percent: number | null) => {}),
    dispose: vi.fn(),
  };
  const load = vi.fn(async (_onError: (message: string) => void) => backend);
  return { dir, file, backend, load, controller: new TaskCpuController(load) };
}

it('keeps existing roots when off and applies one saved target to changes in the live set', async () => {
  const { dir, file, backend, load, controller } = fixture();
  await controller.restore(dir);
  expect(await controller.get()).toEqual({ enabled: false, percent: 50 });
  const first = controller.track(21, 'task-a');
  const replacement = controller.track(21, 'task-a');
  const second = controller.track(22, 'task-b');
  first();
  expect(load).not.toHaveBeenCalled();

  const enabled = { enabled: true, percent: 15 };
  expect(await controller.set(enabled)).toEqual(enabled);
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(enabled);
  expect(backend.setRoots).toHaveBeenLastCalledWith(
    new Map([
      [21, 'task-a'],
      [22, 'task-b'],
    ]),
  );
  expect(backend.setPercent).toHaveBeenLastCalledWith(15);
  replacement();
  expect(backend.setRoots).toHaveBeenLastCalledWith(new Map([[22, 'task-b']]));
  second();
  expect(backend.setRoots).toHaveBeenLastCalledWith(new Map());
  await controller.set({ enabled: false, percent: 15 });
  expect(backend.setPercent).toHaveBeenLastCalledWith(null);
});

it('restores a saved budget and serializes concurrent changes before reporting the result', async () => {
  const { dir, file, backend, load, controller } = fixture();
  writeFileSync(file, JSON.stringify({ enabled: true, percent: 5 }));
  controller.track(21, 'task-a');
  const restore = controller.restore(dir);
  const first = controller.set({ enabled: true, percent: 25 });
  const last = controller.set({ enabled: true, percent: 70 });
  const result = controller.get();
  await Promise.all([restore, first, last]);
  expect(await result).toEqual({ enabled: true, percent: 70 });
  expect(backend.setPercent.mock.calls).toEqual([[5], [25], [70]]);
  expect(backend.setRoots).toHaveBeenCalledWith(new Map([[21, 'task-a']]));
  expect(load).toHaveBeenCalledOnce();
  controller.dispose();
  expect(backend.dispose).toHaveBeenCalledOnce();
});

it('rejects invalid IPC preferences before changing the OS and can replace a corrupt file', async () => {
  const { dir, file, load, controller } = fixture();
  writeFileSync(file, '{');
  await controller.restore(dir);
  expect(await controller.get()).toMatchObject({ enabled: false, error: expect.any(String) });
  for (const percent of [0, 101, 2.5, '20', NaN])
    expect(() => controller.set({ enabled: true, percent })).toThrow();
  expect(() => controller.set({ enabled: 1, percent: 50 })).toThrow();
  expect(load).not.toHaveBeenCalled();
  await controller.set({ enabled: false, percent: 20 });
  expect(await controller.get()).toEqual({ enabled: false, percent: 20 });
});

it('rolls back the running quota when saving a changed preference fails', async () => {
  const { dir, backend, controller } = fixture();
  await controller.restore(dir);
  await controller.set({ enabled: true, percent: 20 });
  rmSync(dir, { recursive: true });
  writeFileSync(dir, '');
  expect(await controller.set({ enabled: false, percent: 30 })).toMatchObject({
    enabled: true,
    percent: 20,
    error: expect.any(String),
  });
  expect(backend.setPercent.mock.calls).toEqual([[20], [null], [20]]);
});

it('replays a failed startup limit when the window opens and clears it after recovery', async () => {
  const { dir, file, backend, controller } = fixture();
  const saved = { enabled: true, percent: 3 };
  writeFileSync(file, JSON.stringify(saved));
  backend.setPercent.mockRejectedValueOnce(new Error('CPU controller unavailable'));
  await controller.restore(dir);

  const notify = vi.fn();
  controller.onFailure = notify;
  controller.notifyCurrentFailure();
  expect(notify).toHaveBeenCalledExactlyOnceWith({
    enabled: false,
    percent: 3,
    error: 'CPU controller unavailable',
  });
  await controller.set(saved);
  controller.notifyCurrentFailure();
  expect(notify).toHaveBeenCalledOnce();
});

it('reports failed activation and runtime errors and allows retry with the same live tasks', async () => {
  const { dir, backend, load, controller } = fixture();
  await controller.restore(dir);
  controller.track(21, 'task-a');
  const next = { enabled: true, percent: 20 };
  const failure = vi.fn();
  controller.onFailure = failure;
  backend.setPercent.mockRejectedValueOnce(new Error('CPU controller unavailable'));
  expect(await controller.set(next)).toEqual({
    enabled: false,
    percent: 50,
    error: 'CPU controller unavailable',
  });
  expect(backend.dispose).toHaveBeenCalledOnce();
  expect(await controller.set(next)).toEqual(next);
  load.mock.calls[1][0]('CPU helper exited');
  expect(await controller.get()).toEqual({
    enabled: false,
    percent: 20,
    error: 'CPU helper exited',
  });
  expect(failure).toHaveBeenCalledExactlyOnceWith(await controller.get());
  expect(await controller.set(next)).toEqual(next);
  expect(backend.setRoots).toHaveBeenLastCalledWith(new Map([[21, 'task-a']]));
});

it('shares the CPU between tasks without a limit and keeps sharing when a limit is turned off', async () => {
  const { dir, backend, load, controller } = fixture();
  await controller.restore(dir);
  controller.track(21, 'task-a');
  await controller.share();
  await controller.share();
  expect(load).toHaveBeenCalledOnce();
  expect(backend.setRoots).toHaveBeenLastCalledWith(new Map([[21, 'task-a']]));
  expect(backend.setPercent.mock.calls).toEqual([[null]]);
  expect(await controller.get()).toEqual({ enabled: false, percent: 50 });

  await controller.set({ enabled: true, percent: 20 });
  await controller.set({ enabled: false, percent: 20 });
  expect(load).toHaveBeenCalledOnce();
  expect(backend.setPercent.mock.calls).toEqual([[null], [20], [null]]);
  expect(backend.dispose).not.toHaveBeenCalled();
});

it('reports a limit that stopped and keeps sharing the CPU with the next task', async () => {
  const { dir, backend, load, controller } = fixture();
  await controller.restore(dir);
  controller.onFailure = vi.fn();
  await controller.share();
  await controller.set({ enabled: true, percent: 20 });
  load.mock.calls[0][0]('The task CPU scope closed.');
  const stopped = { enabled: false, percent: 20, error: 'The task CPU scope closed.' };
  const notShared = { ...stopped, sharingError: 'The task CPU scope closed.' };
  expect(await controller.get()).toEqual(notShared);
  expect(controller.onFailure).toHaveBeenCalledExactlyOnceWith(notShared);

  controller.track(21, 'task-a');
  expect(await controller.get()).toEqual(stopped);
  expect(load).toHaveBeenCalledTimes(2);
  expect(backend.setPercent.mock.calls).toEqual([[null], [20], [null]]);
});

it('keeps sharing without a limit when a new limit cannot be saved', async () => {
  const { dir, backend, controller } = fixture();
  await controller.restore(dir);
  await controller.share();
  rmSync(dir, { recursive: true });
  writeFileSync(dir, 'not a folder');
  expect(await controller.set({ enabled: true, percent: 20 })).toMatchObject({
    enabled: false,
    error: expect.any(String),
  });
  expect(backend.setPercent.mock.calls).toEqual([[null], [20], [null]]);
  expect(backend.dispose).not.toHaveBeenCalled();
});

it('says why tasks do not share the CPU and tries once more with the next tasks', async () => {
  const { dir, backend, load, controller } = fixture();
  await controller.restore(dir);
  controller.onFailure = vi.fn();
  const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const unavailable = new Error('No systemd user session');
  backend.setPercent.mockRejectedValueOnce(unavailable).mockRejectedValueOnce(unavailable);
  await controller.share();
  const notShared = { enabled: false, percent: 50, sharingError: 'No systemd user session' };
  expect(await controller.get()).toEqual(notShared);

  controller.track(21, 'task-a');
  controller.track(22, 'task-b');
  expect(await controller.get()).toEqual(notShared);
  expect(load).toHaveBeenCalledTimes(2);
  expect(backend.dispose).toHaveBeenCalledTimes(2);
  expect(warnings).toHaveBeenCalledOnce();

  controller.track(23, 'task-c');
  expect(await controller.get()).toEqual({ enabled: false, percent: 50 });
  expect(load).toHaveBeenCalledTimes(3);
  expect(backend.dispose).toHaveBeenCalledTimes(2);
  controller.notifyCurrentFailure();
  expect(controller.onFailure).not.toHaveBeenCalled();
});

it('still says that tasks do not share the CPU after a limit cannot be turned on either', async () => {
  const { dir, backend, controller } = fixture();
  await controller.restore(dir);
  backend.setPercent.mockRejectedValue(new Error('No systemd user session'));
  await controller.share();
  expect(await controller.set({ enabled: true, percent: 20 })).toEqual({
    enabled: false,
    percent: 50,
    error: 'No systemd user session',
    sharingError: 'No systemd user session',
  });
});

it('restores sharing with the next task after it stops unexpectedly', async () => {
  const { dir, backend, load, controller } = fixture();
  await controller.restore(dir);
  controller.onFailure = vi.fn();
  await controller.share();
  load.mock.calls[0][0]('The task CPU scope closed.');
  expect(await controller.get()).toEqual({
    enabled: false,
    percent: 50,
    sharingError: 'The task CPU scope closed.',
  });
  expect(controller.onFailure).not.toHaveBeenCalled();
  expect(backend.dispose).toHaveBeenCalledOnce();

  controller.track(21, 'task-a');
  expect(await controller.get()).toEqual({ enabled: false, percent: 50 });
  expect(load).toHaveBeenCalledTimes(2);
  expect(backend.setRoots).toHaveBeenLastCalledWith(new Map([[21, 'task-a']]));
});
