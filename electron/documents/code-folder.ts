/**
 * Where the code a document describes can be read, for a tour that checks the
 * document against it. A document project is its own folder. A quick edit runs
 * on a private copy that holds the document alone, so its code is the
 * repository the original lies in.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { inspectDocumentFolder, repoToplevel } from './setup.js';

/** The folder as the filesystem names it, or as given when it cannot be resolved. */
function real(folder: string): string {
  try {
    // native expands Windows 8.3 short names (RUNNER~1) the way git reports them
    return fs.realpathSync.native(folder);
  } catch {
    // Gone or unreadable: the caller finds no code in it either way.
    return path.resolve(folder);
  }
}

/** True for the home folder and any folder above it: everything the user keeps, not one document's code. */
function holdsHome(folder: string): boolean {
  const toHome = path.relative(real(folder), real(os.homedir()));
  return toHome !== '..' && !toHome.startsWith(`..${path.sep}`) && !path.isAbsolute(toHome);
}

/**
 * The folder to read, or null when no code is there: a check that found
 * nothing to read would report the document as up to date.
 *
 * A quick edit of a file outside any repository has none either. The folder
 * beside such a file may be the whole home directory, which is not the
 * document's code and not for a model to read through. For the same reason a
 * repository that is the home folder, or holds it, is never read.
 */
export async function documentCodeFolder(
  projectRoot: string,
  quickEditSource?: string,
): Promise<string | null> {
  const folder =
    quickEditSource === undefined ? projectRoot : await repoToplevel(path.dirname(quickEditSource));
  if (folder === null || holdsHome(folder)) return null;
  return (await inspectDocumentFolder(folder)).looksLikeCode ? folder : null;
}
