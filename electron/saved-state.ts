// What happens at startup when the saved state cannot simply be opened. Told in native
// dialogs: the question comes before there is a window, and an app that came up empty
// instead would look like lost work, and would save that over it.

import { dialog, shell, type BrowserWindow } from 'electron';
import {
  openAppState,
  setAsideState,
  type OpenedAppState,
  type RestoredState,
} from './ipc/persistence.js';
import { errMessage } from './log.js';

/**
 * Opens the saved state, which nothing may read or save before. When neither it nor any
 * backup can be read, asks what to do about it. Null when the user would rather quit.
 */
export async function openSavedState(): Promise<Exclude<
  OpenedAppState,
  { unreadable: unknown[] }
> | null> {
  let notRenamed = '';
  for (;;) {
    const opened = openAppState();
    if (!opened.unreadable) return opened;
    const { response } = await dialog.showMessageBox({
      type: 'error',
      title: 'Parallel Code',
      message: 'Your projects and tasks cannot be opened',
      detail: [
        'Neither the file they are saved in nor a backup of it can be opened. Your repositories and worktrees are not affected.',
        ...opened.unreadable.map(({ file, reason }) => `${file}\n${reason}`),
        'If you start without them, these files are renamed and kept.',
        notRenamed,
      ]
        .filter(Boolean)
        .join('\n\n'),
      buttons: ['Try again', 'Start without them', 'Quit'],
      defaultId: 0,
      cancelId: 2,
    });
    if (response === 2) return null;
    notRenamed = '';
    if (response !== 1) continue;
    try {
      setAsideState(opened.unreadable);
    } catch (err) {
      notRenamed = `They could not be renamed: ${errMessage(err)}`;
    }
  }
}

/** Tells the user that a backup was opened, so that they know what is missing and why. */
export async function reportRestoredState(
  win: BrowserWindow,
  { reason, savedAt, keptAs }: RestoredState,
): Promise<void> {
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning',
    title: 'Parallel Code',
    message: 'A backup of your projects and tasks was opened',
    detail: [
      `The newest version could not be read: ${reason}`,
      `The backup was saved ${savedAt.toLocaleString()}. What you changed after that is missing. Worktrees of newer tasks are still on disk.`,
      keptAs.length > 0 ? `Kept, in case they can be repaired:\n${keptAs.join('\n')}` : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
    buttons: keptAs.length > 0 ? ['OK', 'Show file'] : ['OK'],
    defaultId: 0,
    cancelId: 0,
  });
  if (response === 1) shell.showItemInFolder(keptAs[0]);
}
