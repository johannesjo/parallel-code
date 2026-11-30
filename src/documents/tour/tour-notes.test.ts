import { describe, expect, it } from 'vitest';
import { GO_DEEPER_QUESTION } from '../../lib/understanding-prompt';
import { pointQuestion, type TourNode } from '../../lib/tour-tree';
import {
  askAbout,
  buildBrief,
  collectNotes,
  partsOfQuestion,
  tickedByDefault,
  type NoteSources,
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

const sources = (overrides: Partial<NoteSources> = {}): NoteSources => ({
  unclear: new Set(),
  headingOf: () => undefined,
  backed: (n) => n.card.source !== undefined,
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
        id: 'asked:b1',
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
    expect(notes.map((n) => [n.id, n.kind])).toEqual([['asked:a1', 'elsewhere']]);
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
        unclear: new Set(['a']),
        headingOf: (n) => (n.id === 'a' ? 'Picking' : undefined),
      }),
    );
    expect(notes).toEqual([
      {
        id: 'unclear:a',
        kind: 'unclear',
        stop: 0,
        heading: 'Picking',
        claim: 'Stop',
        quote: 'The preview is armed while picking.',
      },
      {
        id: 'asked:a1x',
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
        id: 'asked:b1',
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

describe('tickedByDefault', () => {
  it('leaves out only what the document already answers', () => {
    const note = { id: 'x', stop: 0, claim: 'c' };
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
