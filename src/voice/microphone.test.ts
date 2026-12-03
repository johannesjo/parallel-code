import { afterEach, expect, it, vi } from 'vitest';
import { createMicrophone } from './microphone';

const track = { stop: vi.fn() };

/** A MediaRecorder whose data arrives only when a test says something into it. */
class FakeRecorder {
  static made: FakeRecorder[] = [];
  state = 'inactive';
  mimeType = 'audio/webm';
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  constructor() {
    FakeRecorder.made.push(this);
  }
  start(): void {
    this.state = 'recording';
  }
  stop(): void {
    // As the browser does: stopping a recorder that already stopped does nothing.
    if (this.state === 'inactive') return;
    this.end();
  }
  /** Stops recording and reports it, as the browser does when the input goes away. */
  end(): void {
    this.state = 'inactive';
    queueMicrotask(() => this.onstop?.());
  }
  say(text: string): void {
    this.ondataavailable?.({ data: new Blob([text]) });
  }
}

/** What the recording handed to the decoder, as text. */
let decoded = '';

function stubAudio(recorder: unknown): void {
  vi.stubGlobal('navigator', {
    mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track] }) },
  });
  vi.stubGlobal('MediaRecorder', recorder);
  vi.stubGlobal(
    'OfflineAudioContext',
    class {
      destination = {};
      async decodeAudioData(data: ArrayBuffer) {
        decoded = new TextDecoder().decode(data);
        return { duration: 0 };
      }
      createBufferSource() {
        return { connect: () => undefined, start: () => undefined, buffer: null };
      }
      async startRendering() {
        return { getChannelData: () => new Float32Array(1) };
      }
    },
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  FakeRecorder.made = [];
  decoded = '';
});

it('turns the microphone off when recording cannot begin after access was granted', async () => {
  // `new` on a function that throws, as MediaRecorder does for a format it cannot record.
  stubAudio(function MediaRecorder() {
    throw new DOMException('No usable format', 'NotSupportedError');
  });
  await expect(createMicrophone().start()).rejects.toThrow('No usable format');
  expect(track.stop).toHaveBeenCalled();
});

it('keeps what a dropped question picked up out of the next question', async () => {
  stubAudio(FakeRecorder);
  const microphone = createMicrophone();
  await microphone.start();
  microphone.cancel();
  await microphone.start();
  const [dropped, asked] = FakeRecorder.made;
  // The dropped recording's last data arrives only after the next one began.
  dropped?.say('old ');
  asked?.say('new');
  await microphone.stop();
  expect(decoded).toBe('new');
});

it('hands over what it heard when the recording already ended on its own', async () => {
  stubAudio(FakeRecorder);
  const microphone = createMicrophone();
  await microphone.start();
  const [recorder] = FakeRecorder.made;
  recorder?.say('half a question');
  // The microphone was unplugged before the reader let go.
  recorder?.end();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await microphone.stop();
  expect(decoded).toBe('half a question');
  expect(track.stop).toHaveBeenCalled();
});
