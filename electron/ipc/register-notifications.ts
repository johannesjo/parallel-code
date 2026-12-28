import { type BrowserWindow, ipcMain, Notification } from 'electron';
import { IPC } from './channels.js';
import { assertString, assertStringArray } from './validate.js';
import { errMessage, debug as logDebug, warn as logWarn } from '../log.js';

/** Desktop notifications. */
export function registerNotificationHandlers(win: BrowserWindow): void {
  const activeNotifications = new Set<Notification>();
  ipcMain.handle(IPC.ShowNotification, (_e, args) => {
    try {
      assertString(args.title, 'title');
      assertString(args.body, 'body');
      assertStringArray(args.taskIds, 'taskIds');
      const ctx = { title: args.title, body: args.body, taskIds: args.taskIds };
      const warnCtx = { taskIds: args.taskIds };
      logDebug('notification', 'show requested', ctx);
      if (!Notification.isSupported()) {
        logWarn('notification', 'native notifications are not supported', warnCtx);
        return { ok: false, reason: 'unsupported' };
      }
      const notification = new Notification({
        title: args.title,
        body: args.body,
      });
      activeNotifications.add(notification);
      const release = () => activeNotifications.delete(notification);
      notification.on('show', () => {
        logDebug('notification', 'show event', ctx);
      });
      notification.on('failed', (_event, error) => {
        release();
        logWarn('notification', 'show failed', { ...warnCtx, err: error });
        // Surface the failure to the renderer so the UI can inform the user.
        // NOTE: The `failed` event only fires on macOS starting in Electron 42
        // (UNNotification migration). On Electron 40 (current), this code path
        // is macOS-inert — it still fires on Windows. Once the project upgrades
        // past Electron 42, this will activate for unsigned macOS builds too.
        if (!win.isDestroyed()) {
          win.webContents.send(IPC.NotificationFailed, {
            error: typeof error === 'string' ? error : String(error),
            platform: process.platform,
          });
        }
      });
      notification.on('click', () => {
        release();
        if (!win.isDestroyed()) {
          win.show();
          win.focus();
          win.webContents.send(IPC.NotificationClicked, { taskIds: args.taskIds });
        }
      });
      notification.on('close', release);
      notification.show();
      logDebug('notification', 'show invoked', ctx);
      // On Linux, notifications may not auto-dismiss. Close after 30 seconds
      // to prevent accumulation in the notification tray.
      if (process.platform === 'linux') {
        setTimeout(() => {
          notification.close();
          release();
        }, 30_000);
      }
      return { ok: true, reason: 'show_invoked' };
    } catch (err) {
      logWarn('notification', 'show request failed', { err: errMessage(err) });
      return { ok: false, reason: 'error', err: errMessage(err) };
    }
  });
}
