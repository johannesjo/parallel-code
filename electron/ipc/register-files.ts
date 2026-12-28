import { ipcMain, shell } from 'electron';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import { IPC } from './channels.js';
import { resolveClipboardPaste } from './clipboard-paste.js';
import { imageFileExists, listSiblingImageNames, readImageDataUrl } from './image-file.js';
import { openHtmlPage } from '../html-page/register.js';
import { defaultAppTarget } from './open-file-guard.js';
import { readFileTourContext } from './understanding-context.js';
import { verifyTourCitations } from './tour-citations.js';
import { saveTourFile } from './tour-files.js';
import { readKanbanBoard, writeKanbanBoard } from './kanban.js';
import { listThinkingTours } from './thinking-tours.js';
import { getUserDataDir } from '../user-data-dir.js';
import path from 'path';
import { assertString, expandHome, validatePath } from './validate.js';

/** Strip path separators and clamp to a sane length so a renderer-supplied
 *  filename can't escape the temp dir. Falls back to a generic name when empty.
 *  Always appends a 6-char random suffix so two same-name drops landing in the
 *  same millisecond don't overwrite each other. */
function sanitizeDroppedName(name: string): string {
  const base = name
    // eslint-disable-next-line no-control-regex -- intentional NUL strip for filesystem safety
    .replace(/[\\/\x00]/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 200);
  const stamp = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  if (base) return `parallel-code-drop-${stamp}-${base}`;
  return `parallel-code-drop-${stamp}.png`;
}

/** Files the renderer reads or writes: links, images, tours, the Kanban board, pasted and dropped files. */
export function registerFileHandlers(): void {
  // --- File links ---
  ipcMain.handle(IPC.OpenPath, async (_e, args) => {
    assertString(args.filePath, 'filePath');
    const filePath = expandHome(args.filePath);
    validatePath(filePath, 'filePath');
    // The default app would run these instead of showing them.
    const target = await defaultAppTarget(filePath);
    if ('refused' in target) throw new Error(target.refused);
    return shell.openPath(target.path);
  });

  ipcMain.handle(IPC.ReadFileText, async (_e, args) => {
    assertString(args.filePath, 'filePath');
    const filePath = expandHome(args.filePath);
    validatePath(filePath, 'filePath');
    if (!/\.(md|markdown)$/i.test(filePath)) {
      throw new Error('Only Markdown files can be read');
    }
    const stat = await fs.promises.stat(filePath);
    if (stat.size > 2 * 1024 * 1024) {
      throw new Error('File too large to preview (max 2 MB)');
    }
    return fs.promises.readFile(filePath, 'utf8');
  });

  ipcMain.handle(IPC.ReadImageFile, (_e, args) => {
    assertString(args.filePath, 'filePath');
    const filePath = expandHome(args.filePath);
    validatePath(filePath, 'filePath');
    return readImageDataUrl(filePath);
  });

  ipcMain.handle(IPC.ImageFileExists, (_e, args) => {
    assertString(args.filePath, 'filePath');
    const filePath = expandHome(args.filePath);
    validatePath(filePath, 'filePath');
    return imageFileExists(filePath);
  });

  ipcMain.handle(IPC.OpenHtmlPage, (_e, args) => {
    assertString(args.filePath, 'filePath');
    const filePath = expandHome(args.filePath);
    validatePath(filePath, 'filePath');
    return openHtmlPage(filePath);
  });

  ipcMain.handle(IPC.ListSiblingImages, (_e, args) => {
    assertString(args.filePath, 'filePath');
    const filePath = expandHome(args.filePath);
    validatePath(filePath, 'filePath');
    return listSiblingImageNames(filePath);
  });

  ipcMain.handle(IPC.ReadFileTourContext, (_e, args) => {
    validatePath(args.worktreePath, 'worktreePath');
    assertString(args.filePath, 'filePath');
    return readFileTourContext(args.worktreePath, args.filePath);
  });

  ipcMain.handle(IPC.VerifyTourCitations, (_e, args) => {
    validatePath(args.worktreePath, 'worktreePath');
    return verifyTourCitations(args.worktreePath, args.citations);
  });

  ipcMain.handle(IPC.SaveTourFile, (_e, args) => {
    validatePath(args.worktreePath, 'worktreePath');
    return saveTourFile(args.worktreePath, args);
  });

  // --- Kanban board (KANBAN.md at the project root) ---
  ipcMain.handle(IPC.ReadKanbanBoard, (_e, args) => readKanbanBoard(args?.projectRoot));
  ipcMain.handle(IPC.WriteKanbanBoard, (_e, args) =>
    writeKanbanBoard(args?.projectRoot, args?.content, args?.expected),
  );

  // Tours written outside any task; they save through SaveTourFile into this folder.
  ipcMain.handle(IPC.ListThinkingTours, () =>
    listThinkingTours(path.join(getUserDataDir(), 'thinking')),
  );

  // --- Clipboard ---
  ipcMain.handle(IPC.ResolveClipboardPaste, async () => {
    try {
      return await resolveClipboardPaste();
    } catch (e) {
      console.error('[clipboard] resolveClipboardPaste failed:', e);
      return { kind: 'empty' };
    }
  });

  // Save image bytes that were dropped from a source without a filesystem path
  // (e.g. <img> dragged from a browser). The renderer reads the dropped File as
  // an ArrayBuffer, base64-encodes it, and forwards it here so the CLI agent
  // can read the result. We require base64 (not Uint8Array / ArrayBuffer)
  // because the renderer's invoke() wrapper does a JSON.parse(JSON.stringify(args))
  // round-trip that destroys typed arrays.
  ipcMain.handle(IPC.SaveDroppedImage, async (_e, args) => {
    if (!args || typeof args !== 'object') throw new Error('invalid args');
    const { name, data } = args as { name?: unknown; data?: unknown };
    if (typeof data !== 'string') throw new Error('data must be a base64 string');
    const buf = Buffer.from(data, 'base64');
    const safeName = sanitizeDroppedName(typeof name === 'string' ? name : '');
    const filePath = path.join(os.tmpdir(), safeName);
    await fs.promises.writeFile(filePath, buf);
    return filePath;
  });
}
