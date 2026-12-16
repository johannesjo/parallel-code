/** Messages between the main process and the voice engine's utility process. */
import type { VoiceSpeech } from '../shared/voice.js';

export type EngineJob =
  | { kind: 'speak'; text: string; speed: number }
  | { kind: 'transcribe'; samples: Float32Array };

export type EngineRequest = EngineJob & { id: number };

export type EngineReply =
  | { id: number; ok: true; speech: VoiceSpeech }
  | { id: number; ok: true; text: string }
  | { id: number; ok: false; error: string };
