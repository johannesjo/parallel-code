import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  downloadVoiceModels,
  presentVoiceBytes,
  removePartialDownloads,
  type FetchLike,
  type VoiceFile,
} from './models.js';

// sha256 of the ASCII text "hello" and "world!", from `printf hello | sha256sum`.
const HELLO: VoiceFile = {
  name: 'voice.onnx',
  url: 'https://example.test/hello',
  sha256: '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
  bytes: 5,
};
const WORLD: VoiceFile = {
  name: 'lexicon.txt',
  url: 'https://example.test/world',
  sha256: '711e9609339e92b03ddc0a211827dba421f38f9ed8b9d806e1ffdd8c15ffa03d',
  bytes: 6,
};

function serve(bodies: Record<string, string>): FetchLike {
  return (url) =>
    Promise.resolve(new Response(bodies[url] ?? '', { status: bodies[url] ? 200 : 404 }));
}

let dir = '';
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'voice-models-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function download(fetch: FetchLike, onProgress: (bytes: number) => void = () => undefined) {
  return downloadVoiceModels(dir, {
    files: [HELLO, WORLD],
    fetch,
    signal: new AbortController().signal,
    onProgress,
  });
}

describe('downloadVoiceModels', () => {
  it('puts every checked file in place and reports progress up to the total', async () => {
    const progress: number[] = [];
    await download(serve({ [HELLO.url]: 'hello', [WORLD.url]: 'world!' }), (b) => progress.push(b));
    expect(await readFile(path.join(dir, 'voice.onnx'), 'utf8')).toBe('hello');
    expect(await readFile(path.join(dir, 'lexicon.txt'), 'utf8')).toBe('world!');
    expect(progress[progress.length - 1]).toBe(11);
    expect(await presentVoiceBytes(dir, [HELLO, WORLD])).toBe(11);
  });

  it('keeps nothing of a file whose hash does not match', async () => {
    await expect(download(serve({ [HELLO.url]: 'HELLO', [WORLD.url]: 'world!' }))).rejects.toThrow(
      'failed its check',
    );
    expect(await readdir(dir)).toEqual([]);
  });

  it('keeps nothing of a file that is longer than pinned', async () => {
    await expect(download(serve({ [HELLO.url]: 'hello there' }))).rejects.toThrow('larger');
    expect(await readdir(dir)).toEqual([]);
  });

  it('keeps nothing when the server answers with an error', async () => {
    await expect(download(serve({}))).rejects.toThrow('HTTP 404');
    expect(await readdir(dir)).toEqual([]);
  });

  it('keeps nothing of a cancelled download', async () => {
    const controller = new AbortController();
    const stalled: FetchLike = () => {
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode('he'));
          controller.abort();
        },
      });
      return Promise.resolve(new Response(body));
    };
    const run = downloadVoiceModels(dir, {
      files: [HELLO],
      fetch: stalled,
      signal: controller.signal,
      onProgress: () => undefined,
    });
    await expect(run).rejects.toThrow();
    expect(await readdir(dir)).toEqual([]);
  });

  it('skips files already in place', async () => {
    await writeFile(path.join(dir, 'voice.onnx'), 'hello');
    const asked: string[] = [];
    const fetch: FetchLike = (url, init) => {
      asked.push(url);
      return serve({ [WORLD.url]: 'world!' })(url, init);
    };
    await download(fetch);
    expect(asked).toEqual([WORLD.url]);
  });
});

describe('removePartialDownloads', () => {
  it('deletes only the leftovers of an interrupted download', async () => {
    await writeFile(path.join(dir, 'voice.onnx.partial'), 'he');
    await writeFile(path.join(dir, 'lexicon.txt'), 'world!');
    await removePartialDownloads(dir);
    expect(await readdir(dir)).toEqual(['lexicon.txt']);
  });
});
