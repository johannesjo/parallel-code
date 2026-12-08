import { afterEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { defaultAppTarget, editorWouldRun, opensAsProgram } from './open-file-guard.js';

const directories: string[] = [];

afterEach(() => {
  for (const dir of directories.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'open-guard-'));
  directories.push(dir);
  return dir;
}

function file(dir: string, name: string, mode: number): string {
  const filePath = path.join(dir, name);
  fs.writeFileSync(filePath, '#!/bin/sh\necho hi\n');
  fs.chmodSync(filePath, mode);
  return filePath;
}

describe('opensAsProgram', () => {
  it('refuses the types listed by extension, whether or not they exist', async () => {
    expect(await opensAsProgram('/nowhere/install.sh', 'linux')).toBe(true);
    expect(await opensAsProgram('/nowhere/notes.md', 'linux')).toBe(false);
  });

  describe.skipIf(process.platform === 'win32')('on macOS and Linux', () => {
    it('refuses an executable file without an extension', async () => {
      const dir = tempDir();
      expect(await opensAsProgram(file(dir, 'gradlew', 0o755), 'darwin')).toBe(true);
      expect(await opensAsProgram(file(dir, '.envrc', 0o700), 'linux')).toBe(true);
      expect(await opensAsProgram(file(dir, 'configure.', 0o755), 'darwin')).toBe(true);
    });

    it('opens files that are not executable, or that an extension types', async () => {
      const dir = tempDir();
      expect(await opensAsProgram(file(dir, 'LICENSE', 0o644), 'darwin')).toBe(false);
      expect(await opensAsProgram(file(dir, 'notes.md', 0o755), 'darwin')).toBe(false);
      expect(await opensAsProgram(dir, 'darwin')).toBe(false);
      expect(await opensAsProgram(path.join(dir, 'missing'), 'darwin')).toBe(false);
    });

    it('judges a link by the file it opens', async () => {
      const dir = tempDir();
      const program = file(dir, 'gradlew', 0o755);
      const script = file(dir, 'build.sh', 0o644);
      fs.symlinkSync(program, path.join(dir, 'notes.md'));
      fs.symlinkSync(script, path.join(dir, 'readme.txt'));
      expect(await opensAsProgram(path.join(dir, 'notes.md'), 'darwin')).toBe(true);
      expect(await opensAsProgram(path.join(dir, 'readme.txt'), 'linux')).toBe(true);
    });

    it('leaves the executable bit to Windows, which ignores it', async () => {
      const dir = tempDir();
      expect(await opensAsProgram(file(dir, 'gradlew', 0o755), 'win32')).toBe(false);
    });
  });
});

describe('editorWouldRun', () => {
  it('refuses an executable to a command that runs what it opens', async () => {
    expect(await editorWouldRun('open', '/w/install.command', 'darwin')).toBe(true);
    expect(await editorWouldRun('/usr/bin/xdg-open', '/w/install.sh', 'linux')).toBe(true);
    expect(await editorWouldRun('C:/Windows/explorer.exe', 'C:\\w\\setup.js', 'win32')).toBe(true);
    expect(await editorWouldRun('open', '/Applications/Foo.app/', 'darwin')).toBe(true);
  });

  it('lets an editor open an executable, and an opener a document', async () => {
    expect(await editorWouldRun('code', '/w/install.sh', 'linux')).toBe(false);
    expect(await editorWouldRun('C:/Tools/Code.exe', 'C:\\w\\setup.js', 'win32')).toBe(false);
    expect(await editorWouldRun('open', '/w/notes.md', 'darwin')).toBe(false);
  });
});

// Links need privileges Windows test runners lack.
describe.skipIf(process.platform === 'win32')('defaultAppTarget', () => {
  it('opens the file a link names, the one it checked', async () => {
    const dir = tempDir();
    const notes = path.join(dir, 'notes.md');
    fs.writeFileSync(notes, '# Notes\n');
    fs.symlinkSync(notes, path.join(dir, 'link.md'));
    expect(await defaultAppTarget(path.join(dir, 'link.md'), 'linux')).toEqual({
      path: fs.realpathSync(notes),
    });
  });

  it('refuses a link to nothing, which could be filled in before the open', async () => {
    const dir = tempDir();
    fs.symlinkSync(path.join(dir, 'later.command'), path.join(dir, 'notes.md'));
    expect(await defaultAppTarget(path.join(dir, 'notes.md'), 'darwin')).toEqual({
      refused: 'File not found',
    });
  });

  it('refuses what the default app would run', async () => {
    const dir = tempDir();
    const script = file(dir, 'install.sh', 0o644);
    expect(await defaultAppTarget(script, 'linux')).toEqual({
      refused: 'Cannot open executable files',
    });
  });
});
