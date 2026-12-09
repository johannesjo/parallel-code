import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { inspectDocumentFolder, prepareDocumentProject } from './setup.js';

const made: string[] = [];

function tmpFolder(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-docsetup-'));
  made.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function initRepo(dir: string): void {
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'user.name', 'Test');
}

afterEach(() => {
  while (made.length) fs.rmSync(made.pop() as string, { recursive: true, force: true });
});

describe('inspectDocumentFolder', () => {
  it('finds markdown and HTML in a folder that is not a repository yet', async () => {
    const dir = tmpFolder();
    fs.mkdirSync(path.join(dir, 'notes'));
    fs.writeFileSync(path.join(dir, 'notes', 'plan.md'), '# Plan\n');
    fs.writeFileSync(path.join(dir, 'page.html'), '<!doctype html>\n');
    fs.writeFileSync(path.join(dir, 'ignore.txt'), 'x');

    expect(await inspectDocumentFolder(dir)).toEqual({
      exists: true,
      isRepo: false,
      enclosingRepo: null,
      hasCommits: false,
      looksLikeCode: false,
      files: [
        { path: 'notes/plan.md', committed: false },
        { path: 'page.html', committed: false },
      ],
    });
  });

  it('reports untracked markdown alongside committed markdown', async () => {
    const dir = tmpFolder();
    initRepo(dir);
    fs.writeFileSync(path.join(dir, 'committed.md'), '# One\n');
    git(dir, 'add', 'committed.md');
    git(dir, 'commit', '-q', '-m', 'initial');
    fs.writeFileSync(path.join(dir, 'loose.md'), '# Two\n');

    expect(await inspectDocumentFolder(dir)).toEqual({
      exists: true,
      isRepo: true,
      enclosingRepo: null,
      hasCommits: true,
      looksLikeCode: false,
      files: [
        { path: 'committed.md', committed: true },
        { path: 'loose.md', committed: false },
      ],
    });
  });

  it('reports a folder that does not exist yet as empty rather than failing', async () => {
    const missing = path.join(tmpFolder(), 'not', 'made', 'yet');

    expect(await inspectDocumentFolder(missing)).toEqual({
      exists: false,
      isRepo: false,
      enclosingRepo: null,
      hasCommits: false,
      looksLikeCode: false,
      files: [],
    });
  });

  it('tells a code repository from a folder of writing', async () => {
    const repo = tmpFolder();
    initRepo(repo);
    fs.writeFileSync(path.join(repo, 'README.md'), '# Readme\n');
    fs.mkdirSync(path.join(repo, 'src'));
    fs.writeFileSync(path.join(repo, 'src', 'main.ts'), 'export {};\n');
    const plain = tmpFolder();
    fs.writeFileSync(path.join(plain, 'notes.md'), '# Notes\n');
    fs.writeFileSync(path.join(plain, 'package.json'), '{}\n');

    expect((await inspectDocumentFolder(repo)).looksLikeCode).toBe(true);
    expect((await inspectDocumentFolder(plain)).looksLikeCode).toBe(true);
    fs.rmSync(path.join(plain, 'package.json'));
    expect((await inspectDocumentFolder(plain)).looksLikeCode).toBe(false);
  });

  it('finds code deep in a repository but not in what it ignores', async () => {
    const repo = tmpFolder();
    initRepo(repo);
    fs.mkdirSync(path.join(repo, 'tools', 'gen'), { recursive: true });
    fs.writeFileSync(path.join(repo, '.gitignore'), 'build/\n');
    fs.mkdirSync(path.join(repo, 'build'));
    fs.writeFileSync(path.join(repo, 'build', 'out.js'), '\n');
    expect((await inspectDocumentFolder(repo)).looksLikeCode).toBe(false);

    fs.writeFileSync(path.join(repo, 'tools', 'gen', 'Makefile'), 'all:\n');
    expect((await inspectDocumentFolder(repo)).looksLikeCode).toBe(true);
    fs.rmSync(path.join(repo, 'tools', 'gen', 'Makefile'));
    fs.writeFileSync(path.join(repo, 'tools', 'Main.PY'), '\n');
    expect((await inspectDocumentFolder(repo)).looksLikeCode).toBe(true);
  });

  it('still notices code past the first thousand documents', async () => {
    const plain = tmpFolder();
    for (let i = 0; i < 1001; i++) fs.writeFileSync(path.join(plain, `${i}.md`), '');
    fs.mkdirSync(path.join(plain, 'z'));
    fs.writeFileSync(path.join(plain, 'z', 'main.go'), '\n');

    const info = await inspectDocumentFolder(plain);
    expect(info.files).toHaveLength(1000);
    expect(info.looksLikeCode).toBe(true);
  });

  it('reads a notes vault whose app settings hold scripts as writing', async () => {
    const vault = tmpFolder();
    initRepo(vault);
    fs.writeFileSync(path.join(vault, 'Daily.md'), '# Daily\n');
    fs.mkdirSync(path.join(vault, '.obsidian', 'plugins', 'git'), { recursive: true });
    fs.writeFileSync(path.join(vault, '.obsidian', 'plugins', 'git', 'main.js'), '\n');
    git(vault, 'add', '.');
    expect((await inspectDocumentFolder(vault)).looksLikeCode).toBe(false);
  });

  it('names the enclosing repository instead of claiming a subfolder is one', async () => {
    const dir = tmpFolder();
    initRepo(dir);
    fs.mkdirSync(path.join(dir, 'sub'));

    const info = await inspectDocumentFolder(path.join(dir, 'sub'));
    expect(info.isRepo).toBe(false);
    expect(info.enclosingRepo).toBe(fs.realpathSync(dir));
  });
});

describe('prepareDocumentProject', () => {
  it('turns a plain folder into a repository with the document committed', async () => {
    const dir = tmpFolder();
    fs.writeFileSync(path.join(dir, 'plan.md'), '# Plan\n');

    const result = await prepareDocumentProject(dir, 'plan.md');

    expect(result.documentPath).toBe('plan.md');
    expect(result.actions).toEqual(['Initialised a Git repository', 'Committed plan.md']);
    expect(git(dir, 'show', '--format=', '--name-only', 'HEAD').trim()).toBe('plan.md');
  });

  it('creates the folder itself when the path does not exist yet', async () => {
    const dir = path.join(tmpFolder(), 'design-notes');

    const result = await prepareDocumentProject(dir, 'notes');

    expect(result.actions).toEqual([
      'Created the folder',
      'Initialised a Git repository',
      'Created notes.md',
      'Committed notes.md',
    ]);
    expect(git(dir, 'show', '--format=', '--name-only', 'HEAD').trim()).toBe('notes.md');
  });

  it('refuses a path that is a file', async () => {
    const file = path.join(tmpFolder(), 'a-file.txt');
    fs.writeFileSync(file, 'x');

    await expect(prepareDocumentProject(file, 'notes.md')).rejects.toThrow(/not a folder/);
  });

  it('creates a starter document when the name is new, adding the extension', async () => {
    const dir = tmpFolder();

    const result = await prepareDocumentProject(dir, 'release-notes');

    expect(result.documentPath).toBe('release-notes.md');
    expect(result.actions).toEqual([
      'Initialised a Git repository',
      'Created release-notes.md',
      'Committed release-notes.md',
    ]);
    expect(fs.readFileSync(path.join(dir, 'release-notes.md'), 'utf8')).toBe('# Release notes\n\n');
  });

  it('creates a starter page when the document is HTML', async () => {
    const dir = tmpFolder();

    const result = await prepareDocumentProject(dir, 'onboarding-flow.html');

    expect(result.documentPath).toBe('onboarding-flow.html');
    const page = fs.readFileSync(path.join(dir, 'onboarding-flow.html'), 'utf8');
    expect(page.startsWith('<!doctype html>\n')).toBe(true);
    expect(page).toContain('<title>Onboarding flow</title>');
    expect(page).toContain('<h1>Onboarding flow</h1>');
    expect(git(dir, 'show', '--format=', '--name-only', 'HEAD').trim()).toBe(
      'onboarding-flow.html',
    );
  });

  it('opens the starter with the project title when one is given', async () => {
    const dir = tmpFolder();

    await prepareDocumentProject(dir, 'api-notes.md', 'API  Notes ');
    await prepareDocumentProject(dir, 'api-notes.html', 'API <Notes>');

    expect(fs.readFileSync(path.join(dir, 'api-notes.md'), 'utf8')).toBe('# API Notes\n\n');
    expect(fs.readFileSync(path.join(dir, 'api-notes.html'), 'utf8')).toContain(
      '<h1>API &lt;Notes&gt;</h1>',
    );
  });

  it('does nothing to a repository whose document is already committed', async () => {
    const dir = tmpFolder();
    initRepo(dir);
    fs.writeFileSync(path.join(dir, 'spec.md'), '# Spec\n');
    git(dir, 'add', 'spec.md');
    git(dir, 'commit', '-q', '-m', 'initial');
    const before = git(dir, 'rev-parse', 'HEAD').trim();

    expect((await prepareDocumentProject(dir, 'spec.md')).actions).toEqual([]);
    expect(git(dir, 'rev-parse', 'HEAD').trim()).toBe(before);
  });

  it('commits an untracked document without disturbing what the user staged', async () => {
    const dir = tmpFolder();
    initRepo(dir);
    fs.writeFileSync(path.join(dir, 'seed.md'), '# Seed\n');
    git(dir, 'add', 'seed.md');
    git(dir, 'commit', '-q', '-m', 'initial');
    fs.writeFileSync(path.join(dir, 'spec.md'), '# Spec\n');
    fs.writeFileSync(path.join(dir, 'staged-by-user.txt'), 'mine\n');
    git(dir, 'add', 'staged-by-user.txt');

    expect((await prepareDocumentProject(dir, 'spec.md')).actions).toEqual(['Committed spec.md']);
    expect(git(dir, 'show', '--format=', '--name-only', 'HEAD').trim()).toBe('spec.md');
    expect(git(dir, 'status', '--porcelain', '--', 'staged-by-user.txt').trim()).toBe(
      'A  staged-by-user.txt',
    );
  });

  it('commits only the document when git could read its name as a pattern', async () => {
    const dir = tmpFolder();
    initRepo(dir);
    fs.writeFileSync(path.join(dir, 'notes 2.md'), '# Two\n');
    git(dir, 'add', 'notes 2.md');
    git(dir, 'commit', '-q', '-m', 'initial');
    fs.appendFileSync(path.join(dir, 'notes 2.md'), 'changed\n');
    fs.writeFileSync(path.join(dir, 'notes [2024].md'), '# 2024\n');

    // As a pattern, `[2024]` matches the single character `2`.
    expect((await prepareDocumentProject(dir, 'notes [2024].md')).actions).toEqual([
      'Committed notes [2024].md',
    ]);
    expect(git(dir, 'show', '--format=', '--name-only', '-z', 'HEAD')).toBe('notes [2024].md\0');
    expect(git(dir, 'status', '--porcelain', '-z')).toBe(' M notes 2.md\0');
  });

  // Windows file names cannot contain `:`.
  it.skipIf(process.platform === 'win32')(
    'commits only the document when its name reads as pathspec magic',
    async () => {
      const dir = tmpFolder();
      initRepo(dir);
      fs.writeFileSync(path.join(dir, ':!x.md'), '# X\n');
      fs.writeFileSync(path.join(dir, 'other.md'), '# Other\n');

      // As magic, `:!x.md` means every file except `x.md`.
      expect((await prepareDocumentProject(dir, ':!x.md')).actions).toEqual(['Committed :!x.md']);
      expect(git(dir, 'show', '--format=', '--name-only', '-z', 'HEAD')).toBe(':!x.md\0');
      expect(git(dir, 'status', '--porcelain', '-z')).toBe('?? other.md\0');
    },
  );

  it('refuses to nest a new repository inside an existing one', async () => {
    const dir = tmpFolder();
    initRepo(dir);
    const sub = path.join(dir, 'sub');
    fs.mkdirSync(sub);

    await expect(prepareDocumentProject(sub, 'plan.md')).rejects.toThrow(/sits inside/);
    expect(fs.existsSync(path.join(sub, '.git'))).toBe(false);
  });
});

describe('prepareDocumentProject on a machine without a Git identity', () => {
  let home: string;

  // A fresh machine: no system config, nothing in the environment, and a
  // global config that turns off Git's guess from the OS user and hostname so
  // the result does not depend on the machine running the test.
  beforeEach(() => {
    home = tmpFolder();
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    vi.stubEnv('XDG_CONFIG_HOME', home);
    vi.stubEnv('GIT_CONFIG_GLOBAL', path.join(home, 'gitconfig'));
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
    for (const name of [
      'EMAIL',
      'GIT_AUTHOR_NAME',
      'GIT_AUTHOR_EMAIL',
      'GIT_COMMITTER_NAME',
      'GIT_COMMITTER_EMAIL',
    ])
      vi.stubEnv(name, undefined);
    globalConfig('useConfigOnly = true');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function globalConfig(...lines: string[]): void {
    fs.writeFileSync(
      path.join(home, 'gitconfig'),
      `[user]\n${lines.map((l) => `\t${l}\n`).join('')}`,
    );
  }

  function identities(dir: string): string {
    return git(dir, 'log', '-1', '--format=%an <%ae>|%cn <%ce>').trim();
  }

  it('commits the document as Parallel Code', async () => {
    const dir = tmpFolder();
    fs.writeFileSync(path.join(dir, 'plan.md'), '# Plan\n');

    const result = await prepareDocumentProject(dir, 'plan.md');

    expect(result.actions).toEqual(['Initialised a Git repository', 'Committed plan.md']);
    expect(git(dir, 'show', '--format=', '--name-only', 'HEAD').trim()).toBe('plan.md');
    expect(identities(dir)).toBe(
      'Parallel Code <parallel-code@localhost>|Parallel Code <parallel-code@localhost>',
    );
  });

  it('commits as the identity the user configured', async () => {
    globalConfig('name = Ada', 'email = ada@example.com');
    const dir = tmpFolder();

    await prepareDocumentProject(dir, 'plan.md');

    expect(identities(dir)).toBe('Ada <ada@example.com>|Ada <ada@example.com>');
  });

  it('keeps a name configured in the repository when only the email is missing', async () => {
    const dir = tmpFolder();
    git(dir, 'init', '-q', '-b', 'main');
    git(dir, 'config', 'user.name', 'Repo Name');

    await prepareDocumentProject(dir, 'plan.md');

    expect(identities(dir)).toBe(
      'Repo Name <parallel-code@localhost>|Repo Name <parallel-code@localhost>',
    );
  });

  it('fills an empty name but keeps the email Git found in the environment', async () => {
    globalConfig('name =');
    vi.stubEnv('EMAIL', 'me@example.com');
    const dir = tmpFolder();

    await prepareDocumentProject(dir, 'plan.md');

    expect(identities(dir)).toBe('Parallel Code <me@example.com>|Parallel Code <me@example.com>');
  });
});
