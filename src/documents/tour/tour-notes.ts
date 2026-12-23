import { GO_DEEPER_QUESTION, WALK_DIAGRAM_QUESTION } from '../../lib/understanding-prompt';
import { questionPoint, type TourNode } from '../../lib/tour-tree';
import type { TourCard, TourCited, TourOutdated } from '../../lib/understanding-tour';
import type { SavedTourNote } from '../types';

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
  /** Names what the note is about, see noteId(); the same note of a later tour has the same one. */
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
  cite?: TourCited;
  /** The document block the note was raised at, where it is known apart from its stop: on a note kept from an earlier tour, and on what the guide found. */
  block?: number;
  /** Set on a note the tour on screen did not raise: it was kept from an earlier tour of the same text. */
  earlier?: true;
}

/** A passage the code contradicts, with the stop it is read at and the heading over it. */
export interface PlacedOutdated extends TourOutdated {
  stop: number;
  heading?: string;
  /** The document block the passage is in, where it was found. */
  block?: number;
}

export interface NoteSources {
  /** Passages the reader marked as unclear, by the id of their note, see unclearId(). */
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

/** "Go deeper" and a diagram walk ask for more of the same; only a question of the reader's own says the document left something open. */
function isOwnQuestion(question: string | undefined): question is string {
  return (
    !!question &&
    question !== GO_DEEPER_QUESTION &&
    question !== WALK_DIAGRAM_QUESTION &&
    questionPoint(question) === undefined
  );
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

/**
 * What names a note: what it is about, never the card it came from. A later
 * tour of the same text numbers its cards anew, and the same passage or
 * question in it is still the same note, with the tick the reader gave it.
 */
export function noteId(
  note: Pick<TourNote, 'kind' | 'heading' | 'question' | 'claim' | 'quote'>,
): string {
  if (note.kind === 'outdated') return `outdated:${note.quote ?? ''}`;
  if (note.kind === 'unclear') return `unclear:${note.quote ?? note.claim}`;
  return `asked:${note.heading ?? ''}|${note.question ?? ''}|${note.quote ?? ''}`;
}

/** The id of the note that marks a card's passage as unclear. */
export function unclearId(card: Pick<TourCard, 'title' | 'source'>): string {
  return noteId({ kind: 'unclear', claim: card.title, quote: card.source });
}

function outdatedNote(found: PlacedOutdated): TourNote {
  const { quote, actual, filePath, line, code, stop, heading, block } = found;
  return {
    id: noteId({ kind: 'outdated', claim: actual, quote }),
    kind: 'outdated',
    stop,
    ...(heading !== undefined && { heading }),
    claim: actual,
    quote,
    cite: { filePath, line, code },
    ...(block !== undefined && { block }),
  };
}

/** Two cards may quote the same words, and a question may be asked twice: one note each. */
function oncePerId(notes: readonly TourNote[]): TourNote[] {
  const seen = new Set<string>();
  return notes.filter((note) => {
    if (seen.has(note.id)) return false;
    seen.add(note.id);
    return true;
  });
}

/** The notes a tour holds, in reading order. */
export function collectNotes(roots: readonly TourNode[], sources: NoteSources): TourNote[] {
  const notes: TourNote[] = [];
  const visit = (node: TourNode, stop: number, from: Place): void => {
    const heading = sources.headingOf(node) ?? from.heading;
    // A card that quotes nothing is read where the reader already was.
    const block = sources.blockOf(node) ?? from.block;
    if (sources.unclear.has(unclearId(node.card))) {
      const { title: claim, source: quote } = node.card;
      notes.push({ id: unclearId(node.card), kind: 'unclear', stop, heading, claim, quote });
    }
    for (const answers of answerGroups(node)) {
      const asked = answers[0].question;
      const askedOn = (asked ? sources.pickedBlock(asked) : undefined) ?? block;
      if (isOwnQuestion(asked)) {
        const parts = partsOfQuestion(asked);
        const about = {
          kind: answeredElsewhere(answers, askedOn, sources) ? 'elsewhere' : 'missing',
          // A picked passage may lie anywhere; the question belongs where it is.
          heading: parts.heading ?? heading,
          question: parts.question,
          claim: answers[0].card.title,
          ...(parts.passage !== undefined && { quote: parts.passage }),
        } as const;
        const cited = answers[0].card.cited;
        notes.push({ id: noteId(about), stop, ...about, ...(cited && { cite: cited }) });
      }
      for (const answer of answers) visit(answer, stop, { heading, block: askedOn });
    }
  };
  roots.forEach((root, stop) => visit(root, stop, {}));
  // By stop, and stable: what the guide found at a stop comes before what the reader asked there.
  const byStop = [...sources.outdated.map(outdatedNote), ...notes].sort((a, b) => a.stop - b.stop);
  return oncePerId(byStop);
}

/**
 * A note as it is kept for a later tour: without its stop, which only the
 * tour on screen has, at the block it was raised at. Its fields always come
 * in this order, so two savings of the same notes read the same.
 */
export function savedNote(note: TourNote, at: { block?: number; ticked: boolean }): SavedTourNote {
  const block = note.block ?? at.block;
  return {
    kind: note.kind,
    ...(note.heading !== undefined && { heading: note.heading }),
    ...(note.question !== undefined && { question: note.question }),
    claim: note.claim,
    ...(note.quote !== undefined && { quote: note.quote }),
    ...(note.cite && {
      cite: { filePath: note.cite.filePath, line: note.cite.line, code: note.cite.code },
    }),
    ...(block !== undefined && { block }),
    ticked: at.ticked,
  };
}

/** A kept note as a later tour offers it: at the stop its block is read at now. */
export function keptNote(saved: SavedTourNote, stopAt: (block: number) => number): TourNote {
  const { ticked: _ticked, block, ...about } = saved;
  return {
    ...about,
    id: noteId(about),
    stop: block === undefined ? 0 : stopAt(block),
    ...(block !== undefined && { block }),
    earlier: true,
  };
}

/**
 * The notes of the tour on screen with those kept from earlier tours, in
 * reading order. The tour's own note of a thing stands for the kept one.
 */
export function withKeptNotes(live: readonly TourNote[], kept: readonly TourNote[]): TourNote[] {
  const raised = new Set(live.map((note) => note.id));
  return [...live, ...kept.filter((note) => !raised.has(note.id))].sort((a, b) => a.stop - b.stop);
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
