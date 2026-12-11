import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { afterEach, describe, expect, it } from 'vitest';

import { ensureNodeModulesEntryLinks, isManagedNodeModules } from './worktree-node-modules.js';

/** Fixture packages: name → bin name, if any. */
const PACKAGES: Record<string, string | null> = {
  '@scope/a': null,
  '@scope/b': null,
  plain: 'plain-cli',
  newpkg: 'new-cli',
};

/** Tarball file name `npm pack` gives a package. */
function tarball(name: string): string {
  return `./tgz/${name.replace('@', '').replace('/', '-')}-1.0.0.tgz`;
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

// npm is a `.cmd` shim on Windows that needs a shell to spawn.
describe.skipIf(process.platform === 'win32')('npm install in a linked worktree', () => {
  let root = '';

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  /** Run npm offline against a private cache, ignoring an `npm run` parent's config. */
  function npm(cwd: string, args: string[]): void {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.toLowerCase().startsWith('npm_')),
    );
    execFileSync('npm', args, {
      cwd,
      stdio: 'pipe',
      env: {
        ...env,
        npm_config_cache: path.join(root, 'cache'),
        npm_config_userconfig: path.join(root, 'npmrc'),
        npm_config_offline: 'true',
        npm_config_audit: 'false',
        npm_config_fund: 'false',
        npm_config_update_notifier: 'false',
      },
    });
  }

  /** Main checkout with an npm install of the fixtures, and a worktree of its tracked files. */
  function makeCheckouts(): { main: string; worktree: string } {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-code-nm-npm-'));
    const main = path.join(root, 'main');
    const worktree = path.join(root, 'worktree');
    fs.mkdirSync(path.join(main, 'tgz'), { recursive: true });
    const packageDirs = Object.entries(PACKAGES).map(([name, bin]) => {
      const dir = path.join(root, 'src', name);
      fs.mkdirSync(dir, { recursive: true });
      const pkg = { name, version: '1.0.0', ...(bin ? { bin: { [bin]: 'cli.js' } } : {}) };
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg));
      fs.writeFileSync(path.join(dir, 'index.js'), `module.exports = '${name}';\n`);
      fs.writeFileSync(path.join(dir, 'cli.js'), '#!/usr/bin/env node\n');
      return dir;
    });
    npm(main, ['pack', ...packageDirs, '--pack-destination', 'tgz']);
    fs.writeFileSync(path.join(main, 'package.json'), '{"name":"app","version":"1.0.0"}');
    npm(main, ['install', ...['@scope/a', '@scope/b', 'plain'].map(tarball)]);

    fs.mkdirSync(worktree);
    for (const tracked of ['package.json', 'package-lock.json', 'tgz']) {
      fs.cpSync(path.join(main, tracked), path.join(worktree, tracked), { recursive: true });
    }
    ensureNodeModulesEntryLinks(
      path.join(main, 'node_modules'),
      path.join(worktree, 'node_modules'),
    );
    return { main, worktree };
  }

  it('leaves the main checkout untouched and gives the worktree its own install', () => {
    const { main, worktree } = makeCheckouts();
    const mainModules = path.join(main, 'node_modules');
    const before = snapshot(mainModules);

    npm(worktree, ['install', tarball('newpkg')]);

    expect(snapshot(mainModules)).toEqual(before);
    const worktreeModules = path.join(worktree, 'node_modules');
    expect(isManagedNodeModules(mainModules, worktreeModules)).toBe(false);
    expect(fs.lstatSync(path.join(worktreeModules, '@scope', 'a')).isDirectory()).toBe(true);
    expect(fs.existsSync(path.join(worktreeModules, 'newpkg', 'index.js'))).toBe(true);
  }, 60_000);
});
