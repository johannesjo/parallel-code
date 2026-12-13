import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { copyMcpServerIntoMount, unpackedAsarPath } from './mcp-paths.js';

describe('unpackedAsarPath', () => {
  it('points a Windows archive path at the unpacked copy', () => {
    expect(
      unpackedAsarPath(
        'C:\\Program Files\\Parallel Code\\resources\\app.asar\\dist-electron\\mcp-server.cjs',
      ),
    ).toBe(
      'C:\\Program Files\\Parallel Code\\resources\\app.asar.unpacked\\dist-electron\\mcp-server.cjs',
    );
  });

  it('points a POSIX archive path at the unpacked copy', () => {
    expect(
      unpackedAsarPath(
        '/Applications/Parallel Code.app/Contents/Resources/app.asar/dist-electron/mcp-server.cjs',
      ),
    ).toBe(
      '/Applications/Parallel Code.app/Contents/Resources/app.asar.unpacked/dist-electron/mcp-server.cjs',
    );
  });

  it('leaves development paths alone', () => {
    expect(unpackedAsarPath('/home/dev/parallel-code/dist-electron/mcp-server.cjs')).toBe(
      '/home/dev/parallel-code/dist-electron/mcp-server.cjs',
    );
  });
});

// Creating symlinks on Windows needs Developer Mode or elevation.
describe.skipIf(process.platform === 'win32')('copyMcpServerIntoMount', () => {
  let root = '';
  afterEach(() => {
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  function setup() {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-mount-'));
    const source = path.join(root, 'mcp-server.cjs');
    fs.writeFileSync(source, '// server');
    const worktree = path.join(root, 'worktree');
    fs.mkdirSync(worktree);
    const hostFile = path.join(root, 'host-secret');
    fs.writeFileSync(hostFile, 'keep');
    return { source, worktree, hostFile };
  }

  it('copies the server into the worktree', () => {
    const { source, worktree } = setup();
    const destination = path.join(worktree, '.parallel-code', 'mcp-server.cjs');
    copyMcpServerIntoMount(source, destination);
    expect(fs.readFileSync(destination, 'utf8')).toBe('// server');
  });

  it('replaces a linked file instead of writing through it', () => {
    const { source, worktree, hostFile } = setup();
    fs.mkdirSync(path.join(worktree, '.parallel-code'));
    const destination = path.join(worktree, '.parallel-code', 'mcp-server.cjs');
    fs.symlinkSync(hostFile, destination);
    copyMcpServerIntoMount(source, destination);
    expect(fs.readFileSync(hostFile, 'utf8')).toBe('keep');
    expect(fs.lstatSync(destination).isSymbolicLink()).toBe(false);
    expect(fs.readFileSync(destination, 'utf8')).toBe('// server');
  });

  it('refuses a linked directory', () => {
    const { source, worktree } = setup();
    const elsewhere = path.join(root, 'elsewhere');
    fs.mkdirSync(elsewhere);
    fs.symlinkSync(elsewhere, path.join(worktree, '.parallel-code'));
    expect(() =>
      copyMcpServerIntoMount(source, path.join(worktree, '.parallel-code', 'mcp-server.cjs')),
    ).toThrow('symbolic link');
    expect(fs.readdirSync(elsewhere)).toEqual([]);
  });
});
