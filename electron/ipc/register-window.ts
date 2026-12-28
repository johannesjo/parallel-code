import { type BrowserWindow, ipcMain } from 'electron';
import { IPC } from './channels.js';

/**
 * Create a leading+trailing throttled event forwarder.
 * Fires immediately, suppresses for `intervalMs`, then fires once more
 * if events arrived during suppression (ensures the final state is always forwarded).
 */
function createThrottledForwarder(
  win: BrowserWindow,
  channel: string,
  intervalMs: number,
): () => void {
  let throttled = false;
  let pending = false;
  return () => {
    if (win.isDestroyed()) return;
    if (throttled) {
      pending = true;
      return;
    }
    throttled = true;
    win.webContents.send(channel);
    setTimeout(() => {
      throttled = false;
      if (pending) {
        pending = false;
        if (!win.isDestroyed()) win.webContents.send(channel);
      }
    }, intervalMs);
  };
}

/** Window controls, and the window events the renderer hears about. */
export function registerWindowHandlers(win: BrowserWindow): void {
  ipcMain.handle(IPC.WindowIsFocused, () => win.isFocused());
  ipcMain.handle(IPC.WindowIsMaximized, () => win.isMaximized());
  ipcMain.handle(IPC.WindowMinimize, () => win.minimize());
  ipcMain.handle(IPC.WindowToggleMaximize, () => {
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.handle(IPC.WindowClose, () => win.close());
  ipcMain.handle(IPC.WindowForceClose, () => win.destroy());
  ipcMain.handle(IPC.WindowHide, () => win.hide());
  ipcMain.handle(IPC.WindowGetPosition, () => {
    const [x, y] = win.getPosition();
    return { x, y };
  });
  ipcMain.handle(IPC.WindowGetSize, () => {
    const [width, height] = win.getSize();
    return { width, height };
  });

  // --- Forward window events to renderer ---
  win.on('focus', () => {
    if (!win.isDestroyed()) win.webContents.send(IPC.WindowFocus);
  });
  win.on('blur', () => {
    if (!win.isDestroyed()) win.webContents.send(IPC.WindowBlur);
  });
  // backgroundThrottling is off (see main.ts), which per Electron's docs also
  // affects the renderer's Page Visibility API — so forward the real signal.
  const forwardVisibility = (visible: boolean) => () => {
    if (!win.isDestroyed()) win.webContents.send(IPC.WindowVisibilityChanged, visible);
  };
  win.on('hide', forwardVisibility(false));
  win.on('minimize', forwardVisibility(false));
  win.on('show', forwardVisibility(true));
  win.on('restore', forwardVisibility(true));
  win.on('resize', createThrottledForwarder(win, IPC.WindowResized, 100));
  win.on('move', createThrottledForwarder(win, IPC.WindowMoved, 100));
  // Fallback timer that force-destroys the window if the renderer never
  // responds to a close request (e.g. it crashed). Cleared once the renderer
  // acks that it is handling the close interactively (showing a dialog), so a
  // user deliberating over that dialog isn't force-quit out from under it.
  let forceCloseTimer: ReturnType<typeof setTimeout> | undefined;
  const clearForceCloseTimer = (): void => {
    if (forceCloseTimer) {
      clearTimeout(forceCloseTimer);
      forceCloseTimer = undefined;
    }
  };
  ipcMain.handle(IPC.WindowCloseHandling, clearForceCloseTimer);

  win.on('close', (e) => {
    e.preventDefault();
    if (!win.isDestroyed()) {
      win.webContents.send(IPC.WindowCloseRequested);
      // Fallback: force-close if renderer doesn't respond within 5 seconds.
      // Cleared by WindowCloseHandling if the renderer takes over the close
      // interactively. If the renderer calls WindowForceClose first,
      // win.isDestroyed() will be true and this is a no-op.
      clearForceCloseTimer();
      forceCloseTimer = setTimeout(() => {
        if (!win.isDestroyed()) win.destroy();
      }, 5_000);
    }
  });

  win.on('closed', clearForceCloseTimer);
}
