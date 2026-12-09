import { createSignal, onCleanup } from 'solid-js';
import { VOICE_MAX_CLIP_SECONDS } from '../../electron/shared/voice';
import { errMessage, warn } from '../lib/log';
import { isMac } from '../lib/platform';
import type { VoiceLine } from './create-voice-player';
import type { Recorder } from './microphone';

/** A press shorter than this is a slip of the finger, not a question. */
const MIN_HOLD_MS = 400;
const MISSED: VoiceLine = { kind: 'message', text: "Didn't catch that" };

export interface PushToTalkOptions {
  recorder: Recorder;
  transcribe: (samples: Float32Array) => Promise<string>;
  /** Whether a question can be asked now: a card is on screen and no answer is on its way. */
  canTalk: () => boolean;
  /**
   * Called the moment the reader starts talking, so the voice falls silent;
   * false when the voice cannot listen yet, after showing why.
   */
  onPress: () => Promise<boolean>;
  onHeard: (text: string) => void;
  /** Shows a line in the balloon: listening, a slip, or a microphone problem. */
  show: (line: VoiceLine | null) => void;
  /** The key held to talk; its release is caught anywhere in the window. */
  key: string;
}

function microphoneProblem(err: unknown): string {
  const name = err instanceof DOMException ? err.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return isMac
      ? 'Microphone access is off. Turn it on in System Settings › Privacy & Security › Microphone.'
      : 'Microphone access is off.';
  }
  if (name === 'NotFoundError') return 'No microphone found.';
  return 'The microphone could not start.';
}

/**
 * Hold to ask: the microphone is on only while the key or button is held, and
 * what was said goes to the tour as a typed question would. Letting go of the
 * key anywhere, or the window losing focus, always turns the microphone off.
 */
export function createPushToTalk(options: PushToTalkOptions) {
  const [listening, setListening] = createSignal(false);
  let phase: 'idle' | 'starting' | 'recording' | 'hearing' = 'idle';
  // What the reader did while the microphone was starting or the words were being worked out.
  let wanted: 'keep' | 'release' | 'cancel' = 'keep';
  // Read through a call: the key and window handlers change it while `press` awaits.
  const intent = () => wanted;
  let startedAt = 0;
  let cap: ReturnType<typeof setTimeout> | undefined;

  /** Back to idle; `line` replaces the balloon's line unless it is left out. */
  function settle(line?: VoiceLine | null): void {
    clearTimeout(cap);
    phase = 'idle';
    wanted = 'keep';
    setListening(false);
    if (line !== undefined) options.show(line);
  }

  async function press(): Promise<void> {
    if (phase !== 'idle' || !options.canTalk()) return;
    phase = 'starting';
    setListening(true);
    if (!(await options.onPress())) return settle();
    // Let go or left the window while the voice was checked: the microphone never turns on.
    if (intent() !== 'keep') return settle(intent() === 'release' ? MISSED : null);
    options.show({ kind: 'message', text: 'Listening…' });
    try {
      await options.recorder.start();
    } catch (err) {
      return settle({ kind: 'message', text: microphoneProblem(err) });
    }
    phase = 'recording';
    if (intent() === 'cancel') return cancel();
    startedAt = Date.now();
    cap = setTimeout(() => void release(), VOICE_MAX_CLIP_SECONDS * 1_000);
    if (intent() === 'release') await release();
  }

  async function release(): Promise<void> {
    if (phase === 'starting') wanted = 'release';
    if (phase !== 'recording') return;
    clearTimeout(cap);
    if (Date.now() - startedAt < MIN_HOLD_MS) {
      options.recorder.cancel();
      return settle(MISSED);
    }
    phase = 'hearing';
    try {
      const text = (await options.transcribe(await options.recorder.stop())).trim();
      if (intent() === 'cancel') return settle(null);
      if (!text) return settle(MISSED);
      settle(null);
      options.onHeard(text);
    } catch (err) {
      warn('voice', `Could not hear the question: ${errMessage(err)}`);
      settle({ kind: 'message', text: 'Voice stopped' });
    }
  }

  /** Turns the microphone off and drops what it heard. */
  function cancel(): void {
    if (phase === 'starting' || phase === 'hearing') {
      wanted = 'cancel';
      return;
    }
    if (phase !== 'recording') return;
    options.recorder.cancel();
    settle(null);
  }

  const onKeyUp = (event: KeyboardEvent) => {
    if (event.key.toLowerCase() === options.key) void release();
  };
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', cancel);
  onCleanup(() => {
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', cancel);
    cancel();
  });

  return {
    listening,
    canTalk: options.canTalk,
    press,
    release,
    cancel,
    /** One click starts, the next sends: the way to talk without holding anything down. */
    toggle: () => (phase === 'idle' ? press() : release()),
  };
}

export type PushToTalk = ReturnType<typeof createPushToTalk>;
