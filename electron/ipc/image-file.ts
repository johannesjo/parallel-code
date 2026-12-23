import fs from 'fs';
import path from 'path';
import { MAX_VIEWER_IMAGE_BYTES, imageMimeType } from '../shared/image-file.js';

/**
 * Two leading slashes of either kind make a network path on Windows. A card
 * previews an agent's image unasked, and even a stat of one would connect to
 * that host and send it the user's credentials.
 */
const NETWORK_PATH = /^[\\/]{2}/;
const NETWORK_REFUSAL = 'Images on network paths cannot be viewed';
/** The kernel's own limit on Linux; past it the path loops. */
const MAX_LINKS = 40;
const imageNameOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Image names beside the selected file. Read only the directory until the user picks a name. */
export async function listSiblingImageNames(filePath: string): Promise<string[]> {
  if (!imageMimeType(filePath)) throw new Error('Only image files can be viewed');
  if (NETWORK_PATH.test(filePath)) throw new Error(NETWORK_REFUSAL);
  const directory = await followLocalLinks(path.dirname(filePath));
  const selected = path.basename(filePath);
  const entries = await fs.promises.readdir(directory, { withFileTypes: true });
  const names = entries
    // The selected file may itself be a link. Other links aren't needed for folder browsing.
    .filter((entry) => entry.isFile() && !entry.name.includes('..') && imageMimeType(entry.name))
    .map((entry) => entry.name);
  if (!names.includes(selected)) {
    const sameName =
      process.platform === 'win32'
        ? names.findIndex((name) => name.toLowerCase() === selected.toLowerCase())
        : -1;
    if (sameName < 0) names.push(selected);
    else names[sameName] = selected;
  }
  return names.sort(imageNameOrder.compare);
}

/** Reads an image file as a data URL for the in-app viewer; refuses other files and huge ones. */
export async function readImageDataUrl(filePath: string): Promise<string> {
  const mimeType = imageMimeType(filePath);
  if (!mimeType) throw new Error('Only image files can be viewed');
  // Before resolving: POSIX resolution would fold the leading slashes into one.
  if (NETWORK_PATH.test(filePath)) throw new Error(NETWORK_REFUSAL);
  const local = await followLocalLinks(filePath).catch((err: unknown) => {
    // A wrapped or mistyped terminal path is the common case; the raw ENOENT reads as a crash.
    if ((err as NodeJS.ErrnoException).code === 'ENOENT')
      throw new Error(`File not found: ${filePath}`);
    throw err;
  });
  const stat = await fs.promises.stat(local);
  if (!stat.isFile()) throw new Error('Not a file');
  if (stat.size > MAX_VIEWER_IMAGE_BYTES) {
    throw new Error(`Image too large to view (max ${MAX_VIEWER_IMAGE_BYTES / 1024 / 1024} MB)`);
  }
  const bytes = await fs.promises.readFile(local);
  return `data:${mimeType};base64,${bytes.toString('base64')}`;
}

/** Whether an image file is there, for thumbnails the chat shows unasked. Throws where
 *  looking would reach a network host; see `followLocalLinks`. */
export async function imageFileExists(filePath: string): Promise<boolean> {
  if (!imageMimeType(filePath)) return false;
  if (NETWORK_PATH.test(filePath)) throw new Error(NETWORK_REFUSAL);
  try {
    return (await fs.promises.stat(await followLocalLinks(filePath))).isFile();
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw err;
  }
}

/**
 * The path with every link in it followed, one name at a time. An agent can
 * point a link, or a folder above the image, at a network path, and letting
 * the OS follow it would reach that host; this reads each link's target and
 * refuses a network one before anything opens it.
 */
export async function followLocalLinks(filePath: string): Promise<string> {
  const start = path.resolve(filePath);
  let resolved = path.parse(start).root;
  // Names still to walk. A link's target goes in front of them as written, so
  // its `..` leaves the folder the names before it led to, links followed, as
  // the OS reads it.
  const pending = pathNames(start.slice(resolved.length));
  let links = 0;
  for (let name = pending.shift(); name !== undefined; name = pending.shift()) {
    if (name === '.') continue;
    if (name === '..') {
      resolved = path.dirname(resolved);
      continue;
    }
    const next = path.join(resolved, name);
    if (!(await fs.promises.lstat(next)).isSymbolicLink()) {
      resolved = next;
      continue;
    }
    if (++links > MAX_LINKS) throw new Error('Too many links in the image path');
    const target = await fs.promises.readlink(next);
    if (NETWORK_PATH.test(target)) throw new Error(NETWORK_REFUSAL);
    const { root } = path.parse(target);
    // An absolute target starts again at its root; on Windows, a root without
    // a drive is on the link's drive.
    if (root) resolved = path.resolve(resolved, root);
    pending.unshift(...pathNames(target.slice(root.length)));
  }
  return resolved;
}

/** The names in a path, split where the platform splits it. */
function pathNames(p: string): string[] {
  return p.split(process.platform === 'win32' ? /[\\/]/ : '/').filter(Boolean);
}
