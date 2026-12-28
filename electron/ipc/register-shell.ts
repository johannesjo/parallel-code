import { ipcMain, shell } from 'electron';
import { IPC } from './channels.js';
import { editorLineArgs, spawnDetached, validateEditorCommand } from './open-file.js';
import { defaultAppTarget, editorTarget, opensAsProgram } from './open-file-guard.js';
import path from 'path';
import { assertString, expandHome, validatePath } from './validate.js';
import { errMessage, warn as logWarn } from '../log.js';
import { validateRelativePath } from './ipc-args.js';

export function validateExternalHttpUrl(rawUrl: unknown): string {
  assertString(rawUrl, 'url');
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('url must be a valid URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('url must use http or https');
  }
  return parsed.href;
}

export async function openExternalHttpUrl(
  rawUrl: unknown,
  openExternal: (url: string) => Promise<void> = shell.openExternal,
): Promise<void> {
  const url = validateExternalHttpUrl(rawUrl);
  try {
    await openExternal(url);
  } catch {
    throw new Error('Failed to open external URL');
  }
}

/** Opens files and links in other programs. */
export function registerShellHandlers(): void {
  ipcMain.handle(IPC.ShellReveal, (_e, args) => {
    assertString(args.filePath, 'filePath');
    const filePath = expandHome(args.filePath);
    validatePath(filePath, 'filePath');
    shell.showItemInFolder(filePath);
  });

  ipcMain.handle(IPC.ShellOpenFile, async (_e, args) => {
    validatePath(args.worktreePath, 'worktreePath');
    validateRelativePath(args.filePath, 'filePath');
    const absolute = path.join(args.worktreePath, args.filePath);
    // Only the configured editor can jump to a line; the OS default app cannot.
    const line = args.line;
    const jump = Number.isInteger(line) && line > 0;
    // The default app would run a script instead of showing it, so a script
    // opens in the editor even without a line, and nowhere when there is none.
    const executable = await opensAsProgram(absolute);
    if ((jump || executable) && args.editorCommand) {
      const cmd = validateEditorCommand(args.editorCommand);
      // An editor set to `open`, `xdg-open` or a shell would run it all the same.
      const target = await editorTarget(cmd, absolute);
      if ('refused' in target) return target.refused;
      try {
        await spawnDetached(cmd, jump ? editorLineArgs(cmd, target.path, line) : [target.path]);
        return '';
      } catch (err) {
        logWarn('shell', 'Editor launch failed', {
          fallback: executable ? 'none' : 'default app',
          error: errMessage(err),
        });
      }
    }
    const target = await defaultAppTarget(absolute);
    return 'refused' in target ? target.refused : shell.openPath(target.path);
  });

  ipcMain.handle(IPC.ShellOpenExternal, async (_e, args) => {
    await openExternalHttpUrl(args.url);
  });

  ipcMain.handle(IPC.ShellOpenInEditor, async (_e, args) => {
    assertString(args.worktreePath, 'worktreePath');
    const target = expandHome(args.worktreePath);
    validatePath(target, 'worktreePath');
    const cmd = validateEditorCommand(args.editorCommand);
    // A macOS app bundle is a folder, which `open` would launch.
    const opened = await editorTarget(cmd, target);
    if ('refused' in opened) throw new Error(opened.refused);
    return spawnDetached(cmd, [opened.path]);
  });
}
