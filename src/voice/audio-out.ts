import type { VoiceSpeech } from '../../electron/shared/voice';
import { errMessage, warn } from '../lib/log';

/** Plays voiced speech, one clip at a time. */
export interface AudioOut {
  /** Plays a clip, cutting off any clip still playing; resolves when it ends or is stopped. */
  play: (speech: VoiceSpeech) => Promise<void>;
  stop: () => void;
  /** Stops and frees the audio device. */
  close: () => void;
}

/** Audio output through WebAudio; the device opens on the first clip, not before. */
export function createAudioOut(): AudioOut {
  let context: AudioContext | undefined;
  let current: { source: AudioBufferSourceNode; ended: () => void } | undefined;

  function stop(): void {
    const playing = current;
    current = undefined;
    if (!playing) return;
    playing.source.onended = null;
    playing.source.stop();
    playing.ended();
  }

  function play(speech: VoiceSpeech): Promise<void> {
    stop();
    if (speech.samples.length === 0) return Promise.resolve();
    context ??= new AudioContext();
    const buffer = context.createBuffer(1, speech.samples.length, speech.sampleRate);
    buffer.getChannelData(0).set(speech.samples);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    return new Promise((resolve) => {
      current = { source, ended: resolve };
      source.onended = () => {
        if (current?.source === source) current = undefined;
        resolve();
      };
      source.start();
    });
  }

  return {
    play,
    stop,
    close: () => {
      stop();
      context?.close().catch((err: unknown) => {
        warn('voice', `Could not close the audio output: ${errMessage(err)}`);
      });
      context = undefined;
    },
  };
}
