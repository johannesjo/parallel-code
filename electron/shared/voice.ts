/** Shared between the voice engine's IPC handlers and the renderer's voice tours. */

/** Where the voice models stand on this machine. */
export type VoiceModelState = 'missing' | 'downloading' | 'ready';

export interface VoiceStatus {
  state: VoiceModelState;
  downloadedBytes: number;
  totalBytes: number;
}

/** One synthesized stretch of speech, mono. */
export interface VoiceSpeech {
  samples: Float32Array;
  sampleRate: number;
}

/** Sample rate of a question clip sent for transcription. */
export const VOICE_INPUT_SAMPLE_RATE = 16_000;

/** Longest question clip; recording stops here. */
export const VOICE_MAX_CLIP_SECONDS = 30;

/** Longest text one speak request may carry: a sentence or two of narration. */
export const VOICE_MAX_SPEAK_CHARS = 1_000;
