import { afterEach, expect, it, vi } from 'vitest';
import type { BrowserWindow } from 'electron';
import os from 'os';

const updater = vi.hoisted(() => {
  const handlers = new Map<string, (info: unknown) => void>();
  return {
    on: (event: string, handler: (info: unknown) => void) => handlers.set(event, handler),
    emit: (event: string, info: unknown) => handlers.get(event)?.(info),
    quitAndInstall: vi.fn(),
  };
});
vi.mock('electron', () => ({ app: { isPackaged: true, getVersion: () => '1.0.0' } }));
vi.mock('electron-updater', () => ({ default: { autoUpdater: updater } }));

import { gitOperation } from './git-operations.js';
import {
  checkForUpdates,
  getUpdateStatus,
  initAutoUpdater,
  quitAndInstallUpdate,
} from './updater.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

// Windows builds do not update themselves.
it.skipIf(process.platform === 'win32')(
  'starts the new version only once git has undone what it was doing',
  async () => {
    vi.stubEnv('APPIMAGE', '/opt/parallel-code.AppImage');
    const window = { isDestroyed: () => false, once: vi.fn(), webContents: { send: vi.fn() } };
    initAutoUpdater(window as unknown as BrowserWindow);
    updater.emit('update-downloaded', { version: '2.0.0' });

    const steps: string[] = [];
    updater.quitAndInstall.mockImplementation(() => steps.push('new version'));
    let merging: Promise<void> | undefined;
    await new Promise<void>((begun) => {
      merging = gitOperation(os.tmpdir(), null, async (signal) => {
        begun();
        await new Promise((resolve) => signal.addEventListener('abort', resolve));
        await new Promise((resolve) => setTimeout(resolve, 50));
        steps.push('undone');
      });
    });
    const installing = quitAndInstallUpdate();
    expect(getUpdateStatus().phase).toBe('installing');
    // A second install would delete an AppImage that the first has replaced.
    await quitAndInstallUpdate();
    expect((await checkForUpdates()).phase).toBe('installing');
    await installing;
    await merging;
    expect(steps).toEqual(['undone', 'new version']);

    // The user may decide not to quit when asked about running agents.
    expect(getUpdateStatus().phase).toBe(
      process.platform === 'linux' ? 'installing' : 'downloaded',
    );
  },
);
