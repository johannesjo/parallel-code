import { createEffect, createSignal, on, onCleanup } from 'solid-js';
import type { VoiceSpeech, VoiceStatus } from '../../electron/shared/voice';
import { errMessage, warn } from '../lib/log';
import type { TourNode } from '../lib/tour-tree';
import type { AudioOut } from './audio-out';
import { narrationOf, sentencesOf } from './narration';

/** A short breath after each stop before the tour moves on, as a presenter would take. */
const STOP_PAUSE_MS = 1_000;

/** The on-device voice, as the player needs it. */
export interface VoiceEngine {
  status: () => Promise<VoiceStatus>;
  download: (onProgress: (bytes: number) => void) => Promise<void>;
  speak: (text: string, speed: number) => Promise<VoiceSpeech>;
}

/** The tour as the player sees it; the on-page tour keeps its own state around the controller. */
export interface VoicePlayerOptions {
  /** The card on screen. */
  shown: () => TourNode | undefined;
  /** False while a passage is picked, the notes are open or a question is on its way. */
  isOnStop: () => boolean;
  /** Moves to the next stop; false at the last one. */
  advance: () => boolean;
  engine: VoiceEngine;
  out: AudioOut;
  speed: () => number;
  pauseMs?: number;
}

/** The voice's one line in the balloon: an offer, progress or a problem. */
export type VoiceLine =
  | { kind: 'offer'; totalBytes: number }
  | { kind: 'downloading'; bytes: number; totalBytes: number }
  | { kind: 'failed'; totalBytes: number }
  | { kind: 'message'; text: string };

/** Where narration is: which card, and which of its sentences. */
interface Place {
  id: string;
  sentence: number;
}

/**
 * Narrates a tour like a presenter: reads the card on screen, pauses, moves to
 * the next stop and reads on. A newer change always wins: navigating restarts
 * at the new card, and pausing, a pick or closing stops the sound at once.
 */
export function createVoicePlayer(options: VoicePlayerOptions) {
  const [playing, setPlaying] = createSignal(false);
  const [line, setLine] = createSignal<VoiceLine | null>(null);
  // Bumped by every change; narration that finds it moved on stops where it is.
  let run = 0;
  let disposed = false;
  let position: Place | null = null;
  let resumeAt: Place | null = null;

  function halt(): void {
    run++;
    options.out.stop();
  }

  function stopPlaying(next: VoiceLine | null = null): void {
    halt();
    setPlaying(false);
    setLine(next);
  }

  /** Voices a sentence ahead of need; a stale one is never awaited, so its failure is dropped here. */
  function voiced(text: string | undefined): Promise<VoiceSpeech> | null {
    if (text === undefined) return null;
    const speech = options.engine.speak(text, options.speed());
    speech.catch(() => undefined);
    return speech;
  }

  async function narrate(token: number, node: TourNode, from: number): Promise<void> {
    const sentences = sentencesOf(narrationOf(node.card));
    let next = voiced(sentences[from]);
    for (let i = from; next; i++) {
      const speech = await next;
      if (token !== run) return;
      next = voiced(sentences[i + 1]);
      position = { id: node.id, sentence: i };
      await options.out.play(speech);
      if (token !== run) return;
    }
    position = null;
    await new Promise((resolve) => setTimeout(resolve, options.pauseMs ?? STOP_PAUSE_MS));
    if (token === run && !options.advance()) stopPlaying();
  }

  function narrateShown(): void {
    const node = options.shown();
    if (!node) return stopPlaying();
    halt();
    const token = run;
    const from = resumeAt?.id === node.id ? resumeAt.sentence : 0;
    resumeAt = null;
    narrate(token, node, from).catch((err: unknown) => {
      if (token !== run) return;
      warn('voice', `Narration stopped: ${errMessage(err)}`);
      stopPlaying({ kind: 'message', text: 'Voice stopped' });
    });
  }

  async function play(): Promise<void> {
    if (disposed || !options.isOnStop()) return;
    const token = ++run;
    setPlaying(true);
    setLine(null);
    const status = await options.engine.status().catch((err: unknown) => {
      warn('voice', `Could not check the voice: ${errMessage(err)}`);
      return null;
    });
    if (token !== run) return;
    if (status?.state === 'ready') return narrateShown();
    setPlaying(false);
    if (!status) setLine({ kind: 'message', text: 'Voice stopped' });
    else if (status.state === 'downloading')
      setLine({ kind: 'message', text: 'The voice is still downloading.' });
    else setLine({ kind: 'offer', totalBytes: status.totalBytes });
  }

  function pause(): void {
    if (!playing()) return;
    resumeAt = position;
    stopPlaying(line());
  }

  async function download(totalBytes: number): Promise<void> {
    setLine({ kind: 'downloading', bytes: 0, totalBytes });
    try {
      await options.engine.download((bytes) => setLine({ kind: 'downloading', bytes, totalBytes }));
    } catch (err) {
      warn('voice', `Voice download failed: ${errMessage(err)}`);
      setLine({ kind: 'failed', totalBytes });
      return;
    }
    setLine(null);
    void play();
  }

  createEffect(
    on(
      () => options.shown()?.id,
      () => {
        resumeAt = null;
        if (playing()) narrateShown();
      },
      { defer: true },
    ),
  );
  createEffect(
    on(
      options.isOnStop,
      (onStop) => {
        if (!onStop) pause();
      },
      { defer: true },
    ),
  );
  onCleanup(() => {
    disposed = true;
    halt();
    options.out.close();
  });

  return {
    playing,
    line,
    /** Whether Play can start now: a card is on screen and nothing else has the reader. */
    canPlay: options.isOnStop,
    toggle: () => {
      if (playing()) pause();
      else void play();
    },
    pause,
    download,
    dismiss: () => setLine(null),
  };
}

export type VoicePlayer = ReturnType<typeof createVoicePlayer>;
