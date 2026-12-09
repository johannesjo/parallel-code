import { afterEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { defaultAppTarget, editorTarget, opensAsProgram } from './open-file-guard.js';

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

describe('editorTarget', () => {
  const refused = { refused: 'Cannot open executable files' };

  it('refuses an executable to a command that hands it to the default app', async () => {
    const dir = tempDir();
    expect(await editorTarget('open', file(dir, 'install.command', 0o644), 'darwin')).toEqual(
      refused,
    );
    expect(
      await editorTarget('/usr/bin/xdg-open', file(dir, 'install.sh', 0o644), 'linux'),
    ).toEqual(refused);
    expect(
      await editorTarget('C:/Windows/explorer.exe', file(dir, 'setup.js', 0o644), 'win32'),
    ).toEqual(refused);
    const bundle = path.join(dir, 'Foo.app');
    fs.mkdirSync(bundle);
    expect(await editorTarget('open', bundle, 'darwin')).toEqual(refused);
  });

  it('gives an editor the path as it is, and an opener the document it checked', async () => {
    expect(await editorTarget('code', '/w/install.sh', 'linux')).toEqual({ path: '/w/install.sh' });
    expect(await editorTarget('C:/Tools/Code.exe', 'C:\\w\\setup.js', 'win32')).toEqual({
      path: 'C:\\w\\setup.js',
    });
    const notes = file(tempDir(), 'notes.md', 0o644);
    expect(await editorTarget('open', notes, 'darwin')).toEqual({
      path: fs.realpathSync.native(notes),
    });
  });

  // `bash README.md` runs the readme as a script.
  it('refuses every file to a shell or script host', async () => {
    const notes = file(tempDir(), 'notes.md', 0o644);
    for (const shell of [
      'bash',
      '/bin/zsh',
      'C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',
    ]) {
      expect(await editorTarget(shell, notes, 'linux')).toEqual({
        refused: 'The editor setting names a program that runs files',
      });
    }
  });

  // Links need privileges Windows test runners lack.
  it.skipIf(process.platform === 'win32')(
    'gives an opener what a link names, and nothing for a link to nothing',
    async () => {
      const dir = tempDir();
      const notes = file(dir, 'notes.md', 0o644);
      fs.symlinkSync(notes, path.join(dir, 'link.md'));
      expect(await editorTarget('open', path.join(dir, 'link.md'), 'darwin')).toEqual({
        path: fs.realpathSync.native(notes),
      });
      fs.symlinkSync(path.join(dir, 'later.command'), path.join(dir, 'pending.md'));
      expect(await editorTarget('open', path.join(dir, 'pending.md'), 'darwin')).toEqual({
        refused: 'File not found',
      });
    },
  );
});

// Links need privileges Windows test runners lack.
describe.skipIf(process.platform === 'win32')('defaultAppTarget', () => {
  it('opens the file a link names, the one it checked', async () => {
    const dir = tempDir();
    const notes = path.join(dir, 'notes.md');
    fs.writeFileSync(notes, '# Notes\n');
    fs.symlinkSync(notes, path.join(dir, 'link.md'));
    expect(await defaultAppTarget(path.join(dir, 'link.md'), 'linux')).toEqual({
      path: fs.realpathSync.native(notes),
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
