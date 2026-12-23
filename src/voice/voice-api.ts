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

/** 16-bit little-endian PCM in base64: the IPC call sends JSON, so the clip travels as text. */
export function pcmBase64(samples: Float32Array): string {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  samples.forEach((sample, i) => {
    view.setInt16(i * 2, Math.round(Math.max(-1, Math.min(1, sample)) * 32_767), true);
  });
  let binary = '';
  // In slices: one call per sample is slow, one call for all overflows the argument limit.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/** Writes out what was said in a 16 kHz mono clip, on this machine. */
export function transcribeClip(samples: Float32Array): Promise<string> {
  return invoke<string>(IPC.VoiceTranscribe, { pcm: pcmBase64(samples) });
}

/** Stops a running voice download; it removes its partial file before this resolves. */
export function cancelVoiceDownload(): Promise<void> {
  return invoke(IPC.VoiceCancelDownload);
}

/** Deletes the voice models from this machine; Play offers the download again. */
export function removeVoice(): Promise<void> {
  return invoke(IPC.VoiceRemove);
}
