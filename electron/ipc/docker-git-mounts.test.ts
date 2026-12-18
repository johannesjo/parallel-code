import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dockerGitMounts } from './docker-git-mounts.js';
import {
  loadSandboxedWorktrees,
  markSandboxedWorktree,
  readsConfigWorktree,
} from './sandboxed-worktrees.js';

const made: string[] = [];

function tempDir(): string {
  // Native, so Windows short names (RUNNER~1) come out spelled in full, as git spells them.
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'docker-git-mounts-')));
  made.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/** A repository and a linked worktree of it, made by git itself. */
function linkedWorktree(): { main: string; worktree: string; gitDir: string } {
  const main = path.join(tempDir(), 'main');
  fs.mkdirSync(main);
  git(main, 'init', '-q', '-b', 'main');
  git(
    main,
    '-c',
    'user.email=t@e.test',
    '-c',
    'user.name=T',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'base',
  );
  const worktree = path.join(main, '.worktrees', 'task', 'x');
  git(main, 'worktree', 'add', '-q', '-b', 'task/x', worktree);
  // git prints forward slashes on Windows.
  const gitDir = path.resolve(git(worktree, 'rev-parse', '--absolute-git-dir').trim());
  return { main, worktree, gitDir };
}

/**
 * Replaces a file's content. Git for Windows marks a worktree's `.git` hidden,
 * and Windows refuses to overwrite a hidden file in place.
 */
function rewrite(file: string, content: string): void {
  fs.rmSync(file);
  fs.writeFileSync(file, content);
}

/** Whether the temp disk already ignores case, as Windows and macOS disks do. */
const diskIgnoresCase = (() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docker-git-mounts-case-'));
  try {
    fs.writeFileSync(path.join(dir, 'a'), '');
    return fs.existsSync(path.join(dir, 'A'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
})();

/** The mounts as `host:container[:ro]` strings. */
function volumes(args: string[]): string[] {
  return args.filter((_, i) => args[i - 1] === '-v');
}

const ro = (p: string) => `${p}:${p}:ro`;
const rw = (p: string) => `${p}:${p}`;

beforeEach(() => {
  loadSandboxedWorktrees(path.join(tempDir(), 'sandboxed-worktrees.json'), null);
});

afterEach(() => {
  loadSandboxedWorktrees(path.join(tempDir(), 'sandboxed-worktrees.json'), null);
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('dockerGitMounts', () => {
  it('mounts nothing for a folder that is not a checkout', () => {
    expect(dockerGitMounts(tempDir(), true)).toEqual({ args: [], sandboxed: null });
  });

  it("keeps a direct task's .git and the other tasks' worktrees read-only", () => {
    const main = path.join(tempDir(), 'main');
    fs.mkdirSync(main);
    git(main, 'init', '-q', '-b', 'main');
    const mounts = dockerGitMounts(main, true);
    // The worktrees folder is made, so worktrees made while the container runs are covered.
    expect(fs.statSync(path.join(main, '.worktrees')).isDirectory()).toBe(true);
    expect(volumes(mounts.args)).toEqual([
      ro(path.join(main, '.git')),
      ro(path.join(main, '.worktrees')),
    ]);
    expect(mounts.sandboxed).toEqual({ path: main, checkout: true });
  });

  it('treats a folder inside a checkout as a checkout', () => {
    const { main } = linkedWorktree();
    const sub = path.join(main, 'packages', 'app');
    fs.mkdirSync(sub, { recursive: true });
    const mounts = dockerGitMounts(sub, false);
    expect(volumes(mounts.args)).toEqual([ro(path.join(sub, '.worktrees'))]);
    expect(mounts.sandboxed).toEqual({ path: sub, checkout: true });
  });

  it('ignores a .git above that git would not use', () => {
    // Left by an old build that wrote info/exclude into a folder that was no repository.
    const parent = tempDir();
    fs.mkdirSync(path.join(parent, '.git', 'info'), { recursive: true });
    fs.writeFileSync(path.join(parent, '.git', 'info', 'exclude'), '/.claude/settings.json\n');
    const sub = path.join(parent, 'project');
    fs.mkdirSync(sub);
    expect(dockerGitMounts(sub, true)).toEqual({ args: [], sandboxed: null });
  });

  it('treats a linked worktree with task worktrees of its own as a checkout', () => {
    const { worktree } = linkedWorktree();
    fs.mkdirSync(path.join(worktree, '.worktrees'));
    const mounts = dockerGitMounts(worktree, true);
    expect(volumes(mounts.args)).toEqual([
      ro(path.join(worktree, '.git')),
      ro(path.join(worktree, '.worktrees')),
    ]);
    expect(mounts.sandboxed).toEqual({ path: worktree, checkout: true });
  });

  it("keeps a worktree's .git file read-only and has the worktree marked", () => {
    const { worktree } = linkedWorktree();
    const mounts = dockerGitMounts(worktree, false);
    expect(volumes(mounts.args)).toEqual([ro(path.join(worktree, '.git'))]);
    expect(mounts.sandboxed).toEqual({ path: worktree, checkout: false });
  });

  it('mounts what a commit writes, and nothing that redirects git, read-write', () => {
    const { main, worktree, gitDir } = linkedWorktree();
    const common = path.join(main, '.git');
    const mounts = volumes(dockerGitMounts(worktree, true).args);
    expect(mounts).toEqual(
      expect.arrayContaining([
        ro(path.join(worktree, '.git')),
        ro(path.dirname(worktree)),
        ro(common),
        rw(path.join(common, 'objects')),
        rw(path.join(common, 'refs')),
        rw(path.join(common, 'logs')),
        rw(gitDir),
        ro(path.join(gitDir, 'commondir')),
        ro(path.join(gitDir, 'gitdir')),
        ro(path.join(gitDir, 'config.worktree')),
      ]),
    );
    expect(mounts).not.toContain(rw(common));
    expect(mounts).not.toContain(rw(path.join(common, 'config')));
  });

  it.each([
    [
      'a git dir outside any worktrees/ folder',
      (w: { worktree: string }) => {
        const elsewhere = path.join(tempDir(), 'elsewhere');
        git(path.dirname(elsewhere), 'init', '-q', '--bare', elsewhere);
        rewrite(path.join(w.worktree, '.git'), `gitdir: ${elsewhere}\n`);
      },
    ],
    [
      'a commondir naming another repository',
      (w: { gitDir: string }) => {
        const other = path.join(tempDir(), 'other.git');
        git(path.dirname(other), 'init', '-q', '--bare', other);
        fs.writeFileSync(path.join(w.gitDir, 'commondir'), `${other}\n`);
      },
    ],
    [
      'a git dir that names another worktree back',
      (w: { gitDir: string }) => {
        fs.writeFileSync(path.join(w.gitDir, 'gitdir'), `${path.join(tempDir(), '.git')}\n`);
      },
    ],
    [
      'a repository made inside the worktree',
      (w: { worktree: string }) => {
        const inner = path.join(w.worktree, 'inner');
        fs.mkdirSync(path.join(inner, 'worktrees', 'x'), { recursive: true });
        fs.mkdirSync(path.join(inner, 'objects'));
        fs.writeFileSync(path.join(inner, 'worktrees', 'x', 'commondir'), '../..\n');
        fs.writeFileSync(
          path.join(inner, 'worktrees', 'x', 'gitdir'),
          `${path.join(w.worktree, '.git')}\n`,
        );
        rewrite(path.join(w.worktree, '.git'), 'gitdir: inner/worktrees/x\n');
      },
    ],
  ])('mounts no git dir for %s', (_name, tamper) => {
    const w = linkedWorktree();
    tamper(w);
    const mounts = volumes(dockerGitMounts(w.worktree, true).args);
    // The pointer and the siblings, read-only; no git dir at all.
    expect(mounts).toEqual([ro(path.join(w.worktree, '.git')), ro(path.dirname(w.worktree))]);
  });

  it.each([
    [
      'a pointer git would read with a leading space',
      (w: { worktree: string; gitDir: string }) =>
        rewrite(path.join(w.worktree, '.git'), `gitdir:  ${w.gitDir}\n`),
    ],
    [
      'a commondir git would read with leading spaces',
      (w: { gitDir: string }) => fs.writeFileSync(path.join(w.gitDir, 'commondir'), '  ../..\n'),
    ],
  ])('reads %s as git does, and mounts no git dir', (_name, tamper) => {
    const w = linkedWorktree();
    tamper(w);
    const mounts = volumes(dockerGitMounts(w.worktree, true).args);
    expect(mounts).toEqual([ro(path.join(w.worktree, '.git')), ro(path.dirname(w.worktree))]);
  });

  /** Gives files two names, as a disk that ignores case does; one that does needs nothing. */
  function ignoreCase(dir: string, ...names: string[]): void {
    if (diskIgnoresCase) return;
    for (const name of names) fs.linkSync(path.join(dir, name), path.join(dir, name.toUpperCase()));
  }

  it('mounts no git dir whose config.worktree git reads, on a disk that ignores case', () => {
    const w = linkedWorktree();
    const commonDir = path.join(w.main, '.git');
    git(w.main, 'config', 'extensions.worktreeConfig', 'true');
    // A disk that tells names apart holds the read-only mount of the file.
    if (!diskIgnoresCase) {
      expect(volumes(dockerGitMounts(w.worktree, true).args)).toContain(rw(w.gitDir));
    }
    ignoreCase(commonDir, 'config');
    const mounts = volumes(dockerGitMounts(w.worktree, true).args);
    expect(mounts).toEqual([ro(path.join(w.worktree, '.git')), ro(path.dirname(w.worktree))]);
  });

  it('still sees a disk that ignores case after a container removed files from the git dir', () => {
    const w = linkedWorktree();
    const commonDir = path.join(w.main, '.git');
    git(w.main, 'config', '--add', 'extensions.worktreeConfig', 'true');
    ignoreCase(commonDir, 'config');
    // Written by an earlier container, the git dir may have lost any file.
    for (const name of fs.readdirSync(w.gitDir)) {
      if (['commondir', 'gitdir'].includes(name)) continue;
      fs.rmSync(path.join(w.gitDir, name), { recursive: true, force: true });
    }
    const mounts = volumes(dockerGitMounts(w.worktree, true).args);
    expect(mounts).toEqual([ro(path.join(w.worktree, '.git')), ro(path.dirname(w.worktree))]);
  });

  it.each([
    ['on its own line', '[extensions]\n\tworktreeConfig = true\n', true],
    ['after its section header', '[extensions] worktreeConfig = true\n', true],
    ['right after its section header', '[Extensions]worktreeconfig\n', true],
    ['after two section headers', '[core] [extensions] worktreeConfig = true\n', true],
    ['after headers a lone CR separates', '[core]\r[extensions]\rworktreeConfig = true\n', true],
    [
      'after a subsection named with a ]',
      '[remote "a]b"] [extensions] worktreeConfig = true\n',
      true,
    ],
    [
      'set to false, commented, in CRLF lines',
      '[extensions]\r\n\tworktreeConfig = false ; x\r\n',
      false,
    ],
    ['set to false', '[extensions]\n\tworktreeConfig = false\n', false],
    ['missing', '[core]\n\tbare = false\n', false],
  ])('reads extensions.worktreeConfig %s as git does', (_name, config, on) => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'config'), config);
    const args = ['config', '--file', path.join(dir, 'config'), '--type=bool'];
    // Exit code 1: not set.
    const byGit = (() => {
      try {
        return git(dir, ...args, 'extensions.worktreeConfig').trim();
      } catch {
        return '';
      }
    })();
    expect(byGit === 'true').toBe(on);
    expect(readsConfigWorktree(dir)).toBe(on);
  });

  it('mounts no git dir held in a worktree a container already writes', () => {
    const w = linkedWorktree();
    markSandboxedWorktree(w.main);
    const mounts = volumes(dockerGitMounts(w.worktree, true).args);
    expect(mounts).toEqual([ro(path.join(w.worktree, '.git')), ro(path.dirname(w.worktree))]);
  });
});
