/**
 * Main-process side of the voice engine: starts the utility process on the
 * first request, routes replies back to their callers, and stops it after a
 * quiet spell so its few hundred MB of models are freed. A crashed engine fails
 * its pending requests; the next request starts a fresh one.
 */
import type { EngineJob, EngineReply, EngineRequest } from './engine-protocol.js';
import type { VoiceSpeech } from '../shared/voice.js';

/** The parts of Electron's UtilityProcess used here, so tests can pass a fake. */
export interface EngineProcess {
  postMessage(message: EngineRequest): void;
  onMessage(listener: (reply: EngineReply) => void): void;
  onExit(listener: () => void): void;
  kill(): void;
}

export interface VoiceServiceOptions {
  start: () => EngineProcess;
  /** Stop the engine after this long without a request. */
  idleMs: number;
}

export interface VoiceService {
  speak(text: string, speed: number): Promise<VoiceSpeech>;
  transcribe(samples: Float32Array): Promise<string>;
  /** Stops the engine now, failing anything still pending; resolves once it has exited. */
  stop(): Promise<void>;
}

interface Pending {
  resolve: (reply: EngineReply) => void;
  reject: (err: Error) => void;
}

export function createVoiceService(options: VoiceServiceOptions): VoiceService {
  let engine: EngineProcess | null = null;
  // Resolves when the running engine has exited and let go of its model files.
  let engineExited: Promise<void> = Promise.resolve();
  let nextId = 1;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const pending = new Map<number, Pending>();

  function failAll(): void {
    for (const p of pending.values()) p.reject(new Error('Voice stopped'));
    pending.clear();
  }

  function running(): EngineProcess {
    if (engine) return engine;
    const started = options.start();
    let markExited: () => void = () => undefined;
    engineExited = new Promise((resolve) => (markExited = resolve));
    started.onMessage((reply) => {
      const p = pending.get(reply.id);
      pending.delete(reply.id);
      p?.resolve(reply);
    });
    started.onExit(() => {
      markExited();
      // A stale exit (from an engine already replaced) must not fail the new one's work.
      if (engine !== started) return;
      engine = null;
      failAll();
    });
    engine = started;
    return started;
  }

  function armIdleStop(): void {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (pending.size === 0) void stop();
    }, options.idleMs);
  }

  async function request(job: EngineJob): Promise<EngineReply> {
    const id = nextId++;
    const reply = new Promise<EngineReply>((resolve, reject) => {
      pending.set(id, { resolve, reject });
    });
    try {
      running().postMessage({ ...job, id });
    } catch (err) {
      pending.delete(id);
      throw err;
    }
    armIdleStop();
    const result = await reply;
    armIdleStop();
    if (!result.ok) throw new Error(result.error);
    return result;
  }

  function stop(): Promise<void> {
    clearTimeout(idleTimer);
    const current = engine;
    engine = null;
    failAll();
    if (!current) return Promise.resolve();
    current.kill();
    return engineExited;
  }

  return {
    async speak(text, speed) {
      const reply = await request({ kind: 'speak', text, speed });
      if (!('speech' in reply)) throw new Error('Voice engine sent no speech');
      return reply.speech;
    },
    async transcribe(samples) {
      const reply = await request({ kind: 'transcribe', samples });
      if (!('text' in reply)) throw new Error('Voice engine sent no text');
      return reply.text;
    },
    stop,
  };
}
