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
  parseMemoryReadInput,
  parseRememberedNote,
  selectMemoryEntries,
  utf8Bytes,
  type MemoryEntry,
  type MemoryKind,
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

/** An active entry for the prompt block, accepted `day` days after the start of December. */
function promptEntry(day: number, kind: MemoryKind, text: string) {
  const id = `mem_${day.toString(16).padStart(16, '0')}`;
  return {
    id,
    kind,
    text,
    summary: `Summary ${day}`,
    createdAt: '2026-11-01T00:00:00.000Z',
    acceptedAt: new Date(Date.UTC(2026, 11, 1) + day * 86_400_000).toISOString(),
  };
}

/** Text of exactly `bytes` UTF-8 bytes, starting with `label`. */
const sized = (label: string, bytes: number) => `${label} ${'x'.repeat(bytes - label.length - 1)}`;

/** How many entries of the longest text active memory holds. */
const FULL = Math.floor(MEMORY_LIMITS.activeBytes / MEMORY_LIMITS.text);

/**
 * Writes a memory file with room for one more entry of the longest text. In one
 * write, because each `add` waits for the disk: over a hundred of them time out
 * on a busy machine.
 */
async function writeNearlyFullMemory(): Promise<void> {
  const entries = Array.from(
    { length: FULL - 1 },
    (_, i): MemoryEntry => ({
      ...promptEntry(i, 'fact', sized(`${i}`, MEMORY_LIMITS.text)),
      status: 'active',
      source: { kind: 'user' },
    }),
  );
  const dir = path.join(root, 'projects', 'proj');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'memory.json'), JSON.stringify({ version: 1, entries }));
}

describe('memory in first prompts', () => {
  it('carries every entry in full within the prompt budget', () => {
    const entries = [
      promptEntry(1, 'fact', sized('first', 4000)),
      promptEntry(2, 'decision', sized('second', MEMORY_LIMITS.promptBytes - 4000)),
    ];
    for (const tools of [true, false]) {
      const block = memoryPromptBlock(entries, { tools });
      expect(block).toContain('- (fact) first ');
      expect(block).toContain('- (decision) second ');
      expect(block).not.toContain('memory_read');
      expect(block).not.toContain('left out');
    }
  });

  it('past the budget, gives an agent with tools the newest constraints and an index of the rest', () => {
    const entries = [
      promptEntry(1, 'constraint', sized('old rule', 3000)),
      promptEntry(2, 'fact', sized('a fact', 3000)),
      promptEntry(3, 'constraint', sized('new rule', 3000)),
      promptEntry(4, 'constraint', sized('newest rule', 3000)),
      promptEntry(5, 'decision', sized('a decision', 400)),
    ];
    const block = memoryPromptBlock(entries, { tools: true });
    // The two newest constraints fit in 8 KB; the oldest goes to the index.
    expect(block).toContain('- (constraint) newest rule ');
    expect(block).toContain('- (constraint) new rule ');
    expect(block).not.toContain('- (constraint) old rule ');
    expect(block.indexOf('newest rule')).toBeLessThan(block.indexOf('new rule'));
    expect(block).toContain('memory_read');
    const index = block.slice(block.indexOf('More notes'));
    expect(index.split('\n').slice(1)).toEqual([
      '- (decision) Summary 5 [mem_0000000000000005]',
      '- (fact) Summary 2 [mem_0000000000000002]',
      '- (constraint) Summary 1 [mem_0000000000000001]',
    ]);
    expect(index).not.toContain(' x');
  });

  it('caps the index and says how many older notes it leaves out', () => {
    const entries = Array.from({ length: 200 }, (_, i) =>
      promptEntry(i + 1, 'fact', sized(`fact ${i}`, 300)),
    );
    const block = memoryPromptBlock(entries, { tools: true });
    const listed = block.split('\n').filter((line) => /\[mem_[0-9a-f]{16}\]$/.test(line));
    expect(listed.length).toBeGreaterThan(0);
    expect(listed.length).toBeLessThan(200);
    expect(utf8Bytes(listed.join('\n'))).toBeLessThanOrEqual(MEMORY_LIMITS.indexBytes);
    // Newest first: the last accepted entry leads.
    expect(listed[0]).toContain(`mem_${(200).toString(16).padStart(16, '0')}`);
    expect(block).toContain(`…and ${200 - listed.length} notes older`);
  });

  it('past the budget, gives an agent without tools constraints first, then the newest entries that fit', () => {
    const entries = [
      promptEntry(1, 'fact', sized('old fact', 3000)),
      promptEntry(2, 'constraint', sized('rule', 3000)),
      promptEntry(3, 'decision', sized('big decision', 4000)),
      promptEntry(4, 'fact', sized('new fact', 2000)),
    ];
    const block = memoryPromptBlock(entries, { tools: false });
    expect(block).toContain('- (constraint) rule ');
    expect(block).toContain('- (fact) new fact ');
    // The decision does not fit beside them; the older fact, after it, does.
    expect(block).not.toContain('big decision');
    expect(block).toContain('- (fact) old fact ');
    expect(block.indexOf('rule')).toBeLessThan(block.indexOf('new fact'));
    expect(block).toContain('1 note more left out');
    expect(block).not.toContain('memory_read');
    expect(block).not.toContain('[mem_');
  });
});

describe('memory_read by id', () => {
  const served = [{ id: 'mem_00000000000000aa' }, { id: 'mem_00000000000000bb' }];

  it('returns the entries asked for and names the ids it does not serve', () => {
    expect(selectMemoryEntries(served, undefined)).toEqual({ entries: served });
    expect(selectMemoryEntries(served, ['mem_00000000000000bb', 'mem_00000000000000cc'])).toEqual({
      entries: [served[1]],
      notFound: ['mem_00000000000000cc'],
    });
  });

  it('accepts only a short list of entry ids', () => {
    expect(parseMemoryReadInput(undefined)).toEqual({});
    expect(parseMemoryReadInput({})).toEqual({});
    expect(parseMemoryReadInput({ ids: ['mem_00000000000000aa', 'mem_00000000000000aa'] })).toEqual(
      { ids: ['mem_00000000000000aa'] },
    );
    expect(() => parseMemoryReadInput({ ids: 'mem_00000000000000aa' })).toThrow('array');
    expect(() => parseMemoryReadInput({ ids: ['../x'] })).toThrow('memory entry id');
    const many = Array.from(
      { length: MEMORY_LIMITS.readIds + 1 },
      (_, i) => `mem_${i.toString(16).padStart(16, '0')}`,
    );
    expect(() => parseMemoryReadInput({ ids: many })).toThrow('at most');
  });
});

describe('remember that…', () => {
  it('reads the rest of the first line as a note, a constraint when it states a rule', () => {
    expect(parseRememberedNote('Remember that we deploy on Fridays')).toEqual({
      text: 'we deploy on Fridays',
      kind: 'fact',
    });
    expect(parseRememberedNote('remember: never commit .env files\nThen fix the bug')).toEqual({
      text: 'never commit .env files',
      kind: 'constraint',
    });
    expect(parseRememberedNote('  REMEMBER THAT: only the CLI writes config')).toEqual({
      text: 'only the CLI writes config',
      kind: 'constraint',
    });
    expect(parseRememberedNote("Remember that tests don't run on CI")?.kind).toBe('constraint');
  });

  it('leaves other messages alone', () => {
    for (const text of [
      'Remember to run the tests',
      'Please remember that',
      'remember that',
      'remember:   ',
      'Fix the bug. Remember that X.',
      'rememberthat x',
    ])
      expect(parseRememberedNote(text)).toBeNull();
  });
});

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
    expect(memoryPromptBlock([], { tools: true })).toBe('');
    const block = memoryPromptBlock([promptEntry(1, 'constraint', 'Never log tokens.')], {
      tools: false,
    });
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
  it('keeps the approved brief across reads and prioritises it over routine notes', async () => {
    await add('Ship the beta.', { kind: 'goal' });
    await add('Keep API compatibility.', { kind: 'constraint' });
    const choice = await proposeMemory(
      root,
      'proj',
      { text: 'Support offline mode?', kind: 'open-decision' },
      agent,
    );
    const prompt = async (tools: boolean) =>
      memoryPromptBlock(
        [
          ...(await readMemory(root, 'proj')).filter((e) => e.status === 'active'),
          promptEntry(20, 'fact', sized('large', MEMORY_LIMITS.promptBytes)),
        ],
        { tools },
      );
    expect(await prompt(true)).not.toContain('offline');
    await changeMemory(root, 'proj', { action: 'accept', id: choice.id }, undefined);
    for (const tools of [true, false]) {
      const block = await prompt(tools);
      expect(block).toContain('(goal) Ship the beta.');
      expect(block).toContain('(constraint) Keep API compatibility.');
      expect(block).toContain('(open-decision) Support offline mode?');
    }
    await add('Online only.', { kind: 'decision', supersedes: [choice.id] });
    expect(await prompt(true)).not.toContain('offline');
  });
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

  it('restores an archived entry as accepted now, at the current base head', async () => {
    const entry = await add('Kept for later.', {}, 'first');
    await changeMemory(root, 'proj', { action: 'archive', id: entry?.id ?? '' }, undefined);
    await expect(
      changeMemory(root, 'proj', { action: 'restore', id: entry?.id ?? '' }, 'second'),
    ).resolves.toMatchObject({ status: 'active', acceptedAtCommit: 'second' });
    // Only an archived entry comes back.
    await expect(
      changeMemory(root, 'proj', { action: 'restore', id: entry?.id ?? '' }, 'third'),
    ).rejects.toThrow('Only an archived entry');
  });

  it('restores nothing that would overfill active memory', async () => {
    await writeNearlyFullMemory();
    const archived = await add(sized('old', MEMORY_LIMITS.text));
    await changeMemory(root, 'proj', { action: 'archive', id: archived?.id ?? '' }, undefined);
    await add(sized('last', MEMORY_LIMITS.text));
    await expect(
      changeMemory(root, 'proj', { action: 'restore', id: archived?.id ?? '' }, undefined),
    ).rejects.toThrow('Archive an entry first');
    expect((await readMemory(root, 'proj')).find((e) => e.id === archived?.id)?.status).toBe(
      'archived',
    );
  });

  it('removes only an active entry the user added that replaced nothing', async () => {
    const mine = await add('Typed by the user.');
    const replacing = await add('Replaces it.', { supersedes: [mine?.id] });
    // The replaced entry is no longer active; the replacement would orphan it.
    await expect(
      changeMemory(root, 'proj', { action: 'remove', id: mine?.id ?? '' }, undefined),
    ).rejects.toThrow('can be removed');
    await expect(
      changeMemory(root, 'proj', { action: 'remove', id: replacing?.id ?? '' }, undefined),
    ).rejects.toThrow('can be removed');
    const proposal = await proposeMemory(
      root,
      'proj',
      { text: 'An agent’s.', kind: 'fact' },
      agent,
    );
    await expect(
      changeMemory(root, 'proj', { action: 'accept', id: proposal.id }, undefined),
    ).resolves.toMatchObject({ status: 'active' });
    await expect(
      changeMemory(root, 'proj', { action: 'remove', id: proposal.id }, undefined),
    ).rejects.toThrow('can be removed');
    const plain = await add('Undo me.');
    await expect(
      changeMemory(root, 'proj', { action: 'remove', id: plain?.id ?? '' }, undefined),
    ).resolves.toBeNull();
    expect((await readMemory(root, 'proj')).map((e) => e.text)).not.toContain('Undo me.');
  });

  it('adds a remembered note once, however it is spaced or capitalised', async () => {
    const first = await changeMemory(
      root,
      'proj',
      { action: 'add', entry: { text: 'We deploy on Fridays.', kind: 'fact' }, ifNew: true },
      undefined,
    );
    expect(first).toMatchObject({ status: 'active', source: { kind: 'user' } });
    await expect(
      changeMemory(
        root,
        'proj',
        { action: 'add', entry: { text: ' we  deploy on fridays. ', kind: 'fact' }, ifNew: true },
        undefined,
      ),
    ).resolves.toBeNull();
    expect(countMemory(await readMemory(root, 'proj')).active).toBe(1);
    expect(parseMemoryChange({ action: 'add', entry: {}, ifNew: 'yes' })).toEqual({
      action: 'add',
      entry: {},
    });
  });

  it('asks the user to archive first once active memory is full', async () => {
    await writeNearlyFullMemory();
    await add(sized('last', MEMORY_LIMITS.text));
    await expect(add('x'.repeat(MEMORY_LIMITS.text))).rejects.toThrow('Archive an entry first');
    expect(countMemory(await readMemory(root, 'proj')).active).toBe(FULL);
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
