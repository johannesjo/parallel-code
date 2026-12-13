/** A matched stretch of a string: start inclusive, end exclusive. */
export type MatchRange = readonly [start: number, end: number];

export interface PathMatch {
  path: string;
  /** The matched letters, in order, as indexes into `path`. */
  ranges: MatchRange[];
}

/**
 * Where `query` starts `text` or one of its words (right after a character in
 * `separators`), ignoring case; -1 when it starts none.
 */
export function wordStartIndex(text: string, query: string, separators: string): number {
  const haystack = text.toLocaleLowerCase();
  const needle = query.toLocaleLowerCase();
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1))
    if (at === 0 || separators.includes(haystack.charAt(at - 1))) return at;
  return -1;
}

// Scattered letters score per letter; the weights make a word start worth a short detour
// and a run of letters worth more than the same letters spread out.
const WORD_START = 8;
const CONTIGUOUS = 5;
const GAP_START = 3;
const GAP_EXTEND = 1;
const NONE = -1e6;
const SEPARATORS = '/-_.';

const isLower = (char: string) => char !== char.toUpperCase();

/** After a separator, or an upper-case letter after a lower-case one (a camelCase hump). */
function startsWord(text: string, lower: string, at: number): boolean {
  if (at === 0 || SEPARATORS.includes(lower.charAt(at - 1))) return true;
  return text[at] !== lower[at] && isLower(text.charAt(at - 1));
}

// Reused between paths: ranking runs on every keystroke over tens of thousands of paths,
// and a fresh table for each would leave the garbage collector most of the work.
let score = new Int32Array(256);
let from = new Int32Array(256);

/**
 * Best placement of each query letter: `score[i * n + j]` is the best score with letter
 * `i` at `j`, `from` where letter `i - 1` sat. Only spots holding the letter are visited,
 * and a running maximum over the previous letter's spots keeps each row to one pass.
 */
function fillTable(text: string, lower: string, needle: string): void {
  const n = text.length;
  if (score.length < needle.length * n) {
    score = new Int32Array(needle.length * n * 2);
    from = new Int32Array(needle.length * n * 2);
  }
  // Locals: the loop below is the hot path, and module bindings are slower to reach.
  const [scores, sources] = [score, from];
  scores.fill(NONE, 0, needle.length * n);
  for (let i = 0; i < needle.length; i++) {
    const letter = needle.charAt(i);
    const before = needle.charAt(i - 1);
    const above = (i - 1) * n;
    // Best previous spot k leaving a gap, as score + GAP_EXTEND * k so it ages with j.
    let best = NONE;
    let bestAt = -1;
    let k = i === 0 ? -1 : lower.indexOf(before);
    for (let j = lower.indexOf(letter, i); j !== -1; j = lower.indexOf(letter, j + 1)) {
      for (; k !== -1 && k < j - 1; k = lower.indexOf(before, k + 1)) {
        const aged = scores[above + k] + GAP_EXTEND * k;
        // Strictly better only, so ties keep the earlier spot.
        if (scores[above + k] > NONE && aged > best) {
          best = aged;
          bestAt = k;
        }
      }
      const run = i === 0 ? 0 : scores[above + j - 1] + CONTIGUOUS;
      const gapped = best - GAP_START - GAP_EXTEND * (j - 2);
      const runs = run > NONE / 2 && (best === NONE || run >= gapped);
      if (!runs && best === NONE) continue;
      scores[i * n + j] = (runs ? run : gapped) + 1 + (startsWord(text, lower, j) ? WORD_START : 0);
      sources[i * n + j] = runs ? j - 1 : bestAt;
    }
  }
}

/** Where the query's last letter sits in the best placement, or -1 if a letter is missing. */
function scatteredEnd(text: string, lower: string, needle: string): number {
  // A letter that grows when lower-cased (such as İ) would shift every index after it;
  // such rare paths still match as one run, just not by scattered letters.
  if (lower.length !== text.length) return -1;
  // Most paths lack a letter; finding out is cheap and skips the table.
  for (let i = 0, at = -1; i < needle.length; i++)
    if ((at = lower.indexOf(needle.charAt(i), at + 1)) === -1) return -1;
  fillTable(text, lower, needle);
  const last = (needle.length - 1) * text.length;
  const letter = needle.charAt(needle.length - 1);
  let end = -1;
  for (let j = lower.indexOf(letter); j !== -1; j = lower.indexOf(letter, j + 1))
    if (end === -1 || score[last + j] > score[last + end]) end = j;
  return end;
}

/** The query as one run: in the file name if it is there, else first in the path; -1 if neither. */
function runAt(lower: string, needle: string, nameStart: number): number {
  const inName = lower.indexOf(needle, nameStart);
  return inName === -1 ? lower.indexOf(needle) : inName;
}

// Each tier outranks any scattered score, which stays far below this.
const TIER = 1e7;

/** Higher ranks first: a name prefix, then in the name, then in the path, then scattered. */
function rankKey(path: string, needle: string): number {
  const lower = path.toLocaleLowerCase();
  const nameStart = lower.lastIndexOf('/') + 1;
  const at = runAt(lower, needle, nameStart);
  if (at !== -1) return at === nameStart ? 3 * TIER : at > nameStart ? 2 * TIER : TIER;
  const end = scatteredEnd(path, lower, needle);
  return end === -1 ? -Infinity : score[(needle.length - 1) * path.length + end];
}

/** The letters `rankKey` matched, merged into runs. */
function matchRanges(path: string, needle: string): MatchRange[] {
  const lower = path.toLocaleLowerCase();
  const at = runAt(lower, needle, lower.lastIndexOf('/') + 1);
  if (at !== -1) return [[at, at + needle.length]];
  const ranges: [number, number][] = [];
  const n = path.length;
  for (let i = needle.length - 1, j = scatteredEnd(path, lower, needle); i >= 0; i--) {
    const first = ranges[0];
    if (first && first[0] === j + 1) first[0] = j;
    else ranges.unshift([j, j + 1]);
    j = from[i * n + j];
  }
  return ranges;
}

/**
 * The best `limit` paths for `query`, ranked like an editor's quick open: file name
 * starting with it, then containing it, then the path containing it, then its letters
 * in order (word starts and runs first). Shorter paths break ties; no query keeps the
 * given order.
 */
export function rankPaths(paths: readonly string[], query: string, limit: number): PathMatch[] {
  if (!query) return paths.slice(0, limit).map((path) => ({ path, ranges: [] }));
  const needle = query.toLocaleLowerCase();
  const keys = new Float64Array(paths.length);
  // Negative when path `a` ranks first; equal keeps the given order.
  const order = (a: number, b: number) => keys[b] - keys[a] || paths[a].length - paths[b].length;
  // Only the best `limit` are kept in order, so most paths cost one comparison, not a sort.
  const top: number[] = [];
  for (let index = 0; index < paths.length; index++) {
    keys[index] = rankKey(paths[index], needle);
    const worst = top[limit - 1];
    if (keys[index] === -Infinity || (worst !== undefined && order(index, worst) >= 0)) continue;
    let at = top.length;
    while (at > 0 && order(index, top[at - 1]) < 0) at--;
    top.splice(at, 0, index);
    if (top.length > limit) top.pop();
  }
  // Highlighting waits until here, for the few paths that are shown.
  return top.map((index) => ({ path: paths[index], ranges: matchRanges(paths[index], needle) }));
}

/**
 * Splits `text` into matched and plain parts, for `text` found at `offset` in the string
 * the ranges index into, such as a file name within its path.
 */
export function highlightParts(
  text: string,
  ranges: readonly MatchRange[],
  offset: number,
): { text: string; hit: boolean }[] {
  const parts = [];
  let at = 0;
  for (const [start, end] of ranges) {
    const from = Math.max(start - offset, at);
    const to = Math.min(end - offset, text.length);
    if (to <= from) continue;
    if (from > at) parts.push({ text: text.slice(at, from), hit: false });
    parts.push({ text: text.slice(from, to), hit: true });
    at = to;
  }
  if (at < text.length || !parts.length) parts.push({ text: text.slice(at), hit: false });
  return parts;
}
