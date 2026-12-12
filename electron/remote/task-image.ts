import path from 'path';
import { isImagePath } from '../shared/image-file.js';
import { followLocalLinks, readImageDataUrl } from '../ipc/image-file.js';

const OUTSIDE = 'Only images inside the task folder can be viewed from a phone';

function isInside(folder: string, filePath: string): boolean {
  const rel = path.relative(folder, filePath);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/**
 * An image in a task's folder as a data URL, for a phone. The desktop viewer opens
 * any image a link names, but a phone token reaches this over the network, so the
 * path must stay inside the task folder, links followed.
 * shortcut: task folder only — screenshots saved elsewhere (e.g. /tmp) need an allowlist.
 */
export async function readTaskImage(folder: string, filePath: string): Promise<string> {
  if (!isImagePath(filePath)) throw new Error('Only image files can be viewed');
  const requested = path.resolve(folder, filePath);
  // Lexically first, so a network or outside path is refused before anything touches it.
  if (!isInside(folder, requested)) throw new Error(OUTSIDE);
  const root = await followLocalLinks(folder);
  const local = await followLocalLinks(requested).catch((err: unknown) => {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT')
      throw new Error(`File not found: ${filePath}`);
    throw err;
  });
  if (!isInside(root, local)) throw new Error(OUTSIDE);
  return readImageDataUrl(local);
}

/**
 * The reason a phone may see. Our own refusals carry no host paths; a system
 * error (EACCES, ENOTDIR, …) names the absolute path, which stays on the computer.
 */
export function taskImageError(err: unknown): string {
  if (!(err instanceof Error)) return 'Could not read the image';
  return 'code' in err ? 'Could not read the image' : err.message;
}
