import fs from 'fs';
import path from 'path';
import { isImagePath } from '../shared/image-file.js';
import { followLocalLinks, readImageDataUrl } from '../ipc/image-file.js';
import type { RemoteTaskImage } from './protocol.js';

const OUTSIDE = 'Only images inside the task folder can be viewed from a phone';

export function isInside(folder: string, filePath: string): boolean {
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
export function taskImageError(err: unknown, fallback = 'Could not read the image'): string {
  if (!(err instanceof Error)) return fallback;
  return 'code' in err ? fallback : err.message;
}

/** Folders that hold other checkouts or installed packages, not the task's own images. */
const SKIPPED_FOLDERS = new Set(['.git', 'node_modules', '.worktrees']);
// Bounds a scan of a big project folder (a task without a worktree works in one).
const MAX_ENTRIES = 20_000;
const MAX_DEPTH = 8;
const MAX_LISTED = 100;

/** Image files under `folder`, links not followed. */
async function findImages(folder: string): Promise<string[]> {
  const found: string[] = [];
  const pending = [{ dir: folder, depth: 0 }];
  let seen = 0;
  for (let i = 0; i < pending.length && seen < MAX_ENTRIES; i++) {
    const { dir, depth } = pending[i];
    // The task folder itself must be readable; a subfolder that isn't is skipped.
    const entries = await fs.promises
      .readdir(dir, { withFileTypes: true })
      .catch((err: unknown) => {
        if (depth === 0) throw err;
        return [];
      });
    for (const entry of entries) {
      if (++seen > MAX_ENTRIES) break;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < MAX_DEPTH && !SKIPPED_FOLDERS.has(entry.name))
          pending.push({ dir: full, depth: depth + 1 });
      } else if (entry.isFile() && isImagePath(entry.name)) found.push(full);
    }
  }
  return found;
}

/**
 * The newest images in a task's folder, screenshots in ignored folders included,
 * so a phone can see what any agent made without the path appearing in its output.
 */
export async function listTaskImages(folder: string): Promise<RemoteTaskImage[]> {
  const files = await findImages(folder);
  const images = await Promise.all(
    files.map(async (file) => {
      // A file removed since the scan is left out, not an error.
      const stat = await fs.promises.stat(file).catch(() => undefined);
      return (
        stat && {
          path: path.relative(folder, file).split(path.sep).join('/'),
          modifiedAt: stat.mtimeMs,
        }
      );
    }),
  );
  return images
    .filter((image): image is RemoteTaskImage => image !== undefined)
    .sort((a, b) => b.modifiedAt - a.modifiedAt)
    .slice(0, MAX_LISTED);
}
