import { createRoot } from 'solid-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPushToTalk, type PushToTalkOptions } from './create-push-to-talk';
import type { VoiceLine } from './create-voice-player';

const LISTENING = { kind: 'message', text: 'Listening…' };
const MISSED = { kind: 'message', text: "Didn't catch that" };

/** Push to talk over a fake microphone that hears whatever `transcribe` says. */
function setup(overrides: Partial<PushToTalkOptions> = {}) {
  const lines: (VoiceLine | null)[] = [];
  const heard: string[] = [];
  const recorder = {
    start: vi.fn(async () => undefined),
    stop: vi.fn(async () => new Float32Array(16_000)),
    cancel: vi.fn(),
  };
  const options: PushToTalkOptions = {
    recorder,
    transcribe: vi.fn(async () => ' Why a worktree per task? '),
    canTalk: () => true,
    onPress: vi.fn(async () => true),
    onHeard: (text) => heard.push(text),
    show: (line) => lines.push(line),
    key: 'v',
    ...overrides,
  };
  const { talk, dispose } = createRoot((dispose) => ({
    dispose,
    talk: createPushToTalk(options),
  }));
  return { talk, dispose, recorder, options, heard, line: () => lines.at(-1) };
}

/** Holds the key for `ms`, then lets go of it anywhere in the window. */
async function hold(t: ReturnType<typeof setup>, ms: number): Promise<void> {
  await t.talk.press();
  await vi.advanceTimersByTimeAsync(ms);
  window.dispatchEvent(new KeyboardEvent('keyup', { key: 'v' }));
  await vi.advanceTimersByTimeAsync(0);
}

describe('createPushToTalk', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('silences the voice and listens from the moment the key goes down', async () => {
    const t = setup();
    await t.talk.press();
    expect(t.options.onPress).toHaveBeenCalled();
    expect(t.recorder.start).toHaveBeenCalled();
    expect(t.talk.listening()).toBe(true);
    expect(t.line()).toEqual(LISTENING);
    t.dispose();
  });

  it('sends what was said when the key is let go, and turns the microphone off', async () => {
    const t = setup();
    await hold(t, 1_500);
    expect(t.heard).toEqual(['Why a worktree per task?']);
    expect(t.recorder.stop).toHaveBeenCalled();
    expect(t.talk.listening()).toBe(false);
    expect(t.line()).toBeNull();
    t.dispose();
  });

  it('sends nothing for a press too short to be a question', async () => {
    const t = setup();
    await hold(t, 200);
    expect(t.heard).toEqual([]);
    expect(t.recorder.cancel).toHaveBeenCalled();
    expect(t.options.transcribe).not.toHaveBeenCalled();
    expect(t.line()).toEqual(MISSED);
    t.dispose();
  });

  it('sends nothing when nothing was heard', async () => {
    const t = setup({ transcribe: async () => '  ' });
    await hold(t, 1_500);
    expect(t.heard).toEqual([]);
    expect(t.line()).toEqual(MISSED);
    t.dispose();
  });

  it('says where to turn the microphone on when access is off', async () => {
    const t = setup();
    t.recorder.start.mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'));
    await t.talk.press();
    expect(t.line()).toEqual({
      kind: 'message',
      text: expect.stringMatching(/^Microphone access is off\./) as unknown as string,
    });
    expect(t.talk.listening()).toBe(false);
    t.dispose();
  });

  it('says so when there is no microphone', async () => {
    const t = setup();
    t.recorder.start.mockRejectedValueOnce(new DOMException('none', 'NotFoundError'));
    await t.talk.press();
    expect(t.line()).toEqual({ kind: 'message', text: 'No microphone found.' });
    t.dispose();
  });

  it('drops the question when the window loses focus mid-sentence', async () => {
    const t = setup();
    await t.talk.press();
    await vi.advanceTimersByTimeAsync(1_000);
    window.dispatchEvent(new Event('blur'));
    expect(t.recorder.cancel).toHaveBeenCalled();
    expect(t.talk.listening()).toBe(false);
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'v' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(t.heard).toEqual([]);
    t.dispose();
  });

  it('drops the question when Escape cancels it while the words are worked out', async () => {
    let hear: (text: string) => void = () => undefined;
    const t = setup({ transcribe: () => new Promise((resolve) => (hear = resolve)) });
    await t.talk.press();
    await vi.advanceTimersByTimeAsync(1_000);
    const released = t.talk.release();
    await vi.advanceTimersByTimeAsync(0);
    t.talk.cancel();
    hear('Why?');
    await released;
    expect(t.heard).toEqual([]);
    expect(t.talk.listening()).toBe(false);
    t.dispose();
  });

  it('sends what was said when the clip reaches its 30-second limit', async () => {
    const t = setup();
    await t.talk.press();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(t.heard).toEqual(['Why a worktree per task?']);
    expect(t.talk.listening()).toBe(false);
    t.dispose();
  });

  it('turns the microphone off when the key is let go before it finished starting', async () => {
    let started: () => void = () => undefined;
    const t = setup();
    t.recorder.start.mockImplementationOnce(
      () => new Promise((resolve) => (started = () => resolve(undefined))),
    );
    const pressed = t.talk.press();
    await vi.advanceTimersByTimeAsync(0);
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'v' }));
    started();
    await pressed;
    expect(t.recorder.cancel).toHaveBeenCalled();
    expect(t.heard).toEqual([]);
    expect(t.talk.listening()).toBe(false);
    t.dispose();
  });

  it('never turns the microphone on while the voice still has to be downloaded', async () => {
    const t = setup({ onPress: async () => false });
    await t.talk.press();
    expect(t.recorder.start).not.toHaveBeenCalled();
    expect(t.talk.listening()).toBe(false);
    // The voice's own line (its download offer) stays up.
    expect(t.line()).toBeUndefined();
    t.dispose();
  });

  it('does nothing while a question cannot be asked', async () => {
    const t = setup({ canTalk: () => false });
    await t.talk.press();
    expect(t.options.onPress).not.toHaveBeenCalled();
    expect(t.recorder.start).not.toHaveBeenCalled();
    t.dispose();
  });

  it('starts with one click and sends with the next', async () => {
    const t = setup();
    await t.talk.toggle();
    expect(t.talk.listening()).toBe(true);
    await vi.advanceTimersByTimeAsync(2_000);
    await t.talk.toggle();
    expect(t.heard).toEqual(['Why a worktree per task?']);
    t.dispose();
  });

  it('turns the microphone off when the tour closes mid-question', async () => {
    const t = setup();
    await t.talk.press();
    t.dispose();
    expect(t.recorder.cancel).toHaveBeenCalled();
  });
});
