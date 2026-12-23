import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  appendGitInfoExcludeBlockAtPath,
  gitInfoExcludePath,
  syncGitInfoExcludeEntriesAtPath,
} from './git-exclude.js';

const MARKER = '# parallel-code: test marker';
const PATTERN = '/.claude/settings.json';
const tempDirs: string[] = [];

function makeDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-code-git-exclude-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

// A `.git` made in a folder that is not a repository turns it into a
// "checkout" for every ancestor-`.git` probe (e.g. Docker git mounts).
describe('exclude writers in a folder that is not a repository', () => {
  it('sync creates no .git and reports the exclude file missing', () => {
    const folder = makeDir();
    const excludePath = gitInfoExcludePath(path.join(folder, '.git'));

    const result = syncGitInfoExcludeEntriesAtPath(excludePath, MARKER, [PATTERN], [PATTERN]);

    expect(result).toBe('missing');
    expect(fs.existsSync(path.join(folder, '.git'))).toBe(false);
  });

  it('append creates no .git and reports the exclude file missing', () => {
    const folder = makeDir();
    const excludePath = gitInfoExcludePath(path.join(folder, '.git'));

    const result = appendGitInfoExcludeBlockAtPath(excludePath, PATTERN, `${PATTERN}\n`);

    expect(result).toBe('missing');
    expect(fs.existsSync(path.join(folder, '.git'))).toBe(false);
  });
});

describe('exclude writers in a git dir without info/', () => {
  it('sync creates only info/ inside the existing git dir', () => {
    const gitDir = path.join(makeDir(), '.git');
    fs.mkdirSync(gitDir);
    const excludePath = gitInfoExcludePath(gitDir);

    expect(syncGitInfoExcludeEntriesAtPath(excludePath, MARKER, [PATTERN], [PATTERN])).toBe(
      'synced',
    );
    expect(fs.readFileSync(excludePath, 'utf8')).toBe(`${MARKER}\n${PATTERN}\n`);
  });

  it('append creates only info/ inside the existing git dir', () => {
    const gitDir = path.join(makeDir(), '.git');
    fs.mkdirSync(gitDir);
    const excludePath = gitInfoExcludePath(gitDir);

    expect(appendGitInfoExcludeBlockAtPath(excludePath, PATTERN, `${PATTERN}\n`)).toBe('appended');
    expect(fs.readFileSync(excludePath, 'utf8')).toBe(`${PATTERN}\n`);
  });
});
