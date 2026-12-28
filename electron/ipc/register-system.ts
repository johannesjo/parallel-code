import { app, type BrowserWindow, ipcMain } from 'electron';
import { IPC } from './channels.js';
import { getResourceSnapshot } from './resources.js';
import { commitTimesUnsupported } from './commit-times.js';
import {
  checkForUpdates,
  downloadUpdate,
  getUpdateStatus,
  initAutoUpdater,
  quitAndInstallUpdate,
} from './updater.js';
import { getSystemMonospaceFonts } from './system-fonts.js';
import { fetchClaudeUsage, requestClaudeUsageReport } from './claude-usage.js';
import { fetchCodexUsage } from './codex-usage.js';

/** Fonts, app updates, restart and resource usage. */
export function registerSystemHandlers(win: BrowserWindow): void {
  // --- System ---
  ipcMain.handle(IPC.GetSystemFonts, () => getSystemMonospaceFonts());

  // --- Auto-update ---
  initAutoUpdater(win);
  ipcMain.handle(IPC.GetUpdateStatus, () => getUpdateStatus());
  ipcMain.handle(IPC.CheckForUpdates, () => checkForUpdates());
  ipcMain.handle(IPC.DownloadUpdate, () => downloadUpdate());
  ipcMain.handle(IPC.QuitAndInstallUpdate, () => quitAndInstallUpdate());
  // The quit still goes through the window's close prompt about running
  // terminals. shortcut: Electron cannot unregister a relaunch, so cancelling
  // that prompt, or keeping terminals in the background, leaves the next quit
  // relaunching too — clear a flag from the prompt's cancel path and relaunch
  // in `will-quit` if that surprises anyone.
  ipcMain.handle(IPC.RestartApp, () => {
    app.relaunch();
    app.quit();
  });

  ipcMain.handle(IPC.GetClaudeUsage, (_e, args: unknown) => {
    // A poll or click also asks a live chat for a new report, so usage spent
    // elsewhere shows while chats sit idle; it arrives as ClaudeUsageChanged.
    const reread =
      typeof args === 'object' && args !== null && (args as { reread?: unknown }).reread === true;
    if (!reread) requestClaudeUsageReport();
    return fetchClaudeUsage();
  });
  ipcMain.handle(IPC.GetCodexUsage, () => fetchCodexUsage());
  ipcMain.handle(IPC.GetResourceUsage, () => getResourceSnapshot());
  ipcMain.handle(IPC.CheckKeepCommitTimes, () => commitTimesUnsupported());
}
