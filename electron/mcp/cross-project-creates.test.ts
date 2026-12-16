import { expect, it, vi } from 'vitest';
import {
  createCrossProjectCreates,
  type CrossProjectCreateRequest,
} from './cross-project-creates.js';

function request(extra: Partial<CrossProjectCreateRequest> = {}): CrossProjectCreateRequest {
  return {
    sessionInstanceId: 'session-a',
    taskName: 'Asker',
    projectName: 'Here',
    targetProjectId: 'there',
    targetProjectName: 'There',
    newTaskName: 'Fix',
    newTaskPrompt: 'Fix it',
    everyTime: false,
    ...extra,
  };
}

function dialogs() {
  const open: Array<(allowed: boolean) => void> = [];
  const confirm = vi.fn(() => new Promise<boolean>((resolveAnswer) => open.push(resolveAnswer)));
  return { open, confirm };
}

const tick = () => new Promise((resolveTick) => setTimeout(resolveTick, 0));

it('shares one open dialog among concurrent requests of a session', async () => {
  const { open, confirm } = dialogs();
  const creates = createCrossProjectCreates(confirm);
  const first = creates.allowed(request());
  const second = creates.allowed(request({ newTaskName: 'Other' }));
  await tick();
  expect(confirm).toHaveBeenCalledOnce();
  open[0]?.(true);
  await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
});

it('shows one dialog at a time across sessions', async () => {
  const { open, confirm } = dialogs();
  const creates = createCrossProjectCreates(confirm);
  const a = creates.allowed(request());
  const b = creates.allowed(request({ sessionInstanceId: 'session-b' }));
  await tick();
  expect(confirm).toHaveBeenCalledOnce();
  open[0]?.(false);
  await expect(a).resolves.toBe(false);
  await tick();
  expect(confirm).toHaveBeenCalledTimes(2);
  open[1]?.(true);
  await expect(b).resolves.toBe(true);
});

it('asks a relaunched session again once the old one is forgotten', async () => {
  const confirm = vi.fn(async () => true);
  const creates = createCrossProjectCreates(confirm);
  await creates.allowed(request());
  await creates.allowed(request());
  expect(confirm).toHaveBeenCalledOnce();
  creates.forget(new Set());
  await creates.allowed(request());
  expect(confirm).toHaveBeenCalledTimes(2);
});
