/**
 * The voice model files: which ones, where they come from, and getting them
 * onto disk safely. Each file is pinned by URL (a fixed revision) and SHA-256;
 * it is streamed to a `.partial` file, hashed on the way, and renamed into
 * place only when size and hash match, so a half or wrong download is never
 * loaded.
 */
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';

export interface VoiceFile {
  /** File name in the voice folder, by role, so the engine never names a model. */
  name: VoiceFileName;
  url: string;
  sha256: string;
  bytes: number;
}

export type VoiceFileName =
  | 'voice.onnx'
  | 'voice-tokens.txt'
  | 'lexicon.txt'
  | 'listen-encoder.ort'
  | 'listen-decoder.ort'
  | 'listen-tokens.txt';

const PIPER_JOE =
  'https://huggingface.co/csukuangfj/vits-piper-en_US-joe-medium/resolve/cda0697165d154bb152754dcdf4ea4ad13650e37';
const MOONSHINE_TINY =
  'https://huggingface.co/csukuangfj2/sherpa-onnx-moonshine-tiny-en-quantized-2026-02-27/resolve/d1e6c30921780b8508d04b492dfb3ce8a51605d4';

/** Piper "Joe" (CC0) speaks; Moonshine tiny (MIT) listens. See docs/voice-tours-plan.md. */
export const VOICE_FILES: readonly VoiceFile[] = [
  {
    name: 'voice.onnx',
    url: `${PIPER_JOE}/en_US-joe-medium.onnx`,
    sha256: 'c9dc0dd883bd662937e8986af97efb25636c557469bde904dc4fcc9344cd2918',
    bytes: 63_201_425,
  },
  {
    name: 'voice-tokens.txt',
    url: `${PIPER_JOE}/tokens.txt`,
    sha256: 'da19d3f9a439574f66c072baafced1d1c79f42d8c5981619ea9274a7ab0dbba5',
    bytes: 899,
  },
  {
    name: 'lexicon.txt',
    url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/lexicon-en-us.txt',
    sha256: '8b67ae549a465eee78f92ecb74644ad90c3c58ce65f19c68baf85878a10ef73a',
    bytes: 6_305_773,
  },
  {
    name: 'listen-encoder.ort',
    url: `${MOONSHINE_TINY}/encoder_model.ort`,
    sha256: '94e90a4654fc45cdfedb77c4c08e1739f48862998e58fada384b25118134f221',
    bytes: 13_281_600,
  },
  {
    name: 'listen-decoder.ort',
    url: `${MOONSHINE_TINY}/decoder_model_merged.ort`,
    sha256: 'cf524c4862d36e9e5ab032eddc73637efd822d70e868ac575cf1a46e1e4708a0',
    bytes: 30_412_256,
  },
  {
    name: 'listen-tokens.txt',
    url: `${MOONSHINE_TINY}/tokens.txt`,
    sha256: '2870d843e14c1e187bf1913a521562a63b53933814bd7f2145120468f494a049',
    bytes: 549_350,
  },
];

export const VOICE_TOTAL_BYTES = VOICE_FILES.reduce((sum, file) => sum + file.bytes, 0);

const PARTIAL = '.partial';

/** The subset of `fetch` used here; Electron's `net.fetch` in the app, a fake in tests. */
export type FetchLike = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

export interface DownloadOptions {
  files: readonly VoiceFile[];
  fetch: FetchLike;
  signal: AbortSignal;
  /** Called with the bytes on disk so far, across all files. */
  onProgress: (downloadedBytes: number) => void;
}

export function voiceFilePath(dir: string, name: VoiceFileName): string {
  return path.join(dir, name);
}

/** Bytes of the model files already in place; equals the total when all are there. */
export async function presentVoiceBytes(dir: string, files: readonly VoiceFile[]): Promise<number> {
  let present = 0;
  for (const file of files) {
    if (await hasFile(dir, file)) present += file.bytes;
  }
  return present;
}

async function hasFile(dir: string, file: VoiceFile): Promise<boolean> {
  const info = await stat(voiceFilePath(dir, file.name)).catch(() => null);
  return info?.isFile() === true && info.size === file.bytes;
}

/** Fetches every missing file. Throws on a failed or cancelled download; nothing partial stays. */
export async function downloadVoiceModels(dir: string, options: DownloadOptions): Promise<void> {
  await mkdir(dir, { recursive: true });
  let done = 0;
  for (const file of options.files) {
    if (!(await hasFile(dir, file))) {
      await downloadFile(dir, file, (bytes) => options.onProgress(done + bytes), options);
    }
    done += file.bytes;
    options.onProgress(done);
  }
}

async function downloadFile(
  dir: string,
  file: VoiceFile,
  onFileProgress: (bytes: number) => void,
  options: DownloadOptions,
): Promise<void> {
  const partial = voiceFilePath(dir, file.name) + PARTIAL;
  try {
    const response = await options.fetch(file.url, { signal: options.signal });
    if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
    const hash = createHash('sha256');
    await pipeline(
      Readable.fromWeb(response.body as NodeReadableStream<Uint8Array>),
      checkedBytes(file, hash, onFileProgress),
      createWriteStream(partial),
      { signal: options.signal },
    );
    if (hash.digest('hex') !== file.sha256) throw new Error(`${file.name} failed its check`);
    await rename(partial, voiceFilePath(dir, file.name));
  } catch (err) {
    await rm(partial, { force: true });
    throw err;
  }
}

/** Hashes and counts bytes as they pass, and stops a file that grows past its size. */
function checkedBytes(
  file: VoiceFile,
  hash: ReturnType<typeof createHash>,
  onBytes: (bytes: number) => void,
): Transform {
  let size = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      size += chunk.length;
      if (size > file.bytes) return callback(new Error(`${file.name} is larger than expected`));
      hash.update(chunk);
      onBytes(size);
      callback(null, chunk);
    },
    flush(callback) {
      callback(size === file.bytes ? null : new Error(`${file.name} is incomplete`));
    },
  });
}

/** Deletes `.partial` leftovers from a download the app quit during. */
export async function removePartialDownloads(dir: string): Promise<void> {
  const names = await readdir(dir).catch(() => [] as string[]);
  const partials = names.filter((name) => name.endsWith(PARTIAL));
  await Promise.all(partials.map((name) => rm(path.join(dir, name), { force: true })));
}

/** Deletes the voice folder and everything in it. */
export async function removeVoiceModels(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
}
