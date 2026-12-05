/**
 * IPC for voice tours: the model download, and speak/transcribe requests that
 * go to the voice engine. Nothing here takes a path from the renderer; the
 * voice folder is fixed under the app's user data.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ipcMain, net, utilityProcess, type BrowserWindow } from 'electron';
import { IPC } from '../ipc/channels.js';
import { assertString } from '../ipc/validate.js';
import { errMessage, warn } from '../log.js';
import { getUserDataDir } from '../user-data-dir.js';
import {
  VOICE_INPUT_SAMPLE_RATE,
  VOICE_MAX_CLIP_SECONDS,
  VOICE_MAX_SPEAK_CHARS,
  type VoiceStatus,
} from '../shared/voice.js';
import {
  VOICE_FILES,
  VOICE_TOTAL_BYTES,
  downloadVoiceModels,
  presentVoiceBytes,
  removePartialDownloads,
  removeVoiceModels,
} from './models.js';
import { createVoiceService, type EngineProcess } from './voice-service.js';
import type { EngineReply } from './engine-protocol.js';

/** Frees the engine's memory after two minutes without narration or questions. */
const IDLE_MS = 2 * 60_000;
/** Progress updates at most once per megabyte, not once per network chunk. */
const PROGRESS_STEP_BYTES = 1_000_000;
const MAX_PCM_BASE64_CHARS =
  Math.ceil((VOICE_INPUT_SAMPLE_RATE * VOICE_MAX_CLIP_SECONDS * 2) / 3) * 4;

const ENGINE_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'voice-engine.js');

const voiceDir = () => path.join(getUserDataDir(), 'voice');

function startEngine(): EngineProcess {
  const child = utilityProcess.fork(ENGINE_PATH, [voiceDir()], {
    serviceName: 'Parallel Code Voice',
  });
  return {
    postMessage: (message) => child.postMessage(message),
    onMessage: (listener) => child.on('message', (reply: EngineReply) => listener(reply)),
    onExit: (listener) =>
      child.on('exit', (code) => {
        if (code !== 0) warn('voice', 'Voice engine exited', { code });
        listener();
      }),
    kill: () => {
      child.kill();
    },
  };
}

const voice = createVoiceService({ start: startEngine, idleMs: IDLE_MS });
let download: { controller: AbortController; done: Promise<void> } | null = null;

async function voiceStatus(): Promise<VoiceStatus> {
  const downloadedBytes = await presentVoiceBytes(voiceDir(), VOICE_FILES);
  const state = download
    ? 'downloading'
    : downloadedBytes === VOICE_TOTAL_BYTES
      ? 'ready'
      : 'missing';
  return { state, downloadedBytes, totalBytes: VOICE_TOTAL_BYTES };
}

function downloadVoice(win: BrowserWindow, channelId: string): Promise<void> {
  if (download) throw new Error('The voice is already downloading');
  const controller = new AbortController();
  let lastSent = -PROGRESS_STEP_BYTES;
  const done = downloadVoiceModels(voiceDir(), {
    files: VOICE_FILES,
    fetch: (url, init) => net.fetch(url, init),
    signal: controller.signal,
    onProgress: (bytes) => {
      if (bytes - lastSent < PROGRESS_STEP_BYTES && bytes !== VOICE_TOTAL_BYTES) return;
      lastSent = bytes;
      if (!win.isDestroyed()) win.webContents.send(`channel:${channelId}`, bytes);
    },
  }).finally(() => {
    if (download?.controller === controller) download = null;
  });
  download = { controller, done };
  return done;
}

/** Cancels a running download and waits until it has cleaned up its partial file. */
async function cancelDownload(): Promise<void> {
  const running = download;
  if (!running) return;
  running.controller.abort();
  // The cancellation error belongs to the download's own caller, which reports it.
  await running.done.catch(() => undefined);
}

function assertSpeed(value: unknown): asserts value is number {
  if (typeof value !== 'number' || !(value >= 0.5 && value <= 2)) {
    throw new Error('speed must be a number from 0.5 to 2');
  }
}

/** 16-bit little-endian PCM at 16 kHz, base64 because `invoke` sends JSON. */
function decodeClip(pcm: unknown): Float32Array {
  assertString(pcm, 'pcm');
  if (pcm.length > MAX_PCM_BASE64_CHARS) throw new Error('The question is too long');
  const bytes = Buffer.from(pcm, 'base64');
  const samples = new Float32Array(Math.floor(bytes.length / 2));
  for (let i = 0; i < samples.length; i++) samples[i] = bytes.readInt16LE(i * 2) / 32_768;
  return samples;
}

export function registerVoiceHandlers(win: BrowserWindow): void {
  void removePartialDownloads(voiceDir()).catch((err: unknown) => {
    warn('voice', 'Could not clear an interrupted voice download', { err: errMessage(err) });
  });
  ipcMain.handle(IPC.VoiceStatus, () => voiceStatus());
  ipcMain.handle(IPC.VoiceDownload, (_e, args) => {
    assertString(args?.onProgress?.__CHANNEL_ID__, 'channelId');
    return downloadVoice(win, args.onProgress.__CHANNEL_ID__);
  });
  ipcMain.handle(IPC.VoiceCancelDownload, () => cancelDownload());
  ipcMain.handle(IPC.VoiceRemove, async () => {
    await cancelDownload();
    // After the exit: Windows refuses to delete model files the engine still has open.
    await voice.stop();
    await removeVoiceModels(voiceDir());
  });
  ipcMain.handle(IPC.VoiceSpeak, (_e, args) => {
    assertString(args?.text, 'text');
    if (args.text.length > VOICE_MAX_SPEAK_CHARS) throw new Error('text is too long to speak');
    assertSpeed(args.speed);
    return voice.speak(args.text, args.speed);
  });
  ipcMain.handle(IPC.VoiceTranscribe, (_e, args) => voice.transcribe(decodeClip(args?.pcm)));
}

/** Stops the engine process; called when the app quits. */
export function stopVoice(): void {
  download?.controller.abort();
  void voice.stop();
}
