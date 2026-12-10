import { isExecutablePath } from '../../electron/shared/executable-path';
import { isImagePath } from '../../electron/shared/image-file';
import { isMarkdownPath } from './canvas-tabs';
import { osPlatform } from './platform';

/** Each kind of file decides which places a link can open it in. */
export type FileLinkKind = 'folder' | 'markdown' | 'html' | 'binary' | 'executable' | 'text';

// shortcut: known extensions only — unknown binaries count as text and go to the editor
const NON_IMAGE_BINARY_RE =
  /\.(pdf|zip|tar|gz|tgz|7z|mp3|mp4|m4v|mov|avi|mkv|wav|webm|woff2?|ttf|otf|sqlite|db)$/i;

/** True for media, archives, fonts and other files that can't be read as source. */
export function isBinaryPath(filePath: string): boolean {
  return isImagePath(filePath) || NON_IMAGE_BINARY_RE.test(filePath);
}

// shortcut: only a trailing slash (or a Windows backslash) marks a folder — a stat over IPC would catch the rest
export function fileLinkKind(filePath: string): FileLinkKind {
  if (/[\\/]$/.test(filePath)) return 'folder';
  if (isMarkdownPath(filePath)) return 'markdown';
  if (/\.html?$/i.test(filePath)) return 'html';
  // The default app would run these, so they only open in the editor.
  if (isExecutablePath(filePath, osPlatform)) return 'executable';
  return isBinaryPath(filePath) ? 'binary' : 'text';
}
