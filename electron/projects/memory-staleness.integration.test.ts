// Integration test against real git: an entry's citations are judged on the
// base branch, against the commit at which the user accepted it.
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { MemoryEntry } from '../shared/memory.js';
import { memoryStaleness } from './memory-staleness.js';

let base: string;

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
}

function commit(cwd: string, file: string, content: string | null): string {
  const target = path.join(cwd, file);
  if (content === null) git(cwd, ['rm', '-q', '--', file]);
  else {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
    git(cwd, ['add', '--', file]);
  }
  git(cwd, ['commit', '-q', '-m', `change ${file}`]);
  return git(cwd, ['rev-parse', 'HEAD']);
}

function repo(): string {
  const root = fs.mkdtempSync(path.join(base, 'repo-'));
  git(root, ['init', '-q', '-b', 'main']);
  git(root, ['config', 'user.email', 'test@test.local']);
  git(root, ['config', 'user.name', 'Test']);
  git(root, ['config', 'commit.gpgsign', 'false']);
  commit(root, 'src/auth.ts', 'export const ttl = 5;\n');
  commit(root, 'src/other.ts', 'export {};\n');
  return root;
}

let counter = 0;
function entry(citations: string[] | undefined, acceptedAtCommit?: string): MemoryEntry {
  counter++;
  return {
    id: `mem_${counter.toString(16).padStart(16, '0')}`,
    text: 'Tokens refresh five minutes early.',
    summary: 'Tokens refresh early.',
    kind: 'fact',
    status: 'active',
    source: { kind: 'user' },
    createdAt: new Date(0).toISOString(),
    ...(citations && { citations }),
    ...(acceptedAtCommit && { acceptedAtCommit }),
  };
}

beforeAll(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-staleness-'));
});

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

it('serves an entry whose cited files are unchanged, or that cites nothing', async () => {
  const root = repo();
  const accepted = git(root, ['rev-parse', 'HEAD']);
  commit(root, 'src/other.ts', 'export const x = 1;\n');
  const cited = entry(['src/auth.ts'], accepted);
  const plain = entry(undefined, accepted);

  expect(await memoryStaleness(root, 'main', [cited, plain])).toEqual({
    [cited.id]: { state: 'current' },
    [plain.id]: { state: 'current' },
  });
});

it('marks an entry whose cited file changed since it was accepted', async () => {
  const root = repo();
  const accepted = git(root, ['rev-parse', 'HEAD']);
  commit(root, 'src/auth.ts', 'export const ttl = 10;\n');
  const cited = entry(['src/auth.ts', 'src/other.ts'], accepted);

  expect(await memoryStaleness(root, 'main', [cited])).toEqual({
    [cited.id]: { state: 'changed', files: ['src/auth.ts'] },
  });
});

it('withholds an entry whose cited file was removed from the base', async () => {
  const root = repo();
  const accepted = git(root, ['rev-parse', 'HEAD']);
  commit(root, 'src/auth.ts', null);
  const cited = entry(['src/auth.ts'], accepted);

  expect(await memoryStaleness(root, 'main', [cited])).toEqual({
    [cited.id]: { state: 'removed', files: ['src/auth.ts'] },
  });
});

it('withholds an entry about code not merged yet, and serves it once it lands', async () => {
  const root = repo();
  const accepted = git(root, ['rev-parse', 'HEAD']);
  const cited = entry(['src/new.ts'], accepted);
  expect(await memoryStaleness(root, 'main', [cited])).toEqual({
    [cited.id]: { state: 'unmerged', files: ['src/new.ts'] },
  });

  commit(root, 'src/new.ts', 'export {};\n');
  // A cited file that arrived after acceptance counts as changed: check it still holds.
  expect(await memoryStaleness(root, 'main', [cited])).toEqual({
    [cited.id]: { state: 'changed', files: ['src/new.ts'] },
  });
});

it('accepts a cited folder', async () => {
  const root = repo();
  const accepted = git(root, ['rev-parse', 'HEAD']);
  const cited = entry(['src'], accepted);
  expect(await memoryStaleness(root, 'main', [cited])).toEqual({
    [cited.id]: { state: 'current' },
  });
});

it('serves the entry, marked unknown, when git cannot tell', async () => {
  const root = repo();
  const cited = entry(['src/auth.ts'], 'f'.repeat(40));
  const result = await memoryStaleness(root, 'main', [cited]);
  expect(result[cited.id]?.state).toBe('unknown');

  const noRepo = fs.mkdtempSync(path.join(base, 'plain-'));
  const elsewhere = await memoryStaleness(noRepo, 'main', [cited]);
  expect(elsewhere[cited.id]).toEqual({ state: 'unknown', reason: 'main could not be read' });
});

it('leaves out proposed, superseded and archived entries', async () => {
  const root = repo();
  const proposed = { ...entry(['src/auth.ts']), status: 'proposed' as const };
  const archived = { ...entry(undefined), status: 'archived' as const };
  expect(await memoryStaleness(root, 'main', [proposed, archived])).toEqual({});
});

it('reads a cited path literally, never as a pattern', async () => {
  const root = repo();
  commit(root, 'src/[a]uth.ts', 'export {};\n');
  const accepted = git(root, ['rev-parse', 'HEAD']);
  // As a pattern, `src/[a]uth.ts` would match src/auth.ts, which changes here.
  commit(root, 'src/auth.ts', 'export const ttl = 10;\n');
  const cited = entry(['src/[a]uth.ts'], accepted);

  expect(await memoryStaleness(root, 'main', [cited])).toEqual({
    [cited.id]: { state: 'current' },
  });
});
