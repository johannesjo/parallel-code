import fs from 'fs';
import os from 'os';
import path from 'path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  ensureNodeModulesEntryLinks,
  isManagedNodeModules,
  linkNestedNodeModules,
} from './worktree-node-modules.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-code-nm-links-'));
  tempDirs.push(dir);
  return dir;
}

/** Build a fake main-checkout node_modules with the given entries. */
function makeSource(entries: Record<string, string | null>): string {
  const source = path.join(makeTempDir(), 'node_modules');
  fs.mkdirSync(source);
  for (const [name, fileContent] of Object.entries(entries)) {
    const p = path.join(source, name);
    if (fileContent === null) {
      fs.mkdirSync(p, { recursive: true });
    } else {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, fileContent, 'utf8');
    }
  }
  return source;
}

function makeTarget(): string {
  return path.join(makeTempDir(), 'node_modules');
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('ensureNodeModulesEntryLinks', () => {
  it('creates a real directory with one link per package, resolvable through the link', () => {
    const source = makeSource({
      'left-pad/index.js': 'module.exports = 1;\n',
      '@scope/pkg/index.js': 'module.exports = 2;\n',
    });
    const target = makeTarget();

    expect(ensureNodeModulesEntryLinks(source, target)).toBe(true);

    expect(fs.lstatSync(target).isDirectory()).toBe(true);
    expect(fs.lstatSync(path.join(target, 'left-pad')).isSymbolicLink()).toBe(true);
    // npm installs into scope directories, so they are real and link each
    // package — a linked scope let `npm install` empty the main checkout's.
    expect(fs.lstatSync(path.join(target, '@scope')).isDirectory()).toBe(true);
    expect(fs.lstatSync(path.join(target, '@scope', 'pkg')).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(path.join(target, '@scope', 'pkg', 'index.js'), 'utf8')).toBe(
      'module.exports = 2;\n',
    );
  });

  it('creates relative links so the tree survives the repo being moved', () => {
    const source = makeSource({ 'pkg/index.js': 'x\n' });
    const target = makeTarget();

    ensureNodeModulesEntryLinks(source, target);

    expect(path.isAbsolute(fs.readlinkSync(path.join(target, 'pkg')))).toBe(false);
  });

  it('links no dot-entry but .bin: package-manager state and tool caches stay out', () => {
    const dotEntries = {
      '.package-lock.json': '{}\n',
      '.pnpm/pkg@1.0.0/node_modules/pkg/index.js': 'x\n',
      '.modules.yaml': 'layoutVersion: 5\n',
      '.yarn-integrity': '{}\n',
      '.yarn-state.yml': '__metadata:\n',
      '.vite': null,
      '.vite-temp': null,
      '.cache': null,
    };
    const source = makeSource({ '.bin/vitest': '#!/bin/sh\n', ...dotEntries });
    const target = makeTarget();

    ensureNodeModulesEntryLinks(source, target);

    expect(fs.lstatSync(path.join(target, '.bin')).isDirectory()).toBe(true);
    expect(fs.lstatSync(path.join(target, '.bin', 'vitest')).isSymbolicLink()).toBe(true);
    // Package managers rewrite their state in place and pnpm installs into
    // `.pnpm` — through a link, all of it lands in the main checkout.
    const linked = Object.keys(dotEntries)
      .map((name) => name.split('/')[0])
      .filter((name) => fs.existsSync(path.join(target, name)));
    expect(linked).toEqual([]);
  });

  it('replaces a legacy whole-dir symlink with per-entry links', () => {
    const source = makeSource({ 'pkg/index.js': 'x\n' });
    const target = makeTarget();
    fs.symlinkSync(source, target);

    ensureNodeModulesEntryLinks(source, target);

    expect(fs.lstatSync(target).isSymbolicLink()).toBe(false);
    expect(fs.lstatSync(target).isDirectory()).toBe(true);
    expect(fs.lstatSync(path.join(target, 'pkg')).isSymbolicLink()).toBe(true);
  });

  it('tops up links for packages added to the source after the first run', () => {
    const source = makeSource({ 'pkg-a/index.js': 'a\n' });
    const target = makeTarget();
    ensureNodeModulesEntryLinks(source, target);

    fs.mkdirSync(path.join(source, 'pkg-b'));
    fs.writeFileSync(path.join(source, 'pkg-b', 'index.js'), 'b\n', 'utf8');
    ensureNodeModulesEntryLinks(source, target);

    expect(fs.lstatSync(path.join(target, 'pkg-b')).isSymbolicLink()).toBe(true);
    expect(fs.lstatSync(path.join(target, 'pkg-a')).isSymbolicLink()).toBe(true);
  });

  it('prunes links left dangling by packages removed from the source', () => {
    const source = makeSource({ 'pkg-a/index.js': 'a\n', 'pkg-b/index.js': 'b\n' });
    const target = makeTarget();
    ensureNodeModulesEntryLinks(source, target);

    fs.rmSync(path.join(source, 'pkg-b'), { recursive: true });
    ensureNodeModulesEntryLinks(source, target);

    expect(fs.existsSync(path.join(target, 'pkg-a'))).toBe(true);
    expect(fs.lstatSync(path.join(target, 'pkg-a')).isSymbolicLink()).toBe(true);
    expect(() => fs.lstatSync(path.join(target, 'pkg-b'))).toThrow();
  });

  it('never touches real entries the worktree created', () => {
    const source = makeSource({ 'pkg/index.js': 'source\n' });
    const target = makeTarget();
    fs.mkdirSync(target, { recursive: true });
    // Worktree-local cache + a local install shadowing a source package.
    fs.mkdirSync(path.join(target, '.vite'));
    fs.writeFileSync(path.join(target, '.vite', 'results.json'), '{}\n', 'utf8');
    fs.mkdirSync(path.join(target, 'pkg'));
    fs.writeFileSync(path.join(target, 'pkg', 'index.js'), 'local\n', 'utf8');

    ensureNodeModulesEntryLinks(source, target);

    expect(fs.lstatSync(path.join(target, 'pkg')).isSymbolicLink()).toBe(false);
    expect(fs.readFileSync(path.join(target, 'pkg', 'index.js'), 'utf8')).toBe('local\n');
    expect(fs.existsSync(path.join(target, '.vite', 'results.json'))).toBe(true);
  });

  it('keeps a dangling symlink it does not own', () => {
    const source = makeSource({ 'pkg/index.js': 'x\n' });
    const target = makeTarget();
    ensureNodeModulesEntryLinks(source, target);
    fs.symlinkSync('/nonexistent-user-dest', path.join(target, 'user-link'));

    ensureNodeModulesEntryLinks(source, target);

    expect(fs.lstatSync(path.join(target, 'user-link')).isSymbolicLink()).toBe(true);
  });

  it('keeps a link whose source entry still exists, even when it dangles', () => {
    const source = makeSource({ 'pkg/index.js': 'x\n' });
    // A dangling symlink in the source itself — the worktree link must mirror
    // it, not churn through prune-and-recreate on every refresh.
    fs.symlinkSync('/nonexistent-source-dest', path.join(source, 'flaky'));
    const target = makeTarget();
    ensureNodeModulesEntryLinks(source, target);
    const before = fs.lstatSync(path.join(target, 'flaky'));

    ensureNodeModulesEntryLinks(source, target);

    const after = fs.lstatSync(path.join(target, 'flaky'));
    expect(after.isSymbolicLink()).toBe(true);
    expect(after.ino).toBe(before.ino);
  });

  it('migrates whole-directory links to a scope, .bin and package-manager state', () => {
    const state = ['.package-lock.json', '.modules.yaml', '.yarn-integrity', '.yarn-state.yml'];
    const source = makeSource({
      '@scope/pkg/index.js': 'x\n',
      '.bin/tool': '#!/bin/sh\n',
      '.pnpm/pkg@1.0.0/node_modules/pkg/index.js': 'x\n',
      ...Object.fromEntries(state.map((name) => [name, '{}\n'])),
    });
    const target = makeTarget();
    fs.mkdirSync(target);
    for (const name of ['@scope', '.bin', '.pnpm', ...state]) {
      fs.symlinkSync(path.relative(target, path.join(source, name)), path.join(target, name));
    }

    ensureNodeModulesEntryLinks(source, target);

    expect(fs.lstatSync(path.join(target, '@scope')).isDirectory()).toBe(true);
    expect(fs.lstatSync(path.join(target, '@scope', 'pkg')).isSymbolicLink()).toBe(true);
    expect(fs.lstatSync(path.join(target, '.bin')).isDirectory()).toBe(true);
    expect(fs.lstatSync(path.join(target, '.bin', 'tool')).isSymbolicLink()).toBe(true);
    for (const name of ['.pnpm', ...state]) {
      expect(fs.existsSync(path.join(target, name)), name).toBe(false);
    }
    expect(fs.existsSync(path.join(source, '.pnpm', 'pkg@1.0.0'))).toBe(true);
  });

  it('fills a scope directory an interrupted npm install left behind', () => {
    // npm retires packages as `.name-<hash>` backups; those are not packages.
    const source = makeSource({ '@scope/pkg/index.js': 'x\n', '@scope/.old-AbCd1234': null });
    const target = makeTarget();
    fs.mkdirSync(path.join(target, '@scope', 'own'), { recursive: true });
    // What npm left of an old whole-scope link: the link, renamed to a backup.
    fs.symlinkSync(path.join(source, '@scope'), path.join(target, '.@scope-AbCd1234'));

    ensureNodeModulesEntryLinks(source, target);

    expect(isManagedNodeModules(source, target)).toBe(true);
    expect(fs.lstatSync(path.join(target, '@scope', 'pkg')).isSymbolicLink()).toBe(true);
    expect(fs.lstatSync(path.join(target, '@scope', 'own')).isDirectory()).toBe(true);
    expect(fs.readdirSync(path.join(target, '@scope')).sort()).toEqual(['own', 'pkg']);
  });

  it('prunes links inside scope directories for packages removed from the source', () => {
    const source = makeSource({
      '@keep/a/index.js': 'a\n',
      '@keep/b/index.js': 'b\n',
      '@gone/c/index.js': 'c\n',
    });
    const target = makeTarget();
    ensureNodeModulesEntryLinks(source, target);

    fs.rmSync(path.join(source, '@keep', 'b'), { recursive: true });
    fs.rmSync(path.join(source, '@gone'), { recursive: true });
    ensureNodeModulesEntryLinks(source, target);

    expect(fs.readdirSync(path.join(target, '@keep'))).toEqual(['a']);
    expect(fs.readdirSync(path.join(target, '@gone'))).toEqual([]);
  });

  it('leaves a foreign link in place of a scope directory alone', () => {
    const source = makeSource({ '@scope/pkg/index.js': 'x\n' });
    const elsewhere = makeSource({ '@scope/pkg/index.js': 'y\n' });
    const target = makeTarget();
    fs.mkdirSync(target);
    fs.symlinkSync(path.join(elsewhere, '@scope'), path.join(target, '@scope'));

    ensureNodeModulesEntryLinks(source, target);

    expect(fs.readlinkSync(path.join(target, '@scope'))).toBe(path.join(elsewhere, '@scope'));
  });

  it('is a no-op when the source does not exist', () => {
    const target = makeTarget();

    expect(ensureNodeModulesEntryLinks(path.join(makeTempDir(), 'node_modules'), target)).toBe(
      false,
    );

    expect(fs.existsSync(target)).toBe(false);
  });

  it('prunes across a symlinked source-path alias', () => {
    const base = makeTempDir();
    fs.mkdirSync(path.join(base, 'real', 'node_modules', 'pkg'), { recursive: true });
    fs.symlinkSync(path.join(base, 'real'), path.join(base, 'alias'));
    const aliasSource = path.join(base, 'alias', 'node_modules');
    const canonicalSource = path.join(fs.realpathSync(path.join(base, 'real')), 'node_modules');
    const target = makeTarget();
    // Built through the alias; refreshed with the canonical path git reports.
    ensureNodeModulesEntryLinks(aliasSource, target);

    fs.rmSync(path.join(base, 'real', 'node_modules', 'pkg'), { recursive: true });
    ensureNodeModulesEntryLinks(canonicalSource, target);

    expect(() => fs.lstatSync(path.join(target, 'pkg'))).toThrow();
  });
});

describe('isManagedNodeModules', () => {
  it('recognizes the legacy whole-dir symlink to the source', () => {
    const source = makeSource({ 'pkg/index.js': 'x\n' });
    const target = makeTarget();
    fs.symlinkSync(source, target);

    expect(isManagedNodeModules(source, target)).toBe(true);
  });

  it('rejects a symlink pointing elsewhere', () => {
    const source = makeSource({ 'pkg/index.js': 'x\n' });
    const other = makeSource({ 'pkg/index.js': 'y\n' });
    const target = makeTarget();
    fs.symlinkSync(other, target);

    expect(isManagedNodeModules(source, target)).toBe(false);
  });

  it('recognizes a directory of entry links it created', () => {
    const source = makeSource({ 'pkg/index.js': 'x\n' });
    const target = makeTarget();
    ensureNodeModulesEntryLinks(source, target);

    expect(isManagedNodeModules(source, target)).toBe(true);
  });

  it('recognizes a tree built through a symlinked source-path alias', () => {
    // A repo opened via a symlinked path bakes the alias into the links,
    // while `git rev-parse` reports the canonical root at refresh time.
    const base = makeTempDir();
    fs.mkdirSync(path.join(base, 'real', 'node_modules', 'pkg'), { recursive: true });
    fs.symlinkSync(path.join(base, 'real'), path.join(base, 'alias'));
    const aliasSource = path.join(base, 'alias', 'node_modules');
    const canonicalSource = path.join(fs.realpathSync(path.join(base, 'real')), 'node_modules');

    const entryTree = makeTarget();
    ensureNodeModulesEntryLinks(aliasSource, entryTree);
    const legacyLink = makeTarget();
    fs.symlinkSync(aliasSource, legacyLink);

    expect(isManagedNodeModules(canonicalSource, entryTree)).toBe(true);
    expect(isManagedNodeModules(canonicalSource, legacyLink)).toBe(true);
  });

  it('recognizes a tree whose only links sit inside scope directories', () => {
    const source = makeSource({ '@scope/pkg/index.js': 'x\n' });
    const target = makeTarget();
    ensureNodeModulesEntryLinks(source, target);

    expect(isManagedNodeModules(source, target)).toBe(true);
  });

  it('rejects a real user-managed install with no entry links', () => {
    const source = makeSource({ 'pkg/index.js': 'x\n' });
    const target = makeTarget();
    fs.mkdirSync(target, { recursive: true });
    fs.mkdirSync(path.join(target, 'pkg'));
    fs.writeFileSync(path.join(target, 'pkg', 'index.js'), 'local\n', 'utf8');

    expect(isManagedNodeModules(source, target)).toBe(false);
  });

  it.each(['.modules.yaml', '.package-lock.json', '.yarn-state.yml', '.yarn-integrity'])(
    'rejects a linked tree once a package manager wrote its own %s into it',
    (state) => {
      // `pnpm add`/`pnpm remove` leave untouched packages linked into the
      // source; a refresh must not relink over the worktree's own install.
      const source = makeSource({ 'pkg/index.js': 'x\n', 'other/index.js': 'y\n' });
      const target = makeTarget();
      ensureNodeModulesEntryLinks(source, target);
      fs.writeFileSync(path.join(target, state), 'state\n', 'utf8');

      expect(isManagedNodeModules(source, target)).toBe(false);
    },
  );

  it('still recognizes a tree whose package-manager state is a legacy link', () => {
    // Older worktrees linked `.modules.yaml` into the source; the refresh must
    // still reach them to prune those links.
    const source = makeSource({ 'pkg/index.js': 'x\n', '.modules.yaml': 'layoutVersion: 5\n' });
    const target = makeTarget();
    ensureNodeModulesEntryLinks(source, target);
    const state = path.join(source, '.modules.yaml');
    fs.symlinkSync(path.relative(target, state), path.join(target, '.modules.yaml'));

    expect(isManagedNodeModules(source, target)).toBe(true);
  });

  it('rejects a pnpm-style install whose links point inside itself, not the source', () => {
    // The main checkout's own node_modules under pnpm: top-level entries are
    // relative links into ./.pnpm. Even when probed against itself it must not
    // be classified as managed — this is the backstop that keeps the refresh
    // from ever touching a real install.
    const source = makeSource({ '.pnpm/pkg@1.0.0/node_modules/pkg/index.js': 'x\n' });
    fs.symlinkSync(
      path.join('.pnpm', 'pkg@1.0.0', 'node_modules', 'pkg'),
      path.join(source, 'pkg'),
    );
    fs.mkdirSync(path.join(source, '.pnpm', '@scope+s@1.0.0', 'node_modules', '@scope', 's'), {
      recursive: true,
    });
    fs.mkdirSync(path.join(source, '@scope'));
    fs.symlinkSync(
      path.join('..', '.pnpm', '@scope+s@1.0.0', 'node_modules', '@scope', 's'),
      path.join(source, '@scope', 's'),
    );

    expect(isManagedNodeModules(source, source)).toBe(false);
  });

  it('rejects a missing target', () => {
    const source = makeSource({ 'pkg/index.js': 'x\n' });

    expect(isManagedNodeModules(source, makeTarget())).toBe(false);
  });
});

describe('linkNestedNodeModules', () => {
  /** Main checkout and worktree, each with the given package directories. */
  function makeCheckouts(packages: string[]): { root: string; worktree: string } {
    const root = makeTempDir();
    const worktree = makeTempDir();
    for (const rel of packages) {
      fs.mkdirSync(path.join(root, rel, 'node_modules', 'dep'), { recursive: true });
      fs.mkdirSync(path.join(worktree, rel), { recursive: true });
    }
    return { root, worktree };
  }

  it('links packages up to three levels deep but not below', () => {
    const { root, worktree } = makeCheckouts(['packages/dev/plugin', 'a/b/c/d']);

    linkNestedNodeModules(root, worktree);

    const linked = path.join(worktree, 'packages/dev/plugin/node_modules/dep');
    expect(fs.lstatSync(linked).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(path.join(worktree, 'a/b/c/d/node_modules'))).toBe(false);
  });

  it('leaves an install the worktree made itself alone', () => {
    const { root, worktree } = makeCheckouts(['packages/core']);
    const local = path.join(worktree, 'packages/core/node_modules');
    fs.mkdirSync(path.join(local, 'own-dep'), { recursive: true });

    linkNestedNodeModules(root, worktree);

    expect(fs.readdirSync(local)).toEqual(['own-dep']);
  });
});
