import { describe, expect, it } from 'vitest';
import type { IpcMain, IpcMainInvokeEvent, WebContents } from 'electron';
import { acceptIpcOnlyFrom } from './sender-guard.js';

type Listener = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;

function fakeIpcMain(): { ipcMain: IpcMain; listeners: Map<string, Listener> } {
  const listeners = new Map<string, Listener>();
  const ipcMain = {
    handle: (channel: string, listener: Listener) => listeners.set(channel, listener),
  } as unknown as IpcMain;
  return { ipcMain, listeners };
}

describe('acceptIpcOnlyFrom', () => {
  const mainFrame = { name: 'app' };
  const owner = { mainFrame } as unknown as WebContents;
  const event = (sender: unknown, senderFrame: unknown) =>
    ({ sender, senderFrame }) as unknown as IpcMainInvokeEvent;

  it("answers the app's own page and nothing else", () => {
    const { ipcMain, listeners } = fakeIpcMain();
    acceptIpcOnlyFrom(ipcMain, owner);
    ipcMain.handle('spawn', (_event, arg) => `spawned ${String(arg)}`);
    const spawn = listeners.get('spawn');
    if (!spawn) throw new Error('handler was not registered');

    expect(spawn(event(owner, mainFrame), 'claude')).toBe('spawned claude');
    // A browser preview or screenshot window: another renderer altogether.
    const preview = { mainFrame: { name: 'site' } };
    expect(() => spawn(event(preview, preview.mainFrame), 'sh')).toThrow(
      "spawn is only answered for the app's own page.",
    );
    // A frame inside the app's page, such as a document's iframe.
    expect(() => spawn(event(owner, { name: 'iframe' }), 'sh')).toThrow();
    // A frame that is gone.
    expect(() => spawn(event(owner, null), 'sh')).toThrow();
  });
});
