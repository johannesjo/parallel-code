// Integration test against real git.
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { unstash, unstashLeft } from './git-undo.js';

const folders: string[] = [];

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trimEnd();

afterEach(() => {
  for (const folder of folders.splice(0)) fs.rmSync(folder, { recursive: true, force: true });
});

function createRepo(): string {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'git-undo-'));
  folders.push(cwd);
  git(cwd, 'init', '-b', 'main');
  git(cwd, 'config', 'user.email', 'test@example.test');
  git(cwd, 'config', 'user.name', 'Test');
  git(cwd, 'config', 'core.autocrlf', 'false');
  git(cwd, 'commit', '--allow-empty', '-m', 'empty');
  return cwd;
}

describe('unstash', () => {
  it('leaves a new file alone that is in the way of a change to a file of that name', async () => {
    const cwd = createRepo();
    const file = path.join(cwd, 'plan.md');
    git(cwd, 'checkout', '-b', 'task');
    fs.writeFileSync(file, 'committed\n');
    git(cwd, 'add', '.');
    git(cwd, 'commit', '-m', 'plan');
    fs.appendFileSync(file, 'changed\n');
    git(cwd, 'stash', 'push', '-m', 'mine');
    git(cwd, 'checkout', 'main');
    fs.writeFileSync(file, 'someone else’s\n');

    // Git before 2.35 writes its version beside the file, and calls that one a conflict.
    expect(await unstash(cwd, { message: 'mine' })).toContain('saved in the stash');

    expect(fs.readFileSync(file, 'utf8')).toBe('someone else’s\n');
    expect(git(cwd, 'status', '--porcelain')).toBe('?? plan.md');
    expect(git(cwd, 'stash', 'list', '--format=%s')).toBe('On task: mine');
  });
});

// Git leaves ours as it is there, with any edits to it, and calls that a conflict.
describe.each<[string, (file: string) => void]>([
  ['has deleted', (file) => fs.rmSync(file)],
  ['has another version of, and git cannot merge the two', (file) => fs.appendFileSync(file, 'x')],
])('a file that a stash %s', (_what, change) => {
  const commit = (file: string, text: string) => {
    fs.writeFileSync(file, `\0${text}\n`);
    git(path.dirname(file), 'add', '.');
    git(path.dirname(file), 'commit', '-m', text);
  };

  it.each<[string, (cwd: string, sha: string) => Promise<string | undefined>]>([
    ['when the app applies it', (cwd, sha) => unstash(cwd, { sha })],
    [
      'after git has applied it',
      (cwd, sha) => {
        expect(() => git(cwd, 'stash', 'apply', sha)).toThrow();
        return unstashLeft(cwd, sha);
      },
    ],
  ])('keeps what someone has written to it since: %s', async (_when, putBack) => {
    const cwd = createRepo();
    const file = path.join(cwd, 'art.bin');
    commit(file, 'art');
    change(file);
    git(cwd, 'stash', 'push', '-m', 'mine');
    commit(file, 'art of the merge');
    fs.appendFileSync(file, 'edited since\n');

    const note = await putBack(cwd, git(cwd, 'rev-parse', 'stash@{0}'));

    expect(note).toContain('could not be put back; they are saved in the stash “On main: mine”');
    expect(fs.readFileSync(file, 'utf8')).toBe('\0art of the merge\nedited since\n');
    expect(git(cwd, 'status', '--porcelain')).toBe(' M art.bin');
    expect(git(cwd, 'stash', 'list', '--format=%s')).toBe('On main: mine');
  });
});

describe('a new file that git puts elsewhere or that another one is in the way of', () => {
  const change = (cwd: string, edit: () => void) => {
    edit();
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-m', 'the base');
  };
  const SAVED = 'could not be put back; they are saved in the stash “On main: mine”';

  /** Has git fail to apply a stash with that new file once the base has been edited like that. */
  function conflictWith(file: string, edit: (cwd: string) => void) {
    const cwd = createRepo();
    change(cwd, () => {
      fs.mkdirSync(path.join(cwd, 'docs'));
      fs.writeFileSync(path.join(cwd, 'docs', 'guide.txt'), 'how\nto\nuse\nthis\n');
      fs.writeFileSync(path.join(cwd, 'plan.md'), 'plan\n');
    });
    fs.writeFileSync(path.join(cwd, file), 'new\n');
    git(cwd, 'add', file);
    fs.appendFileSync(path.join(cwd, 'plan.md'), 'changed\n');
    git(cwd, 'stash', 'push', '-m', 'mine');
    change(cwd, () => edit(cwd));
    const sha = git(cwd, 'rev-parse', 'stash@{0}');
    expect(() => git(cwd, 'stash', 'apply', sha)).toThrow();
    return { cwd, sha };
  }

  it.each<[string, string, (cwd: string) => void]>([
    [
      'its folder has another name now',
      'docs/new.txt',
      (cwd) => fs.renameSync(path.join(cwd, 'docs'), path.join(cwd, 'pages')),
    ],
    [
      'its folder is a file now',
      'docs/new.txt',
      (cwd) => {
        fs.rmSync(path.join(cwd, 'docs'), { recursive: true });
        fs.writeFileSync(path.join(cwd, 'docs'), 'a file\n');
      },
    ],
    [
      'there is a folder of its name now',
      'new.txt',
      (cwd) => {
        fs.mkdirSync(path.join(cwd, 'new.txt'));
        fs.writeFileSync(path.join(cwd, 'new.txt', 'inside'), 'theirs\n');
      },
    ],
  ])('leaves no conflict where git could not put it back: %s', async (_why, file, edit) => {
    const { cwd, sha } = conflictWith(file, edit);
    const committed = git(cwd, 'ls-tree', '-r', '--name-only', 'HEAD');

    expect(await unstashLeft(cwd, sha)).toContain(SAVED);

    expect(git(cwd, 'status', '--porcelain')).toBe('');
    expect(git(cwd, 'ls-files')).toBe(committed);
    expect(git(cwd, 'stash', 'list', '--format=%s')).toBe('On main: mine');
  });

  it('keeps what someone has written since to a file that git has put back', async () => {
    const { cwd, sha } = conflictWith('docs/new.txt', (repo) =>
      fs.renameSync(path.join(repo, 'docs'), path.join(repo, 'pages')),
    );
    const files = ['pages/new.txt', 'plan.md'].map((file) => path.join(cwd, file));
    for (const file of files) fs.appendFileSync(file, 'since\n');

    expect(await unstashLeft(cwd, sha)).toContain(SAVED);

    expect(files.map((file) => fs.readFileSync(file, 'utf8'))).toEqual([
      'new\nsince\n',
      'plan\nchanged\nsince\n',
    ]);
    expect(git(cwd, 'status', '--porcelain', '-uall')).toBe(' M plan.md\n?? pages/new.txt');
  });
});
