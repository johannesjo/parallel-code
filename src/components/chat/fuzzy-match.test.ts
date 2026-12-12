import { describe, expect, it } from 'vitest';
import { highlightParts, rankPaths, wordStartIndex } from './fuzzy-match';

const paths = (query: string, list: string[], limit = 50) =>
  rankPaths(list, query, limit).map((match) => match.path);

describe('rankPaths', () => {
  it('finds a file by the letters of its words, in order', () => {
    expect(rankPaths(['src/components/chat/command-complete.tsx'], 'cmdcompl', 50)).toEqual([
      {
        path: 'src/components/chat/command-complete.tsx',
        // c, m, d of "command", then "compl" of "complete" as one run.
        ranges: [
          [20, 21],
          [22, 23],
          [26, 27],
          [28, 33],
        ],
      },
    ]);
  });

  it('finds a file by a folder and the start of its name', () => {
    // "chat/" then "comp" of "complete": the path itself reads "chat/comm…".
    expect(rankPaths(['src/components/chat/command-complete.tsx'], 'chat/comp', 50)).toEqual([
      {
        path: 'src/components/chat/command-complete.tsx',
        ranges: [
          [15, 20],
          [28, 32],
        ],
      },
    ]);
  });

  it('ranks name prefix, then name, then path, then scattered letters', () => {
    const list = [
      'README.md',
      'cool/map.ts',
      'src/c-o-m-p.ts',
      'src/compat/index.ts',
      'src/components/chat/command-complete.tsx',
      'src/lib/decompose.ts',
      'src/components/chat/Composer.tsx',
      'docs/compose.md',
    ];
    expect(paths('comp', list)).toEqual([
      'docs/compose.md',
      'src/components/chat/Composer.tsx',
      'src/lib/decompose.ts',
      'src/components/chat/command-complete.tsx',
      'src/compat/index.ts',
      'src/c-o-m-p.ts',
      'cool/map.ts',
    ]);
  });

  it('prefers letters at word starts, camelCase humps included', () => {
    expect(paths('fd', ['src/fooddata.ts', 'src/FiveDays.tsx'])).toEqual([
      'src/FiveDays.tsx',
      'src/fooddata.ts',
    ]);
  });

  it('prefers letters that follow each other', () => {
    expect(paths('abd', ['lib/axbxd.ts', 'lib/abxxd.ts'])).toEqual([
      'lib/abxxd.ts',
      'lib/axbxd.ts',
    ]);
  });

  it('ignores case and leaves out files missing a letter', () => {
    expect(paths('readme', ['README.md', 'src/read.ts'])).toEqual(['README.md']);
  });

  it('caps the list after ranking, so a better match is never cut', () => {
    const scattered = Array.from({ length: 60 }, (_, index) => `x${index}/a/b/c.ts`);
    const result = paths('abc', [...scattered, 'src/abc.ts'], 50);
    expect(result).toHaveLength(50);
    expect(result[0]).toBe('src/abc.ts');
  });

  it('lists files in their own order before anything is typed', () => {
    expect(rankPaths(['b/long/path.ts', 'a.ts'], '', 1)).toEqual([
      { path: 'b/long/path.ts', ranges: [] },
    ]);
  });

  it('ranks tens of thousands of paths within a keystroke', () => {
    const words = ['src', 'components', 'chat', 'lib', 'store', 'electron', 'ipc', 'test'];
    const built = Array.from(
      { length: 20_000 },
      (_, index) =>
        `${words[index % 8]}/${words[(index >> 3) % 8]}/${words[(index >> 6) % 8]}/file-${index}.ts`,
    );
    // Parsed, as the listing arrives over IPC, rather than as joined template strings.
    const list = JSON.parse(JSON.stringify(built)) as string[];
    // CPU time, best of five, so other work on a busy machine does not fail the test.
    const slowest = Math.max(
      ...['s', 'ct', 'ee', 'cmdcompl', 'srcchatfile', 'zzz'].map((query) => {
        let fastest = Infinity;
        for (let round = 0; round < 5; round++) {
          const started = process.cpuUsage();
          rankPaths(list, query, 50);
          const { user, system } = process.cpuUsage(started);
          fastest = Math.min(fastest, (user + system) / 1000);
        }
        return fastest;
      }),
    );
    // The budget is ~20 ms a keystroke, met at ~3-12 ms here; CI's coverage instrumentation
    // roughly triples that, so this ceiling only catches a slower kind of algorithm, such
    // as one whose cost grows with the square of the path or of the listing.
    expect(slowest).toBeLessThan(100);
  });
});

describe('wordStartIndex', () => {
  it('matches at the start or after a separator only', () => {
    expect(wordStartIndex('code-review', 'review', '-_:')).toBe(5);
    expect(wordStartIndex('plugin:Review-pr', 'review', '-_:')).toBe(7);
    expect(wordStartIndex('review', 'rev', '-_:')).toBe(0);
    expect(wordStartIndex('preview', 'review', '-_:')).toBe(-1);
    expect(wordStartIndex('pre-preview-review', 'review', '-_:')).toBe(12);
  });
});

describe('highlightParts', () => {
  it('splits text into matched and plain parts, offset into the matched string', () => {
    expect(
      highlightParts(
        'chat',
        [
          [2, 5],
          [6, 8],
        ],
        4,
      ),
    ).toEqual([
      { text: 'c', hit: true },
      { text: 'h', hit: false },
      { text: 'at', hit: true },
    ]);
    expect(highlightParts('abc', [], 0)).toEqual([{ text: 'abc', hit: false }]);
  });
});
