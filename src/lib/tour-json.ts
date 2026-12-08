/**
 * Shared JSON reader for model responses that must contain exactly one object.
 * Used by change tours and understanding tours.
 */

const MALFORMED = 'The provider returned malformed tour JSON. Please retry the tour.';
const INCOMPLETE = 'The provider returned incomplete tour JSON. Please retry the tour.';
const AMBIGUOUS = 'The provider did not return a single complete tour. Please retry the tour.';

/** The required key as JSON writes it: `"key":`. */
function keyPattern(requiredKey: string): RegExp {
  return new RegExp(`"${requiredKey}"\\s*:`);
}

/** Whether the text at `index` opens an object with a quoted key. */
function opensJsonObject(text: string, index: number): boolean {
  const start = /\{\s*"/y;
  start.lastIndex = index;
  return start.test(text);
}

/**
 * Whether a fragment is JSON the caller asked for rather than prose or a code
 * snippet: a `{` followed by a quoted key, or the required key when one is given.
 */
function looksLikeJsonObject(fragment: string, requiredKey?: string): boolean {
  if (requiredKey) return keyPattern(requiredKey).test(fragment);
  return opensJsonObject(fragment, 0);
}

/**
 * `ends[i]` is the index just past the bracket that closes one already open
 * when a scan outside any string reaches `i`, or -1 when it never closes; the
 * object starting at a `{` at `i` ends at `ends[i + 1]`. Brackets inside
 * strings do not count.
 *
 * Scanning forward from every brace would be quadratic in text full of braces
 * that never close, so one pass from the end answers every brace at once.
 * Scans from two braces can disagree on which text is a string, as when a
 * stray quote sits between them, so the pass follows all three states a scan
 * can be in: outside a string, inside one, and just after a backslash in one.
 */
function objectEnds(text: string): Int32Array {
  const ends = new Int32Array(text.length + 1).fill(-1);
  // The same answer for a scan inside a string, or just after a backslash in
  // one, at the position after the current one.
  let inString = -1;
  let escaped = -1;
  for (let index = text.length - 1; index >= 0; index--) {
    const char = text[index];
    const next = ends[index + 1];
    let end = next;
    if (char === '}' || char === ']') end = index + 1;
    // A nested object or array closes first, and the scan goes on from there.
    else if (char === '{' || char === '[') end = next < 0 ? -1 : ends[next];
    else if (char === '"') end = inString;
    const stringEnd = char === '"' ? next : char === '\\' ? escaped : inString;
    escaped = inString;
    inString = stringEnd;
    ends[index] = end;
  }
  return ends;
}

function hasRequiredKey(candidate: object, requiredKey?: string): boolean {
  return requiredKey === undefined || requiredKey in candidate;
}

function collectObjects(text: string, requiredKey?: string): unknown[] {
  const ends = objectEnds(text);
  const key = requiredKey ? keyPattern(requiredKey) : null;
  const candidates: unknown[] = [];
  // After a brace that never closes, the rest of the text may be an object the
  // provider never finished. The required key there, outside every complete
  // object, says it is one.
  let unfinishedFrom = -1;
  const checkUnfinished = (to: number): void => {
    if (key && unfinishedFrom >= 0 && key.test(text.slice(unfinishedFrom, to)))
      throw new Error(INCOMPLETE);
  };
  for (let index = 0; index < text.length; index++) {
    if (text[index] !== '{') continue;
    const end = ends[index + 1];
    if (end < 0) {
      // Markdown and prose also contain braces. Only an unfinished JSON object
      // means the provider was cut off; the scan goes on past anything else.
      if (!key && opensJsonObject(text, index)) throw new Error(INCOMPLETE);
      if (unfinishedFrom < 0) unfinishedFrom = index;
      continue;
    }
    checkUnfinished(index);
    const fragment = text.slice(index, end);
    try {
      const candidate: unknown = JSON.parse(fragment);
      if (candidate && typeof candidate === 'object' && hasRequiredKey(candidate, requiredKey))
        candidates.push(candidate);
    } catch {
      if (looksLikeJsonObject(fragment, requiredKey)) throw new Error(MALFORMED);
    }
    if (unfinishedFrom >= 0) unfinishedFrom = end;
    index = end - 1;
  }
  checkUnfinished(text.length);
  return candidates;
}

/**
 * Accept prose/code fences around one JSON object, without repairing malformed
 * JSON or accidentally accepting only the first of several generated objects.
 *
 * @param requiredKey when given, only objects carrying this key count, so an
 * unrelated JSON object in the provider's commentary is ignored rather than
 * making the response ambiguous.
 */
export function readSingleJsonObject(text: string, requiredKey?: string): unknown {
  const trimmed = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    // Providers occasionally wrap otherwise valid JSON in commentary.
  }
  const candidates = collectObjects(trimmed, requiredKey);
  if (candidates.length !== 1) throw new Error(AMBIGUOUS);
  return candidates[0];
}
