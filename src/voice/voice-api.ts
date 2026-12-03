import { IPC } from '../../electron/ipc/channels';
import type { VoiceSpeech, VoiceStatus } from '../../electron/shared/voice';
import { Channel, invoke } from '../lib/ipc';

/** Whether the voice models are on this machine, downloading, or missing. */
export function voiceStatus(): Promise<VoiceStatus> {
  return invoke<VoiceStatus>(IPC.VoiceStatus);
}

/** Downloads the voice models; `onProgress` gets the bytes received so far. */
export async function downloadVoice(onProgress: (bytes: number) => void): Promise<void> {
  const channel = new Channel<number>();
  channel.onmessage = onProgress;
  try {
    await invoke(IPC.VoiceDownload, { onProgress: channel });
  } finally {
    channel.dispose();
  }
}

/** Voices one sentence or short passage on this machine. */
export function speakText(text: string, speed: number): Promise<VoiceSpeech> {
  return invoke<VoiceSpeech>(IPC.VoiceSpeak, { text, speed });
}
