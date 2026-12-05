import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EngineReply, EngineRequest } from './engine-protocol.js';
import { createVoiceService, type EngineProcess } from './voice-service.js';

interface FakeEngine extends EngineProcess {
  sent: EngineRequest[];
  killed: boolean;
  reply(reply: EngineReply): void;
  crash(): void;
}

function fakeEngine(): FakeEngine {
  let onMessage: (reply: EngineReply) => void = () => undefined;
  let onExit: () => void = () => undefined;
  const engine: FakeEngine = {
    sent: [],
    killed: false,
    postMessage: (message) => engine.sent.push(message),
    onMessage: (listener) => (onMessage = listener),
    onExit: (listener) => (onExit = listener),
    kill: () => {
      engine.killed = true;
    },
    reply: (reply) => onMessage(reply),
    crash: () => onExit(),
  };
  return engine;
}

const speech = { samples: new Float32Array([0.5]), sampleRate: 22_050 };
let engines: FakeEngine[] = [];

function service() {
  return createVoiceService({
    start: () => {
      const engine = fakeEngine();
      engines.push(engine);
      return engine;
    },
    idleMs: 1_000,
  });
}

beforeEach(() => {
  engines = [];
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('createVoiceService', () => {
  it('starts the engine only when first asked', () => {
    service();
    expect(engines).toHaveLength(0);
  });

  it('hands each reply to the request it answers, in any order', async () => {
    const voice = service();
    const spoken = voice.speak('Hello.', 1);
    const heard = voice.transcribe(new Float32Array([0]));
    const [speakReq, listenReq] = engines[0].sent;
    engines[0].reply({ id: listenReq.id, ok: true, text: 'what is this' });
    engines[0].reply({ id: speakReq.id, ok: true, speech });
    expect(await heard).toBe('what is this');
    expect(await spoken).toEqual(speech);
    expect(engines).toHaveLength(1);
  });

  it('turns an engine error into a rejected request', async () => {
    const voice = service();
    const spoken = voice.speak('Hello.', 1);
    engines[0].reply({ id: engines[0].sent[0].id, ok: false, error: 'model missing' });
    await expect(spoken).rejects.toThrow('model missing');
  });

  it('fails pending work when the engine crashes, and starts a fresh one next time', async () => {
    const voice = service();
    const spoken = voice.speak('Hello.', 1);
    engines[0].crash();
    await expect(spoken).rejects.toThrow('Voice stopped');
    const again = voice.speak('Hello.', 1);
    expect(engines).toHaveLength(2);
    engines[1].reply({ id: engines[1].sent[0].id, ok: true, speech });
    expect(await again).toEqual(speech);
  });

  it('stops the engine after a quiet spell', async () => {
    const voice = service();
    const spoken = voice.speak('Hello.', 1);
    engines[0].reply({ id: engines[0].sent[0].id, ok: true, speech });
    await spoken;
    vi.advanceTimersByTime(999);
    expect(engines[0].killed).toBe(false);
    vi.advanceTimersByTime(1);
    expect(engines[0].killed).toBe(true);
  });

  it('keeps a busy engine running past the quiet spell', () => {
    const voice = service();
    void voice.speak('A long passage.', 1);
    vi.advanceTimersByTime(5_000);
    expect(engines[0].killed).toBe(false);
  });

  it('fails pending work when stopped', async () => {
    const voice = service();
    const spoken = voice.speak('Hello.', 1);
    voice.stop();
    await expect(spoken).rejects.toThrow('Voice stopped');
    expect(engines[0].killed).toBe(true);
  });

  it('finishes stopping only once the engine has exited, so its open files can be removed', async () => {
    const voice = service();
    voice.speak('Hello.', 1).catch(() => undefined);
    let stopped = false;
    const done = voice.stop().then(() => (stopped = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(stopped).toBe(false);
    engines[0].crash();
    await done;
    expect(stopped).toBe(true);
  });

  it('finishes stopping at once when no engine is running', async () => {
    await expect(service().stop()).resolves.toBeUndefined();
  });
});
