import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { archive, electronPath, printedInElectron } from './electron-test-helpers.js';
import {
  createWorktree,
  ensureClaudeSandboxFiles,
  ensureSymlinkExcludes,
  getSymlinkCandidates,
  refreshWorktreeNodeModules,
  removeWorktree,
} from './git.js';
import { ensurePlansDirectory } from './plans.js';

const tempDirs: string[] = [];
const localGitEnvVars = execFileSync('git', ['rev-parse', '--local-env-vars'], {
  encoding: 'utf8',
})
  .trim()
  .split('\n')
  .filter(Boolean);
const inheritedGitEnv = new Map<string, string | undefined>();

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function initRepository(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-code-git-worktree-'));
  tempDirs.push(root);
  git(root, ['init', '--quiet', '--initial-branch=main']);
  fs.writeFileSync(path.join(root, 'tracked.txt'), 'initial\n', 'utf8');
  git(root, ['add', 'tracked.txt']);
  git(root, [
    '-c',
    'user.name=Parallel Code Tests',
    '-c',
    'user.email=tests@parallel-code.local',
    'commit',
    '-m',
    'initial',
  ]);
  return root;
}

/** A repo with a tracked workspace package whose own install lives in the package dir. */
function initWorkspaceRepository(): string {
  const root = initRepository();
  fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules/\n', 'utf8');
  fs.mkdirSync(path.join(root, 'packages', 'core'), { recursive: true });
  fs.writeFileSync(path.join(root, 'packages', 'core', 'package.json'), '{}\n', 'utf8');
  git(root, ['add', '.gitignore', 'packages/core/package.json']);
  git(root, [
    '-c',
    'user.name=Parallel Code Tests',
    '-c',
    'user.email=tests@parallel-code.local',
    'commit',
    '-m',
    'workspace',
  ]);
  fs.mkdirSync(path.join(root, 'node_modules', 'left-pad'), { recursive: true });
  fs.mkdirSync(path.join(root, 'packages', 'core', 'node_modules', 'vitest'), { recursive: true });
  return root;
}

/**
 * A pnpm workspace whose root package.json has no dependencies: the root
 * `node_modules` holds only pnpm's own state, so the worktree's root tree gets
 * no links.
 */
function initBareRootWorkspaceRepository(): string {
  const root = initWorkspaceRepository();
  const rootModules = path.join(root, 'node_modules');
  fs.rmSync(path.join(rootModules, 'left-pad'), { recursive: true });
  fs.mkdirSync(path.join(rootModules, '.pnpm'));
  fs.writeFileSync(path.join(rootModules, '.modules.yaml'), 'x\n', 'utf8');
  return root;
}

/**
 * A developer's own ignore rules would hide the very files these tests look
 * for, and their hooks or signing would break commits. Git reads the default
 * ignore file from XDG_CONFIG_HOME even when GIT_CONFIG_GLOBAL is set.
 */
function useCleanGlobalGitConfig(): void {
  const configHome = fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-code-git-config-'));
  tempDirs.push(configHome);
  const configFile = path.join(configHome, 'gitconfig');
  fs.writeFileSync(
    configFile,
    [
      '[user]',
      'name = Parallel Code Tests',
      'email = tests@parallel-code.local',
      '[init]',
      'defaultBranch = main',
      '',
    ].join('\n'),
    'utf8',
  );
  vi.stubEnv('GIT_CONFIG_GLOBAL', configFile);
  vi.stubEnv('XDG_CONFIG_HOME', configHome);
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
}

/** Until the test has finished. */
function actAsOnWindows(): void {
  const onWindows = new Map<PropertyKey, unknown>([
    ['platform', 'win32'],
    ['getuid', undefined],
    ['getgid', undefined],
  ]);
  vi.stubGlobal(
    'process',
    new Proxy(process, {
      get: (target, key) => (onWindows.has(key) ? onWindows.get(key) : Reflect.get(target, key)),
    }),
  );
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
}

beforeEach(() => {
  useCleanGlobalGitConfig();
  for (const name of localGitEnvVars) {
    inheritedGitEnv.set(name, process.env[name]);
    Reflect.deleteProperty(process.env, name);
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
  for (const [name, value] of inheritedGitEnv) {
    if (value === undefined) Reflect.deleteProperty(process.env, name);
    else process.env[name] = value;
  }
  inheritedGitEnv.clear();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('getSymlinkCandidates', () => {
  it('includes a fully ignored default directory marked as default', async () => {
    const root = initRepository();
    fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules/\n', 'utf8');
    fs.mkdirSync(path.join(root, 'node_modules'));
    fs.writeFileSync(path.join(root, 'node_modules', 'package.json'), '{}\n', 'utf8');

    await expect(getSymlinkCandidates(root)).resolves.toEqual([
      { name: 'node_modules', isDefault: true },
    ]);
  });

  it('includes a fully ignored non-default directory marked as discovered', async () => {
    const root = initRepository();
    fs.writeFileSync(path.join(root, '.gitignore'), 'dist/\n', 'utf8');
    fs.mkdirSync(path.join(root, 'dist'));
    fs.writeFileSync(path.join(root, 'dist', 'app.js'), 'built\n', 'utf8');

    await expect(getSymlinkCandidates(root)).resolves.toEqual([{ name: 'dist', isDefault: false }]);
  });

  it('includes an ignored top-level file', async () => {
    const root = initRepository();
    fs.writeFileSync(path.join(root, '.gitignore'), '.env\n', 'utf8');
    fs.writeFileSync(path.join(root, '.env'), 'TOKEN=test\n', 'utf8');

    await expect(getSymlinkCandidates(root)).resolves.toEqual([{ name: '.env', isDefault: true }]);
  });

  it('does not expose a tracked directory that only contains ignored files', async () => {
    const root = initRepository();
    fs.mkdirSync(path.join(root, 'src'));
    fs.writeFileSync(path.join(root, 'src', 'tracked.ts'), 'export {};\n', 'utf8');
    git(root, ['add', 'src/tracked.ts']);
    git(root, [
      '-c',
      'user.name=Parallel Code Tests',
      '-c',
      'user.email=tests@parallel-code.local',
      'commit',
      '-m',
      'track source directory',
    ]);
    fs.writeFileSync(path.join(root, '.gitignore'), '*.log\n', 'utf8');
    fs.writeFileSync(path.join(root, 'src', 'foo.log'), 'ignored\n', 'utf8');

    await expect(getSymlinkCandidates(root)).resolves.toEqual([]);
  });

  it('does not include a default candidate that is not ignored', async () => {
    const root = initRepository();
    fs.mkdirSync(path.join(root, 'node_modules'));
    fs.writeFileSync(path.join(root, 'node_modules', 'package.json'), '{}\n', 'utf8');

    await expect(getSymlinkCandidates(root)).resolves.toEqual([]);
  });

  it('filters entries managed internally by Parallel Code', async () => {
    const root = initRepository();
    const sandboxArtifacts = [
      '.bash_profile',
      '.bashrc',
      '.gitconfig',
      '.gitmodules',
      '.mcp.json',
      '.profile',
      '.ripgreprc',
      '.zprofile',
      '.zshrc',
    ];
    fs.writeFileSync(path.join(root, '.gitignore'), '.claude/\ndist/\n', 'utf8');
    fs.mkdirSync(path.join(root, '.claude'));
    fs.writeFileSync(path.join(root, '.claude', 'settings.json'), '{}\n', 'utf8');
    fs.mkdirSync(path.join(root, 'dist'));
    fs.writeFileSync(path.join(root, 'dist', 'app.js'), 'built\n', 'utf8');
    fs.appendFileSync(
      path.join(root, '.git', 'info', 'exclude'),
      sandboxArtifacts.map((name) => `/${name}`).join('\n') + '\n',
    );
    for (const name of sandboxArtifacts) {
      fs.writeFileSync(path.join(root, name), 'sandbox artifact\n', 'utf8');
    }

    await expect(getSymlinkCandidates(root)).resolves.toEqual([{ name: 'dist', isDefault: false }]);
  });

  it('filters the Parallel Code worktree container without hiding a singular name', async () => {
    const root = initRepository();
    fs.writeFileSync(path.join(root, '.gitignore'), '.worktree/\n.worktrees/\ndist/\n', 'utf8');
    fs.mkdirSync(path.join(root, '.worktree'));
    fs.writeFileSync(path.join(root, '.worktree', 'user.txt'), 'user directory\n', 'utf8');
    fs.mkdirSync(path.join(root, '.worktrees'));
    fs.writeFileSync(path.join(root, '.worktrees', 'task.txt'), 'managed worktree\n', 'utf8');
    fs.mkdirSync(path.join(root, 'dist'));
    fs.writeFileSync(path.join(root, 'dist', 'app.js'), 'built\n', 'utf8');

    await expect(getSymlinkCandidates(root)).resolves.toEqual([
      { name: '.worktree', isDefault: false },
      { name: 'dist', isDefault: false },
    ]);
  });

  it('does not offer .agents when only its Antigravity MCP config is ignored', async () => {
    const root = initRepository();
    fs.writeFileSync(path.join(root, '.gitignore'), 'dist/\n', 'utf8');
    fs.appendFileSync(path.join(root, '.git', 'info', 'exclude'), '/.agents/mcp_config.json\n');
    fs.mkdirSync(path.join(root, '.agents'));
    fs.writeFileSync(path.join(root, '.agents', 'mcp_config.json'), '{}\n', 'utf8');
    fs.mkdirSync(path.join(root, 'dist'));
    fs.writeFileSync(path.join(root, 'dist', 'app.js'), 'built\n', 'utf8');

    await expect(getSymlinkCandidates(root)).resolves.toEqual([{ name: 'dist', isDefault: false }]);
  });

  it('does not show a directory whose contents are ignored by *.log', async () => {
    const root = initRepository();
    fs.writeFileSync(path.join(root, '.gitignore'), '*.log\n', 'utf8');
    fs.mkdirSync(path.join(root, 'logs'));
    fs.writeFileSync(path.join(root, 'logs', 'app.log'), 'ignored\n', 'utf8');

    await expect(getSymlinkCandidates(root)).resolves.toEqual([]);

    await createWorktree(root, 'task-logs', []);
    const exclude = fs.readFileSync(path.join(root, '.git', 'info', 'exclude'), 'utf8');
    expect(exclude).not.toContain('/logs');
  });

  it('does not show a directory whose contents are ignored by coverage/*', async () => {
    const root = initRepository();
    fs.writeFileSync(path.join(root, '.gitignore'), 'coverage/*\n', 'utf8');
    fs.mkdirSync(path.join(root, 'coverage'));
    fs.writeFileSync(path.join(root, 'coverage', 'lcov.info'), 'ignored\n', 'utf8');

    await expect(getSymlinkCandidates(root)).resolves.toEqual([]);

    await createWorktree(root, 'task-coverage', []);
    const exclude = fs.readFileSync(path.join(root, '.git', 'info', 'exclude'), 'utf8');
    expect(exclude).not.toContain('/coverage');
  });

  it('does not show a directory whose contents are ignored by *.tmp', async () => {
    const root = initRepository();
    fs.writeFileSync(path.join(root, '.gitignore'), '*.tmp\n', 'utf8');
    fs.mkdirSync(path.join(root, 'tmp'));
    fs.writeFileSync(path.join(root, 'tmp', 'foo.tmp'), 'ignored\n', 'utf8');

    await expect(getSymlinkCandidates(root)).resolves.toEqual([]);

    await createWorktree(root, 'task-tmp', []);
    const exclude = fs.readFileSync(path.join(root, '.git', 'info', 'exclude'), 'utf8');
    expect(exclude).not.toContain('/tmp');
  });

  it('handles non-ASCII directory names', async () => {
    const root = initRepository();
    fs.writeFileSync(path.join(root, '.gitignore'), 'dàta/\n', 'utf8');
    fs.mkdirSync(path.join(root, 'dàta'));
    fs.writeFileSync(path.join(root, 'dàta', 'file.txt'), 'data\n', 'utf8');

    await expect(getSymlinkCandidates(root)).resolves.toEqual([{ name: 'dàta', isDefault: false }]);

    const result = await createWorktree(root, 'task-data', ['dàta']);
    const target = path.join(result.path, 'dàta');
    expect(fs.lstatSync(target).isSymbolicLink()).toBe(true);
    expect(fs.realpathSync(target)).toBe(fs.realpathSync(path.join(root, 'dàta')));
    const exclude = fs.readFileSync(path.join(root, '.git', 'info', 'exclude'), 'utf8');
    expect(exclude).toContain('/dàta');
  });

  it('writes an exclude entry that matches a trailing-space name exactly', async () => {
    const root = initRepository();
    // Directory-only ignore rule for a directory whose name ends in a space.
    fs.writeFileSync(path.join(root, '.gitignore'), 'foo\\ /\n', 'utf8');
    fs.mkdirSync(path.join(root, 'foo '));
    fs.writeFileSync(path.join(root, 'foo ', 'f.txt'), 'x\n', 'utf8');
    // Same name without the trailing space: not ignored, never a candidate.
    fs.mkdirSync(path.join(root, 'foo'));
    fs.writeFileSync(path.join(root, 'foo', 'f.txt'), 'x\n', 'utf8');

    await expect(getSymlinkCandidates(root)).resolves.toEqual([{ name: 'foo ', isDefault: false }]);

    await createWorktree(root, 'task-trailing-space', ['foo ']);

    // Raw execFileSync — the shared git() helper trims stdout and would eat
    // the trailing space this test is about.
    expect(execFileSync('git', ['check-ignore', 'foo '], { cwd: root, encoding: 'utf8' })).toBe(
      'foo \n',
    );
    expect(() => git(root, ['check-ignore', 'foo'])).toThrow();
  });

  it('returns an empty list and warns when the git probe fails', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-code-not-a-repo-'));
    tempDirs.push(root);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(getSymlinkCandidates(root)).resolves.toEqual([]);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it('handles non-ASCII file names', async () => {
    const root = initRepository();
    fs.writeFileSync(path.join(root, '.gitignore'), 'nöte.txt\n', 'utf8');
    fs.writeFileSync(path.join(root, 'nöte.txt'), 'notes\n', 'utf8');

    await expect(getSymlinkCandidates(root)).resolves.toEqual([
      { name: 'nöte.txt', isDefault: false },
    ]);
    expect(fs.existsSync(path.join(root, 'nöte.txt'))).toBe(true);
  });

  it('finds root candidates even above a tracked directory full of ignored files', async () => {
    const root = initRepository();
    fs.mkdirSync(path.join(root, 'src'));
    fs.writeFileSync(path.join(root, 'src', 'tracked.ts'), 'export {};\n', 'utf8');
    git(root, ['add', 'src/tracked.ts']);
    git(root, [
      '-c',
      'user.name=Parallel Code Tests',
      '-c',
      'user.email=tests@parallel-code.local',
      'commit',
      '-m',
      'track source directory',
    ]);
    fs.writeFileSync(path.join(root, '.gitignore'), '*.log\nnode_modules/\n', 'utf8');
    // 5000 nested ignored files with 240-char names (just under the 255 fs
    // limit): ≈1.2 MB of output, ~17% above the old 1 MiB execFile default —
    // unbounded enumeration of these used to blow the exec buffer and lose
    // every candidate, node_modules included.
    for (let i = 0; i < 5000; i++) {
      const name = `f${i}-`.padEnd(236, 'x') + '.log';
      fs.writeFileSync(path.join(root, 'src', name), 'ignored\n', 'utf8');
    }
    fs.mkdirSync(path.join(root, 'node_modules'));
    fs.writeFileSync(path.join(root, 'node_modules', 'package.json'), '{}\n', 'utf8');

    await expect(getSymlinkCandidates(root)).resolves.toEqual([
      { name: 'node_modules', isDefault: true },
    ]);
  }, 60000);

  it('returns a root-level ignored file named like a git flag without hanging', async () => {
    const root = initRepository();
    fs.writeFileSync(path.join(root, '.gitignore'), '/--stdin\n', 'utf8');
    fs.writeFileSync(path.join(root, '--stdin'), 'tricky\n', 'utf8');

    // The default 5s test timeout is the hang tripwire: the old per-candidate
    // `git check-ignore` re-verification parsed `--stdin` as a flag and waited
    // on stdin forever.
    await expect(getSymlinkCandidates(root)).resolves.toEqual([
      { name: '--stdin', isDefault: false },
    ]);
  });

  it('does not show a dot-directory whose contents alone are ignored', async () => {
    const root = initRepository();
    fs.writeFileSync(path.join(root, '.gitignore'), '*.log\n', 'utf8');
    fs.mkdirSync(path.join(root, '.hidden'));
    fs.writeFileSync(path.join(root, '.hidden', 'app.log'), 'ignored\n', 'utf8');

    await expect(getSymlinkCandidates(root)).resolves.toEqual([]);
  });

  // Git accepts yes/on/1 and case variants as boolean true — every synonym
  // must enable case folding, not just the literal string "true".
  for (const ignoreCaseValue of ['true', 'yes', 'on', '1', 'TRUE']) {
    it(`filters case variants of reserved names when core.ignorecase=${ignoreCaseValue}`, async () => {
      const root = initRepository();
      git(root, ['config', 'core.ignorecase', ignoreCaseValue]);
      fs.writeFileSync(
        path.join(root, '.gitignore'),
        '.worktrees/\nnode_modules/\n.claude/\n',
        'utf8',
      );
      fs.mkdirSync(path.join(root, '.WORKTREES'));
      fs.writeFileSync(path.join(root, '.WORKTREES', 'task.txt'), 'managed worktree\n', 'utf8');
      fs.mkdirSync(path.join(root, '.CLAUDE'));
      fs.writeFileSync(path.join(root, '.CLAUDE', 'settings.json'), '{}\n', 'utf8');
      fs.mkdirSync(path.join(root, 'Node_Modules'));
      fs.writeFileSync(path.join(root, 'Node_Modules', 'package.json'), '{}\n', 'utf8');

      // .WORKTREES / .CLAUDE must never be offered (self-referential symlink
      // loop / bwrap breakage); Node_Modules is a legitimate candidate and is
      // recognized as a default despite the case difference.
      await expect(getSymlinkCandidates(root)).resolves.toEqual([
        { name: 'Node_Modules', isDefault: true },
      ]);
    });
  }
});

describe('createWorktree', () => {
  it('keeps the event loop responsive while awaiting sandbox files', async () => {
    const root = initRepository();
    const source = path.join(root, '.claude');
    fs.mkdirSync(path.join(source, 'skills'), { recursive: true });
    fs.writeFileSync(path.join(source, 'skills', 'example.md'), 'skill content');
    fs.writeFileSync(path.join(source, 'settings.json'), '{"permissions":{}}');
    fs.mkdirSync(path.join(source, 'plans'));
    fs.writeFileSync(path.join(source, 'plans', 'old.md'), 'old plan');
    fs.writeFileSync(path.join(source, 'steps.json'), '{}');

    const copy = fs.promises.cp.bind(fs.promises);
    let resumeCopy!: () => void;
    const gate = new Promise<void>((resolve) => (resumeCopy = resolve));
    const copySpy = vi.spyOn(fs.promises, 'cp').mockImplementation(async (...args) => {
      await gate;
      return copy(...args);
    });
    let finished = false;
    const creation = createWorktree(root, 'task-async-copy', []).then((result) => {
      finished = true;
      return result;
    });
    try {
      // Git makes the worktree first, which takes a busy Windows machine more than a second.
      await vi.waitFor(() => expect(copySpy).toHaveBeenCalled(), { timeout: 10_000 });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(finished).toBe(false);
    } finally {
      resumeCopy();
      await creation.finally(() => copySpy.mockRestore());
    }

    const target = path.join((await creation).path, '.claude');
    expect(fs.readFileSync(path.join(target, 'skills', 'example.md'), 'utf8')).toBe(
      'skill content',
    );
    expect(fs.readFileSync(path.join(target, 'settings.json'), 'utf8')).toBe('{"permissions":{}}');
    expect(fs.readFileSync(path.join(target, 'settings.local.json'), 'utf8')).toBe('{}\n');
    expect(fs.existsSync(path.join(target, 'plans'))).toBe(false);
    expect(fs.existsSync(path.join(target, 'steps.json'))).toBe(false);
  }, 20_000);

  it('git-excludes the worktree container so the project root stays clean', async () => {
    const root = initRepository();

    await createWorktree(root, 'task-container', []);

    const exclude = fs.readFileSync(path.join(root, '.git', 'info', 'exclude'), 'utf8');
    expect(exclude).toContain('/.worktrees/');
    expect(git(root, ['status', '--porcelain'])).toBe('');
  });

  it('symlinks a selected ignored directory from the main checkout', async () => {
    const root = initRepository();
    fs.writeFileSync(path.join(root, '.gitignore'), 'dist/\n', 'utf8');
    const source = path.join(root, 'dist');
    fs.mkdirSync(source);
    fs.writeFileSync(path.join(source, 'app.js'), 'built\n', 'utf8');

    const result = await createWorktree(root, 'task-symlink', ['dist']);
    const target = path.join(result.path, 'dist');

    expect(fs.lstatSync(target).isSymbolicLink()).toBe(true);
    expect(fs.realpathSync(target)).toBe(fs.realpathSync(source));
  });

  it('materializes node_modules as a real directory of per-entry links', async () => {
    const root = initRepository();
    fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules/\n', 'utf8');
    const source = path.join(root, 'node_modules');
    fs.mkdirSync(path.join(source, 'left-pad'), { recursive: true });
    fs.writeFileSync(path.join(source, 'left-pad', 'index.js'), 'module.exports = 1;\n', 'utf8');
    fs.mkdirSync(path.join(source, '.vite'));

    const result = await createWorktree(root, 'task-nm-entries', ['node_modules']);
    const target = path.join(result.path, 'node_modules');

    expect(fs.lstatSync(target).isSymbolicLink()).toBe(false);
    expect(fs.lstatSync(target).isDirectory()).toBe(true);
    expect(fs.lstatSync(path.join(target, 'left-pad')).isSymbolicLink()).toBe(true);
    // The source's cache dir is not linked — tools create a writable one.
    expect(fs.existsSync(path.join(target, '.vite'))).toBe(false);
    // The real directory is still invisible to git in the worktree.
    expect(git(result.path, ['status', '--porcelain'])).not.toContain('node_modules');
  });

  it('links the node_modules of tracked workspace packages too', async () => {
    const root = initWorkspaceRepository();
    // Ignored in the main checkout and absent from the worktree: nothing to link into.
    fs.mkdirSync(path.join(root, 'scratch', 'node_modules', 'tmp'), { recursive: true });

    const result = await createWorktree(root, 'task-nm-nested', ['node_modules']);
    const nested = path.join(result.path, 'packages', 'core', 'node_modules');

    expect(fs.lstatSync(nested).isDirectory()).toBe(true);
    expect(fs.lstatSync(path.join(nested, 'vitest')).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(path.join(result.path, 'scratch'))).toBe(false);
    expect(git(result.path, ['status', '--porcelain'])).not.toContain('node_modules');
  });

  it('silently rejects selected names nested below the repository root', async () => {
    const root = initRepository();
    fs.mkdirSync(path.join(root, 'foo', 'bar'), { recursive: true });
    fs.writeFileSync(path.join(root, 'foo', 'tracked.txt'), 'tracked\n', 'utf8');
    git(root, ['add', 'foo/tracked.txt']);
    git(root, [
      '-c',
      'user.name=Parallel Code Tests',
      '-c',
      'user.email=tests@parallel-code.local',
      'commit',
      '-m',
      'track parent directory',
    ]);

    const result = await createWorktree(root, 'task-nested', ['foo/bar']);

    expect(fs.existsSync(path.join(result.path, 'foo', 'tracked.txt'))).toBe(true);
    expect(fs.existsSync(path.join(result.path, 'foo', 'bar'))).toBe(false);
  });

  it('creates a symlink for a name containing a `..` substring', async () => {
    const root = initRepository();
    fs.mkdirSync(path.join(root, 'foo..bar'));
    fs.writeFileSync(path.join(root, 'foo..bar', 'file.txt'), 'data\n', 'utf8');

    const result = await createWorktree(root, 'task-dotdot', ['foo..bar']);
    const target = path.join(result.path, 'foo..bar');

    expect(fs.lstatSync(target).isSymbolicLink()).toBe(true);
    expect(fs.realpathSync(target)).toBe(fs.realpathSync(path.join(root, 'foo..bar')));
  });

  for (const ignoreCaseValue of ['true', 'yes', 'on', '1', 'TRUE']) {
    it(`refuses a case variant of the worktree container when core.ignorecase=${ignoreCaseValue}`, async () => {
      const root = initRepository();
      git(root, ['config', 'core.ignorecase', ignoreCaseValue]);
      fs.mkdirSync(path.join(root, '.WORKTREES'));
      fs.writeFileSync(path.join(root, '.WORKTREES', 'task.txt'), 'managed worktree\n', 'utf8');

      // Even if the UI (or a bug above it) passes a reserved name through, the
      // backend must not link the worktree container into its own child.
      const result = await createWorktree(root, 'task-reserved', ['.WORKTREES']);

      expect(fs.existsSync(path.join(result.path, '.WORKTREES'))).toBe(false);
    });
  }
});

describe('createWorktree copy mode', () => {
  function ignoredRepository(): string {
    const root = initRepository();
    fs.writeFileSync(path.join(root, '.gitignore'), '.env\nconfig/\n', 'utf8');
    git(root, ['add', '.gitignore']);
    git(root, [
      '-c',
      'user.name=Parallel Code Tests',
      '-c',
      'user.email=tests@parallel-code.local',
      'commit',
      '-m',
      'ignore',
    ]);
    fs.writeFileSync(path.join(root, '.env'), 'SECRET=main\n', 'utf8');
    fs.mkdirSync(path.join(root, 'config'));
    fs.writeFileSync(path.join(root, 'config', 'local.json'), '{"a":1}\n', 'utf8');
    return root;
  }

  it('copies a file and a directory instead of linking them', async () => {
    const root = ignoredRepository();
    const { path: worktreePath } = await createWorktree(root, 'task/copy', [], undefined, false, [
      '.env',
      'config',
    ]);

    const envCopy = path.join(worktreePath, '.env');
    expect(fs.lstatSync(envCopy).isSymbolicLink()).toBe(false);
    expect(fs.readFileSync(envCopy, 'utf8')).toBe('SECRET=main\n');
    expect(fs.lstatSync(path.join(worktreePath, 'config')).isDirectory()).toBe(true);

    // Isolated: a write in the worktree never reaches the main checkout.
    fs.writeFileSync(envCopy, 'SECRET=task\n', 'utf8');
    expect(fs.readFileSync(path.join(root, '.env'), 'utf8')).toBe('SECRET=main\n');
    // The branch's own .gitignore still hides the copies.
    expect(git(worktreePath, ['status', '--porcelain', '--', '.env', 'config'])).toBe('');
  });

  it('copies rather than links a name sent in both lists', async () => {
    const root = ignoredRepository();
    const { path: worktreePath } = await createWorktree(
      root,
      'task/both',
      ['.env'],
      undefined,
      false,
      ['.env'],
    );
    expect(fs.lstatSync(path.join(worktreePath, '.env')).isSymbolicLink()).toBe(false);
  });

  it('rejects names that could escape the worktree or are reserved', async () => {
    const root = ignoredRepository();
    fs.mkdirSync(path.join(root, '.claude'));
    const { path: worktreePath } = await createWorktree(root, 'task/escape', [], undefined, false, [
      '../outside',
      '.claude',
      'config/local.json',
    ]);
    expect(fs.existsSync(path.join(path.dirname(root), 'outside'))).toBe(false);
    expect(fs.existsSync(path.join(worktreePath, 'config'))).toBe(false);
    // .claude is seeded by the sandbox setup as a real directory, never copied wholesale.
    expect(fs.lstatSync(path.join(worktreePath, '.claude')).isSymbolicLink()).toBe(false);
  });

  it('keeps symlinks inside a copy as links, and removal never follows them', async () => {
    const root = ignoredRepository();
    const precious = path.join(root, 'tracked.txt');
    fs.symlinkSync(precious, path.join(root, 'config', 'link-to-main'));
    fs.mkdirSync(path.join(root, 'config', 'nested'));
    fs.symlinkSync(root, path.join(root, 'config', 'nested', 'main-checkout'));

    const { path: worktreePath } = await createWorktree(root, 'task/links', [], undefined, false, [
      'config',
    ]);
    const copiedLink = path.join(worktreePath, 'config', 'link-to-main');
    expect(fs.lstatSync(copiedLink).isSymbolicLink()).toBe(true);
    expect(fs.readlinkSync(copiedLink)).toBe(precious);

    await removeWorktree(root, 'task/links', true, worktreePath);

    expect(fs.existsSync(worktreePath)).toBe(false);
    expect(fs.readFileSync(precious, 'utf8')).toBe('initial\n');
    expect(fs.existsSync(path.join(root, 'config', 'local.json'))).toBe(true);
  });

  // As npm, pnpm and agents link folders on Windows.
  it('removes junctions with the worktree, but not what they lead to', async () => {
    const root = ignoredRepository();
    const library = path.join(root, 'library');
    fs.mkdirSync(library);
    fs.writeFileSync(path.join(library, 'index.js'), 'library\n');
    const { path: worktreePath } = await createWorktree(root, 'task/junctions', []);
    const own = path.join(worktreePath, 'a-package');
    fs.mkdirSync(own);
    fs.symlinkSync(library, path.join(worktreePath, 'library'), 'junction');
    // The folder of this one goes first.
    fs.symlinkSync(own, path.join(worktreePath, 'z-link'), 'junction');

    await removeWorktree(root, 'task/junctions', true, worktreePath);

    expect(fs.existsSync(worktreePath)).toBe(false);
    expect(fs.readFileSync(path.join(library, 'index.js'), 'utf8')).toBe('library\n');
  });

  it('says what is in use on Windows, rather than that a container left it behind', async () => {
    const root = ignoredRepository();
    const { path: worktreePath } = await createWorktree(root, 'task/in-use', []);
    actAsOnWindows();
    const inUse = "EBUSY: resource busy or locked, unlink 'C:\\task\\log.txt'";
    const rm = vi.spyOn(fs.promises, 'rm').mockRejectedValue(new Error(inUse));
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    onTestFinished(() => {
      vi.useRealTimers();
      rm.mockRestore();
    });

    const removal = expect(removeWorktree(root, 'task/in-use', true, worktreePath)).rejects.toThrow(
      inUse,
    );
    await vi.waitFor(() => expect(rm).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(10_000);
    await removal;
  });

  it('copies what a top-level symlinked entry points at, so the copy never dangles', async () => {
    const root = ignoredRepository();
    const shared = fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-code-shared-'));
    tempDirs.push(shared);
    fs.writeFileSync(path.join(shared, 'env'), 'SHARED=1\n', 'utf8');
    fs.rmSync(path.join(root, '.env'));
    fs.symlinkSync(path.relative(root, path.join(shared, 'env')), path.join(root, '.env'));

    const { path: worktreePath } = await createWorktree(
      root,
      'task/linked-env',
      [],
      undefined,
      false,
      ['.env'],
    );
    const copy = path.join(worktreePath, '.env');
    expect(fs.lstatSync(copy).isSymbolicLink()).toBe(false);
    expect(fs.readFileSync(copy, 'utf8')).toBe('SHARED=1\n');
  });

  it('leaves a project without copies exactly as before', async () => {
    const root = ignoredRepository();
    const { path: worktreePath } = await createWorktree(root, 'task/plain', ['.env']);
    expect(fs.lstatSync(path.join(worktreePath, '.env')).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(path.join(worktreePath, 'config'))).toBe(false);
  });
});

describe('sandbox setup lifecycle', () => {
  function pauseDirectoryCopy() {
    const copy = fs.promises.cp.bind(fs.promises);
    let resume!: () => void;
    const gate = new Promise<void>((resolve) => (resume = resolve));
    const spy = vi
      .spyOn(fs.promises, 'cp')
      .mockImplementationOnce(async (source, target, options) => {
        // Recursive copying creates the directory before filling its contents.
        await fs.promises.mkdir(target, { recursive: true });
        await gate;
        return copy(source, target, options);
      });
    return { resume, spy };
  }

  function addSourceSkill(root: string) {
    fs.mkdirSync(path.join(root, '.claude', 'skills'), { recursive: true });
    fs.writeFileSync(path.join(root, '.claude', 'skills', 'rule.md'), 'required instructions');
  }

  it.each([false, true])(
    'shares unfinished setup across agents (path alias: %s)',
    async (alias) => {
      const root = initRepository();
      const worktree = (await createWorktree(root, 'task-shared-setup', [])).path;
      addSourceSkill(root);
      const secondPath = alias ? path.join(root, 'worktree-alias') : worktree;
      if (alias) fs.symlinkSync(worktree, secondPath);

      const { resume, spy } = pauseDirectoryCopy();
      const first = ensureClaudeSandboxFiles(worktree, root);
      let second: Promise<void> | undefined;
      let secondFinished = false;
      try {
        await vi.waitFor(() =>
          expect(fs.existsSync(path.join(worktree, '.claude', 'skills'))).toBe(true),
        );
        second = ensureClaudeSandboxFiles(secondPath, root).then(() => {
          secondFinished = true;
        });
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(secondFinished).toBe(false);
        expect(spy).toHaveBeenCalledOnce();
      } finally {
        resume();
        await Promise.all([first, second]).finally(() => spy.mockRestore());
      }
      expect(fs.readFileSync(path.join(secondPath, '.claude', 'skills', 'rule.md'), 'utf8')).toBe(
        'required instructions',
      );

      // Settled setup must not be cached forever: subsequent spawns backfill new files.
      fs.writeFileSync(path.join(root, '.claude', 'new-setting.json'), '{}');
      await ensureClaudeSandboxFiles(worktree, root);
      expect(fs.existsSync(path.join(worktree, '.claude', 'new-setting.json'))).toBe(true);
    },
  );

  it('waits for copying before removing a worktree and rejects setup during removal', async () => {
    const root = initRepository();
    const branch = 'task-remove-during-setup';
    const worktree = (await createWorktree(root, branch, [])).path;
    addSourceSkill(root);

    const { resume, spy } = pauseDirectoryCopy();
    const setup = ensureClaudeSandboxFiles(worktree, root);
    let removal: Promise<void> | undefined;
    let removed = false;
    try {
      await vi.waitFor(() =>
        expect(fs.existsSync(path.join(worktree, '.claude', 'skills'))).toBe(true),
      );
      removal = removeWorktree(root, branch, true).then(() => {
        removed = true;
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(removed).toBe(false);
      expect(fs.existsSync(worktree)).toBe(true);
      await expect(ensureClaudeSandboxFiles(worktree, root)).rejects.toThrow(
        'Worktree is being removed',
      );
    } finally {
      resume();
      await Promise.all([setup, removal]).finally(() => spy.mockRestore());
    }
    expect(fs.existsSync(worktree)).toBe(false);
    expect(git(root, ['branch', '--list', branch])).toBe('');
  });
});

describe('a locked worktree', () => {
  /** A task's worktree with a file that git has no copy of. */
  async function lockedWorktree(...reason: string[]) {
    const root = initRepository();
    const { path: worktreePath } = await createWorktree(root, 'task/locked', []);
    const notes = path.join(worktreePath, 'notes.txt');
    fs.writeFileSync(notes, 'mine\n');
    git(root, ['worktree', 'lock', ...reason, worktreePath]);
    return { root, worktreePath, notes };
  }

  it.each<[string, () => void]>([
    ['here', () => undefined],
    ['on Windows', actAsOnWindows],
  ])('stays until it is unlocked %s', async (_where, arrange) => {
    const { root, worktreePath, notes } = await lockedWorktree();
    arrange();

    await expect(removeWorktree(root, 'task/locked', true, worktreePath)).rejects.toThrow(
      `The worktree ${worktreePath} is locked, so it was not deleted. ` +
        `To delete it, run \`git worktree unlock "${worktreePath}"\` in ${root} and try again.`,
    );
    expect(fs.readFileSync(notes, 'utf8')).toBe('mine\n');
    expect(git(root, ['branch', '--list', 'task/locked'])).toContain('task/locked');

    git(root, ['worktree', 'unlock', worktreePath]);
    await removeWorktree(root, 'task/locked', true, worktreePath);
    expect(fs.existsSync(worktreePath)).toBe(false);
    expect(git(root, ['branch', '--list', 'task/locked'])).toBe('');
  });

  it('says what it is locked for', async () => {
    const { root, worktreePath } = await lockedWorktree('--reason', 'an agent works here');
    await expect(removeWorktree(root, 'task/locked', true, worktreePath)).rejects.toThrow(
      `The worktree ${worktreePath} is locked (an agent works here), so it was not deleted.`,
    );
  });

  it('is found through a link to its project', async () => {
    const { root, notes } = await lockedWorktree();
    const link = `${root}-link`;
    fs.symlinkSync(root, link, 'junction');
    tempDirs.push(link);
    await expect(removeWorktree(link, 'task/locked', true)).rejects.toThrow('is locked');
    expect(fs.readFileSync(notes, 'utf8')).toBe('mine\n');
  });

  it('is not replaced by that of a new task', async () => {
    const { root, notes } = await lockedWorktree();
    await expect(createWorktree(root, 'task/locked', [], undefined, true)).rejects.toThrow(
      'is locked',
    );
    expect(fs.readFileSync(notes, 'utf8')).toBe('mine\n');
  });

  it('stays when git cannot say whether it is locked', async () => {
    const { root, worktreePath, notes } = await lockedWorktree();
    fs.renameSync(path.join(root, '.git'), path.join(root, 'git-backup'));
    await expect(removeWorktree(root, 'task/locked', false, worktreePath)).rejects.toThrow(
      `The worktree ${worktreePath} was not deleted, as Git could not say whether it is locked: ` +
        'fatal: not a git repository',
    );
    await expect(removeWorktree(root, 'task/locked', false, worktreePath)).rejects.toThrow(
      `Fix that in ${root} and try again. If you cannot, delete the folder yourself, turn off ` +
        "branch deletion in the project's settings and close the task in the app.",
    );
    expect(fs.readFileSync(notes, 'utf8')).toBe('mine\n');

    // The way out that the message names, for a repository that is gone for good.
    fs.rmSync(worktreePath, { recursive: true });
    await expect(removeWorktree(root, 'task/locked', false, worktreePath)).resolves.toBeUndefined();
  });

  it.skipIf(process.platform === 'win32')('stays with a git that does not list locks', async () => {
    const { root, worktreePath, notes } = await lockedWorktree('--reason', 'an agent works here');
    // As git before 2.31.
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-code-old-git-'));
    tempDirs.push(bin);
    const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    const script = `#!/bin/sh
[ "$1 $2" = "worktree list" ] || exec "${realGit}" "$@"
"${realGit}" "$@" | sed '/^locked/d'
`;
    fs.writeFileSync(path.join(bin, 'git'), script, { mode: 0o755 });
    vi.stubEnv('PATH', `${bin}${path.delimiter}${process.env.PATH}`);
    expect(git(root, ['worktree', 'list', '--porcelain'])).not.toContain('locked an agent');

    await expect(removeWorktree(root, 'task/locked', true, worktreePath)).rejects.toThrow(
      `The worktree ${worktreePath} is locked (an agent works here), so it was not deleted.`,
    );
    expect(fs.readFileSync(notes, 'utf8')).toBe('mine\n');
  });

  it('stays after its project was moved', async () => {
    const { root, worktreePath } = await lockedWorktree('--reason', 'an agent works here');
    // Git goes on listing the worktree where it was.
    const listed = fs.realpathSync.native(worktreePath);
    const moved = `${root}-moved`;
    fs.renameSync(root, moved);
    tempDirs.push(moved);
    const movedWorktree = path.join(moved, '.worktrees', 'task', 'locked');
    const notes = path.join(movedWorktree, 'notes.txt');

    await expect(removeWorktree(moved, 'task/locked', true, movedWorktree)).rejects.toThrow(
      `The worktree ${movedWorktree} is locked (an agent works here), so it was not deleted. ` +
        `To delete it, run \`git worktree unlock "${listed}"\` in ${moved} and try again.`,
    );
    expect(fs.readFileSync(notes, 'utf8')).toBe('mine\n');

    git(moved, ['worktree', 'unlock', listed]);
    await removeWorktree(moved, 'task/locked', true, movedWorktree);
    expect(fs.existsSync(movedWorktree)).toBe(false);
    expect(git(moved, ['branch', '--list', 'task/locked'])).toBe('');
  });

  it('is found by its folder when its .git file is gone', async () => {
    const { root, worktreePath, notes } = await lockedWorktree();
    fs.rmSync(path.join(worktreePath, '.git'));
    await expect(removeWorktree(root, 'task/locked', true, worktreePath)).rejects.toThrow(
      'is locked',
    );
    expect(fs.readFileSync(notes, 'utf8')).toBe('mine\n');
  });

  it('does not keep another one', async () => {
    const { root, notes } = await lockedWorktree();
    const { path: other } = await createWorktree(root, 'task/other', []);
    await removeWorktree(root, 'task/other', true, other);
    expect(fs.existsSync(other)).toBe(false);
    expect(fs.readFileSync(notes, 'utf8')).toBe('mine\n');
  });

  it('stays in a copy of its project', async () => {
    const { root, worktreePath } = await lockedWorktree();
    const copy = `${root}-copy`;
    fs.cpSync(root, copy, { recursive: true, verbatimSymlinks: true });
    tempDirs.push(copy);
    const copied = path.join(copy, path.relative(root, worktreePath));
    await expect(removeWorktree(copy, 'task/locked', true, copied)).rejects.toThrow('is locked');
    expect(fs.readFileSync(path.join(copied, 'notes.txt'), 'utf8')).toBe('mine\n');
  });

  it('does not keep an older one whose name in git it got', async () => {
    const root = initRepository();
    const { path: older } = await createWorktree(root, 'task/same', []);
    const moved = `${root}-moved`;
    fs.renameSync(root, moved);
    tempDirs.push(moved);
    // Git forgets the older one, as it is not where it was, and gives its name to the next.
    git(moved, ['worktree', 'prune']);
    const { path: newer } = await createWorktree(moved, 'feature/same', []);
    git(moved, ['worktree', 'lock', newer]);

    const olderNow = path.join(moved, path.relative(root, older));
    await removeWorktree(moved, 'task/same', true, olderNow);
    expect(fs.existsSync(olderNow)).toBe(false);
    expect(fs.existsSync(newer)).toBe(true);
  });

  describe('inside the worktree of a task', () => {
    /** A task's worktree with a locked one at `inside`, which holds a file git has no copy of. */
    async function withLockedInside(inside: string) {
      const root = initRepository();
      const { path: worktreePath } = await createWorktree(root, 'task/outer', []);
      const inner = path.join(worktreePath, inside);
      git(root, ['worktree', 'add', '--quiet', '-b', 'inner', inner]);
      fs.writeFileSync(path.join(inner, 'notes.txt'), 'mine\n');
      git(root, ['worktree', 'lock', '--reason', 'keep', inner]);
      return { root, worktreePath, inner, listed: fs.realpathSync.native(inner) };
    }

    it.each<[string, () => void]>([
      ['here', () => undefined],
      ['on Windows', actAsOnWindows],
    ])('keeps both until it is unlocked %s', async (_where, arrange) => {
      const { root, worktreePath, inner, listed } = await withLockedInside('review');
      arrange();

      await expect(removeWorktree(root, 'task/outer', true, worktreePath)).rejects.toThrow(
        `The worktree ${worktreePath} was not deleted, as the worktree review inside it is ` +
          `locked (keep). To delete both, run \`git worktree unlock "${listed}"\` in ${root} ` +
          'and try again.',
      );
      expect(fs.readFileSync(path.join(inner, 'notes.txt'), 'utf8')).toBe('mine\n');

      git(root, ['worktree', 'unlock', listed]);
      await removeWorktree(root, 'task/outer', true, worktreePath);
      expect(fs.existsSync(worktreePath)).toBe(false);
    });

    it.each<[string, (project: string, outer: string) => void]>([
      ['', () => undefined],
      [
        ' and only the outer one repaired',
        (project, outer) => git(project, ['worktree', 'repair', outer]),
      ],
      [
        ' and the .git file of the outer one lost',
        (_project, outer) => fs.rmSync(path.join(outer, '.git')),
      ],
    ])('keeps both after the project was moved%s', async (_what, arrange) => {
      const { root, listed } = await withLockedInside('review');
      const moved = `${root}-moved`;
      fs.renameSync(root, moved);
      tempDirs.push(moved);
      const outer = path.join(moved, '.worktrees', 'task', 'outer');
      arrange(moved, outer);
      await expect(removeWorktree(moved, 'task/outer', true, outer)).rejects.toThrow(
        `git worktree unlock "${listed}"`,
      );
      expect(fs.readFileSync(path.join(outer, 'review', 'notes.txt'), 'utf8')).toBe('mine\n');
    });

    // Claude Code locks those of its sub agents, and leaves the locks behind when it is killed.
    it.each(['.claude/worktrees/agent-1', 'packages/app/.claude/worktrees/agent-1'])(
      'does not keep the task when an agent made it (%s)',
      async (inside) => {
        const { root, worktreePath } = await withLockedInside(inside);
        await removeWorktree(root, 'task/outer', true, worktreePath);
        expect(fs.existsSync(worktreePath)).toBe(false);
      },
    );

    it('keeps both when it is inside the worktree of an agent', async () => {
      const { root, worktreePath, inner } = await withLockedInside(
        '.claude/worktrees/agent-1/review',
      );
      await expect(removeWorktree(root, 'task/outer', true, worktreePath)).rejects.toThrow(
        'inside it is locked (keep)',
      );
      expect(fs.readFileSync(path.join(inner, 'notes.txt'), 'utf8')).toBe('mine\n');
    });

    it('does not keep the task once its folder is gone', async () => {
      const { root, worktreePath, inner } = await withLockedInside('review');
      fs.rmSync(inner, { recursive: true });
      await removeWorktree(root, 'task/outer', true, worktreePath);
      expect(fs.existsSync(worktreePath)).toBe(false);
    });
  });
});

describe('refreshWorktreeNodeModules', () => {
  it('migrates a legacy whole-dir symlink and tops up new packages', async () => {
    const root = initRepository();
    const source = path.join(root, 'node_modules');
    fs.mkdirSync(path.join(source, 'pkg-a'), { recursive: true });

    const result = await createWorktree(root, 'task-nm-migrate', []);
    const target = path.join(result.path, 'node_modules');
    // Layout produced by createWorktree before per-entry links existed.
    fs.symlinkSync(source, target);

    fs.mkdirSync(path.join(source, 'pkg-b'));
    // A caller-resolved "not a repo" must be trusted, not re-detected.
    refreshWorktreeNodeModules(result.path, null);
    expect(fs.lstatSync(target).isSymbolicLink()).toBe(true);

    refreshWorktreeNodeModules(result.path, root);

    expect(fs.lstatSync(target).isSymbolicLink()).toBe(false);
    expect(fs.lstatSync(path.join(target, 'pkg-a')).isSymbolicLink()).toBe(true);
    expect(fs.lstatSync(path.join(target, 'pkg-b')).isSymbolicLink()).toBe(true);
  });

  it('backfills workspace package installs added after the worktree was created', async () => {
    const root = initWorkspaceRepository();
    const result = await createWorktree(root, 'task-nm-nested-refresh', ['node_modules']);
    const nested = path.join(result.path, 'packages', 'core', 'node_modules');
    fs.mkdirSync(path.join(root, 'packages', 'core', 'node_modules', 'tinybench'));

    refreshWorktreeNodeModules(result.path, root);

    expect(fs.lstatSync(path.join(nested, 'tinybench')).isSymbolicLink()).toBe(true);
  });

  it('backfills a workspace whose root install has nothing to link', async () => {
    const root = initBareRootWorkspaceRepository();
    const result = await createWorktree(root, 'task-nm-bare-root', ['node_modules']);
    const rootTree = path.join(result.path, 'node_modules');
    const nested = path.join(result.path, 'packages', 'core', 'node_modules');
    expect(fs.readdirSync(rootTree)).toEqual([]);
    expect(fs.lstatSync(path.join(nested, 'vitest')).isSymbolicLink()).toBe(true);
    // A tool cache the worktree wrote itself, e.g. Vite's.
    fs.mkdirSync(path.join(rootTree, '.vite'));
    fs.mkdirSync(path.join(root, 'packages', 'core', 'node_modules', 'tinybench'));

    refreshWorktreeNodeModules(result.path, root);

    expect(fs.lstatSync(path.join(nested, 'tinybench')).isSymbolicLink()).toBe(true);
  });

  it('leaves a workspace with nothing linked at the root alone after its own install', async () => {
    const root = initBareRootWorkspaceRepository();
    const result = await createWorktree(root, 'task-nm-bare-root-private', ['node_modules']);
    fs.writeFileSync(path.join(result.path, 'node_modules', '.modules.yaml'), 'x\n', 'utf8');
    fs.mkdirSync(path.join(root, 'packages', 'core', 'node_modules', 'tinybench'));

    refreshWorktreeNodeModules(result.path, root);

    const added = path.join(result.path, 'packages', 'core', 'node_modules', 'tinybench');
    expect(fs.lstatSync(added, { throwIfNoEntry: false })).toBeUndefined();
  });

  it('leaves workspace packages alone once the worktree ran its own package manager', async () => {
    const root = initWorkspaceRepository();
    fs.mkdirSync(path.join(root, 'packages', 'core', 'node_modules', 'tinybench'));
    const result = await createWorktree(root, 'task-nm-nested-private', ['node_modules']);
    const removed = path.join(result.path, 'packages', 'core', 'node_modules', 'vitest');
    // `pnpm --filter core remove vitest` unlinks the package and writes its
    // state only at the workspace root, keeping every other link.
    fs.unlinkSync(removed);
    fs.writeFileSync(path.join(result.path, 'node_modules', '.modules.yaml'), 'x\n', 'utf8');

    refreshWorktreeNodeModules(result.path, root);

    expect(fs.lstatSync(removed, { throwIfNoEntry: false })).toBeUndefined();
  });

  it('leaves the main checkout and unmanaged worktree installs untouched', async () => {
    const root = initRepository();
    const rootInstall = path.join(root, 'node_modules');
    fs.mkdirSync(path.join(rootInstall, 'pkg'), { recursive: true });

    const result = await createWorktree(root, 'task-nm-unmanaged', []);
    // A real install the user ran inside the worktree.
    const localInstall = path.join(result.path, 'node_modules');
    fs.mkdirSync(path.join(localInstall, 'other-pkg'), { recursive: true });

    refreshWorktreeNodeModules(root);
    refreshWorktreeNodeModules(result.path);

    expect(fs.lstatSync(path.join(rootInstall, 'pkg')).isDirectory()).toBe(true);
    expect(fs.lstatSync(path.join(localInstall, 'other-pkg')).isDirectory()).toBe(true);
    expect(fs.existsSync(path.join(localInstall, 'pkg'))).toBe(false);
  });

  it('leaves a worktree that does not share node_modules alone when a tool caches there', async () => {
    const root = initRepository();
    fs.mkdirSync(path.join(root, 'node_modules', 'pkg'), { recursive: true });
    const result = await createWorktree(root, 'task-nm-unshared-cache', []);
    const cacheOnly = path.join(result.path, 'node_modules');
    fs.mkdirSync(path.join(cacheOnly, '.vite'), { recursive: true });

    refreshWorktreeNodeModules(result.path, root);

    expect(fs.readdirSync(cacheOnly)).toEqual(['.vite']);
  });
});

describe('ensureSymlinkExcludes', () => {
  // Windows filenames cannot contain `*`, so the wildcard file cannot exist there.
  it.skipIf(process.platform === 'win32')(
    'escapes gitignore wildcards so similarly-named files stay visible',
    async () => {
      const root = initRepository();
      fs.writeFileSync(path.join(root, 'star*file'), 'a\n', 'utf8');
      fs.writeFileSync(path.join(root, 'starZZfile'), 'b\n', 'utf8');

      ensureSymlinkExcludes(root, ['star*file']);

      const status = git(root, ['status', '--porcelain']);
      expect(status).not.toContain('star*file');
      expect(status).toContain('starZZfile');
    },
  );
});

describe('claude settings placeholder excludes', () => {
  const excludePath = (root: string) => path.join(root, '.git', 'info', 'exclude');

  it('hides seeded settings placeholders from git status in a new worktree', async () => {
    const root = initRepository();

    const { path: worktreePath } = await createWorktree(root, 'task-claude-exclude', []);

    expect(fs.readFileSync(path.join(worktreePath, '.claude', 'settings.json'), 'utf8')).toBe(
      '{}\n',
    );
    expect(git(worktreePath, ['status', '--porcelain'])).toBe('');
    const exclude = fs.readFileSync(excludePath(root), 'utf8');
    expect(exclude).toContain('/.claude/settings.json');
    expect(exclude).toContain('/.claude/settings.local.json');
  });

  it('hides placeholders seeded into the main checkout and un-hides real content', async () => {
    const root = initRepository();

    await ensureClaudeSandboxFiles(root, root);
    expect(git(root, ['status', '--porcelain'])).toBe('');

    // A settings file with real content must surface again — and only it.
    fs.writeFileSync(path.join(root, '.claude', 'settings.json'), '{"permissions":{}}\n');
    await ensureClaudeSandboxFiles(root, root);

    const status = git(root, ['status', '--porcelain']);
    expect(status).toContain('.claude');
    const exclude = fs.readFileSync(excludePath(root), 'utf8');
    expect(exclude).not.toContain('/.claude/settings.json');
    expect(exclude).toContain('/.claude/settings.local.json');
  });

  it('keeps hiding settings.local.json once the app set its plans folder there', async () => {
    const root = initRepository();
    const { path: worktreePath } = await createWorktree(root, 'task-claude-plans', []);
    ensurePlansDirectory(worktreePath);
    const local = path.join(worktreePath, '.claude', 'settings.local.json');
    expect(fs.readFileSync(local, 'utf8')).toContain('plansDirectory');

    // The next agent start checks the files again.
    await ensureClaudeSandboxFiles(worktreePath, root);
    expect(git(worktreePath, ['status', '--porcelain'])).toBe('');

    // The user's own settings beside it are a change like any other.
    fs.writeFileSync(local, '{"plansDirectory":"./.claude/plans","permissions":{}}\n');
    await ensureClaudeSandboxFiles(worktreePath, root);
    expect(git(worktreePath, ['status', '--porcelain'])).toContain('.claude');
  });

  it('keeps a real settings.json seeded from the source visible in the worktree', async () => {
    const root = initRepository();
    fs.mkdirSync(path.join(root, '.claude'));
    fs.writeFileSync(path.join(root, '.claude', 'settings.json'), '{"permissions":{}}\n');

    const { path: worktreePath } = await createWorktree(root, 'task-claude-real', []);

    const status = git(worktreePath, ['status', '--porcelain']);
    expect(status).toContain('.claude');
    const exclude = fs.readFileSync(excludePath(root), 'utf8');
    expect(exclude).not.toContain('/.claude/settings.json');
    expect(exclude).toContain('/.claude/settings.local.json');
  });

  it('keeps a real settings.json in the main checkout visible when spawning in a worktree', async () => {
    const root = initRepository();
    const { path: worktreePath } = await createWorktree(root, 'task-two-checkout', []);

    // The worktree holds only placeholders; the main checkout gains real settings.
    fs.mkdirSync(path.join(root, '.claude'));
    fs.writeFileSync(path.join(root, '.claude', 'settings.json'), '{"permissions":{}}\n');
    fs.writeFileSync(path.join(root, '.claude', 'settings.local.json'), '{}\n');

    await ensureClaudeSandboxFiles(worktreePath, root);

    // The shared exclude pattern applies to every checkout — a real file in
    // the main checkout must stay visible even though the worktree's own copy
    // is still a placeholder.
    expect(git(root, ['status', '--porcelain'])).toContain('.claude');
    const exclude = fs.readFileSync(excludePath(root), 'utf8');
    expect(exclude).not.toContain('/.claude/settings.json');
    expect(exclude).toContain('/.claude/settings.local.json');
  });

  it('removes only its own managed entries, never identical user-written ones', async () => {
    const root = initRepository();
    fs.appendFileSync(excludePath(root), '/.claude/settings.json\n/custom-entry\n');

    await ensureClaudeSandboxFiles(root, root);
    fs.writeFileSync(path.join(root, '.claude', 'settings.json'), '{"a":1}\n');
    await ensureClaudeSandboxFiles(root, root);

    const exclude = fs.readFileSync(excludePath(root), 'utf8');
    // The user's own identical line and unrelated entries survive the removal.
    expect(exclude).toContain('/.claude/settings.json');
    expect(exclude).toContain('/custom-entry');
  });
});

describe('ensureClaudeSandboxFiles', () => {
  function makeWorktreeDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-code-claude-worktree-'));
    tempDirs.push(dir);
    return dir;
  }

  it('does not seed .claude/worktrees/ into a new worktree', async () => {
    const root = initRepository();
    const sourceWorktrees = path.join(root, '.claude', 'worktrees', 'some-agent-id');
    fs.mkdirSync(sourceWorktrees, { recursive: true });
    fs.writeFileSync(path.join(sourceWorktrees, 'marker.txt'), 'a nested worktree checkout\n');

    const worktreePath = makeWorktreeDir();
    await ensureClaudeSandboxFiles(worktreePath, root);

    expect(fs.existsSync(path.join(worktreePath, '.claude', 'worktrees'))).toBe(false);
  });

  it('still excludes plans/ and steps.json (pre-existing behavior)', async () => {
    const root = initRepository();
    fs.mkdirSync(path.join(root, '.claude', 'plans'), { recursive: true });
    fs.writeFileSync(path.join(root, '.claude', 'steps.json'), '{}\n');

    const worktreePath = makeWorktreeDir();
    await ensureClaudeSandboxFiles(worktreePath, root);

    expect(fs.existsSync(path.join(worktreePath, '.claude', 'plans'))).toBe(false);
    expect(fs.existsSync(path.join(worktreePath, '.claude', 'steps.json'))).toBe(false);
  });

  it('removes links left by the old seeding but keeps links the repository holds', async () => {
    const root = initRepository();
    fs.mkdirSync(path.join(root, '.claude', 'commands'), { recursive: true });
    fs.writeFileSync(path.join(root, 'AGENTS.md'), '# rules\n');

    const worktreePath = makeWorktreeDir();
    const claudeDir = path.join(worktreePath, '.claude');
    fs.mkdirSync(claudeDir);
    fs.symlinkSync(path.join(root, '.claude', 'commands'), path.join(claudeDir, 'commands'));
    fs.symlinkSync('../AGENTS.md', path.join(claudeDir, 'rules.md'));
    await ensureClaudeSandboxFiles(worktreePath, root);

    // The legacy link became a real directory seeded from the source.
    expect(fs.lstatSync(path.join(claudeDir, 'commands')).isDirectory()).toBe(true);
    expect(fs.lstatSync(path.join(claudeDir, 'rules.md')).isSymbolicLink()).toBe(true);
  });

  it('keeps every link in the main checkout itself', async () => {
    const root = initRepository();
    fs.mkdirSync(path.join(root, '.claude'));
    fs.symlinkSync('../AGENTS.md', path.join(root, '.claude', 'CLAUDE.md'));
    await ensureClaudeSandboxFiles(root, root);
    expect(fs.lstatSync(path.join(root, '.claude', 'CLAUDE.md')).isSymbolicLink()).toBe(true);
  });

  it('writes nothing through a linked .claude or a dangling settings link', async () => {
    const root = initRepository();
    const outside = makeWorktreeDir();
    const linked = makeWorktreeDir();
    fs.rmSync(linked, { recursive: true });
    fs.mkdirSync(linked);
    fs.symlinkSync(outside, path.join(linked, '.claude'));
    await ensureClaudeSandboxFiles(linked, root);
    expect(fs.readdirSync(outside)).toEqual([]);

    const worktreePath = makeWorktreeDir();
    fs.mkdirSync(path.join(worktreePath, '.claude'));
    const target = path.join(outside, 'created-by-link');
    fs.symlinkSync(target, path.join(worktreePath, '.claude', 'settings.json'));
    await ensureClaudeSandboxFiles(worktreePath, root);
    expect(fs.existsSync(target)).toBe(false);
  });

  it('still seeds ordinary .claude/ entries (e.g. skills/) from the source', async () => {
    const root = initRepository();
    const sourceSkills = path.join(root, '.claude', 'skills');
    fs.mkdirSync(sourceSkills, { recursive: true });
    fs.writeFileSync(path.join(sourceSkills, 'example.md'), '# example skill\n');

    const worktreePath = makeWorktreeDir();
    await ensureClaudeSandboxFiles(worktreePath, root);

    expect(
      fs.readFileSync(path.join(worktreePath, '.claude', 'skills', 'example.md'), 'utf8'),
    ).toBe('# example skill\n');
  });
});

const electron = electronPath();

// Electron's own `fs` takes an `.asar` archive for a folder. Node's does not, so the tests above
// cannot tell whether archives arrive in a worktree.
describe.skipIf(!electron)('createWorktree in Electron', () => {
  function write(root: string, file: string, content: string | Buffer): void {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  }

  /** Runs `createWorktree` in Electron and returns the path of the worktree. */
  function createInElectron(root: string, copyDirs: string[]): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-code-in-electron-'));
    tempDirs.push(dir);
    const args = JSON.stringify([root, 'task/archives', [], 'main', false, copyDirs]);
    const code = `import { createWorktree } from './git-worktree.js';
      createWorktree(...${args}).then(({ path }) => console.log(path));`;
    return printedInElectron(electron ?? '', code, dir).trim();
  }

  it('copies a folder with an archive in it completely', () => {
    const root = initRepository();
    const archived = path.join('release', 'unpacked', 'resources', 'app.asar');
    write(root, archived, archive());
    write(root, 'release/unpacked/version', '1.0.0');
    write(root, 'release/builder.yml', 'x');
    fs.symlinkSync('builder.yml', path.join(root, 'release', 'latest.yml'));
    const built = new Date('2020-01-02T03:04:05Z');
    fs.utimesSync(path.join(root, archived), built, built);

    const worktree = createInElectron(root, ['release']);

    const list = (dir: string): string[] =>
      fs.readdirSync(path.join(dir, 'release'), { recursive: true, encoding: 'utf8' }).sort();
    expect(list(worktree)).toEqual(list(root));
    expect(fs.readFileSync(path.join(worktree, archived))).toEqual(archive());
    expect(fs.statSync(path.join(worktree, archived)).mtime).toEqual(built);
    expect(fs.readlinkSync(path.join(worktree, 'release', 'latest.yml'))).toBe('builder.yml');
  }, 30_000);

  it('copies an archive that is an entry of its own, or that an entry links to', () => {
    const root = initRepository();
    write(root, 'app.asar', archive());
    // Electron's own `fs` cannot read this one, and fails even when it looks at the link.
    write(root, 'shared/linked.asar', 'no archive');
    fs.symlinkSync(path.join('shared', 'linked.asar'), path.join(root, 'linked.asar'));

    const worktree = createInElectron(root, ['app.asar', 'linked.asar']);

    expect(fs.readFileSync(path.join(worktree, 'app.asar'))).toEqual(archive());
    expect(fs.readFileSync(path.join(worktree, 'linked.asar'), 'utf8')).toBe('no archive');
  }, 30_000);

  it('seeds .claude with archives, but never over what the checkout has', () => {
    const root = initRepository();
    // Electron's own `fs` cannot read this one either, and finds nothing in its place.
    write(root, '.claude/tracked.asar', 'committed');
    git(root, ['add', '.claude']);
    git(root, ['commit', '-m', 'archive']);
    write(root, '.claude/tracked.asar', archive());
    write(root, '.claude/tools/default_app.asar', archive());
    write(root, '.claude/tools/readme.md', 'x');

    const claudeDir = path.join(createInElectron(root, []), '.claude');

    expect(fs.readdirSync(path.join(claudeDir, 'tools')).sort()).toEqual([
      'default_app.asar',
      'readme.md',
    ]);
    expect(fs.readFileSync(path.join(claudeDir, 'tools', 'default_app.asar'))).toEqual(archive());
    expect(fs.readFileSync(path.join(claudeDir, 'tracked.asar'), 'utf8')).toBe('committed');
  }, 30_000);
});
