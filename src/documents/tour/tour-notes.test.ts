import { describe, expect, it } from 'vitest';
import { GO_DEEPER_QUESTION, WALK_DIAGRAM_QUESTION } from '../../lib/understanding-prompt';
import { pointQuestion, type TourNode } from '../../lib/tour-tree';
import {
  askAbout,
  buildBrief,
  collectNotes,
  keptNote,
  partsOfQuestion,
  raisedBy,
  savedNote,
  tickedByDefault,
  withKeptNotes,
  type NoteSources,
  type TourNote,
} from './tour-notes';

function node(
  id: string,
  title: string,
  extra: Partial<TourNode> & { source?: string } = {},
): TourNode {
  const { source, ...rest } = extra;
  return {
    id,
    card: { label: '', title, body: '', tone: 'neutral', refs: [], ...(source && { source }) },
    children: [],
    ...rest,
  };
}

/** The document the cards quote, one sentence per block. */
const DOCUMENT = [
  'The preview is armed while picking.',
  'Because of the sandbox.',
  'Every device replays the op log in order.',
];
const sources = (overrides: Partial<NoteSources> = {}): NoteSources => ({
  unclear: new Set(),
  headingOf: () => undefined,
  blockOf: (n) => {
    const block = DOCUMENT.indexOf(n.card.source ?? '');
    return block < 0 ? undefined : block;
  },
  pickedBlock: () => undefined,
  outdated: [],
  ...overrides,
});

describe('collectNotes', () => {
  it('notes a question whose answer no passage backs as missing', () => {
    const roots = [
      node('a', 'The gist'),
      node('b', 'Sessions are reused', {
        children: [node('b1', 'Nothing clears them', { question: 'When are sessions cleared?' })],
      }),
    ];
    expect(
      collectNotes(roots, sources({ headingOf: (n) => (n.id === 'b' ? 'Sessions' : undefined) })),
    ).toEqual([
      {
        id: 'asked:Sessions|When are sessions cleared?|',
        kind: 'missing',
        stop: 1,
        heading: 'Sessions',
        question: 'When are sessions cleared?',
        claim: 'Nothing clears them',
      },
    ]);
  });

  it('notes a question as answered elsewhere when one card of the answer is backed', () => {
    const roots = [
      node('a', 'Stop', {
        children: [
          node('a1', 'First part', { question: 'Why?' }),
          node('a2', 'Second part', { question: 'Why?', source: 'Because of the sandbox.' }),
        ],
      }),
    ];
    const notes = collectNotes(roots, sources());
    expect(notes.map((n) => [n.id, n.kind])).toEqual([['asked:|Why?|', 'elsewhere']]);
  });

  it('notes it as missing when the answer only quotes the passage the reader was on', () => {
    const roots = [
      node('a', 'Stop', {
        source: 'Because of the sandbox.',
        children: [
          node('a1', 'It keeps pages apart', {
            question: 'Why?',
            source: 'Because of the sandbox.',
          }),
        ],
      }),
    ];
    expect(collectNotes(roots, sources()).map((n) => [n.id, n.kind])).toEqual([
      ['asked:|Why?|', 'missing'],
    ]);
  });

  it('takes an answer that quotes nothing to be read where its question was asked', () => {
    const quoting = (source: string) => [
      node('a', 'Stop', {
        source: 'Because of the sandbox.',
        children: [
          node('a1', 'Deeper', {
            question: GO_DEEPER_QUESTION,
            children: [node('a1x', 'Answer', { question: 'Why?', source })],
          }),
        ],
      }),
    ];
    const kinds = (source: string) => collectNotes(quoting(source), sources()).map((n) => n.kind);
    // Still on the stop's passage two cards down: its own words answer nothing new.
    expect(kinds('Because of the sandbox.')).toEqual(['missing']);
    expect(kinds('The preview is armed while picking.')).toEqual(['elsewhere']);
  });

  it('leaves out "Go deeper", which asks for more rather than for something missing', () => {
    const roots = [
      node('a', 'Stop', {
        children: [
          node('a1', 'Deeper', { question: GO_DEEPER_QUESTION }),
          node('a2', 'Point', { question: pointQuestion('one point') }),
        ],
      }),
    ];
    expect(collectNotes(roots, sources())).toEqual([]);
  });

  it('leaves out a diagram walk-through, which explains the picture rather than a gap', () => {
    const roots = [
      node('a', 'Stop', { children: [node('a1', 'Client', { question: WALK_DIAGRAM_QUESTION })] }),
    ];
    expect(collectNotes(roots, sources())).toEqual([]);
  });

  it('notes a stop marked unclear with its passage, and a question asked inside an answer', () => {
    const roots = [
      node('a', 'Stop', {
        source: 'The preview is armed while picking.',
        children: [
          node('a1', 'Deeper', {
            question: GO_DEEPER_QUESTION,
            children: [node('a1x', 'It times out', { question: 'How long is it armed?' })],
          }),
        ],
      }),
    ];
    const notes = collectNotes(
      roots,
      sources({
        unclear: new Set(['unclear:The preview is armed while picking.']),
        headingOf: (n) => (n.id === 'a' ? 'Picking' : undefined),
      }),
    );
    expect(notes).toEqual([
      {
        id: 'unclear:The preview is armed while picking.',
        kind: 'unclear',
        stop: 0,
        heading: 'Picking',
        claim: 'Stop',
        quote: 'The preview is armed while picking.',
      },
      {
        id: 'asked:Picking|How long is it armed?|',
        kind: 'missing',
        stop: 0,
        heading: 'Picking',
        question: 'How long is it armed?',
        claim: 'It times out',
      },
    ]);
  });
});

describe('a question about a picked passage', () => {
  const asked =
    'Why in order? (about this passage under "Replay": "Every device replays the op log in order.")';

  it('carries the passage and its heading to the tour', () => {
    expect(
      askAbout(' Why in order? ', {
        quote: 'Every device replays the op log in order.',
        heading: 'Replay',
      }),
    ).toBe(asked);
    expect(askAbout('Why?', { quote: 'A "quoted" word.' })).toBe(
      'Why? (about this passage: "A "quoted" word.")',
    );
  });

  it('gives back the reader’s own words, the passage and its heading', () => {
    expect(partsOfQuestion(asked)).toEqual({
      question: 'Why in order?',
      heading: 'Replay',
      passage: 'Every device replays the op log in order.',
    });
    expect(partsOfQuestion('Why? (about this passage: "A "quoted" word.")')).toEqual({
      question: 'Why?',
      heading: undefined,
      passage: 'A "quoted" word.',
    });
    expect(partsOfQuestion('Why buffer first?')).toEqual({ question: 'Why buffer first?' });
  });

  it('is noted under the passage’s own heading, not the stop it was asked from', () => {
    const roots = [
      node('a', 'The gist'),
      node('b', 'Operations, not files', {
        children: [node('b1', 'So devices converge', { question: asked })],
      }),
    ];
    const notes = collectNotes(roots, sources({ headingOf: () => 'Sync design' }));
    expect(notes).toEqual([
      {
        id: 'asked:Replay|Why in order?|Every device replays the op log in order.',
        kind: 'missing',
        stop: 1,
        heading: 'Replay',
        question: 'Why in order?',
        claim: 'So devices converge',
        quote: 'Every device replays the op log in order.',
      },
    ]);
    expect(buildBrief(notes).split('\n')[2]).toBe(
      '1. Under "Replay", the reader had to ask about "Every device replays the op log in order.": "Why in order?". No passage answers it. Answer it where the question comes up. The tour\'s own answer, to check before using it: "So devices converge".',
    );
  });
});

describe('a question about a picked passage, answered from the document', () => {
  const asked =
    'Why in order? (about this passage under "Replay": "Every device replays the op log in order.")';
  const kinds = (source: string) =>
    collectNotes(
      [
        node('a', 'Stop', {
          source: 'Because of the sandbox.',
          children: [node('a1', 'Answer', { question: asked, source })],
        }),
      ],
      // The reader picked block 2 while on the stop at block 1.
      sources({ pickedBlock: (question) => (question === asked ? 2 : undefined) }),
    ).map((n) => n.kind);

  it('is missing when the answer only quotes the picked passage', () => {
    expect(kinds('Every device replays the op log in order.')).toEqual(['missing']);
  });

  it('is answered elsewhere by the passage of the stop it was asked from', () => {
    expect(kinds('Because of the sandbox.')).toEqual(['elsewhere']);
  });
});

describe('a passage the code contradicts', () => {
  const found = {
    quote: 'Every device replays the op log in order.',
    actual: 'Devices replay only the ops after their last snapshot.',
    filePath: 'src/sync/replay.ts',
    line: 41,
    code: 'replayAfter(snapshot);',
    stop: 2,
    heading: 'Replay',
  };

  it('is noted with the passage, what the code says and where', () => {
    expect(collectNotes([node('a', 'The gist')], sources({ outdated: [found] }))).toEqual([
      {
        id: 'outdated:Every device replays the op log in order.',
        kind: 'outdated',
        stop: 2,
        heading: 'Replay',
        claim: 'Devices replay only the ops after their last snapshot.',
        quote: 'Every device replays the op log in order.',
        cite: { filePath: 'src/sync/replay.ts', line: 41, code: 'replayAfter(snapshot);' },
      },
    ]);
  });

  it('is listed with its stop, ahead of what the reader asked there', () => {
    const roots = [
      node('a', 'The gist'),
      node('b', 'Sessions are reused', {
        children: [node('b1', 'Nothing clears them', { question: 'When are sessions cleared?' })],
      }),
      node('c', 'Replay', {
        children: [node('c1', 'It is not said', { question: 'How long does replay take?' })],
      }),
    ];
    const notes = collectNotes(roots, sources({ outdated: [found] }));
    expect(notes.map((note) => [note.kind, note.stop])).toEqual([
      ['missing', 1],
      ['outdated', 2],
      ['missing', 2],
    ]);
  });
});

describe('raisedBy', () => {
  it('says who raised a note: the guide, the reader’s question, or the reader', () => {
    const note = { id: 'x', stop: 0, claim: 'c' };
    expect(raisedBy({ ...note, kind: 'outdated' })).toBe('guide');
    expect(raisedBy({ ...note, kind: 'missing' })).toBe('question');
    expect(raisedBy({ ...note, kind: 'elsewhere' })).toBe('question');
    expect(raisedBy({ ...note, kind: 'unclear' })).toBe('reader');
  });
});

describe('tickedByDefault', () => {
  it('leaves out only what the document already answers', () => {
    const note = { id: 'x', stop: 0, claim: 'c' };
    expect(tickedByDefault({ ...note, kind: 'outdated' })).toBe(true);
    expect(tickedByDefault({ ...note, kind: 'missing' })).toBe(true);
    expect(tickedByDefault({ ...note, kind: 'unclear' })).toBe(true);
    expect(tickedByDefault({ ...note, kind: 'elsewhere' })).toBe(false);
  });
});

describe('buildBrief', () => {
  it('numbers the notes and says where each came up', () => {
    const brief = buildBrief([
      {
        id: '1',
        kind: 'missing',
        stop: 1,
        heading: 'Sessions',
        question: 'When are sessions cleared?',
        claim: 'Nothing clears them',
      },
      { id: '2', kind: 'unclear', stop: 2, claim: 'Stop', quote: 'The preview is armed.' },
      {
        id: '3',
        kind: 'elsewhere',
        stop: 3,
        heading: 'Limits',
        question: 'Why?',
        claim: 'Because of the sandbox',
      },
    ]);
    const lines = brief.split('\n');
    expect(lines[0]).toMatch(/^Improve this document/);
    expect(lines.slice(2)).toEqual([
      '1. Under "Sessions", the reader had to ask: "When are sessions cleared?". No passage answers it. Answer it where the question comes up. The tour\'s own answer, to check before using it: "Nothing clears them".',
      '2. In the document, the reader marked the passage as unclear: "The preview is armed.". Rewrite it so it reads clearly the first time.',
      '3. Under "Limits", the reader had to ask: "Why?". The document answers it in another place ("Because of the sandbox"). Say it here, or point there.',
    ]);
  });
});

describe('buildBrief for a passage the code contradicts', () => {
  it('quotes the passage, says what the code says, and names the file and line', () => {
    const brief = buildBrief([
      {
        id: '1',
        kind: 'outdated',
        stop: 2,
        heading: 'Limits',
        claim: 'Uploads are retried three times.',
        quote: 'A failed upload is retried five times.',
        cite: { filePath: 'src/limits.ts', line: 2, code: '  retries: 3,' },
      },
    ]);
    expect(brief.split('\n').slice(2)).toEqual([
      '1. Under "Limits", the document says: "A failed upload is retried five times.". The tour\'s guide read the code and found otherwise: "Uploads are retried three times." (src/limits.ts:2). Check it there, then bring the passage in line with the code.',
    ]);
  });
});

describe('an answer that rests on the code', () => {
  const answer = node('b1', 'Three, in fact', { question: 'How often is an upload retried?' });
  answer.card.cited = { filePath: 'src/limits.ts', line: 2, code: '  retries: 3,' };
  const roots = [node('a', 'The gist'), node('b', 'Uploads give up', { children: [answer] })];

  it('is still missing from the document, and the note says where the code has it', () => {
    const [note] = collectNotes(roots, sources());
    expect(note.kind).toBe('missing');
    expect(note.cite).toEqual({ filePath: 'src/limits.ts', line: 2, code: '  retries: 3,' });
  });

  it('hands the rewrite the place in the code along with the answer', () => {
    expect(buildBrief(collectNotes(roots, sources()))).toContain(
      '1. In the document, the reader had to ask: "How often is an upload retried?". No passage answers it. Answer it where the question comes up. The tour\'s own answer, to check before using it: "Three, in fact" (src/limits.ts:2).',
    );
  });
});

describe('a note of a later tour of the same text', () => {
  const tourOf = (ids: [string, string]) => [
    node(ids[0], 'Armed while picking', {
      source: 'The preview is armed while picking.',
      children: [node(ids[1], 'It times out', { question: 'How long is it armed?' })],
    }),
  ];
  const marked = sources({ unclear: new Set(['unclear:The preview is armed while picking.']) });

  it('is the same note, whatever the tour called its cards', () => {
    const first = collectNotes(tourOf(['a', 'a1']), marked);
    const second = collectNotes(tourOf(['n7', 'n9']), marked);
    expect(second.map((note) => note.id)).toEqual(first.map((note) => note.id));
    expect(first.map((note) => note.kind)).toEqual(['unclear', 'missing']);
  });

  it('lists a passage two cards quote once', () => {
    const roots = [...tourOf(['a', 'a1']), node('b', 'Again', { source: DOCUMENT[0] })];
    const unclear = collectNotes(roots, marked).filter((note) => note.kind === 'unclear');
    expect(unclear.map((note) => note.stop)).toEqual([0]);
  });
});

describe('notes kept from an earlier tour', () => {
  const note: TourNote = {
    id: 'asked:Sessions|When are sessions cleared?|',
    kind: 'missing',
    stop: 1,
    heading: 'Sessions',
    question: 'When are sessions cleared?',
    claim: 'Nothing clears them',
    cite: { filePath: 'src/session.ts', line: 12, code: 'sessions.clear();' },
  };
  const saved = {
    kind: 'missing' as const,
    heading: 'Sessions',
    question: 'When are sessions cleared?',
    claim: 'Nothing clears them',
    cite: { filePath: 'src/session.ts', line: 12, code: 'sessions.clear();' },
    block: 4,
    ticked: false,
  };
  /** A later tour reads block 4 at its third stop. */
  const stopAt = (block: number) => (block === 4 ? 2 : 0);

  it('are saved without their stop, with the block they were raised at and their tick', () => {
    expect(savedNote(note, { block: 4, ticked: false })).toEqual(saved);
  });

  it('are offered at the stop their block is read at, as notes of an earlier tour', () => {
    expect(keptNote(saved, stopAt)).toEqual({ ...note, stop: 2, block: 4, earlier: true });
  });

  it('open the document when the block they were raised at is not known', () => {
    const { block: _block, ...unplaced } = saved;
    expect(keptNote(unplaced, () => 3).stop).toBe(0);
  });

  it('are saved again as they were', () => {
    const again = savedNote(keptNote(saved, stopAt), { ticked: false });
    expect(JSON.stringify(again)).toBe(
      JSON.stringify(savedNote(note, { block: 4, ticked: false })),
    );
  });

  it('give way to the same note of the tour on screen, and are listed by stop', () => {
    const live: TourNote[] = [
      { id: 'unclear:Opening', kind: 'unclear', stop: 0, claim: 'Opening' },
      { ...note, stop: 3 },
    ];
    const kept: TourNote[] = [
      { ...note, stop: 2, earlier: true },
      { id: 'unclear:Replay', kind: 'unclear', stop: 1, claim: 'Replay', earlier: true },
    ];
    expect(withKeptNotes(live, kept).map((n) => [n.id, n.stop, n.earlier])).toEqual([
      ['unclear:Opening', 0, undefined],
      ['unclear:Replay', 1, true],
      [note.id, 3, undefined],
    ]);
  });
});
