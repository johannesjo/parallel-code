import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  isUnfinished,
  newMerge,
  noteMerge,
  openMergeJournal,
  settleMerge,
  unfinishedMergesIn,
} from './merge-journal.js';

let dir: string;
let file: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-journal-'));
  file = path.join(dir, 'data', 'merge-journal.json');
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const root = path.resolve('/projects/app');
const worktree = path.join(root, '.worktrees', 'task', 'a');
const repo = path.join(root, '.git');
const start = () => newMerge({ kind: 'merge', root, repo, branch: 'task/a', base: 'main' });
const progress = {
  kind: 'rebase' as const,
  cwd: worktree,
  ref: 'refs/heads/task/a',
  head: 'a'.repeat(40),
  other: 'b'.repeat(40),
  prepares: true,
  subject: 'Squashed',
  untracked: ['.env'],
  missing: ['old.txt'],
};
const skipped = [{ cwd: root, files: ['settings.json'] }];
const alike = [{ cwd: root, tree: 'main', files: ['.env'] }];
const board = { bytes: Buffer.from('# Board\n').toString('base64'), base: '' };

describe('merge journal', () => {
  it('has a merge from its first note until it is settled', () => {
    expect(openMergeJournal(file)).toEqual([]);
    const merge = start();
    expect(isUnfinished(merge)).toBe(false);
    settleMerge(merge);
    expect(fs.existsSync(file)).toBe(false);

    const stash = { stash: 'set aside', stashId: 'c'.repeat(40) };
    noteMerge(merge, { ...stash, returnTo: ['dev'], switching: 1 });
    noteMerge(merge, { board, skipped, alike });
    noteMerge(merge, { progress });
    expect(isUnfinished(merge)).toBe(true);
    // As the next start finds it.
    expect(openMergeJournal(file)).toEqual([
      { ...merge, ...stash, returnTo: ['dev'], switching: 1, board, skipped, alike, progress },
    ]);

    noteMerge(merge, { skipped: undefined });
    settleMerge(merge);
    expect(isUnfinished(merge)).toBe(false);
    expect(fs.existsSync(file)).toBe(false);
    expect(openMergeJournal(file)).toEqual([]);
  });

  it('keeps a board that is still to be put back, and nothing else of its merge', () => {
    openMergeJournal(file);
    const merge = start();
    const begun = { ...merge };
    noteMerge(merge, { stash: 'set aside', board, returnTo: ['dev'], switching: 1, progress });
    noteMerge(merge, { alike });
    settleMerge(merge, true);
    expect(openMergeJournal(file)).toEqual([{ ...begun, board, ended: true }]);
  });

  it('keeps the files that git still skips, and nothing else of its merge', () => {
    openMergeJournal(file);
    const merge = start();
    const begun = { ...merge };
    noteMerge(merge, { stash: 'set aside', board, returnTo: ['dev'], skipped, progress });
    settleMerge(merge);
    expect(openMergeJournal(file)).toEqual([{ ...begun, skipped, ended: true }]);
  });

  it('finds the merges that work in a folder', () => {
    openMergeJournal(file);
    const elsewhere = path.resolve('/elsewhere');
    const [merge, other] = [start(), newMerge({ ...start(), root: elsewhere })];
    noteMerge(merge, { progress });
    noteMerge(other, { board, skipped: [{ cwd: `${elsewhere}-too`, files: ['settings.json'] }] });
    expect(unfinishedMergesIn(root)).toEqual([merge]);
    expect(unfinishedMergesIn(`${worktree}${path.sep}`)).toEqual([merge]);
    expect(unfinishedMergesIn(path.join(root, '.worktrees'))).toEqual([]);
    expect(unfinishedMergesIn(elsewhere)).toEqual([other]);
    expect(unfinishedMergesIn(`${elsewhere}-too`)).toEqual([other]);
    // The board may be back, and the files that git still skips are in the other folder.
    settleMerge(other, true);
    expect(unfinishedMergesIn(elsewhere)).toEqual([other]);
    settleMerge(other);
    expect(unfinishedMergesIn(elsewhere)).toEqual([]);
    expect(unfinishedMergesIn(`${elsewhere}-too`)).toEqual([other]);
  });

  const journalOf = (changes: object) =>
    JSON.stringify({ version: 1, merges: [{ ...start(), ...changes }] });
  it.each([
    ['cut off', '{"version":1,"merges":[{"id":'],
    ['something else', '{"version":1,"merges":[{"id":"x"}]}'],
    ['files that are no list', journalOf({ skipped: { cwd: root, files: 'settings.json' } })],
    ['files that are no names', journalOf({ skipped: [{ cwd: root, files: [1] }] })],
    ['a file that is no name', journalOf({ progress: { ...progress, untracked: [null] } })],
    ['a missing file that is no name', journalOf({ progress: { ...progress, missing: [1] } })],
    ['same files that are no list', journalOf({ alike: { ...alike[0] } })],
    ['same files of no commit', journalOf({ alike: [{ ...alike[0], tree: undefined }] })],
    ['a same file that is no name', journalOf({ alike: [{ ...alike[0], files: [1] }] })],
  ])('keeps a file it cannot read, as it may hold the only copy of a board (%s)', (_, text) => {
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file, text);
    expect(openMergeJournal(file)).toEqual([]);
    noteMerge(start(), { board });
    expect(fs.readFileSync(`${file}.unreadable`, 'utf8')).toBe(text);
  });

  it('refuses what it cannot write down', () => {
    openMergeJournal(file);
    const merge = start();
    noteMerge(merge, { returnTo: ['dev'] });
    fs.rmSync(file);
    fs.mkdirSync(file); // Nothing can replace a folder.
    expect(() => noteMerge(merge, { returnTo: ['main'], board, skipped, alike })).toThrow(
      'Parallel Code could not save what a crash would lose: ',
    );
    const nothing = { board: undefined, skipped: undefined, alike: undefined };
    expect(merge).toMatchObject({ returnTo: ['dev'], ...nothing });
    // Ending goes on: putting back again what is back already changes nothing.
    fs.rmdirSync(file);
    settleMerge(merge);
  });
});
