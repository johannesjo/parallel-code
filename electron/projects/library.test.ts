import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  deleteLibraryItem,
  listLibrary,
  readLibraryItem,
  recordLibrarySnapshot,
} from './library.js';
import { deleteProjectData, projectDataDir, reattachProjectData } from './storage.js';
import {
  LIBRARY_LIMITS,
  fitLibrarySnapshot,
  parseLibrarySnapshot,
  searchLibrary,
  type LibraryIndexEntry,
  type LibrarySnapshotInput,
} from '../shared/library.js';

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'library-test-'));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function snapshot(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    taskId: 'task-1',
    name: 'Fix sync',
    outcome: 'closed',
    closedAt: 1_000,
    prompts: ['Fix the sync retry loop'],
    ...overrides,
  };
}

function libraryDir(projectId: string): string {
  return path.join(projectDataDir(root, projectId), 'library');
}

describe('recordLibrarySnapshot', () => {
  it('stores a snapshot and lists it', async () => {
    const entry = await recordLibrarySnapshot(
      root,
      'p1',
      snapshot({
        outcome: 'merged',
        prUrl: 'https://github.com/o/r/pull/1',
        plan: { fileName: 'plan.md', content: '# Plan' },
        report: { summary: 'Retries now back off.' },
        looseEnds: ['Add a metric'],
      }),
    );

    expect(entry).toMatchObject({
      name: 'Fix sync',
      outcome: 'merged',
      summary: 'Retries now back off.',
      has: { plan: true, tour: false, report: true, looseEnds: 1 },
    });
    expect(await listLibrary(root, 'p1')).toEqual([entry]);
    const item = await readLibraryItem(root, 'p1', entry.id);
    expect(item?.plan?.content).toBe('# Plan');
    expect(item?.prUrl).toBe('https://github.com/o/r/pull/1');
  });

  it('keeps every snapshot recorded at the same time', async () => {
    await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        recordLibrarySnapshot(root, 'p1', snapshot({ taskId: `t${i}`, closedAt: i })),
      ),
    );

    const entries = await listLibrary(root, 'p1');
    expect(entries).toHaveLength(12);
    expect(entries.map((e) => e.closedAt)).toEqual([11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0]);
  });

  it('keeps projects apart', async () => {
    await recordLibrarySnapshot(root, 'p1', snapshot());

    expect(await listLibrary(root, 'p2')).toEqual([]);
  });

  it('refuses an invalid project id before touching the disk', async () => {
    for (const bad of ['../x', 'a/b', '.', '', 'a.b', 42]) {
      expect(() => recordLibrarySnapshot(root, bad as string, snapshot())).toThrow(
        'projectId must be a project id',
      );
    }
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it('refuses an invalid snapshot before touching the disk', async () => {
    expect(() => recordLibrarySnapshot(root, 'p1', snapshot({ outcome: 'lost' }))).toThrow(
      'outcome must be',
    );
    expect(() =>
      recordLibrarySnapshot(root, 'p1', snapshot({ prUrl: 'javascript:alert(1)' })),
    ).toThrow('prUrl must be an http(s) URL');
    expect(fs.readdirSync(root)).toEqual([]);
  });
});

describe('item ids', () => {
  it('refuses ids that are not item ids before any filesystem call', async () => {
    await expect(async () => readLibraryItem(root, 'p1', '../../state')).rejects.toThrow(
      'itemId must be a library item id',
    );
    await expect(async () => deleteLibraryItem(root, 'p1', 'x.json')).rejects.toThrow(
      'itemId must be a library item id',
    );
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it('deletes one item and its entry', async () => {
    const a = await recordLibrarySnapshot(root, 'p1', snapshot({ closedAt: 1 }));
    const b = await recordLibrarySnapshot(root, 'p1', snapshot({ closedAt: 2 }));

    await deleteLibraryItem(root, 'p1', a.id);

    expect((await listLibrary(root, 'p1')).map((e) => e.id)).toEqual([b.id]);
    expect(await readLibraryItem(root, 'p1', a.id)).toBeNull();
  });
});

describe('damaged files', () => {
  it('sets a corrupt index aside and rebuilds it from the items', async () => {
    const entry = await recordLibrarySnapshot(root, 'p1', snapshot());
    const index = path.join(libraryDir('p1'), 'index.json');
    fs.writeFileSync(index, '{not json');

    expect(await listLibrary(root, 'p1')).toEqual([entry]);
    const aside = fs.readdirSync(libraryDir('p1')).find((n) => n.startsWith('index.json.corrupt-'));
    expect(aside).toBeDefined();
    expect(fs.readFileSync(path.join(libraryDir('p1'), aside ?? ''), 'utf8')).toBe('{not json');
  });

  it('adds back an item the index misses, and drops an entry whose item is gone', async () => {
    const kept = await recordLibrarySnapshot(root, 'p1', snapshot({ closedAt: 1 }));
    const gone = await recordLibrarySnapshot(root, 'p1', snapshot({ closedAt: 2 }));
    const index = path.join(libraryDir('p1'), 'index.json');
    // As if the app stopped after writing an item but before the index.
    fs.writeFileSync(index, JSON.stringify([]));
    fs.rmSync(path.join(libraryDir('p1'), 'items', `${gone.id}.json`));

    expect(await listLibrary(root, 'p1')).toEqual([kept]);
  });
});

describe('deleteProjectData', () => {
  it('removes the project folder after queued writes', async () => {
    const write = recordLibrarySnapshot(root, 'p1', snapshot());
    const remove = deleteProjectData(root, 'p1');
    await Promise.all([write, remove]);

    expect(fs.existsSync(projectDataDir(root, 'p1'))).toBe(false);
  });
});

describe('reattachProjectData', () => {
  it('gives a re-added project the Library its earlier copy left at the same path', async () => {
    const kept = await recordLibrarySnapshot(root, 'old', snapshot(), '/repo');

    expect(await reattachProjectData(root, 'new', '/repo', ['other'])).toBe(true);

    expect(await listLibrary(root, 'new')).toEqual([kept]);
    expect(fs.existsSync(projectDataDir(root, 'old'))).toBe(false);
  });

  it('leaves data of current projects, other paths and a new id with data of its own', async () => {
    await recordLibrarySnapshot(root, 'live', snapshot(), '/repo');
    await recordLibrarySnapshot(root, 'elsewhere', snapshot(), '/other');
    expect(await reattachProjectData(root, 'new', '/repo', ['live'])).toBe(false);
    expect(await reattachProjectData(root, 'new', '/repo', [])).toBe(true);

    await recordLibrarySnapshot(root, 'older', snapshot(), '/other');
    await recordLibrarySnapshot(root, 'newest', snapshot(), '/x');
    expect(await reattachProjectData(root, 'newest', '/other', [])).toBe(false);
    expect(fs.existsSync(projectDataDir(root, 'older'))).toBe(true);
  });
});

describe('parseLibrarySnapshot', () => {
  it('drops fields it does not know', () => {
    expect(parseLibrarySnapshot(snapshot({ extra: 'x' }))).not.toHaveProperty('extra');
  });

  it('keeps the last output of a run that had nothing to report', () => {
    const lastOutput = ['Checked 4 issues.', 'Nothing new.'];
    expect(parseLibrarySnapshot(snapshot({ outcome: 'nothing', lastOutput }))).toMatchObject({
      outcome: 'nothing',
      lastOutput,
    });
    expect(() =>
      parseLibrarySnapshot(snapshot({ lastOutput: Array.from({ length: 41 }, () => 'x') })),
    ).toThrow('more than 40');
    expect(() => parseLibrarySnapshot(snapshot({ outcome: 'archived' }))).toThrow('outcome');
  });

  it('refuses a snapshot over the size cap', () => {
    const prompts = Array.from({ length: 60 }, () => 'x'.repeat(19_000));
    expect(() => parseLibrarySnapshot(snapshot({ prompts }))).toThrow('larger than');
  });
});

describe('fitLibrarySnapshot', () => {
  const base = snapshot() as unknown as LibrarySnapshotInput;

  it('cuts a long prompt instead of losing the whole entry', () => {
    const log = 'x'.repeat(60_000);
    const fitted = fitLibrarySnapshot({ ...base, prompts: ['Fix CI', log] });
    expect(() => parseLibrarySnapshot(fitted)).not.toThrow();
    expect(fitted.prompts[0]).toBe('Fix CI');
    expect(fitted.prompts[1]).toHaveLength(LIBRARY_LIMITS.promptChars);
    expect(fitted.prompts[1]).toMatch(/cut short for the Library\)$/);
  });

  it('keeps the first and latest prompts of a long list, and fits the whole', () => {
    const prompts = Array.from({ length: 300 }, (_, i) => `${i} ${'y'.repeat(19_000)}`);
    const fitted = fitLibrarySnapshot({ ...base, prompts, looseEnds: ['z'.repeat(5000)] });
    expect(() => parseLibrarySnapshot(fitted)).not.toThrow();
    expect(fitted.prompts).toHaveLength(LIBRARY_LIMITS.prompts);
    expect(fitted.prompts[0]).toMatch(/^0 /);
    expect(fitted.prompts[fitted.prompts.length - 1]).toMatch(/^299 /);
    expect(fitted.looseEnds?.[0]).toHaveLength(LIBRARY_LIMITS.itemChars);
  });

  it('cuts an over-long branch and drops an over-long PR link instead of losing the entry', () => {
    const fitted = fitLibrarySnapshot({
      ...base,
      branch: `task/${'b'.repeat(400)}`,
      baseBranch: 'm'.repeat(400),
      prUrl: `https://example.com/${'p'.repeat(3000)}`,
    });
    expect(() => parseLibrarySnapshot(fitted)).not.toThrow();
    expect(fitted.branch).toHaveLength(LIBRARY_LIMITS.refChars);
    expect(fitted.prUrl).toBeUndefined();
  });

  it('leaves a snapshot within the limits as it was', () => {
    expect(fitLibrarySnapshot(base)).toEqual(base);
  });
});

describe('searchLibrary', () => {
  const entry = (name: string, prompts: string[], summary?: string): LibraryIndexEntry => ({
    id: name,
    taskId: name,
    name,
    outcome: 'closed',
    closedAt: 0,
    prompts,
    ...(summary && { summary }),
    has: { plan: false, tour: false, report: false, looseEnds: 0 },
  });
  const entries = [
    entry('Fix auth', ['refresh tokens expire too early']),
    entry('Offline cache', ['store sync data locally'], 'Sync now works offline.'),
  ];

  it('finds entries by prompt and summary text, not only names', () => {
    expect(searchLibrary(entries, 'sync').map((e) => e.name)).toEqual(['Offline cache']);
    expect(searchLibrary(entries, 'TOKENS expire').map((e) => e.name)).toEqual(['Fix auth']);
    expect(searchLibrary(entries, '  ')).toHaveLength(2);
  });
});
