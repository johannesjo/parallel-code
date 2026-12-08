import fs from 'fs';
import path from 'path';
import { isExecutablePath } from '../shared/executable-path.js';

/**
 * Whether opening `filePath` with the OS default app would run it rather than
 * show it. Beyond the types `isExecutablePath` lists by extension, macOS runs
 * an executable file with no extension in Terminal, and Linux desktops can
 * run one too. The OS opens what a link points at, so that is checked as well.
 */
export async function opensAsProgram(
  filePath: string,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  const real = await fs.promises.realpath(filePath).catch(() => filePath);
  return runs(filePath, real, platform);
}

/**
 * What the OS default app may open for `filePath`: the file it names, through
 * any links, or why not. Opening that path, the one checked, rather than
 * `filePath` keeps a link swapped after the check, or a dangling one filled in,
 * from opening something unchecked.
 */
export async function defaultAppTarget(
  filePath: string,
  platform: NodeJS.Platform = process.platform,
): Promise<{ path: string } | { refused: string }> {
  const real = await fs.promises.realpath(filePath).catch(() => null);
  if (real === null) return { refused: 'File not found' };
  if (await runs(filePath, real, platform)) return { refused: 'Cannot open executable files' };
  return { path: real };
}

async function runs(filePath: string, real: string, platform: NodeJS.Platform): Promise<boolean> {
  if (isExecutablePath(filePath, platform) || isExecutablePath(real, platform)) return true;
  if (platform === 'win32' || hasExtension(real)) return false;
  try {
    const stat = await fs.promises.stat(real);
    return stat.isFile() && (stat.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

/** A dot after the first character, ignoring the trailing dots and spaces an OS may drop. */
function hasExtension(filePath: string): boolean {
  return /.\.[^.]+$/.test(path.basename(filePath).replace(/[. ]+$/, ''));
}

/**
 * Commands that hand a file to the OS default app, or run it. Set as the
 * editor, they would run the executables the app refuses to open itself.
 */
const RUNNERS = new Set([
  'open',
  'xdg-open',
  'gio',
  'gnome-open',
  'kde-open',
  'kde-open5',
  'kde-open6',
  'exo-open',
  'mimeopen',
  'wslview',
  'explorer',
  'rundll32',
  'start',
  'cmd',
  'powershell',
  'pwsh',
  'wscript',
  'cscript',
  'mshta',
  'sh',
  'bash',
  'zsh',
]);

/**
 * Whether opening `filePath` with `editorCommand`, a single executable, would
 * run it: an executable file, given to a command that runs what it opens.
 */
export async function editorWouldRun(
  editorCommand: string,
  filePath: string,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  const name = path
    .basename(editorCommand.replace(/\\/g, '/'))
    .replace(/\.(exe|com|cmd|bat)$/i, '')
    .toLowerCase();
  return RUNNERS.has(name) && (await opensAsProgram(filePath, platform));
}
