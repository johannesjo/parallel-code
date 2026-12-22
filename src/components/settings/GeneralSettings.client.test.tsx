import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IPC } from '../../../electron/ipc/channels';
import type { TaskCpuLimitStatus } from '../../ipc/types';
import { invoke } from '../../lib/ipc';
import { loadState, setKeepCommitTimes, store } from '../../store/store';
import { GeneralSettings } from './GeneralSettings';

const platform = vi.hoisted(() => ({ value: 'linux' }));
vi.mock('../../lib/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/platform')>()),
  get osPlatform() {
    return platform.value;
  },
}));
vi.mock('../../lib/ipc', () => ({ invoke: vi.fn() }));

const mockInvoke = vi.mocked(invoke);
let dispose: (() => void) | undefined;
let reportFailure: ((status: unknown) => void) | undefined;
const unsubscribe = vi.fn(() => {
  reportFailure = undefined;
});
const subscribe = vi.fn((_: string, listener: (status: unknown) => void) => {
  reportFailure = listener;
  return unsubscribe;
});

function mount(): HTMLElement {
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <GeneralSettings />, host);
  return host;
}

function controls(host: HTMLElement) {
  const form = host.querySelector<HTMLFormElement>('form[aria-label="Task CPU limit"]');
  const toggle = form?.querySelector<HTMLInputElement>('input[type="checkbox"]');
  const target = form?.querySelector<HTMLInputElement>('input[type="number"]');
  const apply = form?.querySelector<HTMLButtonElement>('button[type="submit"]');
  if (!form || !toggle || !target || !apply) throw new Error('Missing CPU limit controls');
  return { form, toggle, target, apply };
}

function commitTimesRow(host: HTMLElement) {
  const row = [...host.querySelectorAll('label')].find((label) =>
    label.textContent?.startsWith('Keep original commit times when merging'),
  );
  const toggle = row?.querySelector<HTMLInputElement>('input[type="checkbox"]');
  if (!row || !toggle) throw new Error('Missing commit times switch');
  return { row, toggle };
}

function edit(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

beforeEach(() => {
  platform.value = 'linux';
  vi.stubGlobal('electron', { ipcRenderer: { on: subscribe } });
  mockInvoke.mockImplementation(async (channel, args) => {
    if (channel === IPC.GetTaskCpuLimit) return { enabled: false, percent: 50 };
    if (channel === IPC.SetTaskCpuLimit) return args;
    if (channel === IPC.CheckKeepCommitTimes || channel === IPC.LoadAppState) return null;
    return 'connected';
  });
});

afterEach(() => {
  setKeepCommitTimes(false);
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  mockInvoke.mockReset();
  subscribe.mockClear();
  unsubscribe.mockClear();
});

it('shares a limit across native tasks and keeps the selected percentage when turned off', async () => {
  const host = mount();
  const { toggle, target, apply } = controls(host);
  expect(toggle.disabled).toBe(true);
  await vi.waitFor(() => expect(toggle.disabled).toBe(false));
  expect(host.textContent).toContain('All tasks together get at most this share');
  expect(host.textContent).toContain('left running before you turned this on');
  expect(toggle.checked).toBe(false);
  expect(target.value).toBe('50');
  expect(apply.disabled).toBe(true);

  toggle.click();
  edit(target, '25');
  apply.click();
  expect(mockInvoke).toHaveBeenLastCalledWith(IPC.SetTaskCpuLimit, { enabled: true, percent: 25 });
  await vi.waitFor(() => expect(toggle.disabled).toBe(false));

  edit(target, '40');
  apply.click();
  expect(mockInvoke).toHaveBeenLastCalledWith(IPC.SetTaskCpuLimit, { enabled: true, percent: 40 });
  await vi.waitFor(() => expect(toggle.disabled).toBe(false));

  toggle.click();
  apply.click();
  expect(mockInvoke).toHaveBeenLastCalledWith(IPC.SetTaskCpuLimit, { enabled: false, percent: 40 });
  await vi.waitFor(() => expect(toggle.disabled).toBe(false));
  expect(target.value).toBe('40');
});

it('blocks duplicate saves and shows the applied values and error after a failure', async () => {
  let finish: (status: TaskCpuLimitStatus) => void = () => undefined;
  mockInvoke.mockImplementation(async (channel) => {
    if (channel === IPC.GetTaskCpuLimit) return { enabled: true, percent: 50 };
    if (channel === IPC.SetTaskCpuLimit) return new Promise((resolve) => (finish = resolve));
    return 'connected';
  });
  const { form, toggle, target, apply } = controls(mount());
  await vi.waitFor(() => expect(toggle.checked).toBe(true));
  edit(target, '20');
  apply.click();
  expect(toggle.disabled).toBe(true);
  expect(target.disabled).toBe(true);
  form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true }));
  expect(mockInvoke.mock.calls.filter(([channel]) => channel === IPC.SetTaskCpuLimit)).toHaveLength(
    1,
  );

  finish({ enabled: true, percent: 50, error: 'Could not change the active limiter.' });
  await vi.waitFor(() => expect(target.disabled).toBe(false));
  expect(target.value).toBe('50');
  expect(form.querySelector('[role="alert"]')?.textContent).toBe(
    'Could not change the active limiter.',
  );
});

it('shows a runtime limiter failure and lets the user save the now-disabled preference', async () => {
  const { form, toggle, target, apply } = controls(mount());
  const error = form.querySelector('[role="alert"]');
  await vi.waitFor(() => expect(toggle.disabled).toBe(false));
  toggle.click();
  edit(target, '25');
  apply.click();
  await vi.waitFor(() => expect(toggle.disabled).toBe(false));
  expect(toggle.checked).toBe(true);
  expect(apply.disabled).toBe(true);

  expect(subscribe).toHaveBeenCalledWith(IPC.TaskCpuLimitFailed, expect.any(Function));
  reportFailure?.({ enabled: false, percent: 25, error: 'OS denied throttling a task.' });
  expect(toggle.checked).toBe(false);
  expect(target.value).toBe('25');
  expect(error?.textContent).toBe('OS denied throttling a task.');
  expect(apply.disabled).toBe(false);

  apply.click();
  expect(mockInvoke).toHaveBeenLastCalledWith(IPC.SetTaskCpuLimit, { enabled: false, percent: 25 });
  await vi.waitFor(() => expect(toggle.disabled).toBe(false));
  expect(error?.textContent).toBe('');
  expect(apply.disabled).toBe(true);
  dispose?.();
  dispose = undefined;
  expect(unsubscribe).toHaveBeenCalledOnce();
});

it('keeps a runtime failure if the earlier save response is still in flight', async () => {
  let finish: (status: TaskCpuLimitStatus) => void = () => undefined;
  mockInvoke.mockImplementation(async (channel) => {
    if (channel === IPC.GetTaskCpuLimit) return { enabled: false, percent: 50 };
    if (channel === IPC.SetTaskCpuLimit) return new Promise((resolve) => (finish = resolve));
    return 'connected';
  });
  const { form, toggle, apply } = controls(mount());
  await vi.waitFor(() => expect(toggle.disabled).toBe(false));
  toggle.click();
  apply.click();
  reportFailure?.({ enabled: false, percent: 50, error: 'OS denied throttling a task.' });
  finish({ enabled: true, percent: 50 });

  await vi.waitFor(() => expect(toggle.disabled).toBe(false));
  expect(toggle.checked).toBe(false);
  expect(form.querySelector('[role="alert"]')?.textContent).toBe('OS denied throttling a task.');
});

it('validates whole percentages and restores the previous values if IPC rejects', async () => {
  mockInvoke.mockImplementation(async (channel) => {
    if (channel === IPC.GetTaskCpuLimit) return { enabled: false, percent: 50 };
    if (channel === IPC.SetTaskCpuLimit) throw new Error('Backend unavailable');
    return 'connected';
  });
  const { form, toggle, target, apply } = controls(mount());
  await vi.waitFor(() => expect(toggle.disabled).toBe(false));
  for (const invalid of ['', '0', '101', '1.5']) {
    edit(target, invalid);
    form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true }));
  }
  expect(mockInvoke).not.toHaveBeenCalledWith(IPC.SetTaskCpuLimit, expect.anything());

  toggle.click();
  edit(target, '100');
  apply.click();
  expect(mockInvoke).toHaveBeenLastCalledWith(IPC.SetTaskCpuLimit, { enabled: true, percent: 100 });
  await vi.waitFor(() => expect(toggle.disabled).toBe(false));
  expect(toggle.checked).toBe(false);
  expect(target.value).toBe('50');
  expect(form.querySelector('[role="alert"]')?.textContent).toContain('Backend unavailable');
});

it('explains the approximate macOS target and what happens if access is denied', () => {
  platform.value = 'darwin';
  const text = mount().textContent;
  expect(text).toContain('On a Mac the limit is approximate');
  expect(text).toContain(
    'it turns itself off when macOS does not let the app slow down one of the programs.',
  );
});

it.each(['Windows', 'browser'])('does not request the setting on %s', (surface) => {
  if (surface === 'Windows') platform.value = 'win32';
  else vi.stubGlobal('electron', undefined);
  expect(mount().querySelector('[aria-label="Task CPU limit"]')).toBeNull();
  expect(mockInvoke).not.toHaveBeenCalledWith(IPC.GetTaskCpuLimit);
  expect(subscribe).not.toHaveBeenCalled();
});

it('offers to keep commit times, off by default, and names the side effect', () => {
  const { row, toggle } = commitTimesRow(mount());
  expect(toggle.checked).toBe(false);
  expect(toggle.disabled).toBe(false);
  expect(row.textContent).toContain('not strictly in order of committer date');
});

it('saves the commit times switch at once, because merges read the saved setting', async () => {
  await loadState();
  const { toggle } = commitTimesRow(mount());
  const saved = () =>
    mockInvoke.mock.calls
      .filter(([channel]) => channel === IPC.SaveAppState)
      .map(([, args]) => JSON.parse(String(args?.json)).keepCommitTimes);

  toggle.click();
  expect(store.keepCommitTimes).toBe(true);
  expect(saved()).toEqual([true]);
  toggle.click();
  expect(store.keepCommitTimes).toBe(false);
  expect(saved()).toEqual([true, false]);
});

it('says why commit times cannot be kept with an old git, and still lets it be turned off', async () => {
  const reason = 'Needs Git 2.29.2 or later; this is 2.25.1';
  mockInvoke.mockImplementation(async (channel) =>
    channel === IPC.CheckKeepCommitTimes ? reason : 'connected',
  );
  const { row, toggle } = commitTimesRow(mount());
  await vi.waitFor(() => expect(row.textContent).toContain(reason));
  expect(toggle.disabled).toBe(true);

  setKeepCommitTimes(true);
  expect(toggle.disabled).toBe(false);
});
