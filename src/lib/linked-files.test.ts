import { describe, expect, it } from 'vitest';
import { fileLabel, linkItems, resolveLinkedFile, urlLabel } from './linked-files';

const ROOT = '/work/task';
const texts = (reply: string) => linkItems(reply, ROOT).map((item) => item.text);

describe('linkItems', () => {
  it('finds relative, absolute and home paths, with worktree paths shown relative', () => {
    const reply = [
      'Saved the screenshot to e2e/out/home.png and wrote docs/plan.md:42.',
      'Also see /work/task/docs/notes.md and ~/Downloads/before.jpg.',
    ].join('\n');
    expect(linkItems(reply, ROOT)).toEqual([
      { text: 'e2e/out/home.png', severity: 'info', file: 'e2e/out/home.png' },
      { text: 'docs/plan.md', severity: 'info', file: 'docs/plan.md' },
      { text: 'docs/notes.md', severity: 'info', file: 'docs/notes.md' },
      { text: '~/Downloads/before.jpg', severity: 'info', file: '~/Downloads/before.jpg' },
    ]);
  });

  it('leaves out code inside the project, which the changes list already shows', () => {
    const reply = [
      'Edited src/app.ts:42, scripts/deploy.sh and /work/task/config.json.',
      'Wrote docs/plan.md, out/report.pdf and /tmp/repro.py.',
    ].join('\n');
    expect(texts(reply)).toEqual(['docs/plan.md', 'out/report.pdf', '/tmp/repro.py']);
  });

  it('keeps plain text and data the agent wrote, and code outside the project', () => {
    expect(texts('See out/results.csv, notes.txt, logs/run.log, ../lib/a.ts and ~/x.ts.')).toEqual([
      'out/results.csv',
      'logs/run.log',
      '../lib/a.ts',
      '~/x.ts',
    ]);
  });

  it('lists web links in place, without a file', () => {
    const reply = 'Opened PR https://github.com/o/r/pull/7 after writing out/a.pdf.';
    expect(linkItems(reply, ROOT)).toEqual([
      { text: 'https://github.com/o/r/pull/7', severity: 'info' },
      { text: 'out/a.pdf', severity: 'info', file: 'out/a.pdf' },
    ]);
  });

  it('reads paths inside Markdown links and code spans', () => {
    expect(texts('See [the shot](./shots/a.png) and `docs/b.md`.')).toEqual([
      'shots/a.png',
      'docs/b.md',
    ]);
  });

  it('leaves bare names and folders out', () => {
    expect(texts('Edited notes.md in src/lib/.')).toEqual([]);
  });

  it('lists a file once, whatever line it cites', () => {
    expect(texts('docs/a.md:3 then docs/a.md:9 and ./docs/a.md')).toEqual(['docs/a.md']);
  });

  it('leaves prose with slashes and network paths out', () => {
    expect(
      texts('Built with Next.js/React for $5.00/month, see //evil.example/share/x.png.'),
    ).toEqual([]);
  });

  it('leaves out a link cut off where a long reply was clipped', () => {
    expect(texts('Saved shots/a.png and shots/before-and-after.p…')).toEqual(['shots/a.png']);
    // A long reply keeps its opening and its ending, joined with " … " where its middle was.
    expect(texts('See https://github.com/o/r/pull/1 … and the rest. Saved shots/a.png')).toEqual([
      'shots/a.png',
    ]);
  });

  it('keeps at most twenty links', () => {
    const reply = Array.from({ length: 25 }, (_, i) => `shots/f${i}.png`).join(' ');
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
    // Windows takes either slash, so a mixed pair is a network path too.
    expect(resolveLinkedFile('/\\evil.example\\share\\x.png', ROOT)).toBeUndefined();
    expect(resolveLinkedFile('\\/evil.example/share/x.png', 'C:\\wt')).toBeUndefined();
  });

  it('cannot resolve a relative path without a worktree', () => {
    expect(resolveLinkedFile('a/b.png', undefined)).toBeUndefined();
  });
});

describe('fileLabel', () => {
  it('shows only the file name', () => {
    expect(fileLabel('e2e/out/home.png', ['e2e/out/home.png', 'docs/plan.md'])).toBe('home.png');
    expect(fileLabel('C:\\Users\\me\\shot.png', ['C:\\Users\\me\\shot.png'])).toBe('shot.png');
  });

  it('keeps the line a path points at', () => {
    expect(fileLabel('docs/plan.md:42', ['docs/plan.md:42'])).toBe('plan.md:42');
  });

  it('shows the full path when another listed file has the same name', () => {
    const listed = ['a/index.md', 'b/index.md', 'c/other.md'];
    expect(fileLabel('a/index.md', listed)).toBe('a/index.md');
    expect(fileLabel('c/other.md', listed)).toBe('other.md');
  });

  it('shows the full path when there is no name to show', () => {
    expect(fileLabel('shots/', ['shots/'])).toBe('shots/');
  });

  it('keeps the short name when the same file is listed at two lines', () => {
    expect(fileLabel('a/plan.md:3', ['a/plan.md:3', 'a/plan.md:9'])).toBe('plan.md:3');
  });
});

describe('urlLabel', () => {
  it('shows the host and the last two parts of the path, without the query', () => {
    const url = 'https://github.com/org/repo/pull/123?tab=checks#top';
    expect(urlLabel(url, [url])).toBe('github.com/…/pull/123');
    expect(urlLabel('https://www.example.com/spec', [])).toBe('example.com/spec');
  });

  it('shows the host alone for a site root, with its port', () => {
    expect(urlLabel('http://localhost:5173/', [])).toBe('localhost:5173');
  });

  it('decodes the path', () => {
    expect(urlLabel('https://example.com/docs/caf%C3%A9', [])).toBe('example.com/docs/café');
  });

  it('shows the whole URL when another listed link would read the same', () => {
    const listed = ['https://example.com/search?q=a', 'https://example.com/search?q=b'];
    expect(urlLabel(listed[0], listed)).toBe(listed[0]);
    expect(urlLabel(listed[0], [listed[0], listed[0]])).toBe('example.com/search');
  });
});
