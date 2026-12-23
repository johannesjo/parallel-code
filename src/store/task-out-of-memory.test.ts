import { afterEach, describe, expect, it, vi } from 'vitest';

import { IPC } from '../../electron/ipc/channels';
import { setStore } from './core';
import { showNotification } from './notification';
import { startTaskOutOfMemoryListener } from './task-out-of-memory';
import type { Task } from './types';

vi.mock('./notification', () => ({ showNotification: vi.fn() }));

const listeners = new Map<string, (data: unknown) => void>();
vi.stubGlobal('window', {
  electron: {
    ipcRenderer: {
      on: (channel: string, listener: (data: unknown) => void) => {
        listeners.set(channel, listener);
        return () => listeners.delete(channel);
      },
    },
  },
});

describe('a program stopped for its memory use', () => {
  afterEach(() => vi.clearAllMocks());

  it('is reported with the name of its task, until the listener stops', () => {
    setStore('tasks', 'task-1', { name: 'Speed up search' } as Task);
    const stop = startTaskOutOfMemoryListener();
    listeners.get(IPC.TaskOutOfMemory)?.('task-1');
    expect(showNotification).toHaveBeenCalledExactlyOnceWith(
      'Memory ran short, so a program in “Speed up search” was stopped.',
      { tone: 'error' },
    );
    stop();
    expect(listeners.has(IPC.TaskOutOfMemory)).toBe(false);
  });

  it('is reported without a name when it belongs to no task', () => {
    const stop = startTaskOutOfMemoryListener();
    listeners.get(IPC.TaskOutOfMemory)?.('no-task');
    expect(showNotification).toHaveBeenCalledExactlyOnceWith(
      'Memory ran short, so a program Parallel Code had started was stopped.',
      { tone: 'error' },
    );
    stop();
  });
});
