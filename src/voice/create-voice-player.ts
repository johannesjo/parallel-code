import { createEffect, createSignal, on, onCleanup } from 'solid-js';
import type { VoiceSpeech, VoiceStatus } from '../../electron/shared/voice';
import { errMessage, warn } from '../lib/log';
import type { TourNode } from '../lib/tour-tree';
import type { AudioOut } from './audio-out';
import { narrationOf, sentencesOf } from './narration';

/** A short breath after each stop before the tour moves on, as a presenter would take. */
const STOP_PAUSE_MS = 1_000;
/** Said the moment a spoken question is sent, so the wait for the answer is not silent. */
const ACK_LINES = ['Let me check that.', 'Good question. One moment.', 'Let me look into that.'];

/** The on-device voice, as the player needs it. */
export interface VoiceEngine {
  status: () => Promise<VoiceStatus>;
  download: (onProgress: (bytes: number) => void) => Promise<void>;
  speak: (text: string, speed: number) => Promise<VoiceSpeech>;
}

/** The tour as the player sees it; the on-page tour keeps its own state around the controller. */
export interface VoicePlayerOptions {
  /** The card on screen, with an id that stays the same while it is. */
  shown: () => Pick<TourNode, 'id' | 'card'> | undefined;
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

/** The sentence the voice says, and the card it belongs to. */
export interface SpokenSentence {
  id: string;
  text: string;
}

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
  // Kept through a pause, so what the reader last heard stays marked on the page.
  const [spoken, setSpoken] = createSignal<SpokenSentence | null>(null);
  // Bumped by every change; narration that finds it moved on stops where it is.
  let run = 0;
  let disposed = false;
  let position: Place | null = null;
  let resumeAt: Place | null = null;
  // The answer to a spoken question: read once, then the guide waits for the reader.
  let holdAfter: string | null = null;
  let ackIndex = 0;
  const acks = new Map<string, Promise<VoiceSpeech>>();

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

  /** The next acknowledgement, voiced once and then kept, so it can start at once. */
  function nextAck(): Promise<VoiceSpeech> {
    const text = ACK_LINES[ackIndex % ACK_LINES.length];
    const kept = acks.get(text);
    if (kept) return kept;
    const speech = options.engine.speak(text, options.speed());
    acks.set(text, speech);
    speech.catch(() => acks.delete(text));
    return speech;
  }

  async function narrate(
    token: number,
    node: Pick<TourNode, 'id' | 'card'>,
    from: number,
  ): Promise<void> {
    const sentences = sentencesOf(narrationOf(node.card));
    let next = voiced(sentences[from]);
    for (let i = from; next; i++) {
      const speech = await next;
      if (token !== run) return;
      next = voiced(sentences[i + 1]);
      position = { id: node.id, sentence: i };
      setSpoken({ id: node.id, text: sentences[i] });
      await options.out.play(speech);
      if (token !== run) return;
    }
    // An answer is read once; anything else resumes past its end, so Play in the breath goes on.
    position = holdAfter === node.id ? null : { id: node.id, sentence: sentences.length };
    if (holdAfter === node.id) return;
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

  /** What stands between the reader and the voice, or null when it is ready. */
  async function voiceProblem(): Promise<VoiceLine | null> {
    const status = await options.engine.status().catch((err: unknown) => {
      warn('voice', `Could not check the voice: ${errMessage(err)}`);
      return null;
    });
    if (status?.state === 'ready') return null;
    if (!status) return { kind: 'message', text: 'Voice stopped' };
    if (status.state === 'downloading')
      return { kind: 'message', text: 'The voice is still downloading.' };
    return { kind: 'offer', totalBytes: status.totalBytes };
  }

  async function play(): Promise<void> {
    if (disposed || !options.isOnStop()) return;
    const token = ++run;
    setPlaying(true);
    setLine(null);
    const problem = await voiceProblem();
    if (token !== run) return;
    if (!problem) return narrateShown();
    setPlaying(false);
    setLine(problem);
  }

  /** Whether the voice can listen; if not, its line says why and offers the download. */
  async function readyToListen(): Promise<boolean> {
    const problem = await voiceProblem();
    if (problem) setLine(problem);
    return !problem;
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
      // One started from Settings may still be running or already done: only a missing voice failed.
      const problem = await voiceProblem();
      if (!problem) return play();
      setLine(problem.kind === 'offer' ? { kind: 'failed', totalBytes } : problem);
      return;
    }
    setLine(null);
    void play();
  }

  /** Says a short "let me check" while a spoken question goes out. */
  function acknowledge(): void {
    const speech = nextAck();
    ackIndex++;
    speech
      // eslint-disable-next-line solid/reactivity -- read once when the clip is ready; narration that started meanwhile wins
      .then((ready) => (disposed || playing() ? undefined : options.out.play(ready)))
      .catch((err: unknown) => warn('voice', `Could not voice the reply: ${errMessage(err)}`));
  }

  /** Reads the answer to a spoken question once, then waits on it: → goes on to the next stop. */
  function readAnswer(): void {
    const node = options.shown();
    if (disposed || !node) return;
    holdAfter = node.id;
    setPlaying(true);
    setLine(null);
    narrateShown();
  }

  createEffect(
    on(
      () => options.shown()?.id,
      (id) => {
        setSpoken(null);
        if (id !== holdAfter) holdAfter = null;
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
    /** The sentence playing or last played; check its card id against the card on screen. */
    spoken,
    /** Whether Play can start now: a card is on screen and nothing else has the reader. */
    canPlay: options.isOnStop,
    play: () => void play(),
    toggle: () => {
      if (playing()) pause();
      else void play();
    },
    pause,
    download,
    show: setLine,
    /** Voices the next acknowledgement ahead of need, while the reader is still talking. */
    prepareAck: () => void nextAck(),
    acknowledge,
    readAnswer,
    readyToListen,
  };
}

export type VoicePlayer = ReturnType<typeof createVoicePlayer>;
