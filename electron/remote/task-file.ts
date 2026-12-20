import fs from 'fs';
import path from 'path';
import { followLocalLinks } from '../ipc/image-file.js';
import type { RemoteTaskFile } from './protocol.js';
import { isInside } from './task-image.js';

const OUTSIDE = 'Only files inside the task folder can be opened from a phone';
const SECRET = 'This file may hold secrets, so it opens only on your computer';

/**
 * Enough for long logs and generated files; the rest is on the computer. The
 * phone lists plain text lazily, so only a large Markdown file costs it much.
 */
export const MAX_TASK_FILE_BYTES = 4 * 1024 * 1024;

/**
 * Names that usually hold credentials. The connection to a phone is plain HTTP on
 * the local network, so these never leave the computer, whoever asks.
 * shortcut: names only — scan the content if secrets in other files matter.
 */
const SECRET_NAMES = [
  /^\.env(?!\.(?:example|sample|template)$)/,
  /\.(?:env|secrets?|token|gpg|asc)$/,
  /^\.(?:git|ssh|aws|gnupg|azure|kube|docker)$/,
  /^\.(?:npmrc|yarnrc\.yml|netrc|pypirc|git-credentials|pgpass|htpasswd|vault-token|dockercfg|s3cfg)$/,
  /^\.(?:bash|zsh|python|node_repl|psql)_history$/,
  /^(?:_netrc|auth\.json|kubeconfig(?:\.ya?ml)?)$/,
  /^id_(?:rsa|dsa|ecdsa|ed25519)/,
  /\.(?:pem|key|p8|p12|pfx|jks|keystore|kdbx|ppk|tfstate|tfvars)(?:\.(?:json|backup|bak|old))*$/,
  /^(?:credentials?|secrets?)(?:\.(?:json|ya?ml|toml|ini|txt|properties))?$/,
  /^service[-_]?account.*\.(?:json|ya?ml|p12)$/,
  /^(?:keystore|local)\.properties$/,
];

/** True when any folder or file in a task-relative path usually holds credentials. */
export function isSecretPath(relativePath: string): boolean {
  return relativePath
    .split(/[\\/]/)
    .some((name) => SECRET_NAMES.some((pattern) => pattern.test(name.toLowerCase())));
}

/** Reads at most `limit` bytes of a regular file, and whether more follow. */
async function readStart(
  filePath: string,
  limit: number,
): Promise<{ bytes: Buffer; more: boolean }> {
  // Non-blocking, as opening a named pipe would otherwise wait for its writer.
  // Windows has no such flag, where the undefined constant adds nothing.
  const { O_RDONLY, O_NONBLOCK } = fs.constants;
  // Checked first too, as Windows cannot open a folder and a socket cannot be opened at all.
  if (!(await fs.promises.stat(filePath)).isFile()) throw new Error('Not a file');
  const file = await fs.promises.open(filePath, O_RDONLY | O_NONBLOCK);
  try {
    // The file may have been swapped since.
    if (!(await file.stat()).isFile()) throw new Error('Not a file');
    const buffer = Buffer.alloc(limit + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    return { bytes: buffer.subarray(0, Math.min(length, limit)), more: length > limit };
  } finally {
    await file.close();
  }
}

/**
 * A text file in a task's folder, for a paired phone. Like `readTaskImage`, the
 * path must stay inside the task folder, links followed.
 */
export async function readTaskFile(folder: string, filePath: string): Promise<RemoteTaskFile> {
  const requested = path.resolve(folder, filePath);
  // Lexically first, so a network or outside path is refused before anything touches it.
  if (!isInside(folder, requested)) throw new Error(OUTSIDE);
  const relative = path.relative(folder, requested);
  // On Windows `notes.txt:stream` opens a hidden stream, and `.env::$DATA` the file itself.
  if (process.platform === 'win32' && relative.includes(':')) throw new Error('Not a file');
  if (isSecretPath(relative)) throw new Error(SECRET);
  const root = await fs.promises.realpath(await followLocalLinks(folder));
  const local = await followLocalLinks(requested)
    // The name on disk: Windows also opens `.env` as `.env.` or by a short name.
    .then((followed) => fs.promises.realpath(followed))
    .catch((err: unknown) => {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT')
        throw new Error(`File not found: ${filePath}`);
      throw err;
    });
  if (!isInside(root, local)) throw new Error(OUTSIDE);
  if (isSecretPath(path.relative(root, local))) throw new Error(SECRET);
  const { bytes, more } = await readStart(local, MAX_TASK_FILE_BYTES);
  if (bytes.includes(0)) throw new Error('Only text files can be opened');
  // `stream` drops a character the cut split instead of showing it as garbage.
  return { content: new TextDecoder().decode(bytes, { stream: more }), truncated: more };
}
