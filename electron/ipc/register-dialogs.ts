import { type BrowserWindow, dialog, ipcMain } from 'electron';
import { IPC } from './channels.js';
import path from 'path';

/** Native message boxes and the file picker. */
export function registerDialogHandlers(win: BrowserWindow): void {
  ipcMain.handle(IPC.DialogConfirm, async (_e, args) => {
    const result = await dialog.showMessageBox(win, {
      type: args.kind === 'warning' ? 'warning' : 'question',
      title: args.title || 'Confirm',
      message: args.message,
      buttons: [args.okLabel || 'OK', args.cancelLabel || 'Cancel'],
      defaultId: 0,
      cancelId: 1,
    });
    return result.response === 0;
  });

  ipcMain.handle(IPC.DialogChoice, async (_e, args) => {
    const result = await dialog.showMessageBox(win, {
      type: args.kind === 'warning' ? 'warning' : 'question',
      title: args.title || 'Confirm',
      message: args.message,
      buttons: args.buttons,
      defaultId: args.defaultId ?? 0,
      cancelId: args.cancelId ?? args.buttons.length - 1,
    });
    return result.response;
  });

  // Since Electron 43 a dialog without defaultPath always opens in Downloads, so the
  // OS no longer restores the last-used folder; remember it ourselves.
  // shortcut: per-session only — persist it if users miss it across restarts.
  let lastDialogDir: string | undefined;
  ipcMain.handle(IPC.DialogOpen, async (_e, args) => {
    const properties: Array<'openDirectory' | 'openFile' | 'multiSelections'> = [];
    if (args?.directory) properties.push('openDirectory');
    else properties.push('openFile');
    if (args?.multiple) properties.push('multiSelections');
    // The formats the document workspace renders; see isDocument in documents/setup.ts.
    const filters = args?.documents
      ? [{ name: 'Documents', extensions: ['md', 'markdown', 'html', 'htm'] }]
      : undefined;
    const result = await dialog.showOpenDialog(win, {
      properties,
      defaultPath: lastDialogDir,
      filters,
    });
    if (result.canceled) return null;
    if (result.filePaths[0]) lastDialogDir = path.dirname(result.filePaths[0]);
    return args?.multiple ? result.filePaths : (result.filePaths[0] ?? null);
  });
}
