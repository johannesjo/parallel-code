import { describe, expect, it } from 'vitest';
import { linkItems, resolveLinkedFile } from './linked-files';

const ROOT = '/work/task';
const texts = (reply: string) => linkItems(reply, ROOT).map((item) => item.text);

describe('linkItems', () => {
  it('finds relative, absolute and home paths, with worktree paths shown relative', () => {
    const reply = [
      'Saved the screenshot to e2e/out/home.png and edited src/app.ts:42.',
      'Also see /work/task/docs/notes.md and ~/Downloads/before.jpg.',
    ].join('\n');
    expect(linkItems(reply, ROOT)).toEqual([
      { text: 'e2e/out/home.png', severity: 'info', file: 'e2e/out/home.png' },
      { text: 'src/app.ts', severity: 'info', file: 'src/app.ts' },
      { text: 'docs/notes.md', severity: 'info', file: 'docs/notes.md' },
      { text: '~/Downloads/before.jpg', severity: 'info', file: '~/Downloads/before.jpg' },
    ]);
  });

  it('lists web links in place, without a file', () => {
    const reply = 'Opened PR https://github.com/o/r/pull/7 after editing src/a.ts.';
    expect(linkItems(reply, ROOT)).toEqual([
      { text: 'https://github.com/o/r/pull/7', severity: 'info' },
      { text: 'src/a.ts', severity: 'info', file: 'src/a.ts' },
    ]);
  });

  it('reads paths inside Markdown links and code spans', () => {
    expect(texts('See [the shot](./shots/a.png) and `src/b.ts`.')).toEqual([
      'shots/a.png',
      'src/b.ts',
    ]);
  });

  it('leaves bare names and folders out', () => {
    expect(texts('Edited notes.md in src/lib/.')).toEqual([]);
  });

  it('lists a file once, whatever line it cites', () => {
    expect(texts('src/a.ts:3 then src/a.ts:9 and ./src/a.ts')).toEqual(['src/a.ts']);
  });

  it('leaves prose with slashes and network paths out', () => {
    expect(
      texts('Built with Next.js/React for $5.00/month, see //evil.example/share/x.png.'),
    ).toEqual([]);
  });

  it('leaves out a link cut off where a long reply was clipped', () => {
    expect(texts('Edited src/a.ts and src/components/CardImage.t…')).toEqual(['src/a.ts']);
  });

  it('keeps at most twenty links', () => {
    const reply = Array.from({ length: 25 }, (_, i) => `src/f${i}.ts`).join(' ');
    expect(linkItems(reply, ROOT)).toHaveLength(20);
  });
});

describe('resolveLinkedFile', () => {
  it('joins a relative path to the worktree', () => {
    expect(resolveLinkedFile('shots/a.png', ROOT)).toBe('/work/task/shots/a.png');
  });

  it('keeps absolute and home paths as they are', () => {
    expect(resolveLinkedFile('/tmp/a.png', ROOT)).toBe('/tmp/a.png');
    expect(resolveLinkedFile('~/a.png', ROOT)).toBe('~/a.png');
  });

  it('keeps a Windows drive path as it is', () => {
    expect(resolveLinkedFile('C:\\shots\\a.png', ROOT)).toBe('C:\\shots\\a.png');
  });

  it('never resolves a network path, which Windows would connect to', () => {
    expect(resolveLinkedFile('//evil.example/share/x.png', ROOT)).toBeUndefined();
    expect(resolveLinkedFile('\\\\evil.example\\share\\x.png', ROOT)).toBeUndefined();
  });

  it('cannot resolve a relative path without a worktree', () => {
    expect(resolveLinkedFile('a/b.png', undefined)).toBeUndefined();
  });
});
