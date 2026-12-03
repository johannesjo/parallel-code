import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { VoiceStatus } from '../../../electron/shared/voice';
import { setStore, store } from '../../store/core';
import { VoiceSettings } from './VoiceSettings';

const api = vi.hoisted(() => ({
  voiceStatus: vi.fn(),
  downloadVoice: vi.fn(),
  cancelVoiceDownload: vi.fn(async (): Promise<void> => undefined),
  removeVoice: vi.fn(async (): Promise<void> => undefined),
}));
vi.mock('../../voice/voice-api', () => api);

const TOTAL = 160_000_000;
const status = (state: VoiceStatus['state'], downloadedBytes = 0): VoiceStatus => ({
  state,
  downloadedBytes,
  totalBytes: TOTAL,
});

let dispose: (() => void) | undefined;
let onDisk: VoiceStatus;

function mount(): HTMLElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  dispose = render(() => <VoiceSettings />, host);
  return host;
}

function button(host: HTMLElement, label: string): HTMLButtonElement {
  const found = [...host.querySelectorAll('button')].find((b) => b.textContent === label);
  if (!found) throw new Error(`Missing ${label} button in: ${host.textContent ?? ''}`);
  return found;
}

beforeEach(() => {
  onDisk = status('missing');
  api.voiceStatus.mockImplementation(async () => onDisk);
  setStore('voiceToursEnabled', true);
  setStore('voiceSpeed', 1);
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

it('offers nothing to manage while voice tours are off and the voice was never downloaded', async () => {
  setStore('voiceToursEnabled', false);
  const host = mount();
  await vi.waitFor(() => expect(api.voiceStatus).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(host.textContent).toContain('Voice tours');
  expect(host.querySelector('button')).toBeNull();
  expect(host.querySelector('select')).toBeNull();
});

it('downloads the voice with visible progress, then offers to remove it', async () => {
  let report: (bytes: number) => void = () => undefined;
  let finish: () => void = () => undefined;
  api.downloadVoice.mockImplementation(
    (onProgress: (bytes: number) => void) =>
      new Promise<void>((resolve) => {
        report = onProgress;
        finish = resolve;
      }),
  );
  const host = mount();
  await vi.waitFor(() => expect(host.textContent).toContain('Needs a one-time download (160 MB)'));

  button(host, 'Download').click();
  report(40_000_000);
  await vi.waitFor(() => expect(host.textContent).toContain('Downloading the voice… 40 of 160 MB'));
  expect(button(host, 'Cancel')).toBeTruthy();

  onDisk = status('ready', TOTAL);
  finish();
  await vi.waitFor(() => expect(host.textContent).toContain('Voice on this computer (160 MB)'));
  expect(button(host, 'Remove')).toBeTruthy();
});

it('says a download failed and offers to try again', async () => {
  api.downloadVoice.mockRejectedValueOnce(new Error('offline'));
  const host = mount();
  await vi.waitFor(() => button(host, 'Download'));
  button(host, 'Download').click();
  await vi.waitFor(() =>
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('The download failed.'),
  );
  expect(button(host, 'Retry')).toBeTruthy();
});

it('cancels a download without calling it a failure', async () => {
  api.downloadVoice.mockImplementation(
    () =>
      new Promise<void>((_resolve, reject) => {
        api.cancelVoiceDownload.mockImplementationOnce(async () => reject(new Error('aborted')));
      }),
  );
  const host = mount();
  await vi.waitFor(() => button(host, 'Download'));
  button(host, 'Download').click();
  await vi.waitFor(() => button(host, 'Cancel'));
  button(host, 'Cancel').click();
  await vi.waitFor(() => expect(button(host, 'Download')).toBeTruthy());
  expect(api.cancelVoiceDownload).toHaveBeenCalled();
  expect(host.textContent).not.toContain('The download failed.');
});

it('removes the voice and offers the download again', async () => {
  onDisk = status('ready', TOTAL);
  api.removeVoice.mockImplementationOnce(async () => {
    onDisk = status('missing');
  });
  const host = mount();
  await vi.waitFor(() => button(host, 'Remove'));
  button(host, 'Remove').click();
  await vi.waitFor(() => expect(button(host, 'Download')).toBeTruthy());
  expect(api.removeVoice).toHaveBeenCalled();
});

it('keeps a downloaded voice removable after voice tours are turned off', async () => {
  setStore('voiceToursEnabled', false);
  onDisk = status('ready', TOTAL);
  const host = mount();
  await vi.waitFor(() => button(host, 'Remove'));
  expect(host.querySelector('select')).toBeNull();
});

it('sets how fast the voice speaks', async () => {
  const host = mount();
  const select = host.querySelector('select');
  if (!select) throw new Error('Missing speed select');
  expect([...select.options].map((o) => o.textContent)).toEqual(['0.8×', '1×', '1.2×', '1.5×']);
  select.value = '1.2';
  select.dispatchEvent(new Event('change'));
  expect(store.voiceSpeed).toBe(1.2);
});
