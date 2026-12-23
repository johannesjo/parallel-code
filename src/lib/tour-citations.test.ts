import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./ipc', () => ({ invoke: vi.fn() }));

import { invoke } from './ipc';
import { citationsThatHold, parseOutdatedClaims, verifiedOutdated } from './tour-citations';

afterEach(() => vi.clearAllMocks());

const DOCUMENT = [
  '# Sync design',
  '',
  'A failed upload is retried five times before the queue gives up.',
  '',
  'Every device replays the op log in order.',
].join('\n');

const claim = {
  quote: 'A failed upload is retried five times before the queue gives up.',
  actual: 'Uploads are retried three times.',
  filePath: 'src/limits.ts',
  line: 2,
  code: '  retries: 3,',
};
const response = (outdated: unknown) =>
  JSON.stringify({ gist: { title: 'Gist' }, cards: [], outdated });

describe('parseOutdatedClaims', () => {
  it('reads what the tour reported as out of date', () => {
    expect(parseOutdatedClaims(response([claim]))).toEqual([claim]);
  });

  it('is empty for a tour that reported nothing', () => {
    expect(parseOutdatedClaims(JSON.stringify({ gist: { title: 'Gist' }, cards: [] }))).toEqual([]);
    expect(parseOutdatedClaims(response('none'))).toEqual([]);
  });

  it('drops a report that lacks its passage, its correction or its citation', () => {
    const reports = [
      { ...claim, quote: '' },
      { ...claim, actual: undefined },
      { ...claim, line: 0 },
      { ...claim, line: '2' },
      { ...claim, code: '   ' },
      { ...claim, filePath: '/etc/passwd' },
      { ...claim, filePath: '../outside/limits.ts' },
      'src/limits.ts:2',
      claim,
    ];
    expect(parseOutdatedClaims(response(reports))).toEqual([claim]);
  });

  it('keeps one report per passage, and no more than a tour may make', () => {
    const many = Array.from({ length: 20 }, (_, index) => ({
      ...claim,
      quote: `Passage number ${index} of the document under review.`,
    }));
    const parsed = parseOutdatedClaims(response([claim, claim, ...many]));
    expect(parsed).toHaveLength(6);
    expect(parsed.filter((entry) => entry.quote === claim.quote)).toHaveLength(1);
  });
});

describe('verifiedOutdated', () => {
  const against = { text: DOCUMENT, worktreePath: '/repo' };

  it('keeps a report whose passage is in the document and whose code is in the file', async () => {
    vi.mocked(invoke).mockResolvedValue([2]);
    await expect(verifiedOutdated(response([claim]), against)).resolves.toEqual([
      {
        quote: claim.quote,
        actual: claim.actual,
        filePath: 'src/limits.ts',
        line: 2,
        code: '  retries: 3,',
      },
    ]);
    expect(invoke).toHaveBeenCalledWith('verify_tour_citations', {
      worktreePath: '/repo',
      citations: [{ filePath: 'src/limits.ts', line: 2, code: '  retries: 3,' }],
    });
  });

  it('shows the line the code is really on', async () => {
    vi.mocked(invoke).mockResolvedValue([14]);
    const [kept] = await verifiedOutdated(response([claim]), against);
    expect(kept.line).toBe(14);
  });

  it('drops a report whose citation does not hold', async () => {
    const second = {
      ...claim,
      quote: 'Every device replays the op log in order.',
      filePath: 'src/replay.ts',
    };
    vi.mocked(invoke).mockResolvedValue([null, 7]);
    const kept = await verifiedOutdated(response([claim, second]), against);
    expect(kept.map((entry) => entry.filePath)).toEqual(['src/replay.ts']);
  });

  it('drops a report that quotes words the document does not have, without asking for its file', async () => {
    const invented = { ...claim, quote: 'Uploads are never retried under any circumstances.' };
    await expect(verifiedOutdated(response([invented]), against)).resolves.toEqual([]);
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe('citationsThatHold', () => {
  const cite = { filePath: 'src/limits.ts', line: 2, code: '  retries: 3,' };

  it('gives a citation back on the line its code is on now, and nothing for code that is gone', async () => {
    vi.mocked(invoke).mockResolvedValue([9, null]);
    const gone = { ...cite, filePath: 'src/gone.ts' };
    await expect(citationsThatHold('/repo', [cite, gone])).resolves.toEqual([
      { ...cite, line: 9 },
      undefined,
    ]);
    expect(invoke).toHaveBeenCalledWith('verify_tour_citations', {
      worktreePath: '/repo',
      citations: [cite, gone],
    });
  });

  // One request takes 40. What lies past that is checked too, not counted as gone and then deleted.
  it('checks more citations than one request takes', async () => {
    const cites = Array.from({ length: 45 }, (_, index) => ({
      ...cite,
      filePath: `src/f${index}.ts`,
    }));
    vi.mocked(invoke).mockImplementation((_channel, args) =>
      Promise.resolve((args as { citations: unknown[] }).citations.map(() => 7)),
    );

    const held = await citationsThatHold('/repo', cites);

    expect(held).toEqual(cites.map((each) => ({ ...each, line: 7 })));
    expect(
      vi
        .mocked(invoke)
        .mock.calls.map(([, args]) => (args as { citations: unknown[] }).citations.length),
    ).toEqual([40, 5]);
  });

  it('asks nothing when there is nothing to check', async () => {
    await expect(citationsThatHold('/repo', [])).resolves.toEqual([]);
    expect(invoke).not.toHaveBeenCalled();
  });
});
