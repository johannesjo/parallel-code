import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { afterEach, describe, expect, it } from 'vitest';

import { refreshWorktreeNodeModules } from './git-worktree.js';
import { ensureNodeModulesEntryLinks, isManagedNodeModules } from './worktree-node-modules.js';

interface Fixture {
  name: string;
  version?: string;
  bin?: string;
  /** Its only dependency, which `index.js` re-exports. */
  dependency?: string;
}

const FIXTURES: Fixture[] = [
  { name: '@scope/a' },
  { name: '@scope/b' },
  { name: 'plain', bin: 'plain-cli' },
  { name: 'newpkg', bin: 'new-cli' },
  { name: 'withdep', dependency: 'dep' },
  { name: 'dep', version: '1.0.0' },
  { name: 'dep', version: '1.1.0' },
];

/** The fixtures the main checkout installs; `newpkg` is left for the worktree to add. */
const MAIN_DEPS = ['@scope/a', '@scope/b', 'plain'];

/** Tarball file name `npm pack` gives a package. */
function tarball(name: string, version = '1.0.0'): string {
  return `./tgz/${name.replace('@', '').replace('/', '-')}-${version}.tgz`;
}

/** Every path below `dir` with its kind, size, mtime and link target; links are not followed. */
function snapshot(dir: string): string[] {
  const entries: string[] = [];
  const walk = (rel: string): void => {
    for (const name of fs.readdirSync(path.join(dir, rel)).sort()) {
      const childRel = path.join(rel, name);
      const stat = fs.lstatSync(path.join(dir, childRel));
      const link = stat.isSymbolicLink() ? fs.readlinkSync(path.join(dir, childRel)) : '';
      entries.push(`${childRel} ${stat.mode} ${stat.size} ${stat.mtimeMs} ${link}`);
      if (stat.isDirectory()) walk(childRel);
    }
  };
  walk('');
  return entries;
}

/** The environment without an `npm run`/`pnpm run` parent's config or the user's rc files. */
function cleanEnv(root: string): NodeJS.ProcessEnv {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^p?npm_/i.test(key)),
  );
  return {
    ...env,
    npm_config_userconfig: path.join(root, 'npmrc'),
    XDG_CONFIG_HOME: path.join(root, 'config'),
  };
}

/** Run npm offline against a private cache inside `root`. */
function runNpm(root: string, cwd: string, args: string[]): void {
  execFileSync('npm', args, {
    cwd,
    stdio: 'pipe',
    env: {
      ...cleanEnv(root),
      npm_config_cache: path.join(root, 'cache'),
      npm_config_offline: 'true',
      npm_config_audit: 'false',
      npm_config_fund: 'false',
      npm_config_update_notifier: 'false',
    },
  });
}

/** Write the fixture packages under `root/src` and pack them into `main/tgz`. */
function packFixtures(root: string, main: string): void {
  fs.mkdirSync(path.join(main, 'tgz'), { recursive: true });
  const packageDirs = FIXTURES.map(({ name, version = '1.0.0', bin, dependency }) => {
    const dir = path.join(root, 'src', `${name}@${version}`);
    fs.mkdirSync(dir, { recursive: true });
    const pkg = {
      name,
      version,
      ...(bin ? { bin: { [bin]: 'cli.js' } } : {}),
      ...(dependency ? { dependencies: { [dependency]: '^1.0.0' } } : {}),
    };
    const exported = dependency ? `require('${dependency}')` : `'${name}@${version}'`;
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg));
    fs.writeFileSync(path.join(dir, 'index.js'), `module.exports = ${exported};\n`);
    fs.writeFileSync(path.join(dir, 'cli.js'), `#!/usr/bin/env node\nconsole.log('${name}');\n`);
    return dir;
  });
  runNpm(root, main, ['pack', ...packageDirs, '--pack-destination', 'tgz']);
}

/** A worktree of `main`'s tracked files with its `node_modules` linked into main's. */
function makeWorktree(main: string, worktree: string, tracked: string[]): void {
  fs.mkdirSync(worktree);
  for (const name of tracked) {
    fs.cpSync(path.join(main, name), path.join(worktree, name), { recursive: true });
  }
  ensureNodeModulesEntryLinks(path.join(main, 'node_modules'), path.join(worktree, 'node_modules'));
}

/** What `require(name)` returns in a fresh node process started in `cwd`. */
function requireIn(cwd: string, name: string): string {
  return execFileSync('node', ['-p', `require('${name}')`], { cwd, encoding: 'utf8' }).trim();
}

function hasCommand(command: string): boolean {
  try {
    // A corepack shim may try to download the tool; skip rather than hang.
    execFileSync(command, ['--version'], { stdio: 'ignore', timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

// npm is a `.cmd` shim on Windows that needs a shell to spawn.
describe.skipIf(process.platform === 'win32')('npm install in a linked worktree', () => {
  let root = '';

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  /** Main checkout with an npm install of the fixtures, and a worktree of its tracked files. */
  function makeCheckouts(): { main: string; worktree: string } {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-code-nm-npm-'));
    const main = path.join(root, 'main');
    const worktree = path.join(root, 'worktree');
    packFixtures(root, main);
    fs.writeFileSync(path.join(main, 'package.json'), '{"name":"app","version":"1.0.0"}');
    runNpm(root, main, ['install', ...MAIN_DEPS.map((name) => tarball(name))]);
    makeWorktree(main, worktree, ['package.json', 'package-lock.json', 'tgz']);
    return { main, worktree };
  }

  it('leaves the main checkout untouched and gives the worktree its own install', () => {
    const { main, worktree } = makeCheckouts();
    const mainModules = path.join(main, 'node_modules');
    const before = snapshot(mainModules);

    runNpm(root, worktree, ['install', tarball('newpkg')]);

    expect(snapshot(mainModules)).toEqual(before);
    const worktreeModules = path.join(worktree, 'node_modules');
    expect(isManagedNodeModules(mainModules, worktreeModules)).toBe(false);
    expect(fs.lstatSync(path.join(worktreeModules, '@scope', 'a')).isDirectory()).toBe(true);
    expect(fs.existsSync(path.join(worktreeModules, 'newpkg', 'index.js'))).toBe(true);
  }, 60_000);
});

// pnpm is not part of the toolchain; the suite runs where it is installed.
describe.skipIf(process.platform === 'win32' || !hasCommand('pnpm'))(
  'pnpm in a linked worktree',
  () => {
    let root = '';

    afterEach(() => {
      fs.rmSync(root, { recursive: true, force: true });
    });

    /** Run pnpm offline against a private store and cache, unfrozen even under CI. */
    function pnpm(cwd: string, args: string[]): void {
      const config = {
        offline: 'true',
        'cache-dir': path.join(root, 'pnpm-cache'),
        'frozen-lockfile': 'false',
        'update-notifier': 'false',
      };
      execFileSync(
        'pnpm',
        [
          ...args,
          `--store-dir=${path.join(root, 'store')}`,
          ...Object.entries(config).map(([key, value]) => `--config.${key}=${value}`),
        ],
        { cwd, stdio: 'pipe', env: cleanEnv(root) },
      );
    }

    /** A manifest depending on the main fixtures, with `withdep` pinned to `dep@depVersion`. */
    function writeManifest(dir: string, depVersion: string): void {
      const deps = [...MAIN_DEPS, 'withdep'].map((name) => [name, `file:${tarball(name)}`]);
      const manifest = {
        name: 'app',
        version: '1.0.0',
        dependencies: Object.fromEntries(deps),
        pnpm: { overrides: { dep: `file:${tarball('dep', depVersion)}` } },
      };
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(manifest));
    }

    /** Main checkout with a pnpm install of the fixtures, and a worktree of its tracked files. */
    function makeCheckouts(): { main: string; worktree: string } {
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-code-nm-pnpm-'));
      const main = path.join(root, 'main');
      const worktree = path.join(root, 'worktree');
      packFixtures(root, main);
      writeManifest(main, '1.0.0');
      // A full install, as after a clone: its bin shims reach a package through
      // its top-level link. Those written by `pnpm add` go through `.pnpm`
      // instead, which the worktree lacks until its own install.
      pnpm(main, ['install']);
      makeWorktree(main, worktree, ['package.json', 'pnpm-lock.yaml', 'tgz']);
      return { main, worktree };
    }

    it('resolves packages and runs bins in the worktree before any install', () => {
      const { worktree } = makeCheckouts();

      expect(requireIn(worktree, 'withdep')).toBe('dep@1.0.0');
      const bin = path.join(worktree, 'node_modules', '.bin', 'plain-cli');
      expect(execFileSync(bin, { encoding: 'utf8' }).trim()).toBe('plain');
    }, 60_000);

    it.each([
      ['add', ['add', tarball('newpkg')]],
      ['install', ['install']],
      ['remove', ['remove', 'plain']],
    ])(
      'pnpm %s leaves the main checkout untouched',
      (_label, args) => {
        const { main, worktree } = makeCheckouts();
        const mainModules = path.join(main, 'node_modules');
        const before = snapshot(mainModules);

        pnpm(worktree, args);

        expect(snapshot(mainModules)).toEqual(before);
        // pnpm keeps its state in the worktree. `add` and `remove` leave the
        // other packages linked into main; the state file alone must mark the
        // tree as the worktree's own install, or a refresh would undo it.
        const worktreeModules = path.join(worktree, 'node_modules');
        expect(fs.lstatSync(path.join(worktreeModules, '.modules.yaml')).isFile()).toBe(true);
        expect(isManagedNodeModules(mainModules, worktreeModules)).toBe(false);
      },
      60_000,
    );

    it('a refresh after pnpm remove leaves the removed package absent', () => {
      const { main, worktree } = makeCheckouts();

      pnpm(worktree, ['remove', 'plain']);
      refreshWorktreeNodeModules(worktree, main);

      const removed = path.join(worktree, 'node_modules', 'plain');
      expect(fs.lstatSync(removed, { throwIfNoEntry: false })).toBeUndefined();
      expect(fs.existsSync(path.join(main, 'node_modules', 'plain'))).toBe(true);
    }, 60_000);

    it("keeps the main checkout's dependency links when the worktree changes a version", () => {
      const { main, worktree } = makeCheckouts();
      const mainModules = path.join(main, 'node_modules');
      const before = snapshot(mainModules);

      writeManifest(worktree, '1.1.0');
      pnpm(worktree, ['install']);

      expect(snapshot(mainModules)).toEqual(before);
      expect(requireIn(worktree, 'withdep')).toBe('dep@1.1.0');
      expect(requireIn(main, 'withdep')).toBe('dep@1.0.0');
    }, 60_000);
  },
);
