import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getExtraFolderChanges } from './extra-folder-changes.js';

const directories: string[] = [];

afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'extra-folder-changes-'));
  directories.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
}

/** A repo with three committed files, ready for uncommitted edits. */
function repo(): string {
  const dir = tempDir();
  git(dir, 'init', '-b', 'main');
  git(dir, 'config', 'user.email', 'test@example.test');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(dir, 'notes.md'), 'one\ntwo\n');
  writeFileSync(join(dir, 'old.md'), 'gone\n');
  writeFileSync(join(dir, 'kept.md'), 'same\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-m', 'init');
  return dir;
}

describe('getExtraFolderChanges', () => {
  it('lists every uncommitted change in a git repo folder', async () => {
    const dir = repo();
    writeFileSync(join(dir, 'notes.md'), 'one\nTWO\nthree\n');
    unlinkSync(join(dir, 'old.md'));
    writeFileSync(join(dir, 'idea.md'), 'a\nb\n');

    expect(await getExtraFolderChanges(dir)).toEqual({
      kind: 'changes',
      files: [
        { path: 'idea.md', status: '?', lines_added: 2, lines_removed: 0, committed: false },
        { path: 'notes.md', status: 'M', lines_added: 2, lines_removed: 1, committed: false },
        { path: 'old.md', status: 'D', lines_added: 0, lines_removed: 1, committed: false },
      ],
    });
  });

  it('lists nothing for a clean repo', async () => {
    expect(await getExtraFolderChanges(repo())).toEqual({ kind: 'changes', files: [] });
  });

  it('reports a folder that is not a git repository', async () => {
    expect(await getExtraFolderChanges(tempDir())).toEqual({ kind: 'not-git' });
  });

  // A folder inside a larger repo, such as a dotfiles repo in home, would list
  // that whole repo's changes, or every untracked file below it.
  it('reports a folder inside a repository as not a repository of its own', async () => {
    const sub = join(repo(), 'sub');
    mkdirSync(sub);
    writeFileSync(join(sub, 'loose.md'), 'x\n');
    expect(await getExtraFolderChanges(sub)).toEqual({ kind: 'not-git' });
  });

  it('reports a folder that no longer exists', async () => {
    expect(await getExtraFolderChanges(join(tempDir(), 'deleted'))).toEqual({ kind: 'missing' });
  });

  it('reports a path that is a file, not a folder, as missing', async () => {
    const file = join(tempDir(), 'file.txt');
    writeFileSync(file, 'x');
    expect(await getExtraFolderChanges(file)).toEqual({ kind: 'missing' });
  });
});
