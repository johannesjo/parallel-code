import { createSignal, onCleanup } from 'solid-js';
import type { VoiceStatus } from '../../electron/shared/voice';
import { errMessage, warn } from '../lib/log';
import { cancelVoiceDownload, downloadVoice, removeVoice, voiceStatus } from './voice-api';

/** How often Settings re-reads a download started elsewhere, such as from a tour's Play. */
const POLL_MS = 1_000;

/** The voice models as Settings manages them: on this machine, downloading or missing. */
export function createVoiceModel() {
  const [status, setStatus] = createSignal<VoiceStatus | null>(null);
  const [failed, setFailed] = createSignal(false);
  // A download started here reports its own progress; one started elsewhere is polled.
  let ours = false;
  let cancelled = false;

  async function refresh(): Promise<void> {
    try {
      setStatus(await voiceStatus());
    } catch (err) {
      warn('voice', `Could not check the voice: ${errMessage(err)}`);
    }
  }

  async function download(): Promise<void> {
    const current = status();
    if (!current || current.state === 'downloading') return;
    ours = true;
    cancelled = false;
    setFailed(false);
    setStatus({ ...current, state: 'downloading', downloadedBytes: 0 });
    try {
      await downloadVoice((bytes) =>
        setStatus({ ...current, state: 'downloading', downloadedBytes: bytes }),
      );
    } catch (err) {
      if (!cancelled) {
        warn('voice', `Voice download failed: ${errMessage(err)}`);
        setFailed(true);
      }
    } finally {
      ours = false;
    }
    await refresh();
  }

  async function act(action: () => Promise<void>, what: string): Promise<void> {
    try {
      await action();
    } catch (err) {
      warn('voice', `Could not ${what}: ${errMessage(err)}`);
    }
    await refresh();
  }

  void refresh();
  const timer = setInterval(() => {
    if (!ours && status()?.state === 'downloading') void refresh();
  }, POLL_MS);
  onCleanup(() => clearInterval(timer));

  return {
    status,
    failed,
    download,
    cancel: () => {
      cancelled = true;
      return act(cancelVoiceDownload, 'cancel the voice download');
    },
    remove: () => act(removeVoice, 'remove the voice'),
  };
}
