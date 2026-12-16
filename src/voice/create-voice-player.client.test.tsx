import { createRoot, createSignal } from 'solid-js';
import { describe, expect, it, vi } from 'vitest';
import type { VoiceModelState, VoiceSpeech } from '../../electron/shared/voice';
import type { TourNode } from '../lib/tour-tree';
import type { AudioOut } from './audio-out';
import { createVoicePlayer } from './create-voice-player';

const node = (id: string, say: string): TourNode => ({
  id,
  card: { label: 'L', title: `Title ${id}`, body: '', tone: 'neutral', refs: [], say },
  children: [],
});

interface Options {
  stops?: number;
  state?: VoiceModelState;
  speakFails?: boolean;
  downloadFails?: boolean;
  pauseMs?: number;
}

/** A player over a fake tour, engine and speaker; clips play until the test ends them. */
function setup(options: Options = {}) {
  const nodes = Array.from({ length: options.stops ?? 3 }, (_, i) =>
    node(`s${i}`, `Stop ${i} one. Stop ${i} two.`),
  );
  const [index, setIndex] = createSignal(0);
  const [onStop, setOnStop] = createSignal(true);
  let state = options.state ?? 'ready';
  const spoken: string[] = [];
  const played: string[] = [];
  const texts = new Map<VoiceSpeech, string>();
  let endClip: (() => void) | undefined;
  let endDownload: (() => void) | undefined;
  const out: AudioOut = {
    play: (speech) => {
      played.push(texts.get(speech) ?? '?');
      return new Promise((resolve) => (endClip = resolve));
    },
    stop: vi.fn(() => endClip?.()),
    close: vi.fn(),
  };
  const engine = {
    status: vi.fn(async () => ({ state, downloadedBytes: 0, totalBytes: 115_000_000 })),
    download: vi.fn(async (onProgress: (bytes: number) => void) => {
      onProgress(40_000_000);
      await new Promise<void>((resolve) => (endDownload = resolve));
      if (options.downloadFails) throw new Error('hash mismatch');
      state = 'ready';
    }),
    speak: vi.fn(async (text: string) => {
      if (options.speakFails) throw new Error('Voice stopped');
      spoken.push(text);
      const speech = { samples: new Float32Array(), sampleRate: 22_050 };
      texts.set(speech, text);
      return speech;
    }),
  };
  const { player, dispose } = createRoot((dispose) => ({
    dispose,
    player: createVoicePlayer({
      shown: () => nodes[index()],
      isOnStop: onStop,
      advance: () => {
        if (index() + 1 >= nodes.length) return false;
        setIndex(index() + 1);
        return true;
      },
      engine,
      out,
      speed: () => 1,
      pauseMs: options.pauseMs ?? 0,
    }),
  }));
  /** Lets the clip on show finish, as if it had played to its end. */
  const finishClip = () => {
    const end = endClip;
    endClip = undefined;
    end?.();
  };
  const finishDownload = () => endDownload?.();
  return {
    player,
    dispose,
    index,
    setIndex,
    setOnStop,
    out,
    engine,
    spoken,
    played,
    finishClip,
    finishDownload,
  };
}

describe('createVoicePlayer', () => {
  it('reads each sentence of the stop, then moves on and reads the next stop', async () => {
    const t = setup();
    t.player.toggle();
    await vi.waitFor(() => expect(t.played).toEqual(['Stop 0 one.']));
    t.finishClip();
    await vi.waitFor(() => expect(t.played).toEqual(['Stop 0 one.', 'Stop 0 two.']));
    t.finishClip();
    await vi.waitFor(() => expect(t.played.at(-1)).toBe('Stop 1 one.'));
    expect(t.index()).toBe(1);
    expect(t.player.playing()).toBe(true);
    t.dispose();
  });

  it('tells which sentence of which card it is saying', async () => {
    const t = setup();
    expect(t.player.spoken()).toBeNull();
    t.player.toggle();
    await vi.waitFor(() => expect(t.player.spoken()).toEqual({ id: 's0', text: 'Stop 0 one.' }));
    t.finishClip();
    await vi.waitFor(() => expect(t.player.spoken()).toEqual({ id: 's0', text: 'Stop 0 two.' }));
    t.player.toggle();
    expect(t.player.spoken()).toEqual({ id: 's0', text: 'Stop 0 two.' });
    t.setIndex(1);
    t.setIndex(0);
    expect(t.player.spoken()).toBeNull();
    t.dispose();
  });

  it('voices the next sentence while the current one still plays', async () => {
    const t = setup();
    t.player.toggle();
    await vi.waitFor(() => expect(t.spoken).toEqual(['Stop 0 one.', 'Stop 0 two.']));
    expect(t.played).toEqual(['Stop 0 one.']);
    t.dispose();
  });

  it('cuts off and reads on at the stop the reader moved to', async () => {
    const t = setup();
    t.player.toggle();
    await vi.waitFor(() => expect(t.played).toEqual(['Stop 0 one.']));
    t.setIndex(2);
    await vi.waitFor(() => expect(t.played).toEqual(['Stop 0 one.', 'Stop 2 one.']));
    expect(t.out.stop).toHaveBeenCalled();
    t.finishClip();
    await vi.waitFor(() => expect(t.played.at(-1)).toBe('Stop 2 two.'));
    expect(t.played).not.toContain('Stop 0 two.');
    t.dispose();
  });

  it('pauses, and plays on from the sentence it stopped at', async () => {
    const t = setup();
    t.player.toggle();
    await vi.waitFor(() => expect(t.played).toEqual(['Stop 0 one.']));
    t.finishClip();
    await vi.waitFor(() => expect(t.played.at(-1)).toBe('Stop 0 two.'));
    t.player.toggle();
    expect(t.player.playing()).toBe(false);
    expect(t.out.stop).toHaveBeenCalled();
    t.player.toggle();
    await vi.waitFor(() => expect(t.played).toEqual(['Stop 0 one.', 'Stop 0 two.', 'Stop 0 two.']));
    t.dispose();
  });

  it('plays on at the next stop when paused in the breath after a stop was read', async () => {
    const t = setup({ pauseMs: 50 });
    t.player.toggle();
    await vi.waitFor(() => expect(t.played).toEqual(['Stop 0 one.']));
    t.finishClip();
    await vi.waitFor(() => expect(t.played).toEqual(['Stop 0 one.', 'Stop 0 two.']));
    t.finishClip();
    // Past the last sentence, inside the breath before the tour moves on.
    await new Promise((resolve) => setTimeout(resolve, 0));
    t.player.toggle();
    t.player.toggle();
    await vi.waitFor(() => expect(t.played).toHaveLength(3));
    expect(t.played.at(-1)).toBe('Stop 1 one.');
    t.dispose();
  });

  it('pauses when the reader picks a passage or opens the notes', async () => {
    const t = setup();
    t.player.toggle();
    await vi.waitFor(() => expect(t.played).toEqual(['Stop 0 one.']));
    t.setOnStop(false);
    expect(t.player.playing()).toBe(false);
    expect(t.out.stop).toHaveBeenCalled();
    t.player.toggle();
    expect(t.player.playing()).toBe(false);
    t.dispose();
  });

  it('stops after the last stop and leaves the tour where it is', async () => {
    const t = setup({ stops: 1 });
    t.player.toggle();
    await vi.waitFor(() => expect(t.played).toEqual(['Stop 0 one.']));
    t.finishClip();
    await vi.waitFor(() => expect(t.played).toEqual(['Stop 0 one.', 'Stop 0 two.']));
    t.finishClip();
    await vi.waitFor(() => expect(t.player.playing()).toBe(false));
    expect(t.index()).toBe(0);
    t.dispose();
  });

  it('stops the sound and frees the speaker when the tour closes', async () => {
    const t = setup();
    t.player.toggle();
    await vi.waitFor(() => expect(t.played).toEqual(['Stop 0 one.']));
    t.dispose();
    expect(t.out.stop).toHaveBeenCalled();
    expect(t.out.close).toHaveBeenCalled();
  });

  it('offers the download first, shows its progress, then starts reading', async () => {
    const t = setup({ state: 'missing' });
    t.player.toggle();
    await vi.waitFor(() => expect(t.player.line()).toEqual({ kind: 'offer', totalBytes: 115e6 }));
    expect(t.player.playing()).toBe(false);
    const done = t.player.download(115e6);
    expect(t.player.line()).toEqual({ kind: 'downloading', bytes: 40e6, totalBytes: 115e6 });
    t.finishDownload();
    await done;
    await vi.waitFor(() => expect(t.played).toEqual(['Stop 0 one.']));
    expect(t.player.line()).toBeNull();
    t.dispose();
  });

  it('offers a retry when the download fails', async () => {
    const t = setup({ state: 'missing', downloadFails: true });
    const done = t.player.download(115e6);
    t.finishDownload();
    await done;
    expect(t.player.line()).toEqual({ kind: 'failed', totalBytes: 115e6 });
    expect(t.played).toEqual([]);
    t.dispose();
  });

  it('says the voice is still downloading when a download started elsewhere is running', async () => {
    const t = setup({ state: 'downloading' });
    t.engine.download.mockRejectedValueOnce(new Error('The voice is already downloading.'));
    await t.player.download(115e6);
    expect(t.player.line()).toEqual({ kind: 'message', text: 'The voice is still downloading.' });
    t.dispose();
  });

  it('says the voice stopped when it cannot speak, and stops playing', async () => {
    const t = setup({ speakFails: true });
    t.player.toggle();
    await vi.waitFor(() =>
      expect(t.player.line()).toEqual({ kind: 'message', text: 'Voice stopped' }),
    );
    expect(t.player.playing()).toBe(false);
    t.dispose();
  });

  it('reads the answer to a spoken question once, then waits for the reader', async () => {
    const t = setup();
    t.player.readAnswer();
    await vi.waitFor(() => expect(t.played).toEqual(['Stop 0 one.']));
    t.finishClip();
    await vi.waitFor(() => expect(t.played).toEqual(['Stop 0 one.', 'Stop 0 two.']));
    t.finishClip();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(t.index()).toBe(0);
    expect(t.played).toHaveLength(2);
    // → goes on to the next stop and reads it, as a presenter would after a question.
    t.setIndex(1);
    await vi.waitFor(() => expect(t.played.at(-1)).toBe('Stop 1 one.'));
    t.dispose();
  });

  it('says a short line while a spoken question goes out, voiced ahead and varied', async () => {
    const t = setup();
    t.player.prepareAck();
    t.player.acknowledge();
    await vi.waitFor(() => expect(t.played).toEqual(['Let me check that.']));
    expect(t.spoken.filter((text) => text === 'Let me check that.')).toHaveLength(1);
    t.finishClip();
    t.player.acknowledge();
    await vi.waitFor(() => expect(t.played.at(-1)).toBe('Good question. One moment.'));
    t.dispose();
  });

  it('offers the download before listening when the voice is not on this machine', async () => {
    const t = setup({ state: 'missing' });
    expect(await t.player.readyToListen()).toBe(false);
    expect(t.player.line()).toEqual({ kind: 'offer', totalBytes: 115e6 });
    t.dispose();
  });
});
