import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./ipc', () => ({ invoke: vi.fn() }));

import { invoke } from './ipc';
import { parseOutdatedClaims, verifiedOutdated } from './tour-citations';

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
