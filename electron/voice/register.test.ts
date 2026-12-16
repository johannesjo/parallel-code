import { EventEmitter } from 'node:events';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IPC } from '../ipc/channels.js';

type Handler = (event: unknown, args?: unknown) => unknown;
type Child = EventEmitter & {
  posted: unknown[];
  postMessage: (m: unknown) => void;
  kill: () => void;
};

const handlers = vi.hoisted(() => new Map<string, Handler>());
const children = vi.hoisted((): Child[] => []);
const models = vi.hoisted(() => ({
  downloadVoiceModels: vi.fn(),
  presentVoiceBytes: vi.fn(async () => 0),
  removePartialDownloads: vi.fn(async () => undefined),
  removeVoiceModels: vi.fn(async () => undefined),
}));

vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, fn: Handler) => handlers.set(channel, fn) },
  net: { fetch: vi.fn() },
  // An engine process that answers and exits only when a test says so.
  utilityProcess: {
    fork: () => {
      const child = Object.assign(new EventEmitter(), {
        posted: [] as unknown[],
        postMessage: (message: unknown) => child.posted.push(message),
        kill: vi.fn(),
      });
      children.push(child);
      return child;
    },
  },
}));
vi.mock('../user-data-dir.js', () => ({ getUserDataDir: () => '/user-data' }));
vi.mock('./models.js', async (original) => ({
  ...(await original<typeof import('./models.js')>()),
  ...models,
}));

const win = { isDestroyed: () => false, webContents: { send: vi.fn() } };

function call(channel: string, args?: unknown): unknown {
  const handler = handlers.get(channel);
  if (!handler) throw new Error(`${channel} not registered`);
  return handler({}, args);
}

beforeEach(async () => {
  // Fresh module state per test: no engine running, no download.
  vi.resetModules();
  handlers.clear();
  children.length = 0;
  const { registerVoiceHandlers } = await import('./register.js');
  registerVoiceHandlers(win as never);
});

afterEach(() => vi.clearAllMocks());

it('turns a question clip into the samples the listening model reads', async () => {
  // Half of full scale up, then full scale down, as 16-bit little-endian PCM.
  const pcm = Buffer.from(new Int16Array([16_384, -32_768]).buffer).toString('base64');
  const heard = call(IPC.VoiceTranscribe, { pcm });
  const [engine] = children;
  const job = engine?.posted[0] as { id: number; kind: string; samples: Float32Array };
  expect(job.kind).toBe('transcribe');
  expect([...job.samples]).toEqual([0.5, -1]);
  engine?.emit('message', { id: job.id, ok: true, text: 'Why worktrees?' });
  await expect(heard).resolves.toBe('Why worktrees?');
});

it('refuses a speed the voice cannot use before starting the engine', () => {
  expect(() => call(IPC.VoiceSpeak, { text: 'Hello.', speed: 3 })).toThrow(/speed/);
  expect(children).toHaveLength(0);
});

it('refuses a second download while one is running', async () => {
  let finish: () => void = () => undefined;
  models.downloadVoiceModels.mockReturnValueOnce(new Promise<void>((r) => (finish = r)));
  const first = call(IPC.VoiceDownload, { onProgress: { __CHANNEL_ID__: 'a' } });
  expect(() => call(IPC.VoiceDownload, { onProgress: { __CHANNEL_ID__: 'b' } })).toThrow(
    'already downloading',
  );
  finish();
  await first;
});

it('deletes the voice only once the engine has exited, so no model file is still open', async () => {
  const speaking = call(IPC.VoiceSpeak, { text: 'Hello.', speed: 1 }) as Promise<unknown>;
  const stopped = expect(speaking).rejects.toThrow();
  const [engine] = children;
  const removed = call(IPC.VoiceRemove) as Promise<void>;
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(engine?.kill).toHaveBeenCalled();
  expect(models.removeVoiceModels).not.toHaveBeenCalled();

  engine?.emit('exit', 0);
  await removed;
  expect(models.removeVoiceModels).toHaveBeenCalledWith(path.join('/user-data', 'voice'));
  await stopped;
});
