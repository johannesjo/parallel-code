// For tests of files that Electron's own `fs` treats in its own way.

import { execFileSync } from 'child_process';
import { buildSync } from 'esbuild';
import fs from 'fs';
import path from 'path';

/** A small archive as Electron makes them for apps, which its own `fs` takes for a folder. */
export function archive(code = '1+1;'): Buffer {
  const files = Buffer.from(
    JSON.stringify({ files: { 'a.js': { size: code.length, offset: '0' } } }).padEnd(48),
  );
  const sizes = Buffer.alloc(16);
  [4, files.length + 8, files.length + 4, files.length].forEach((n, i) =>
    sizes.writeUInt32LE(n, 4 * i),
  );
  return Buffer.concat([sizes, files, Buffer.from(code)]);
}

/** Electron's executable, unless it was never started here: that is what downloads it. */
export function electronPath(): string | undefined {
  const folder = path.resolve(import.meta.dirname, '../../node_modules/electron');
  try {
    const name = fs.readFileSync(path.join(folder, 'path.txt'), 'utf8');
    const file = path.join(folder, 'dist', name);
    return fs.existsSync(file) ? file : undefined;
  } catch {
    return undefined;
  }
}

/** What `code` prints in the Node of Electron. It can import from this folder, and goes to `dir`. */
export function printedInElectron(electron: string, code: string, dir: string): string {
  const bundle = path.join(dir, 'in-electron.cjs');
  buildSync({
    stdin: { contents: code, loader: 'ts', resolveDir: import.meta.dirname },
    outfile: bundle,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    logLevel: 'silent',
  });
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '' };
  return execFileSync(electron, [bundle], { encoding: 'utf8', env, timeout: 20_000 });
}
