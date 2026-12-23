// Deletes folders that agents, package managers and builds write into. In Electron, `fs.rmSync`
// follows junctions on Windows, and `fs.promises.rm` fails where there is an `.asar` file.

import fs from 'fs';
import path from 'path';

/** Node's own `fs`. Electron's takes an `.asar` file for a folder, and then cannot delete it. */
const plainFs = (process.getBuiltinModule('original-fs') as typeof fs | undefined) ?? fs;

/**
 * Deletes a folder, and just the links in it, not what they lead to. Tries again for a while: what
 * was just stopped may still hold a file there, and so may Docker Desktop's VirtioFS once a
 * container has exited. Resolves to the last error, or to undefined on success.
 */
export async function removeFolder(dir: string): Promise<unknown> {
  let lastErr: unknown;
  for (const delay of [0, 500, 1500, 3000]) {
    if (delay > 0) await new Promise((r) => setTimeout(r, delay));
    try {
      // Without its own retries, which multiply with every level of folders.
      await plainFs.promises.rm(dir, { recursive: true, force: true });
      return undefined;
    } catch (e) {
      lastErr = e;
    }
  }
  return lastErr;
}

/** `removeFolder` for when there is no waiting. Throws where it cannot delete something. */
export function removeFolderSync(dir: string | Buffer): void {
  const stat = plainFs.lstatSync(dir, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isDirectory()) return plainFs.unlinkSync(dir);
  // As bytes: Linux takes names that are not UTF-8, and no string leads to them.
  for (const name of plainFs.readdirSync(dir, 'buffer'))
    removeFolderSync(Buffer.concat([Buffer.from(dir), Buffer.from(path.sep), name]));
  plainFs.rmdirSync(dir);
}
