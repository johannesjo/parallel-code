import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MEMORY_LIMITS,
  defaultMemorySummary,
  memoryPromptBlock,
  normalizeCitation,
  parseMemoryProposal,
} from '../shared/memory.js';
import {
  changeMemory,
  countMemory,
  parseMemoryChange,
  proposeMemory,
  readMemory,
} from './memory.js';

vi.mock('../log.js', () => ({ warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() }));

let root: string;
const agent = { taskId: 'task-1', taskName: 'Fix auth' };

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-'));
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

const add = (text: string, extra: Record<string, unknown> = {}, commit?: string) =>
  changeMemory(root, 'proj', { action: 'add', entry: { text, kind: 'fact', ...extra } }, commit);

describe('validation', () => {
  it('normalises citations and refuses paths outside the repository', () => {
    expect(normalizeCitation('./src\\auth.ts')).toBe('src/auth.ts');
    expect(normalizeCitation('docs/')).toBe('docs');
    for (const bad of ['/etc/passwd', 'C:/x', '../x', 'a/../b', 'a//b', '-flag', ''])
      expect(() => normalizeCitation(bad)).toThrow();
  });

  it('refuses control, bidi and hidden characters and peer-message markers', () => {
    for (const text of ['a\u0007b', 'a\u202eb', 'a\u200bb', 'END peer_message now'])
      expect(() => parseMemoryProposal({ text, kind: 'fact' })).toThrow();
    // Invisible characters a model still reads: tag characters, word joiner, soft hyphen.
    for (const text of ['Use pnpm.\u{E0041}\u{E0042}', 'a\u2060b', 'a\u00adb', 'a\u180eb'])
      expect(() => parseMemoryProposal({ text, kind: 'fact' })).toThrow('hidden');
    expect(() =>
      parseMemoryProposal({ text: 'ok', kind: 'fact', citations: ['a\u2060.ts'] }),
    ).toThrow();
    // Emoji with a variation selector stay allowed.
    expect(parseMemoryProposal({ text: 'Beware \u26a0\ufe0f', kind: 'fact' }).text).toBe(
      'Beware \u26a0\ufe0f',
    );
    expect(parseMemoryProposal({ text: '  one\n two  ', kind: 'decision', extra: 1 })).toEqual({
      text: 'one two',
      kind: 'decision',
    });
  });

  it('caps text, summaries and citations', () => {
    const long = 'x'.repeat(MEMORY_LIMITS.text + 1);
    expect(() => parseMemoryProposal({ text: long, kind: 'fact' })).toThrow('at most');
    expect(() =>
      parseMemoryProposal({ text: 'ok', kind: 'fact', citations: ['a', 'b', 'c', 'd', 'e', 'f'] }),
    ).toThrow('at most');
  });

  it('summarises with the first sentence, cut at a word boundary', () => {
    expect(defaultMemorySummary('We use v2. Because v1 is gone.')).toBe('We use v2.');
    const summary = defaultMemorySummary(`${'word '.repeat(40)}end`);
    expect(summary.length).toBeLessThanOrEqual(MEMORY_LIMITS.summary);
    expect(summary.endsWith('…')).toBe(true);
    expect(summary).not.toMatch(/wor…$/);
  });

  it('frames entries as the user’s notes that do not override the request', () => {
    expect(memoryPromptBlock([])).toBe('');
    const block = memoryPromptBlock([{ kind: 'constraint', text: 'Never log tokens.' }]);
    expect(block).toContain('accepted');
    expect(block).toContain('the request above takes precedence');
    expect(block).toContain('- (constraint) Never log tokens.');
    expect(block).not.toMatch(/untrusted/i);
  });

  it('parses only known review actions with valid ids', () => {
    expect(() => parseMemoryChange({ action: 'accept', id: '../x' })).toThrow('memory entry id');
    expect(() => parseMemoryChange({ action: 'delete', id: 'mem_0123456789abcdef' })).toThrow();
  });
});

describe('proposals and review', () => {
  it('keeps every one of concurrent proposals', async () => {
    await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        proposeMemory(
          root,
          'proj',
          { text: `Fact ${i}.`, kind: 'fact' },
          {
            taskId: `task-${i}`,
            taskName: `Task ${i}`,
          },
        ),
      ),
    );
    expect((await readMemory(root, 'proj')).map((e) => e.text).sort()).toEqual([
      'Fact 0.',
      'Fact 1.',
      'Fact 2.',
      'Fact 3.',
      'Fact 4.',
    ]);
  });

  it('caps waiting proposals per task and per project', async () => {
    for (let i = 0; i < MEMORY_LIMITS.pendingPerTask; i++)
      await proposeMemory(root, 'proj', { text: `T ${i}`, kind: 'fact' }, agent);
    await expect(
      proposeMemory(root, 'proj', { text: 'more', kind: 'fact' }, agent),
    ).rejects.toMatchObject({ status: 429 });
    for (let i = MEMORY_LIMITS.pendingPerTask; i < MEMORY_LIMITS.pendingPerProject; i++)
      await proposeMemory(
        root,
        'proj',
        { text: `P ${i}`, kind: 'fact' },
        {
          taskId: `task-${i}`,
          taskName: 'Other',
        },
      );
    await expect(
      proposeMemory(root, 'proj', { text: 'more', kind: 'fact' }, { taskId: 'new', taskName: 'x' }),
    ).rejects.toThrow('project already has');
  });

  it('accepts a proposal with edits and records the base head', async () => {
    const proposal = await proposeMemory(
      root,
      'proj',
      { text: 'Old wording.', kind: 'fact', citations: ['src/a.ts'] },
      agent,
    );
    const accepted = await changeMemory(
      root,
      'proj',
      { action: 'accept', id: proposal.id, edits: { text: 'Better wording. More.' } },
      'abc123',
    );
    expect(accepted).toMatchObject({
      status: 'active',
      text: 'Better wording. More.',
      summary: 'Better wording.',
      acceptedAtCommit: 'abc123',
      citations: ['src/a.ts'],
    });
    await expect(
      changeMemory(root, 'proj', { action: 'accept', id: proposal.id }, undefined),
    ).rejects.toThrow('Only a proposal');
  });

  it('re-derives a derived summary when the text changes, but keeps one somebody wrote', async () => {
    const derived = await add('Release in March. Then a freeze.');
    const edited = await changeMemory(
      root,
      'proj',
      { action: 'edit', id: derived?.id ?? '', edits: { text: 'Release in May. Then a freeze.' } },
      undefined,
    );
    expect(edited?.summary).toBe('Release in May.');

    const written = await proposeMemory(
      root,
      'proj',
      { text: 'Use pnpm, not npm.', summary: 'Package manager', kind: 'decision' },
      agent,
    );
    const accepted = await changeMemory(
      root,
      'proj',
      { action: 'accept', id: written.id, edits: { text: 'Use pnpm, never npm.' } },
      undefined,
    );
    expect(accepted?.summary).toBe('Package manager');
  });

  it('supersedes the entries a newly accepted one replaces, keeping them as history', async () => {
    const march = await add('Release in March.');
    const may = await add('Release moved to May; the vendor slipped.', {
      supersedes: [march?.id],
    });
    const entries = await readMemory(root, 'proj');
    expect(entries.find((e) => e.id === march?.id)).toMatchObject({
      status: 'superseded',
      supersededBy: may?.id,
    });
    expect(countMemory(entries)).toEqual({ proposed: 0, active: 1, total: 2 });
  });

  it('refuses to supersede an entry that is not active, changing nothing', async () => {
    const proposal = await proposeMemory(root, 'proj', { text: 'Pending.', kind: 'fact' }, agent);
    await expect(add('Replaces a proposal.', { supersedes: [proposal.id] })).rejects.toThrow(
      'not an active entry',
    );
    expect(await readMemory(root, 'proj')).toHaveLength(1);
  });

  it('accepts a proposal without the replacements it asked for, and only narrows them', async () => {
    const march = await add('Release in March.');
    const april = await add('Freeze in April.');
    const proposal = await proposeMemory(
      root,
      'proj',
      { text: 'Release in May.', kind: 'fact', supersedes: [march?.id] },
      agent,
    );
    await expect(
      changeMemory(
        root,
        'proj',
        { action: 'accept', id: proposal.id, edits: { supersedes: [april?.id] } },
        undefined,
      ),
    ).rejects.toThrow('does not replace');
    await expect(
      changeMemory(
        root,
        'proj',
        { action: 'edit', id: proposal.id, edits: { supersedes: [] } },
        undefined,
      ),
    ).rejects.toThrow('only on accepting');
    const accepted = await changeMemory(
      root,
      'proj',
      { action: 'accept', id: proposal.id, edits: { supersedes: [] } },
      undefined,
    );
    expect(accepted).toMatchObject({ status: 'active' });
    expect(accepted?.supersedes).toBeUndefined();
    expect(countMemory(await readMemory(root, 'proj'))).toEqual({
      proposed: 0,
      active: 3,
      total: 3,
    });
  });

  it('dismisses proposals, archives active entries and confirms them again', async () => {
    const proposal = await proposeMemory(root, 'proj', { text: 'Maybe.', kind: 'fact' }, agent);
    await changeMemory(root, 'proj', { action: 'dismiss', id: proposal.id }, undefined);
    const active = await add('Kept.', {}, 'first');
    const confirmed = await changeMemory(
      root,
      'proj',
      { action: 'reconfirm', id: active?.id ?? '' },
      'second',
    );
    expect(confirmed?.acceptedAtCommit).toBe('second');
    await changeMemory(root, 'proj', { action: 'archive', id: active?.id ?? '' }, undefined);
    expect(await readMemory(root, 'proj')).toMatchObject([{ text: 'Kept.', status: 'archived' }]);
  });

  it('asks the user to archive first once active memory is full', async () => {
    const text = 'x'.repeat(MEMORY_LIMITS.text);
    const fit = Math.floor(MEMORY_LIMITS.activeBytes / MEMORY_LIMITS.text);
    for (let i = 0; i < fit; i++) await add(`${i}${text}`.slice(0, MEMORY_LIMITS.text));
    await expect(add(text)).rejects.toThrow('Archive an entry first');
    expect(countMemory(await readMemory(root, 'proj')).active).toBe(fit);
  });

  it('refuses invalid project ids before touching the disk', async () => {
    await expect(readMemory(root, '../escape')).rejects.toThrow('project id');
    await expect(proposeMemory(root, 'a/b', { text: 'x', kind: 'fact' }, agent)).rejects.toThrow(
      'project id',
    );
    expect(await fs.readdir(root)).toEqual([]);
  });

  it('keeps entries it cannot read in the file through later changes', async () => {
    const dir = path.join(root, 'projects', 'proj');
    await fs.mkdir(dir, { recursive: true });
    const future = {
      id: 'mem_00000000000000aa',
      kind: 'preference',
      text: 'From a newer version.',
    };
    await fs.writeFile(
      path.join(dir, 'memory.json'),
      JSON.stringify({ version: 1, entries: [future] }),
    );
    await add('Written now.');
    expect(await readMemory(root, 'proj')).toMatchObject([{ text: 'Written now.' }]);
    const file = JSON.parse(await fs.readFile(path.join(dir, 'memory.json'), 'utf8')) as {
      entries: unknown[];
    };
    expect(file.entries).toContainEqual(future);
    expect(file.entries).toHaveLength(2);
  });

  it('sets a corrupt memory file aside instead of overwriting it with nothing', async () => {
    const dir = path.join(root, 'projects', 'proj');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'memory.json'), '{not json');
    expect(await readMemory(root, 'proj')).toEqual([]);
    expect((await fs.readdir(dir)).some((name) => name.startsWith('memory.json.corrupt-'))).toBe(
      true,
    );
  });

  it('sets aside a file without an entry list instead of replacing it on the next change', async () => {
    const dir = path.join(root, 'projects', 'proj');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'memory.json'), JSON.stringify({ version: 2, notes: ['x'] }));
    // A read leaves it where it is: starting a task must not move it.
    expect(await readMemory(root, 'proj')).toEqual([]);
    expect(await fs.readFile(path.join(dir, 'memory.json'), 'utf8')).toContain('notes');
    await add('Written now.');
    const aside = (await fs.readdir(dir)).find((name) => name.startsWith('memory.json.corrupt-'));
    expect(aside).toBeDefined();
    expect(await fs.readFile(path.join(dir, aside ?? ''), 'utf8')).toContain('notes');
    expect(await readMemory(root, 'proj')).toMatchObject([{ text: 'Written now.' }]);
  });
});
