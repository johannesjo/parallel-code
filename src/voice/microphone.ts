import { VOICE_INPUT_SAMPLE_RATE } from '../../electron/shared/voice';

/** Records one spoken question at a time. */
export interface Recorder {
  /** Turns the microphone on; rejects when access is off or there is none. */
  start: () => Promise<void>;
  /** Turns the microphone off and returns what it heard as 16 kHz mono samples. */
  stop: () => Promise<Float32Array>;
  /** Turns the microphone off and drops what it heard. */
  cancel: () => void;
}

/** Decodes a recording and resamples it to 16 kHz mono, the rate the listening model expects. */
async function toListeningRate(data: ArrayBuffer): Promise<Float32Array> {
  const decoded = await new OfflineAudioContext(1, 1, VOICE_INPUT_SAMPLE_RATE).decodeAudioData(
    data,
  );
  const frames = Math.max(1, Math.ceil(decoded.duration * VOICE_INPUT_SAMPLE_RATE));
  const offline = new OfflineAudioContext(1, frames, VOICE_INPUT_SAMPLE_RATE);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start();
  return (await offline.startRendering()).getChannelData(0);
}

/**
 * The system microphone through MediaRecorder. The stream exists only while a
 * question is being recorded, so the system's microphone light goes off the
 * moment the reader lets go.
 */
export function createMicrophone(): Recorder {
  let stream: MediaStream | undefined;
  let recorder: MediaRecorder | undefined;
  let chunks: Blob[] = [];

  function release(): void {
    stream?.getTracks().forEach((track) => track.stop());
    stream = undefined;
    recorder = undefined;
  }

  return {
    start: async () => {
      const live = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
      stream = live;
      try {
        // Each recording fills its own list: a dropped one's late data cannot reach the next.
        const clip: Blob[] = [];
        const next = new MediaRecorder(live);
        next.ondataavailable = (event) => clip.push(event.data);
        next.start();
        recorder = next;
        chunks = clip;
      } catch (err) {
        // Access was granted but recording could not begin: the microphone must not stay on.
        release();
        throw err;
      }
    },
    stop: async () => {
      const active = recorder;
      if (!active) return new Float32Array();
      // A recorder whose input went away has stopped already and reports no second stop.
      if (active.state !== 'inactive') {
        const stopped = new Promise((resolve) => (active.onstop = resolve));
        active.stop();
        await stopped;
      }
      release();
      const clip = new Blob(chunks, { type: active.mimeType });
      return toListeningRate(await clip.arrayBuffer());
    },
    cancel: () => {
      if (recorder?.state === 'recording') recorder.stop();
      release();
    },
  };
}
