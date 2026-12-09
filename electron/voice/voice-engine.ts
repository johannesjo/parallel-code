/**
 * The voice engine: runs in its own utility process so inference never blocks
 * the main process, and a crash cannot take the app down. It loads the speaking
 * and listening models lazily, on their first request.
 *
 * Forked by register.ts with the voice folder as its only argument.
 */
import { readFileSync } from 'node:fs';
import sherpa from 'sherpa-onnx-node';
import type { EngineReply, EngineRequest } from './engine-protocol.js';
import { voiceFilePath } from './models.js';
import { createPronouncer } from './pronounce.js';
import { VOICE_INPUT_SAMPLE_RATE, type VoiceSpeech } from '../shared/voice.js';

interface ParentPort {
  on(event: 'message', listener: (event: { data: EngineRequest }) => void): void;
  postMessage(message: EngineReply): void;
}

/** Two threads keep narration well ahead of playback without crowding agents' CPU. */
const THREADS = 2;

const dir = process.argv[process.argv.length - 1];
const port = (process as unknown as { parentPort: ParentPort }).parentPort;

type Tts = Awaited<ReturnType<typeof sherpa.OfflineTts.createAsync>>;
type Recognizer = InstanceType<typeof sherpa.OfflineRecognizer>;

let speaker: Promise<{ tts: Tts; pronounce: (text: string) => string[] }> | null = null;
let listener: Recognizer | null = null;

function loadSpeaker() {
  speaker ??= (async () => {
    const pronounce = createPronouncer(readFileSync(voiceFilePath(dir, 'lexicon.txt'), 'utf8'));
    const tts = await sherpa.OfflineTts.createAsync({
      model: {
        vits: {
          model: voiceFilePath(dir, 'voice.onnx'),
          tokens: voiceFilePath(dir, 'voice-tokens.txt'),
        },
        numThreads: THREADS,
        provider: 'cpu',
        debug: false,
      },
      maxNumSentences: 1,
    });
    return { tts, pronounce };
  })().catch((err: unknown) => {
    // Loaded afresh on the next request: a failed load must not fail every
    // request after it, and each request keeps the engine from idling out.
    speaker = null;
    throw err;
  });
  return speaker;
}

function loadListener(): Recognizer {
  listener ??= new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: VOICE_INPUT_SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      moonshine: {
        encoder: voiceFilePath(dir, 'listen-encoder.ort'),
        mergedDecoder: voiceFilePath(dir, 'listen-decoder.ort'),
      },
      tokens: voiceFilePath(dir, 'listen-tokens.txt'),
      numThreads: THREADS,
      provider: 'cpu',
      debug: 0,
    },
  });
  return listener;
}

async function speak(text: string, speed: number): Promise<VoiceSpeech> {
  const { tts, pronounce } = await loadSpeaker();
  const sentences = pronounce(text);
  const audio = await tts.generateAsync({
    text,
    // Electron forbids buffers that point into native memory.
    enableExternalBuffer: false,
    generationConfig: new sherpa.GenerationConfig({
      sid: 0,
      speed,
      phonemeCodepoints: sentences.map((s) => [...s].map((c) => c.codePointAt(0) ?? 32)),
    }),
  });
  return { samples: audio.samples, sampleRate: audio.sampleRate };
}

function transcribe(samples: Float32Array): string {
  const recognizer = loadListener();
  const stream = recognizer.createStream();
  stream.acceptWaveform({ sampleRate: VOICE_INPUT_SAMPLE_RATE, samples });
  recognizer.decode(stream);
  return recognizer.getResult(stream).text.trim();
}

async function handle(request: EngineRequest): Promise<EngineReply> {
  try {
    if (request.kind === 'speak') {
      return { id: request.id, ok: true, speech: await speak(request.text, request.speed) };
    }
    return { id: request.id, ok: true, text: transcribe(request.samples) };
  } catch (err) {
    return { id: request.id, ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

port.on('message', (event) => {
  void handle(event.data).then((reply) => port.postMessage(reply));
});
