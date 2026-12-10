import { batch, createEffect, createMemo, createSignal, on } from 'solid-js';
import {
  TOUR_CARD_LIMITS,
  TOUR_MIN_DOCUMENT_CHARS,
} from '../../../electron/shared/understanding-limits';
import {
  createUnderstandingTour,
  type UnderstandingTourController,
  type UnderstandingTourInput,
  type UnderstandingTourOptions,
} from '../../lib/create-understanding-tour';
import { nodeTrail, type TourNode } from '../../lib/tour-tree';
import { WALK_DIAGRAM_QUESTION } from '../../lib/understanding-prompt';
import type { TourRef } from '../../lib/understanding-tour';
import { store } from '../../store/store';
import { nearestHeading, type DocumentBlock } from '../markdown-blocks';
import { createTourMarks } from './create-tour-marks';
import { htmlText } from './passage';
import { quoteLocator, type QuoteSpan } from './quote-locator';
import {
  askAbout,
  buildBrief,
  collectNotes,
  keptNote,
  savedNote,
  tickedByDefault,
  unclearId,
  withKeptNotes,
  type TourNote,
} from './tour-notes';

/** Where a tour card points in the document: a block, and the quoted words in it when they were found in its rendered text. */
export interface Passage {
  block: number;
  span: QuoteSpan | null;
}

/**
 * A tour written elsewhere, such as an agent's, played on a page made of its
 * own cards: it is never written here, its stops are the page's sections, and
 * what it turns up is no note on a document.
 */
export interface PlayedTour {
  controller: UnderstandingTourController;
  /** The block that opens the section of the stop at `index`; -1 when the page has none. */
  sectionAt: (index: number) => number;
  /** Opens a place in the code that a card names. */
  openRef: (ref: TourRef) => void;
}

/** A passage the reader clicked to ask about, outside the tour's own stops. */
export interface TourPick {
  passage: Passage;
  quote: string;
}

export interface DocTourOptions {
  projectName: () => string;
  projectPath: () => string;
  documentPath: () => string;
  /** The document's source; null while it loads or when the file is missing. */
  source: () => string | null;
  blocks: () => DocumentBlock[];
  isHtml: () => boolean;
  /** True while something else has the document: an editor, the composer, a review. */
  blocked: () => boolean;
  /** A task's own plan is toured as its plan, whatever its length; anything else as a document. */
  kind?: () => 'plan' | 'document';
  /** For a host that has the tour written behind its entry button: told when it is there, or failed. */
  hooks?: Pick<UnderstandingTourOptions, 'onReady' | 'onError'>;
  /**
   * Saves what the tour notes with the document's comments, and offers it
   * again on the next tour of the same text. Only for a document project: the
   * notes file lies in the project folder, and a task's worktree is not ours
   * to write into.
   */
  keepsNotes?: boolean;
  /**
   * Where the code the document describes can be read, for a host whose
   * project folder is not that place: a quick edit runs on a private copy
   * holding the document alone. Null where there is no code, undefined while
   * that is not known yet. Left out, the project folder is read.
   */
  codeFolder?: () => string | null | undefined;
  played?: PlayedTour;
}

/** Longest quote of a picked passage sent along with the reader's question. */
const MAX_PICK_QUOTE_CHARS = 280;

/** All a balloon shows of a card; asked of the tour and of every answer in it. */
const PLAIN_CARDS = 'Use plain slide cards only: no diagram, comparison or flow forms.';

/**
 * An answer without a quote is shown as one the document does not back, and
 * its question becomes a note that the document lacks it. The card rules leave
 * the quote optional, so a model drops it from answers the document does back.
 */
const QUOTED_ANSWERS =
  'Give every card a "source" when a passage of the document backs it: one sentence or phrase copied character for character from the document. Leave it out only when the document does not say it.';

/**
 * A drawn diagram is not text a quote can be found in, so the tour is told
 * how to point at one: by a line of its source, which the page holds before
 * Mermaid draws it. The labels it names are what light up while it is read.
 */
const DIAGRAM_STOPS =
  'A standalone Mermaid diagram in the document can be a stop of its own when it shows the point better than the text around it: quote one whole line of its source as the card\'s "source", and name the boxes the card is about by their exact labels in the title and in what is said aloud.';

// shortcut: the on-page tour's needs ride on the reader-request channel of the
// document tour prompt — give the prompt builder its own on-page flag if a
// reader's rework request ever has to combine with them.
const ON_PAGE_REQUEST = `This tour is shown on top of the document itself, one small speech balloon per card pointing at the passage the card explains. Give every card except the gist a "source": one sentence or phrase copied character for character from the document, at the place the card is about. Order the cards the way the document reads, top to bottom. ${DIAGRAM_STOPS} ${PLAIN_CARDS}`;

/**
 * Asked of a narrated tour and its answers, which the voice reads aloud. The
 * voice speaks English only, so the script is English even when cards are not.
 */
const SAY_RULE = `Give every card a "say": two to four short sentences a presenter would say aloud for this card, at most ${TOUR_CARD_LIMITS.say} characters, always in English even when the cards are not. Write it for the ear: no Markdown, file paths or code, abbreviations as people say them. Do not just read out the title.`;

/** Shown on the switch when the code check cannot run. */
const NEEDS_READING_PROVIDER =
  'Checking against the code needs Claude Code or Codex as the tour model. Pick one under Model above.';
/** A check with nothing to read would find nothing wrong, and say the document is up to date. */
const NO_CODE_TO_READ = 'No code was found beside this document to check it against.';
const LOOKING_FOR_CODE = 'Looking for the code beside this document…';

/** Narration costs output, so only a reader who turned voice tours on pays for it. */
const withSayRule = (rule: string): string =>
  store.voiceToursEnabled ? `${rule} ${SAY_RULE}` : rule;

const samePassage = (a: Passage | null, b: Passage | null): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

const sectionPassage = (block: number): Passage | null =>
  block < 0 ? null : { block, span: null };

/** A page's text for the tour prompt: headings marked as such, one block per paragraph. */
function pageText(blocks: readonly DocumentBlock[], texts: readonly string[]): string {
  return blocks
    .map((block, index) => {
      const text = (block.headingText ?? texts[index] ?? '').replace(/\s+/g, ' ').trim();
      return text && block.headingLevel ? `${'#'.repeat(block.headingLevel)} ${text}` : text;
    })
    .filter(Boolean)
    .join('\n\n');
}

/**
 * A tour of the document on screen, played on the document itself: every card
 * points at the passage it explains. Wraps the understanding tour, which
 * generates the cards and answers follow-ups, and adds where each card sits
 * in the rendered document and what the reading turned up about the document.
 */
export function createDocTour(options: DocTourOptions) {
  // Off until asked for, and not remembered: a tour that reads the repository
  // is a larger, costlier run, and nobody should start one by an old choice.
  const [codeCheck, setCodeCheck] = createSignal(false);
  const codeFolder = () => (options.codeFolder ? options.codeFolder() : options.projectPath());
  /** Why the document cannot be checked against the code; empty when it can. */
  function codeCheckUnavailable(): string {
    // MiniMax answers over plain HTTP and has no way to open a file.
    if (store.askCodeProvider === 'minimax') return NEEDS_READING_PROVIDER;
    const folder = codeFolder();
    if (folder === undefined) return LOOKING_FOR_CODE;
    return folder ? '' : NO_CODE_TO_READ;
  }
  const checksCode = (): boolean => codeCheck() && codeCheckUnavailable() === '';
  const played = options.played;
  const controller =
    played?.controller ??
    createUnderstandingTour({
      ...options.hooks,
      answerRule: () => withSayRule(`${QUOTED_ANSWERS} ${PLAIN_CARDS}`),
      // While the check is on, an answer may read the code as the tour did.
      answersFromCode: checksCode,
    });
  const kind = () => options.kind?.() ?? 'document';
  const [active, setActive] = createSignal(false);
  const [pick, setPick] = createSignal<TourPick | null>(null);
  const [view, setView] = createSignal<'stops' | 'notes'>('stops');

  // Read off the rendered blocks only when something needs it: a page's text
  // is what its tour is made from, a Markdown document has its source for that.
  // A tour already written counts: its route is shown before it is on.
  const texts = createMemo(() =>
    active() || options.isHtml() || controller.isReady(kind(), options.documentPath())
      ? options.blocks().map((block) => htmlText(block.html))
      : [],
  );
  const content = createMemo(() =>
    options.isHtml() ? pageText(options.blocks(), texts()) : (options.source() ?? ''),
  );
  const marks = createTourMarks({
    keeps: options.keepsNotes === true,
    projectPath: options.projectPath,
    codeFolder,
    documentPath: options.documentPath,
    content,
  });
  // Mermaid source lines can be shorter than the prose locator's minimum and differ only by arrows.
  const diagramLines = createMemo(() => {
    const blocks = options.blocks();
    return texts().map((text, index) =>
      blocks[index]?.type === 'code' && blocks[index].html.startsWith('<div class="mermaid-block"')
        ? new Set(text.split('\n').map((line) => line.trim()))
        : undefined,
    );
  });
  const locate = createMemo(() => {
    const diagrams = diagramLines();
    const rendered = quoteLocator(texts());
    // Words the rendered text lacks, such as an image's alt text, still name a block.
    const raw = quoteLocator(options.blocks().map((block) => block.raw));
    return (quote: string | undefined, fromBlock = 0): Passage | null => {
      if (!quote) return null;
      const line = quote.trim();
      const diagram = diagrams.findIndex((lines, index) => index >= fromBlock && lines?.has(line));
      if (diagram >= 0) return { block: diagram, span: null };
      const span = rendered(quote, fromBlock);
      if (span) return { block: span.start.block, span };
      const inSource = raw(quote, fromBlock);
      return inSource ? { block: inSource.start.block, span: null } : null;
    };
  });

  /**
   * Every stop with the passage it quotes. The stops follow the document, so
   * words it repeats are taken where the reading has got to. The gist quotes
   * nothing and opens on the document's first block.
   */
  function placed(tree: readonly TourNode[]) {
    let reached = 0;
    return tree.map((node, index) => {
      if (played) return { node, passage: sectionPassage(played.sectionAt(index)) };
      const quoted = locate()(node.card.source, reached);
      if (quoted) reached = quoted.block;
      const opening = index === 0 && options.blocks().length > 0 ? { block: 0, span: null } : null;
      return { node, passage: quoted ?? opening };
    });
  }
  const stops = createMemo(() => placed(controller.tree()));
  /**
   * The stops of a tour of this text that is already written, while none is
   * on: starting it costs no run, so it can as well start at any of them.
   */
  const route = createMemo(() =>
    active() || unavailable() ? [] : placed(controller.peek(input()) ?? []),
  );

  /** The passage a card quotes: a stop's, or wherever an answer's words are found. */
  function passageOf(node: TourNode): Passage | null {
    const stop = stops().find((candidate) => candidate.node.id === node.id);
    if (stop) return stop.passage;
    if (node.question === WALK_DIAGRAM_QUESTION) {
      const parent = nodeTrail(controller.tree(), node.id).at(-2);
      const diagram = parent && shownOn(parent);
      const line = node.card.source?.trim();
      return diagram && line && diagramLines()[diagram.block]?.has(line) ? diagram : null;
    }
    return locate()(node.card.source);
  }

  /**
   * The passage each question about a pick was asked on, by the question as it
   * went out. Kept while the pane lives: a tour shown again after another
   * document's still holds its questions, and files them by where they were asked.
   */
  // shortcut: keyed by the question alone — add the document's path if the same question on the same words in two documents has to be told apart
  const askedOn = new Map<string, Passage>();

  /** Where a card is shown: on the passage it quotes, else on the one picked to ask its question. */
  function shownOn(node: TourNode): Passage | null {
    const picked = node.question ? askedOn.get(node.question) : undefined;
    return passageOf(node) ?? picked ?? null;
  }

  /**
   * The passage on show: the reader's pick, or the one their question is still
   * waiting on, else the card's, else the nearest card's above it.
   */
  const target = createMemo(
    (): Passage | null => {
      if (!active() || view() === 'notes') return null;
      const asked = pick()?.passage ?? askedOn.get(controller.pendingQuestion());
      if (asked) return asked;
      for (const node of controller.trail().reverse()) {
        const passage = shownOn(node);
        if (passage) return passage;
      }
      return null;
    },
    null,
    { equals: samePassage },
  );

  /** The heading over the place a card is shown. */
  const headingOf = (node: TourNode): string | undefined => {
    const passage = shownOn(node);
    return passage ? nearestHeading(options.blocks(), passage.block) : undefined;
  };

  /** The stop a passage is read at: the last one at or above it. */
  function stopAt(block: number): number {
    let at = 0;
    stops().forEach((stop, index) => {
      if (stop.passage && stop.passage.block <= block) at = index;
    });
    return at;
  }

  /** What the tour found the code to contradict, each at the stop its passage is read at. */
  const outdated = createMemo(() =>
    (controller.tour()?.outdated ?? []).map((found) => {
      const block = locate()(found.quote)?.block;
      if (block === undefined) return { ...found, stop: 0 };
      const heading = nearestHeading(options.blocks(), block);
      return { ...found, stop: stopAt(block), heading, block };
    }),
  );

  /** What the tour on screen turned up, and what earlier tours of the same text did. */
  const notes = createMemo(() => {
    // An answer the page lacks says nothing about the page: it is the tour's own.
    if (played) return [];
    const raised = collectNotes(controller.tree(), {
      unclear: marks.unclear(),
      headingOf,
      blockOf: (node) => passageOf(node)?.block,
      pickedBlock: (asked) => askedOn.get(asked)?.block,
      outdated: outdated(),
    });
    const earlier = marks.kept().map((saved) => keptNote(saved, stopAt));
    return withKeptNotes(raised, earlier);
  });
  const isTicked = (note: TourNote): boolean => marks.ticks().get(note.id) ?? tickedByDefault(note);
  const tickedNotes = () => notes().filter(isTicked);

  function input(): UnderstandingTourInput {
    const shared = {
      taskName: options.projectName(),
      // A plain tour runs where it always did; only one that reads the code goes to it.
      worktreePath: (checksCode() && codeFolder()) || options.projectPath(),
      subject: options.documentPath(),
      instructions: withSayRule(ON_PAGE_REQUEST),
      ...(checksCode() && { codeCheck: true }),
    };
    return kind() === 'plan'
      ? { ...shared, kind: 'plan', planContent: content() }
      : { ...shared, kind: 'document', content: content() };
  }

  /** Why no tour can start; empty when one can. */
  function unavailable(): string {
    if (options.source() === null) return 'There is no document to tour.';
    if (!played && kind() === 'document' && content().length < TOUR_MIN_DOCUMENT_CHARS)
      return 'This document is too short for a tour.';
    if (options.blocked()) return 'Close the editor, composer or review first.';
    return '';
  }

  /**
   * Has the tour written without showing it, for a host that plays it from its
   * entry button once it is there. True when it is ready to play.
   */
  function prepare(): boolean {
    if (unavailable()) return false;
    if (played) return controller.tour() !== null;
    const request = input();
    if (controller.open(request)) return true;
    void controller.generate(request);
    return false;
  }

  /** Enters the tour at once; its cards arrive when they are generated. */
  function start(): void {
    if (active() || unavailable()) return;
    batch(() => {
      setPick(null);
      setView('stops');
      setActive(true);
    });
    prepare();
  }

  /** Enters a tour already written at one of the stops on its route. */
  function startAt(nodeId: string): void {
    start();
    if (active()) goTo(nodeId);
  }

  function stop(): void {
    if (!active()) return;
    // A tour or an answer nobody waits for is not worth its model run; a finished tour stays cached.
    // A played tour's answer is still waited for wherever else the tour is shown.
    if (!played && (controller.loading() || controller.asking())) controller.cancel();
    batch(() => {
      setActive(false);
      setPick(null);
      setView('stops');
    });
  }

  /** One step out, for Escape: the pick, then the notes, then the tour. */
  function back(): void {
    if (pick()) setPick(null);
    else if (view() === 'notes') setView('stops');
    else stop();
  }

  /** Puts a clicked block, or the words selected in it, up for a question. */
  function pickBlock(block: number, selected = ''): void {
    const text = texts()[block] ?? '';
    const quote = (selected.trim() || text).replace(/\s+/g, ' ').trim();
    if (!quote || !controller.tour()) return;
    const only = texts().map((blockText, index) => (index === block ? blockText : ''));
    const span = selected.trim() ? quoteLocator(only)(selected) : null;
    batch(() => {
      setView('stops');
      setPick({ passage: { block, span }, quote: quote.slice(0, MAX_PICK_QUOTE_CHARS) });
    });
  }

  /** Asks about the picked passage; the answer lands under the card on screen. */
  function askAboutPick(question: string): Promise<void> {
    const picked = pick();
    if (!picked || !question.trim() || !controller.canAsk()) return Promise.resolve();
    const heading = nearestHeading(options.blocks(), picked.passage.block);
    const asked = askAbout(question, { quote: picked.quote, heading });
    askedOn.set(asked, picked.passage);
    // In one step, so the page never sees the stop's own passage in between and scrolls there.
    return batch(() => {
      setPick(null);
      return controller.ask(asked);
    });
  }

  /** Shows a card of the tour, whatever the balloon was showing. */
  function goTo(nodeId: string): void {
    batch(() => {
      setPick(null);
      setView('stops');
      controller.select(nodeId);
    });
  }

  /** A note as it is saved: at the block it was raised at, with the reader's tick. */
  function toSave(note: TourNote) {
    const block = stops()[note.stop]?.passage?.block;
    return savedNote(note, { ...(block !== undefined && { block }), ticked: isTicked(note) });
  }

  createEffect(() => {
    if (active() && options.blocked()) stop();
  });
  createEffect(on(options.documentPath, stop, { defer: true }));
  // The cards explain the words they were written from. Once those change, a
  // card may point at nothing and a note may say the document lacks what it has.
  // A played tour's page is made of its cards, so the two change together.
  if (!played) createEffect(on(content, stop, { defer: true }));
  // What earlier tours noted is read when a tour starts, or as soon after as it is
  // known where the code lies that those notes cite.
  createEffect(
    on([active, codeFolder], ([touring, folder]) => {
      if (touring && folder !== undefined) void marks.recall();
    }),
  );
  // Every note as it stands goes to the document's saved notes, where the host keeps them.
  createEffect(() => marks.keep(notes().map(toSave)));

  return {
    controller,
    played,
    active,
    prepare,
    start,
    startAt,
    stop,
    back,
    unavailable,
    texts,
    target,
    stops,
    route,
    goTo,
    passageOf,
    headingOf,
    onDiagram: () => {
      const passage = target();
      return passage !== null && diagramLines()[passage.block] !== undefined;
    },
    /** Asks for a walk through the diagram the card on screen points at. */
    walkDiagram: () => {
      const passage = target();
      const block = passage && options.blocks()[passage.block];
      if (!block) return;
      return controller.ask(WALK_DIAGRAM_QUESTION, {
        context: htmlText(block.html),
        contextNote: 'the Mermaid source of the diagram the reader selected',
      });
    },
    pick,
    pickBlock,
    clearPick: () => setPick(null),
    askAboutPick,
    view,
    showNotes: () => batch(() => (setPick(null), setView('notes'))),
    showStops: () => setView('stops'),
    notes,
    isTicked,
    toggleNote: (note: TourNote) => marks.setTicked(note.id, !isTicked(note)),
    /** Whether the reader marked the passage a card quotes as unclear, on this tour or an earlier one. */
    isUnclear: (node: TourNode) => marks.unclear().has(unclearId(node.card)),
    toggleUnclear: (node: TourNode) => marks.toggleUnclear(unclearId(node.card)),
    codeCheck,
    setCodeCheck,
    codeCheckUnavailable,
    /** Whether a tour started now reads the repository too. */
    checksCode,
    /** Whether the tour on screen was checked against the code, whatever it found. */
    codeChecked: () => controller.tour()?.outdated !== undefined,
    /** Findings of that check left out because the document or the file did not bear them out. */
    unconfirmed: () => controller.tour()?.unconfirmed ?? 0,
    brief: () => buildBrief(tickedNotes()),
    tickedCount: () => tickedNotes().length,
  };
}

export type DocTour = ReturnType<typeof createDocTour>;
