import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  getAllFileDiffs,
  getAllFileDiffsFromBranch,
  getCommitDiffs,
  getFileDiff,
  getFileDiffFromBranch,
  getUncommittedFileDiffs,
} from './git.js';
import { getDocumentDiff } from '../documents/runs.js';
import { buildNormalizedPreambleFileDiff } from '../mcp/preamble.js';

// Global Git settings that change what `git diff` prints: path prefixes other
// than `a/` and `b/`, forced colour, and an external diff tool (difftastic is
// often set up this way).
const PREFIX_SETTINGS = [
  ['mnemonic', '[diff]\n\tmnemonicPrefix = true\n'],
  ['no', '[diff]\n\tnoprefix = true\n'],
] as const;

const directories: string[] = [];
const savedGlobalConfig = process.env.GIT_CONFIG_GLOBAL;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  directories.push(dir);
  return dir;
}

function useGlobalConfig(prefixSetting: string): void {
  const dir = tempDir('git-user-config-');
  const tool = join(dir, 'difftool');
  writeFileSync(tool, '#!/bin/sh\necho EXTERNAL DIFF TOOL\n');
  chmodSync(tool, 0o755);
  const config = join(dir, 'gitconfig');
  writeFileSync(config, `${prefixSetting}[diff]\n\texternal = ${tool}\n[color]\n\tui = always\n`);
  process.env.GIT_CONFIG_GLOBAL = config;
}

/** A `task` branch with one committed and one uncommitted line on `main`'s file. */
function fixture() {
  const root = tempDir('git-user-config-repo-');
  git(root, 'init', '-b', 'main');
  git(root, 'config', 'user.email', 'test@example.test');
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(root, 'notes.txt'), 'first\n');
  git(root, 'add', 'notes.txt');
  git(root, 'commit', '-m', 'first');
  git(root, 'checkout', '-b', 'task');
  writeFileSync(join(root, 'notes.txt'), 'first\ncommitted\n');
  git(root, 'commit', '-am', 'committed');
  const head = git(root, 'rev-parse', 'HEAD');
  writeFileSync(join(root, 'notes.txt'), 'first\ncommitted\nuncommitted\n');
  return { root, head };
}

function expectPlainPatch(diff: string, file: string, added: string): void {
  expect(diff).toContain(`diff --git a/${file} b/${file}`);
  expect(diff).toContain(`--- a/${file}`);
  expect(diff).toContain(`+++ b/${file}`);
  expect(diff).toContain(`\n+${added}\n`);
  expect(diff).not.toContain('\u001b[');
  expect(diff).not.toContain('EXTERNAL DIFF TOOL');
}

beforeEach(() => {
  delete process.env.GIT_CONFIG_GLOBAL;
});

afterEach(() => {
  if (savedGlobalConfig === undefined) delete process.env.GIT_CONFIG_GLOBAL;
  else process.env.GIT_CONFIG_GLOBAL = savedGlobalConfig;
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe.each(PREFIX_SETTINGS)(
  'diffs under a global config with %s path prefixes, forced colour and an external diff tool',
  (_name, prefixSetting) => {
    it.skipIf(process.platform === 'win32')('reads every task diff as a plain patch', async () => {
      const { root, head } = fixture();
      useGlobalConfig(prefixSetting);

      expectPlainPatch(await getAllFileDiffs(root, 'main'), 'notes.txt', 'uncommitted');
      expectPlainPatch(await getUncommittedFileDiffs(root), 'notes.txt', 'uncommitted');
      // A file's diff covers its commits; the uncommitted text arrives as `newContent`.
      const fileDiff = await getFileDiff(root, 'notes.txt', 'main');
      expectPlainPatch(fileDiff.diff, 'notes.txt', 'committed');
      expect(fileDiff.newContent).toBe('first\ncommitted\nuncommitted\n');
      expectPlainPatch(await getCommitDiffs(root, head), 'notes.txt', 'committed');
      expectPlainPatch(
        await getAllFileDiffsFromBranch(root, 'task', 'main'),
        'notes.txt',
        'committed',
      );
      expectPlainPatch(
        (await getFileDiffFromBranch(root, 'task', 'notes.txt', 'main')).diff,
        'notes.txt',
        'committed',
      );
      expectPlainPatch(
        await getDocumentDiff(root, 'main', head, 'notes.txt'),
        'notes.txt',
        'committed',
      );
    });

    it.skipIf(process.platform === 'win32')(
      'names the instruction file, not temp files, in a diff without the injected block',
      async () => {
        const { root, head } = fixture();
        writeFileSync(join(root, 'AGENTS.md'), 'rules\nINJECTED\nmore rules\n');
        useGlobalConfig(prefixSetting);

        const diff = await buildNormalizedPreambleFileDiff('AGENTS.md', root, head, (content) =>
          content.replace('INJECTED\n', ''),
        );

        expectPlainPatch(diff, 'AGENTS.md', 'more rules');
        expect(diff).not.toContain('INJECTED');
        expect(diff).not.toContain('parallel-code-');
      },
    );
  },
);

// `diff.submodule = log` prints a submodule's change as one summary line, and
// `= diff` as the diffs of its own files: neither is the patch the parsers read.
it.skipIf(process.platform === 'win32')('reads a submodule change as its commit line', async () => {
  const { root } = fixture();
  const commit = '1'.repeat(40);
  git(root, 'update-index', '--add', '--cacheinfo', `160000,${commit},lib`);
  git(root, 'commit', '-m', 'submodule');
  const head = git(root, 'rev-parse', 'HEAD');
  for (const setting of ['log', 'diff']) {
    useGlobalConfig(`[diff]\n\tsubmodule = ${setting}\n`);
    for (const diff of [
      await getCommitDiffs(root, head),
      await getAllFileDiffsFromBranch(root, 'task', 'main'),
    ]) {
      expect(diff).toContain('diff --git a/lib b/lib');
      expect(diff).toContain(`\n+Subproject commit ${commit}\n`);
    }
  }
});
