import { afterEach, describe, expect, it, vi } from 'vitest';

interface Message {
  type: 'chunk' | 'error' | 'done';
  text?: string;
  exitCode?: number;
}

const channels: { onmessage: (message: Message) => void }[] = [];

vi.mock('./ipc', () => ({
  invoke: vi.fn(() => Promise.resolve()),
  Channel: class {
    onmessage: (message: Message) => void = () => undefined;
    constructor() {
      channels.push(this);
    }
    dispose(): void {}
  },
}));
vi.mock('../store/store', () => ({
  store: { askCodeProvider: 'claude', askCodeModel: 'sonnet', agentEnvFiles: {} },
}));
vi.mock('../store/project-path', () => ({
  projectIdForPath: (path: string) => (path === '/tmp' ? 'project-1' : undefined),
  taskIdForPath: () => undefined,
}));

import { invoke } from './ipc';
import { startUnderstandingRequest } from './understanding-request';

function start() {
  const handle = startUnderstandingRequest({
    prompt: 'p',
    cwd: '/tmp',
    request: 'tour',
    onElapsed: () => undefined,
    onReceiving: () => undefined,
    onProviderError: () => undefined,
  });
  const channel = channels.at(-1);
  if (!channel) throw new Error('no channel');
  return { handle, send: (message: Message) => channel.onmessage(message) };
}

afterEach(() => {
  channels.length = 0;
});

describe('startUnderstandingRequest', () => {
  it('runs with the env vars of the project the folder belongs to', () => {
    start();
    expect(invoke).toHaveBeenCalledWith(
      'ask_about_code',
      expect.objectContaining({ cwd: '/tmp', projectId: 'project-1' }),
    );
  });
});

describe('startUnderstandingRequest failures', () => {
  // The Claude CLI prints API errors and usage limits to stdout in text mode.
  it('reports what the provider printed when it fails without stderr', async () => {
    const { handle, send } = start();
    send({ type: 'chunk', text: 'Invalid API key\n' });
    send({ type: 'done', exitCode: 1 });
    await expect(handle.result).resolves.toEqual({
      status: 'failed',
      message: 'Invalid API key',
    });
  });

  it('falls back to a generic message when the provider printed nothing', async () => {
    const { handle, send } = start();
    send({ type: 'done', exitCode: 1 });
    await expect(handle.result).resolves.toEqual({
      status: 'failed',
      message: 'The tour provider failed. Try again.',
    });
  });
});

describe('a request that reads the repository', () => {
  function startReading() {
    return startUnderstandingRequest({
      prompt: 'p',
      cwd: '/tmp',
      request: 'tour',
      readsCode: true,
      onElapsed: () => undefined,
      onReceiving: () => undefined,
      onProviderError: () => undefined,
    });
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.mocked(invoke).mockClear();
  });

  it('is sent as a tour without tools unless it says so', () => {
    start();
    expect(invoke).toHaveBeenCalledWith(
      'ask_about_code',
      expect.objectContaining({ purpose: 'understand' }),
    );
  });

  it('asks the backend for the purpose that may read the worktree', () => {
    startReading();
    expect(invoke).toHaveBeenCalledWith(
      'ask_about_code',
      expect.objectContaining({ purpose: 'understand-code' }),
    );
  });

  it('gets ten minutes instead of five', async () => {
    vi.useFakeTimers();
    const plain = start().handle;
    const reading = startReading();
    let plainDone = false;
    void plain.result.then(() => (plainDone = true));
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 5000);
    expect(plainDone).toBe(true);
    await expect(plain.result).resolves.toMatchObject({
      message: expect.stringContaining('within five minutes'),
    });
    let readingDone = false;
    void reading.result.then(() => (readingDone = true));
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(readingDone).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(reading.result).resolves.toMatchObject({
      status: 'failed',
      message: expect.stringContaining('within ten minutes'),
    });
  });
});
