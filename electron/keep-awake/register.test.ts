import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, args?: unknown) => unknown>(),
  ptyListeners: new Map<string, (agentId: string) => void>(),
  chatListener: { current: null as null | (() => void) },
  running: [] as { id: string; isShell?: boolean }[],
  start: vi.fn((_type: string) => 7),
  stop: vi.fn((_id: number) => undefined),
  dir: '',
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, args?: unknown) => unknown) =>
      mocks.handlers.set(channel, handler),
  },
  powerSaveBlocker: { start: mocks.start, stop: mocks.stop },
}));
vi.mock('../ipc/pty.js', () => ({
  onPtyEvent: (event: string, listener: (agentId: string) => void) => {
    mocks.ptyListeners.set(event, listener);
    return () => undefined;
  },
  listRunningAgentIds: () => mocks.running.map((agent) => agent.id),
  // Chats have no PTY metadata.
  getAgentMeta: (id: string) => {
    const agent = mocks.running.find((a) => a.id === id);
    return agent?.isShell === undefined ? null : { isShell: agent.isShell };
  },
}));
vi.mock('../chat/sessions.js', () => ({
  onAgentChatsChanged: (listener: () => void) => {
    mocks.chatListener.current = listener;
    return () => undefined;
  },
}));
vi.mock('../user-data-dir.js', () => ({ getUserDataDir: () => mocks.dir }));

async function setUp() {
  const keepAwake = await import('./register.js');
  keepAwake.registerKeepAwakeHandlers();
  await mocks.handlers.get('set_keep_awake')?.(null, { enabled: true });
  return keepAwake;
}

const flushMicrotasks = () => new Promise<void>((resolve) => queueMicrotask(resolve));

beforeEach(() => {
  vi.resetModules();
  mocks.handlers.clear();
  mocks.ptyListeners.clear();
  mocks.chatListener.current = null;
  mocks.running = [];
  mocks.start.mockClear();
  mocks.stop.mockClear();
  mocks.dir = mkdtempSync(join(tmpdir(), 'keep-awake-register-'));
});

afterEach(() => {
  rmSync(mocks.dir, { recursive: true, force: true });
});

describe('keep-awake wiring', () => {
  it('holds the blocker from agent spawn until its exit has been counted', async () => {
    await setUp();
    mocks.running = [{ id: 'a', isShell: false }];
    mocks.ptyListeners.get('spawn')?.('a');
    expect(mocks.start).toHaveBeenCalledWith('prevent-app-suspension');

    // The exit event fires while the session is still listed.
    mocks.ptyListeners.get('exit')?.('a');
    mocks.running = [];
    expect(mocks.stop).not.toHaveBeenCalled();
    await flushMicrotasks();
    expect(mocks.stop).toHaveBeenCalledWith(7);
  });

  it('ignores plain shell terminals', async () => {
    await setUp();
    mocks.running = [{ id: 'shell', isShell: true }];
    mocks.ptyListeners.get('spawn')?.('shell');
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it('counts chat agents when the chat list changes', async () => {
    await setUp();
    mocks.running = [{ id: 'chat' }];
    mocks.chatListener.current?.();
    expect(mocks.start).toHaveBeenCalledOnce();
  });

  it('follows phone access, including a change reported before registration', async () => {
    const keepAwake = await import('./register.js');
    keepAwake.setKeepAwakePhoneAccess(true);
    keepAwake.registerKeepAwakeHandlers();
    await mocks.handlers.get('set_keep_awake')?.(null, { enabled: true });
    expect(mocks.start).toHaveBeenCalledOnce();
    keepAwake.setKeepAwakePhoneAccess(false);
    expect(mocks.stop).toHaveBeenCalledOnce();
  });

  it('restores the saved setting and releases on quit', async () => {
    await setUp();
    vi.resetModules();
    const keepAwake = await import('./register.js');
    keepAwake.registerKeepAwakeHandlers();
    expect(mocks.handlers.get('get_keep_awake')?.(null)).toBe(true);
    keepAwake.setKeepAwakePhoneAccess(true);
    keepAwake.stopKeepAwake();
    expect(mocks.stop).toHaveBeenCalledOnce();
  });
});
