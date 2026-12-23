import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IPC } from '../../../electron/ipc/channels';
import { invoke } from '../../lib/ipc';
import { setStore } from '../../store/core';
import { loadState, setKeepCommitTimes, store } from '../../store/store';
import { TaskSettings } from './TaskSettings';

vi.mock('../../lib/ipc', () => ({ invoke: vi.fn() }));

const mockInvoke = vi.mocked(invoke);
let dispose: (() => void) | undefined;

function mount(): HTMLElement {
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <TaskSettings />, host);
  return host;
}

function commitTimesRow(host: HTMLElement) {
  const row = [...host.querySelectorAll('label')].find((label) =>
    label.textContent?.startsWith('Keep original commit times when merging'),
  );
  const toggle = row?.querySelector<HTMLInputElement>('input[type="checkbox"]');
  if (!row || !toggle) throw new Error('Missing commit times switch');
  return { row, toggle };
}

beforeEach(() => {
  mockInvoke.mockResolvedValue(null);
});

afterEach(() => {
  setKeepCommitTimes(false);
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  mockInvoke.mockReset();
});

it('keeps the fields of a switched-off feature in place but disabled', () => {
  setStore({ modelTaskNames: false, finishReview: false });
  const host = mount();
  const fields = [...host.querySelectorAll('select, textarea')];
  expect(fields.length).toBeGreaterThan(3);
  expect(fields.every((field) => field.matches(':disabled, :disabled *'))).toBe(true);
  setStore({ modelTaskNames: true, finishReview: true });
  expect([...host.querySelectorAll('select, textarea')]).toEqual(fields);
  expect(fields.some((field) => field.matches(':disabled, :disabled *'))).toBe(false);
  setStore('modelTaskNames', false);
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
