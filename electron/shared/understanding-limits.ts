/** Understanding tours inline their whole context, so they share the change-tour timeout. */
export const UNDERSTANDING_TIMEOUT_MS = 5 * 60_000;
/** Character budget for one understanding prompt (instructions plus inlined context). */
export const UNDERSTANDING_PROMPT_LIMIT = 500_000;

/** A code check reads the repository on top of the document, so it gets twice the deadline. */
export const UNDERSTANDING_CODE_TIMEOUT_MS = 10 * 60_000;

/**
 * What a tour that checked the document against the code may claim. Every
 * claim names a file and line and quotes that line, which the app compares
 * with the real file before anything is shown.
 */
export const TOUR_CODE_LIMITS = {
  /** Passages one tour may report as contradicted by the code. */
  outdated: 6,
  /** What the code says instead, in one sentence. */
  actual: 240,
  /** The cited line as the model quotes it. */
  code: 200,
  /** Quoted code shorter than this, such as a lone bracket, is on lines everywhere. */
  minCode: 6,
  /** Citations checked in one request. */
  maxCitations: 40,
} as const;

/**
 * A canvas document shorter than this gets no Take Tour button: reading it
 * outright is faster than a tour, which targets 30 seconds to 2 minutes.
 */
export const TOUR_MIN_DOCUMENT_CHARS = 1500;

/** File tours inline the file plus its direct relative imports; caps keep prompts bounded. */
export const FILE_TOUR_MAX_FILE_CHARS = 60_000;
export const FILE_TOUR_MAX_TOTAL_CHARS = 200_000;
export const FILE_TOUR_MAX_IMPORTS = 12;

/** Saved tours are Markdown files the reader keeps in the worktree. */
export const TOUR_FILE_SUFFIX = '.tour.md';
/** A saved tour is a few dozen short cards; anything far larger is not one. */
export const TOUR_FILE_MAX_CHARS = 512 * 1024;
/** Cards one saved tour may hold; asking stops before an answer would pass it. */
export const TOUR_FILE_MAX_CARDS = 200;
/** The refusal the renderer tells apart: the saved file changed outside the tour. */
export const TOUR_FILE_CHANGED = 'The saved tour changed on disk.';

/** Card tones, shared so the validator and the MCP tool description cannot drift. */
export const TOUR_TONES = ['neutral', 'important', 'risk', 'uncertainty', 'mechanical'] as const;

/**
 * Card layouts, shared like the tones. Absent means the standard card:
 * - takeaway: one prominent claim with a single supporting sentence;
 * - comparison: two sides, such as before/after, with the body as a caption;
 * - flow: the diagram is the main content and the body is its caption.
 */
export const TOUR_FORMS = ['takeaway', 'comparison', 'flow'] as const;

/**
 * Per-card caps enforce the product constraint that a tour reads in 30 seconds to 2 minutes.
 * Characters, not tokens; the prompt states the same numbers so the model can comply.
 */
export const TOUR_CARD_LIMITS = {
  label: 40,
  title: 120,
  body: 700,
  /** Slide cards: bullet points instead of prose, each a short fragment. */
  points: 5,
  point: 100,
  /** Slide cards: the speaker notes, read only on demand. */
  notes: 1000,
  /** What a narrated tour's voice says for the card: two to four spoken sentences. */
  say: 450,
  whyItMatters: 300,
  textDiagram: 1200,
  mermaidDiagram: 1500,
  refs: 6,
  questions: 2,
  question: 140,
  /** A verbatim excerpt of the plan or document a card's claim rests on. */
  source: 200,
  /** Section headings a plan or document tour deliberately left out. */
  omitted: 4,
  omittedItem: 120,
  /** Each of a comparison's two sides. */
  comparisonLabel: 30,
  comparisonText: 240,
  minCards: 1,
  maxCards: 8,
  branchMaxCards: 3,
} as const;

/**
 * The prompt asks for the caps above; the validator rejects only when a field
 * overshoots by more than this factor. A title a few words too long must not
 * cost the user a retry after a paid call; a card twice the size is a real
 * failure to compress.
 */
export const TOUR_CAP_TOLERANCE = 1.5;

/** Hard limit for a field whose prompt cap is `cap`; see TOUR_CAP_TOLERANCE. */
export function toleratedCap(cap: number): number {
  return Math.floor(cap * TOUR_CAP_TOLERANCE);
}

/** JSON keys, quoting, escaping and brackets around one card's text. */
const CARD_JSON_OVERHEAD_CHARS = 200;

/**
 * Ceiling for one tour response: every text field of every card at its tolerated
 * size, plus one spare card, so the provider's output allowance never truncates
 * a tour the validator would have accepted.
 */
export const UNDERSTANDING_MAX_OUTPUT_CHARS =
  (TOUR_CARD_LIMITS.maxCards + 1) *
    (toleratedCap(TOUR_CARD_LIMITS.label) +
      toleratedCap(TOUR_CARD_LIMITS.title) +
      toleratedCap(TOUR_CARD_LIMITS.body) +
      (TOUR_CARD_LIMITS.points + 1) * (toleratedCap(TOUR_CARD_LIMITS.point) + 3) +
      toleratedCap(TOUR_CARD_LIMITS.notes) +
      toleratedCap(TOUR_CARD_LIMITS.say) +
      toleratedCap(TOUR_CARD_LIMITS.whyItMatters) +
      toleratedCap(TOUR_CARD_LIMITS.mermaidDiagram) +
      2 *
        (toleratedCap(TOUR_CARD_LIMITS.comparisonLabel) +
          toleratedCap(TOUR_CARD_LIMITS.comparisonText)) +
      TOUR_CARD_LIMITS.questions * (TOUR_CARD_LIMITS.question + 3) +
      toleratedCap(TOUR_CARD_LIMITS.source) +
      CARD_JSON_OVERHEAD_CHARS) +
  TOUR_CARD_LIMITS.omitted * (TOUR_CARD_LIMITS.omittedItem + 3);
