import { describe, expect, it } from 'vitest';
import {
  GIST_LABEL,
  groundBranch,
  groundTour,
  parseAgentTour,
  parseTourBranch,
  parseUnderstandingTour,
} from './understanding-tour';
import { TOUR_CARD_LIMITS, toleratedCap } from '../../electron/shared/understanding-limits';

const card = {
  label: 'KEY DECISION',
  title: 'Buffering happens before IPC',
  body: 'The PTY writes into a buffer that flushes on a timer.',
  tone: 'important',
  refs: [{ filePath: 'electron/ipc/pty.ts', line: 189 }],
};
const gist = { label: 'SUMMARY', title: 'Output is batched', body: 'Fewer IPC messages.' };

function response(extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ gist, cards: [card], ...extra });
}

function parse(extra: Record<string, unknown> = {}) {
  return parseUnderstandingTour(response(extra), 'file', 'pty.ts');
}

describe('card forms', () => {
  const sides = [
    { label: 'Before', text: 'Every chunk is one IPC message.' },
    { label: 'After', text: 'One message per flush.' },
  ];

  it('keeps a comparison and its form', () => {
    const [, parsed] = parse({ cards: [{ ...card, form: 'comparison', comparison: sides }] }).cards;
    expect(parsed).toMatchObject({ form: 'comparison', comparison: sides });
  });

  it.each([
    ['flow', {}],
    ['comparison', {}],
    ['slides', {}],
    ['flow', { comparison: sides }],
  ])('draws a card whose %s form lacks its evidence as a standard card', (form, extra) => {
    const [, parsed] = parse({ cards: [{ ...card, form, ...extra }] }).cards;
    expect(parsed.form).toBeUndefined();
  });

  it('keeps a flow form backed by a diagram', () => {
    const diagram = { kind: 'text', source: 'PTY -> buffer -> IPC' };
    const [, parsed] = parse({ cards: [{ ...card, form: 'flow', diagram }] }).cards;
    expect(parsed).toMatchObject({ form: 'flow', diagram });
  });

  it.each([
    [[sides[0]]],
    [[sides[0], { label: 'After' }]],
    [
      [
        sides[0],
        { ...sides[1], text: 'x'.repeat(toleratedCap(TOUR_CARD_LIMITS.comparisonText) + 1) },
      ],
    ],
  ])('rejects a malformed comparison', (comparison) => {
    expect(() => parse({ cards: [{ ...card, comparison }] })).toThrow(/comparison/);
  });
});

describe('parseUnderstandingTour', () => {
  it('opens the spine with the gist and keeps the sent cards after it', () => {
    const tour = parse();
    expect(tour.subject).toBe('pty.ts');
    expect(tour.kind).toBe('file');
    expect(tour.cards).toHaveLength(2);
    expect(tour.cards[0]).toMatchObject({
      label: GIST_LABEL,
      title: gist.title,
      tone: 'neutral',
    });
    expect(tour.cards[1]).toMatchObject({ tone: 'important', refs: [card.refs[0]] });
  });

  it('accepts a text diagram and a mermaid diagram', () => {
    const text = parse({ cards: [{ ...card, diagram: { kind: 'text', source: 'PTY → Buffer' } }] });
    expect(text.cards[1]?.diagram).toEqual({ kind: 'text', source: 'PTY → Buffer' });
    const mermaid = parse({
      cards: [{ ...card, diagram: { kind: 'mermaid', source: 'graph TD;A-->B;' } }],
    });
    expect(mermaid.cards[1]?.diagram).toEqual({ kind: 'mermaid', source: 'graph TD;A-->B;' });
  });

  it('keeps an optional why-it-matters and drops an empty one', () => {
    expect(parse({ cards: [{ ...card, whyItMatters: 'Order matters.' }] }).cards[1]).toMatchObject({
      whyItMatters: 'Order matters.',
    });
    expect(parse({ cards: [{ ...card, whyItMatters: '  ' }] }).cards[1]).not.toHaveProperty(
      'whyItMatters',
    );
  });

  it('keeps at most two distinct, valid questions on gist and spine cards', () => {
    const questions = [
      42,
      '  What happens when the buffer fills?  ',
      'what happens when the buffer fills?',
      'x'.repeat(TOUR_CARD_LIMITS.question + 1),
      'Does the timer change ordering?',
      'Is there a third issue?',
    ];
    const tour = parse({
      gist: { ...gist, questions: ['  Why batch output?  ', null] },
      cards: [{ ...card, questions }],
    });
    expect(tour.cards[0]?.questions).toEqual(['Why batch output?']);
    expect(tour.cards[1]?.questions).toEqual([
      'What happens when the buffer fills?',
      'Does the timer change ordering?',
    ]);
    expect(parse({ cards: [{ ...card, questions: 'invalid' }] }).cards[1]).not.toHaveProperty(
      'questions',
    );
  });

  it('reads a tour out of fenced output with commentary', () => {
    const tour = parseUnderstandingTour(
      `Here you go:\n\`\`\`json\n${response()}\n\`\`\``,
      'plan',
      'T',
    );
    expect(tour.cards).toHaveLength(2);
  });

  it('rejects a missing gist', () => {
    expect(() => parseUnderstandingTour(JSON.stringify({ cards: [card] }), 'plan', 'T')).toThrow(
      'The tour is missing its gist.',
    );
  });

  it('rejects a non-object response', () => {
    expect(() => parseUnderstandingTour('[{"gist":1}]', 'plan', 'T')).toThrow('not a JSON object');
  });

  it.each([
    ['label', { label: '' }],
    ['title', { title: '   ' }],
    ['body', { body: 42 }],
  ])('rejects a card with a missing %s', (field, patch) => {
    expect(() => parse({ cards: [{ ...card, ...patch }] })).toThrow(`Card 1 ${field} is missing.`);
  });

  it.each([
    ['label', 'label', TOUR_CARD_LIMITS.label],
    ['title', 'title', TOUR_CARD_LIMITS.title],
    ['body', 'body', TOUR_CARD_LIMITS.body],
    ['why-it-matters', 'whyItMatters', TOUR_CARD_LIMITS.whyItMatters],
  ])('rejects an over-long %s', (name, field, cap) => {
    expect(() =>
      parse({ cards: [{ ...card, [field]: 'x'.repeat(toleratedCap(cap) + 1) }] }),
    ).toThrow(`Card 1 ${name} is too long.`);
    expect(() =>
      parse({ cards: [{ ...card, [field]: 'x'.repeat(toleratedCap(cap)) }] }),
    ).not.toThrow();
  });

  it('names the failing card by its position', () => {
    expect(() => parse({ cards: [card, card, { ...card, body: '' }] })).toThrow(
      'Card 3 body is missing.',
    );
  });

  it('defaults a missing tone to neutral and rejects an unknown one', () => {
    const { tone, ...withoutTone } = card;
    expect(tone).toBe('important');
    expect(parse({ cards: [withoutTone] }).cards[1]?.tone).toBe('neutral');
    expect(() => parse({ cards: [{ ...card, tone: 'excited' }] })).toThrow(
      'Card 1 has an unknown tone.',
    );
  });

  it.each([
    [{ kind: 'sketch', source: 'x' }, 'unsupported diagram'],
    [{ source: 'x' }, 'unsupported diagram'],
    ['PTY → Buffer', 'unsupported diagram'],
    [{ kind: 'text', source: '  ' }, 'empty diagram'],
    [
      { kind: 'text', source: 'x'.repeat(toleratedCap(TOUR_CARD_LIMITS.textDiagram) + 1) },
      'diagram is too long',
    ],
    [
      { kind: 'mermaid', source: 'x'.repeat(toleratedCap(TOUR_CARD_LIMITS.mermaidDiagram) + 1) },
      'diagram is too long',
    ],
  ])('rejects an invalid diagram (%o)', (diagram, message) => {
    expect(() => parse({ cards: [{ ...card, diagram }] })).toThrow(message);
  });

  it('accepts a text diagram that would be too long as mermaid only when under its own cap', () => {
    const source = 'x'.repeat(toleratedCap(TOUR_CARD_LIMITS.textDiagram));
    expect(() => parse({ cards: [{ ...card, diagram: { kind: 'text', source } }] })).not.toThrow();
  });

  it('drops malformed refs instead of failing the tour', () => {
    const refs = [
      { filePath: 'src/a.ts' },
      { filePath: '/etc/passwd' },
      { filePath: '../outside.ts' },
      { filePath: 'src/../../outside.ts' },
      { filePath: '' },
      { filePath: 'src/b.ts', line: 0 },
      { filePath: 'src/b.ts', line: 1.5 },
      { filePath: 'src/b.ts', line: '12' },
      { line: 3 },
      'src/c.ts',
      null,
      { filePath: 'src/d.ts', line: 7 },
    ];
    expect(parse({ cards: [{ ...card, refs }] }).cards[1]?.refs).toEqual([
      { filePath: 'src/a.ts' },
      { filePath: 'src/d.ts', line: 7 },
    ]);
  });

  it('ignores a non-array refs field and truncates long ref lists', () => {
    expect(parse({ cards: [{ ...card, refs: 'src/a.ts' }] }).cards[1]?.refs).toEqual([]);
    const many = Array.from({ length: TOUR_CARD_LIMITS.refs + 4 }, (_unused, index) => ({
      filePath: `src/file-${index}.ts`,
    }));
    expect(parse({ cards: [{ ...card, refs: many }] }).cards[1]?.refs).toHaveLength(
      TOUR_CARD_LIMITS.refs,
    );
  });

  it('rejects too few or too many cards', () => {
    const message = `The tour needs between ${TOUR_CARD_LIMITS.minCards} and ${TOUR_CARD_LIMITS.maxCards} cards.`;
    expect(() => parse({ cards: [] })).toThrow(message);
    expect(() => parse({ cards: undefined })).toThrow(message);
    expect(() =>
      parse({ cards: Array.from({ length: TOUR_CARD_LIMITS.maxCards + 1 }, () => card) }),
    ).toThrow(message);
    expect(() =>
      parse({ cards: Array.from({ length: TOUR_CARD_LIMITS.maxCards }, () => card) }),
    ).not.toThrow();
  });

  it('rejects a card that is not an object', () => {
    expect(() => parse({ cards: ['a card'] })).toThrow('Card 1 is not a card.');
  });
});

describe('slide cards', () => {
  const slide = {
    label: 'KEY DECISION',
    title: 'Each task gets its own working copy',
    points: ['Agent edits never touch your checkout', 'One branch per task'],
    notes: 'Worktrees share one object store, so they are cheap.',
    tone: 'important',
  };

  it('keeps points and notes and needs no body', () => {
    const [, parsed] = parse({ cards: [slide] }).cards;
    expect(parsed).toMatchObject({ body: '', points: slide.points, notes: slide.notes });
  });

  it('keeps one line per point and drops empty ones', () => {
    const [, parsed] = parse({ cards: [{ ...slide, points: [' a\n  b ', '', '  '] }] }).cards;
    expect(parsed.points).toEqual(['a b']);
  });

  it('keeps a spoken script as one line, and drops one that is not text', () => {
    const [, said] = parse({
      cards: [{ ...slide, say: ' Every task\n gets its own copy. ' }],
    }).cards;
    expect(said.say).toBe('Every task gets its own copy.');
    const [, broken] = parse({ cards: [{ ...slide, say: 42 }] }).cards;
    expect(broken.say).toBeUndefined();
  });

  it('cuts a spoken script that runs long at a sentence end instead of failing the tour', () => {
    const sentence = 'Each task works in its own copy of the repository. ';
    const say = sentence.repeat(20);
    const [, parsed] = parse({ cards: [{ ...slide, say }] }).cards;
    expect(parsed.say?.endsWith('repository.')).toBe(true);
    expect(parsed.say?.length).toBeLessThanOrEqual(toleratedCap(TOUR_CARD_LIMITS.say));
  });

  it('needs a body when no points, evidence, notes or takeaway title say anything', () => {
    expect(() => parse({ cards: [{ ...slide, points: [''], notes: undefined }] })).toThrow(
      'Card 1 body is missing.',
    );
    // A takeaway's title is its point; notes alone still give a reader more.
    const [, takeaway] = parse({
      cards: [{ ...slide, points: undefined, notes: undefined, form: 'takeaway' }],
    }).cards;
    expect(takeaway).toMatchObject({ body: '', form: 'takeaway' });
    const [, noted] = parse({ cards: [{ ...slide, points: undefined }] }).cards;
    expect(noted).toMatchObject({ body: '', notes: slide.notes });
    const diagram = { kind: 'text', source: 'A -> B' };
    const [, flow] = parse({ cards: [{ ...slide, points: undefined, diagram }] }).cards;
    expect(flow.body).toBe('');
  });

  it('tolerates one point over the cap and rejects more', () => {
    const points = (count: number) => Array.from({ length: count }, (_, index) => `p${index}`);
    expect(() =>
      parse({ cards: [{ ...slide, points: points(TOUR_CARD_LIMITS.points + 1) }] }),
    ).not.toThrow();
    expect(() =>
      parse({ cards: [{ ...slide, points: points(TOUR_CARD_LIMITS.points + 2) }] }),
    ).toThrow('Card 1 has too many points.');
  });

  it.each([
    [{ points: 'one' }, 'Card 1 points must be a list.'],
    [{ points: ['ok', 7] }, 'Card 1 point 2 is invalid.'],
    [
      { points: ['x'.repeat(toleratedCap(TOUR_CARD_LIMITS.point) + 1)] },
      'Card 1 point 1 is too long.',
    ],
    [{ notes: 3 }, 'Card 1 notes is invalid.'],
    [{ notes: 'x'.repeat(toleratedCap(TOUR_CARD_LIMITS.notes) + 1) }, 'Card 1 notes is too long.'],
  ])('rejects invalid slide fields (%o)', (patch, message) => {
    expect(() => parse({ cards: [{ ...slide, ...patch }] })).toThrow(message);
  });

  it('accepts slide cards from an agent', () => {
    const tour = parseAgentTour({ subject: 'Worktrees', gist: slide, cards: [slide] });
    expect(tour.cards[0]).toMatchObject({ label: GIST_LABEL, points: slide.points });
  });
});

describe('parseAgentTour', () => {
  const payload = { subject: 'the retry bug', gist, cards: [card] };

  it('validates an agent payload, forces kind and opens with the gist', () => {
    const tour = parseAgentTour(payload);
    expect(tour).toMatchObject({ subject: 'the retry bug', kind: 'agent' });
    expect(tour.cards).toHaveLength(2);
    expect(tour.cards[0]).toMatchObject({ label: GIST_LABEL, title: gist.title });
    expect(tour.cards[1]).toMatchObject({ tone: 'important', refs: [card.refs[0]] });
  });

  it('accepts optional questions on agent cards', () => {
    const tour = parseAgentTour({
      ...payload,
      gist: { ...gist, questions: [' What would invalidate this? '] },
      cards: [{ ...card, questions: ['Why use a timer?'] }],
    });
    expect(tour.cards.map((entry) => entry.questions)).toEqual([
      ['What would invalidate this?'],
      ['Why use a timer?'],
    ]);
  });

  it('rejects a card the generated tours would also reject', () => {
    expect(() => parseAgentTour({ ...payload, cards: [{ ...card, body: '' }] })).toThrow(
      'Card 1 body is missing.',
    );
    expect(() => parseAgentTour({ ...payload, cards: [{ ...card, tone: 'urgent' }] })).toThrow(
      'unknown tone',
    );
  });
});

describe('parseTourBranch', () => {
  const question = 'Why is the buffer flushed on a timer?';

  it('returns the originating index, the question and the cards', () => {
    const branch = parseTourBranch(JSON.stringify({ cards: [card, card] }), 2, question);
    expect(branch).toMatchObject({ fromIndex: 2, question });
    expect(branch.cards).toHaveLength(2);
    expect(branch.cards[0]?.tone).toBe('important');
  });

  it('validates branch cards with the same rules', () => {
    expect(() =>
      parseTourBranch(JSON.stringify({ cards: [{ ...card, title: '' }] }), 0, question),
    ).toThrow('Card 1 title is missing.');
  });

  it('rejects zero cards or more than the branch maximum', () => {
    const message = `The answer needs between 1 and ${TOUR_CARD_LIMITS.branchMaxCards} cards.`;
    expect(() => parseTourBranch('{"cards":[]}', 0, question)).toThrow(message);
    expect(() =>
      parseTourBranch(
        JSON.stringify({
          cards: Array.from({ length: TOUR_CARD_LIMITS.branchMaxCards + 1 }, () => card),
        }),
        0,
        question,
      ),
    ).toThrow(message);
  });

  it('rejects a non-object response', () => {
    expect(() => parseTourBranch('[1]', 0, question)).toThrow('not a JSON object');
  });
});

describe('groundTour', () => {
  const text = '# Plan\n\n## Approach\n\nWe keep the buffer before IPC.\n\n## Appendix\n\nTables.';
  const quoted = { ...card, source: 'We keep  the buffer\nbefore IPC.' };
  const invented = { ...card, title: 'Invented', source: 'We remove the buffer entirely.' };

  function textTour(kind: 'plan' | 'document' | 'file', extra: Record<string, unknown> = {}) {
    return parseUnderstandingTour(
      JSON.stringify({ gist, cards: [quoted, invented], ...extra }),
      kind,
      'plan.md',
    );
  }

  it('keeps quotes found in the text, as one line, and drops the rest', () => {
    const tour = groundTour(textTour('document'), text);
    expect(tour.cards[1].source).toBe('We keep the buffer before IPC.');
    expect(tour.cards[2].source).toBeUndefined();
    expect(tour.cards[2].title).toBe('Invented');
  });

  it('keeps only omitted entries that name a heading of the text', () => {
    const tour = groundTour(
      textTour('plan', { omitted: ['appendix', 'Security review', 42, 'Approach'] }),
      text,
    );
    expect(tour.omitted).toEqual(['appendix', 'Approach']);
    const none = groundTour(textTour('plan', { omitted: ['Nothing real'] }), text);
    expect(none).not.toHaveProperty('omitted');
  });

  it('strips quotes and omissions from tours without one source text', () => {
    const tour = groundTour(textTour('file', { omitted: ['Appendix'] }), text);
    expect(tour.cards.every((entry) => entry.source === undefined)).toBe(true);
    expect(tour).not.toHaveProperty('omitted');
  });

  it('checks follow-up answers the same way', () => {
    const branch = parseTourBranch(JSON.stringify({ cards: [quoted, invented] }), 1, 'Why?');
    const grounded = groundBranch(branch, 'plan', text);
    expect(grounded.cards.map((entry) => entry.source)).toEqual([
      'We keep the buffer before IPC.',
      undefined,
    ]);
    const agent = groundBranch(branch, 'agent', text);
    expect(agent.cards.every((entry) => entry.source === undefined)).toBe(true);
  });

  it('never lets an agent tour carry a quote', () => {
    const tour = parseAgentTour({ subject: 'x', gist, cards: [quoted] });
    expect(tour.cards[1].source).toBeUndefined();
  });
});
