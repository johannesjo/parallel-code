import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { atomicWriteFileSync } from '../mcp/atomic.js';

/**
 * The bundled `mcp-server.cjs` on the host. Packaged builds run it from
 * `app.asar.unpacked`, because a child process cannot execute from inside the archive.
 * Keep this file in `electron/ipc/`: the path is relative to its build output.
 */
export function hostMcpServerPath(): string {
  return unpackedAsarPath(
    path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'mcp-server.cjs'),
  );
}

/** Either separator: Windows paths use backslashes. */
export function unpackedAsarPath(file: string): string {
  return file.replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
}

/** Path where `mcp-server.cjs` is copied inside the Docker-mounted worktree. */
export function getDockerMcpServerDestPath(
  worktreePath: string | undefined,
  projectRoot: string,
): string {
  return path.join(worktreePath ?? projectRoot, '.parallel-code', 'mcp-server.cjs');
}

/**
 * Copy the MCP server to `destination` inside a Docker-mounted worktree. The
 * container can write there, and a link it put in place would send this
 * host-side write anywhere on the host: refuse a linked directory, and replace
 * a linked file instead of writing through it.
 */
export function copyMcpServerIntoMount(source: string, destination: string): void {
  const directory = path.dirname(destination);
  fs.mkdirSync(directory, { recursive: true });
  if (fs.lstatSync(directory).isSymbolicLink())
    throw new Error('MCP directory must not be a symbolic link.');
  atomicWriteFileSync(destination, fs.readFileSync(source));
}
