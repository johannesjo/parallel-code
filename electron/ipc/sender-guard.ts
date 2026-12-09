import type { IpcMain, IpcMainInvokeEvent, WebContents } from 'electron';

/**
 * Answer `ipcMain.handle` calls registered after this only from the app's own
 * page, the main frame of `owner`. Browser previews and screenshot windows load
 * sites and agents' dev servers in renderers of their own; a page that takes
 * over one of those must not reach the handlers that spawn agents, open files
 * or run git. Their own messages arrive on their `webContents.ipc` instead.
 */
export function acceptIpcOnlyFrom(ipcMain: IpcMain, owner: WebContents): void {
  type HandleListener = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;
  const handleProxy = ipcMain as unknown as {
    handle: (channel: string, listener: HandleListener) => void;
  };
  const original = handleProxy.handle.bind(ipcMain);
  handleProxy.handle = (channel, listener) => {
    original(channel, (event, ...args) => {
      if (event.sender !== owner || event.senderFrame !== owner.mainFrame)
        throw new Error(`${channel} is only answered for the app's own page.`);
      return listener(event, ...args);
    });
  };
}
