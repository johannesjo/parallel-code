import { GO_DEEPER_QUESTION } from '../../lib/understanding-prompt';
import { questionPoint, type TourNode } from '../../lib/tour-tree';
import type { TourOutdated } from '../../lib/understanding-tour';

/**
 * What a reading of the document turned up about the document itself:
 * - `outdated`: the guide read the code, and it contradicts the passage;
 * - `missing`: the reader had to ask, and no passage but the one they asked on backs the answer;
 * - `elsewhere`: the reader had to ask, and the answer sits in another passage;
 * - `unclear`: the reader marked a stop's passage as unclear.
 */
export type TourNoteKind = 'outdated' | 'missing' | 'elsewhere' | 'unclear';

/** Who raised a note: the guide found it, a question of the reader's showed it, or the reader marked it. */
export type TourNoteOrigin = 'guide' | 'question' | 'reader';

export interface TourNote {
  id: string;
  kind: TourNoteKind;
  /** Position of the tour stop the note was raised under, from 0. */
  stop: number;
  /** Heading the reader was under when the note came up. */
  heading?: string;
  /** The reader's question; absent on an unclear mark. */
  question?: string;
  /** The tour's answer as its claim, the claim of the stop marked unclear, or what the code says instead of the passage. */
  claim: string;
  /** The passage the note is about: the one a stop marked unclear points at, the one the reader picked to ask about, or the one the code contradicts. */
  quote?: string;
  /** Where the code shows what an out-of-date note says, or what an answer rests on; checked against the real file before it got here. */
  cite?: { filePath: string; line: number };
}

/** A passage the code contradicts, with the stop it is read at and the heading over it. */
export interface PlacedOutdated extends TourOutdated {
  stop: number;
  heading?: string;
}

export interface NoteSources {
  /** Cards the reader marked as unclear, by node id. */
  unclear: ReadonlySet<string>;
  /** Heading over the card's own passage; undefined when it has none. */
  headingOf: (node: TourNode) => string | undefined;
  /** The block of the document whose words the card quotes; undefined when it quotes none. */
  blockOf: (node: TourNode) => number | undefined;
  /** The block a question was asked about, for one about a passage the reader picked. */
  pickedBlock: (asked: string) => number | undefined;
  /** What a tour that checked the document against the code found out of date. */
  outdated: readonly PlacedOutdated[];
}

const ABOUT_PASSAGE = / \(about this passage(?: under "(.*?)")?: "(.*)"\)$/s;

/**
 * A question about a passage the reader picked, as it is put to the tour: the
 * passage and its heading ride along in the question, the one thing a tour
 * keeps of what was asked.
 */
export function askAbout(question: string, passage: { quote: string; heading?: string }): string {
  const under = passage.heading ? ` under "${passage.heading}"` : '';
  return `${question.trim()} (about this passage${under}: "${passage.quote}")`;
}

/** The reader's own words of a question, with the passage it was asked about, if it was. */
export function partsOfQuestion(asked: string): {
  question: string;
  heading?: string;
  passage?: string;
} {
  const match = ABOUT_PASSAGE.exec(asked);
  if (!match) return { question: asked };
  return { question: asked.slice(0, match.index), heading: match[1], passage: match[2] };
}

/** "Go deeper" asks for more of the same; only a question of the reader's own says the document left something open. */
function isOwnQuestion(question: string | undefined): question is string {
  return !!question && question !== GO_DEEPER_QUESTION && questionPoint(question) === undefined;
}

/** The answers given under a card, the cards of one question together. */
export function answerGroups(node: TourNode): TourNode[][] {
  const groups: TourNode[][] = [];
  for (const child of node.children) {
    const last = groups.at(-1);
    if (last && last[0].question === child.question) last.push(child);
    else groups.push([child]);
  }
  return groups;
}

/** Where the reader is in the document: under which heading, on which block. */
interface Place {
  heading?: string;
  block?: number;
}

/**
 * Whether the document answers the question somewhere else. Words of the very
 * passage the reader asked on are no such answer: they had read them, and asked.
 */
function answeredElsewhere(
  answers: readonly TourNode[],
  askedOn: number | undefined,
  sources: NoteSources,
): boolean {
  return answers.some((answer) => {
    const block = sources.blockOf(answer);
    return block !== undefined && block !== askedOn;
  });
}

function outdatedNote(found: PlacedOutdated): TourNote {
  const { quote, actual, filePath, line, stop, heading } = found;
  return {
    // By the passage, not a position: the same finding of a later tour is the same note.
    id: `outdated:${quote}`,
    kind: 'outdated',
    stop,
    ...(heading !== undefined && { heading }),
    claim: actual,
    quote,
    cite: { filePath, line },
  };
}

/** The notes a tour holds, in reading order. */
export function collectNotes(roots: readonly TourNode[], sources: NoteSources): TourNote[] {
  const notes: TourNote[] = [];
  const visit = (node: TourNode, stop: number, from: Place): void => {
    const heading = sources.headingOf(node) ?? from.heading;
    // A card that quotes nothing is read where the reader already was.
    const block = sources.blockOf(node) ?? from.block;
    if (sources.unclear.has(node.id)) {
      const { title: claim, source: quote } = node.card;
      notes.push({ id: `unclear:${node.id}`, kind: 'unclear', stop, heading, claim, quote });
    }
    for (const answers of answerGroups(node)) {
      const asked = answers[0].question;
      const askedOn = (asked ? sources.pickedBlock(asked) : undefined) ?? block;
      if (isOwnQuestion(asked)) {
        const parts = partsOfQuestion(asked);
        notes.push({
          id: `asked:${answers[0].id}`,
          kind: answeredElsewhere(answers, askedOn, sources) ? 'elsewhere' : 'missing',
          stop,
          // A picked passage may lie anywhere; the question belongs where it is.
          heading: parts.heading ?? heading,
          question: parts.question,
          claim: answers[0].card.title,
          ...(parts.passage !== undefined && { quote: parts.passage }),
          ...(answers[0].card.cited && { cite: answers[0].card.cited }),
        });
      }
      for (const answer of answers) visit(answer, stop, { heading, block: askedOn });
    }
  };
  roots.forEach((root, stop) => visit(root, stop, {}));
  // By stop, and stable: what the guide found at a stop comes before what the reader asked there.
  return [...sources.outdated.map(outdatedNote), ...notes].sort((a, b) => a.stop - b.stop);
}

export function raisedBy(note: Pick<TourNote, 'kind'>): TourNoteOrigin {
  if (note.kind === 'outdated') return 'guide';
  return note.kind === 'unclear' ? 'reader' : 'question';
}

/** A note counts towards the brief unless the reader says otherwise; an answer the document already gives starts out. */
export function tickedByDefault(note: TourNote): boolean {
  return note.kind !== 'elsewhere';
}

function noteLine(note: TourNote): string {
  const place = note.heading ? `Under "${note.heading}"` : 'In the document';
  const where = note.cite ? ` (${note.cite.filePath}:${note.cite.line})` : '';
  if (note.kind === 'outdated') {
    // The file and line were checked; that they contradict the passage is still the guide's reading.
    return `${place}, the document says: "${note.quote ?? ''}". The tour's guide read the code and found otherwise: "${note.claim}"${where}. Check it there, then bring the passage in line with the code.`;
  }
  if (note.kind === 'unclear') {
    const passage = note.quote ? `: "${note.quote}"` : ` about "${note.claim}"`;
    return `${place}, the reader marked the passage as unclear${passage}. Rewrite it so it reads clearly the first time.`;
  }
  const about = note.quote ? ` about "${note.quote}"` : '';
  const asked = `${place}, the reader had to ask${about}: "${note.question ?? ''}".`;
  return note.kind === 'missing'
    ? `${asked} No passage answers it. Answer it where the question comes up. The tour's own answer, to check before using it: "${note.claim}"${where}.`
    : `${asked} The document answers it in another place ("${note.claim}"). Say it here, or point there.`;
}

/** The notes as an instruction for the agent that revises the document. */
export function buildBrief(notes: readonly TourNote[]): string {
  const lines = notes.map((note, index) => `${index + 1}. ${noteLine(note)}`);
  return [
    'Improve this document so a first-time reader no longer runs into the problems below. Each came up while reading it. Change only what they call for and leave the rest as it is.',
    '',
    ...lines,
  ].join('\n');
}
