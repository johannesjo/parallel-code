import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { EngineReply, EngineRequest } from './engine-protocol.js';

const { createAsync } = vi.hoisted(() => ({ createAsync: vi.fn() }));
vi.mock('sherpa-onnx-node', () => ({
  default: {
    OfflineTts: { createAsync },
    OfflineRecognizer: vi.fn(),
    GenerationConfig: vi.fn(),
  },
}));

let dir: string;
let deliver: ((event: { data: EngineRequest }) => void) | undefined;
const replies: EngineReply[] = [];

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-voice-engine-'));
  fs.writeFileSync(path.join(dir, 'lexicon.txt'), 'hello || h@loU\n');
  // The engine reads its folder from its last argument and talks through parentPort.
  process.argv.push(dir);
  Object.assign(process, {
    parentPort: {
      on: (_event: 'message', listener: typeof deliver) => (deliver = listener),
      postMessage: (reply: EngineReply) => replies.push(reply),
    },
  });
  await import('./voice-engine.js');
});

afterAll(() => {
  process.argv.splice(process.argv.indexOf(dir), 1);
  Reflect.deleteProperty(process, 'parentPort');
  fs.rmSync(dir, { recursive: true, force: true });
});

async function speak(id: number): Promise<EngineReply> {
  deliver?.({ data: { id, kind: 'speak', text: 'hello', speed: 1 } });
  await vi.waitFor(() => expect(replies.some((reply) => reply.id === id)).toBe(true));
  const reply = replies.find((r) => r.id === id);
  if (!reply) throw new Error(`No reply to ${id}`);
  return reply;
}

describe('voice engine', () => {
  it('loads the voice afresh after a load that failed, rather than failing for good', async () => {
    const samples = new Float32Array([0.1, 0.2]);
    createAsync.mockRejectedValueOnce(new Error('voice.onnx is damaged')).mockResolvedValueOnce({
      generateAsync: async () => ({ samples, sampleRate: 22_050 }),
    });

    expect(await speak(1)).toMatchObject({ id: 1, ok: false, error: 'voice.onnx is damaged' });
    expect(await speak(2)).toMatchObject({ id: 2, ok: true, speech: { sampleRate: 22_050 } });
    // Loaded once it worked, and kept from then on.
    expect(await speak(3)).toMatchObject({ id: 3, ok: true });
    expect(createAsync).toHaveBeenCalledTimes(2);
  });
});
