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
