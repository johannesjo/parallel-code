/**
 * Turns English text into the phonemes the voice speaks.
 *
 * The voice's own dictionary lookup skips every word it does not know without
 * a sound, and its dictionary lacks even "or" and "per" — so narration about
 * code would lose words like "renderer", "IPC" or "worktrees". Instead the
 * engine looks words up here and hands the voice phonemes directly: dictionary
 * words first, then word endings, joined words and acronyms, and finally a
 * rough sound-it-out, so no word is ever dropped.
 */

/** Phonemes of one word, stress marks included, as the dictionary writes them. */
type Phones = string;

/** Words the dictionary lacks or gets wrong, spelled the way they are said. */
const RESPELL: Readonly<Record<string, string>> = {
  or: 'ore',
  per: 'purr',
  async: 'a sink',
  stdin: 'standard in',
  stdout: 'standard out',
  stderr: 'standard error',
  stdio: 'standard I O',
  xterm: 'x term',
  iframe: 'i frame',
};

/** How each letter is said when an acronym is spelled out. */
const LETTER_NAMES: Readonly<Record<string, Phones>> = {
  a: 'ˈeɪ',
  b: 'bˈiː',
  c: 'sˈiː',
  d: 'dˈiː',
  e: 'ˈiː',
  f: 'ˈɛf',
  g: 'dʒˈiː',
  h: 'ˈeɪtʃ',
  i: 'ˈaɪ',
  j: 'dʒˈeɪ',
  k: 'kˈeɪ',
  l: 'ˈɛl',
  m: 'ˈɛm',
  n: 'ˈɛn',
  o: 'ˈoʊ',
  p: 'pˈiː',
  q: 'kjˈuː',
  r: 'ˈɑːɹ',
  s: 'ˈɛs',
  t: 'tˈiː',
  u: 'jˈuː',
  v: 'vˈiː',
  w: 'dˈʌbəljuː',
  x: 'ˈɛks',
  y: 'wˈaɪ',
  z: 'zˈiː',
};

/** Phoneme symbols that make a following "s" or "d" voiced (z, d) rather than s, t. */
const VOICED_END = /[bdgɡvðzʒmnŋlɹwjaeiouæɑɔəɛɪʊʌɚɜːᵻ]$/;

/** Builds a pronouncer from the dictionary file's text (`word || p h o n e s` lines). */
export function createPronouncer(lexiconText: string): (text: string) => string[] {
  const dictionary = parseLexicon(lexiconText);
  const word = createWordPronouncer((w) => dictionary.get(w));
  return (text) => splitSentences(text).map((sentence) => pronounceSentence(sentence, word));
}

/** Single-word entries only; the phrase entries ("for a while") never match a word. */
export function parseLexicon(text: string): Map<string, Phones> {
  const entries = new Map<string, Phones>();
  for (const line of text.split('\n')) {
    const at = line.indexOf(' || ');
    if (at <= 0 || line.startsWith('#')) continue;
    const word = line.slice(0, at);
    if (!word.includes(' '))
      entries.set(
        word,
        line
          .slice(at + 4)
          .replace(/ /g, '')
          .trim(),
      );
  }
  return entries;
}

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** Keeps the punctuation the voice pauses on; everything else becomes a word gap. */
function pronounceSentence(sentence: string, word: (raw: string) => Phones): string {
  const plain = sentence
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/&/g, ' and ')
    .replace(/%/g, ' percent ')
    .replace(/[–—]/g, ', ')
    .replace(/\d+/g, (n) => ` ${numberWords(n)} `)
    .replace(/[^A-Za-z',.!?;:\s]/g, ' ');
  return plain
    .replace(/[A-Za-z][A-Za-z']*/g, (m) => ` ${word(m)} `)
    .replace(/'/g, ' ')
    .replace(/\s+([,.!?;:])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The pronunciation of one word, never empty for a word with letters. */
export function createWordPronouncer(
  look: (word: string) => Phones | undefined,
): (raw: string) => Phones {
  const known = (w: string): Phones | undefined => {
    // Own keys only: a word such as "constructor" must not find Object.prototype members.
    const respelled = Object.prototype.hasOwnProperty.call(RESPELL, w) ? RESPELL[w] : undefined;
    return respelled === undefined ? look(w) : respelled.split(' ').map(word).join(' ');
  };
  const spell = (w: string): Phones => [...w.toLowerCase()].map((c) => LETTER_NAMES[c]).join(' ');
  function word(raw: string): Phones {
    const bare = raw.replace(/'$/, '').replace(/^'/, '');
    const acronym = /^([A-Z]{2,5})(s?)$/.exec(bare);
    if (acronym && !look(bare.toLowerCase())) return spell(acronym[1]) + (acronym[2] ? 'z' : '');
    const parts = bare.match(/[A-Z]?[a-z']+|[A-Z]+(?![a-z])/g) ?? [bare];
    if (parts.length > 1) return parts.map(word).join(' ');
    const w = bare.toLowerCase();
    return known(w) ?? withEnding(w, known) ?? joined(w, known) ?? soundOut(w);
  }
  return word;
}

type Ending = readonly [suffix: string, add: (stem: Phones) => Phones];

const ENDINGS: readonly Ending[] = [
  ["'s", (p) => p + (/[szʃʒ]$/.test(p) ? 'ɪz' : VOICED_END.test(p) ? 'z' : 's')],
  ['ers', (p) => p + (p.endsWith('ɚ') ? 'ɹɚz' : 'ɚz')],
  ['er', (p) => p + (p.endsWith('ɚ') ? 'ɹɚ' : 'ɚ')],
  ['ing', (p) => p + 'ɪŋ'],
  ['ed', (p) => p + (/[td]$/.test(p) ? 'ɪd' : VOICED_END.test(p) ? 'd' : 't')],
  ['es', (p) => p + 'ɪz'],
  ['s', (p) => p + (/[szʃʒ]$/.test(p) ? 'ɪz' : VOICED_END.test(p) ? 'z' : 's')],
  ['d', (p) => p + (VOICED_END.test(p) ? 'd' : 't')],
  ['ly', (p) => p + 'li'],
  ['able', (p) => p + 'əbəl'],
  ['ation', (p) => p.replace(/aɪz$/, 'ᵻz').replace(/eɪt$/, '') + 'eɪʃən'],
  ['ity', (p) => p + 'ᵻɾi'],
  ['ness', (p) => p + 'nəs'],
];

/** A known word plus a regular ending: queued, scoped, diffs, renderer, configurable. */
function withEnding(w: string, known: (w: string) => Phones | undefined): Phones | undefined {
  for (const [suffix, add] of ENDINGS) {
    if (!w.endsWith(suffix) || w.length - suffix.length < 2) continue;
    const stem = w.slice(0, -suffix.length);
    // The stem as written, with its silent e back (scop → scope), or with a doubled consonant undone.
    for (const candidate of [stem, `${stem}e`, stem.slice(0, -1)]) {
      const phones = known(candidate);
      if (phones) return add(phones);
    }
  }
  return undefined;
}

/** Two known words run together: worktree, worktrees, codebase. */
function joined(w: string, known: (w: string) => Phones | undefined): Phones | undefined {
  for (let i = 2; i <= w.length - 2; i++) {
    const first = known(w.slice(0, i));
    if (!first) continue;
    const rest = w.slice(i);
    const second = known(rest) ?? withEnding(rest, known);
    if (second) return first + second.replace(/ˈ/g, 'ˌ');
  }
  return undefined;
}

const LETTER_GROUPS: readonly (readonly [string, Phones])[] = [
  ['tion', 'ʃən'],
  ['th', 'θ'],
  ['sh', 'ʃ'],
  ['ch', 'tʃ'],
  ['ph', 'f'],
  ['ng', 'ŋ'],
  ['ck', 'k'],
  ['qu', 'kw'],
  ['ee', 'iː'],
  ['oo', 'uː'],
  ['ou', 'aʊ'],
  ['ai', 'eɪ'],
  ['ay', 'eɪ'],
  ['ea', 'iː'],
  ['er', 'ɚ'],
];
const LETTERS: Readonly<Record<string, Phones>> = {
  a: 'æ',
  c: 'k',
  e: 'ɛ',
  g: 'ɡ',
  i: 'ɪ',
  j: 'dʒ',
  o: 'ɑː',
  u: 'ʌ',
  x: 'ks',
  y: 'i',
};

/** Last resort for names and rare words: a plain reading, stressed on the first vowel. */
function soundOut(w: string): Phones {
  let phones = '';
  for (let i = 0; i < w.length; ) {
    const group = LETTER_GROUPS.find(([letters]) => w.startsWith(letters, i));
    if (group) {
      phones += group[1];
      i += group[0].length;
      continue;
    }
    const c = w[i];
    if (/[a-z]/.test(c)) phones += LETTERS[c] ?? c;
    i += 1;
  }
  return phones.replace(/[æɛɪɑʌiuɚeaoɔ]/, (v) => `ˈ${v}`);
}

const ONES = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

/** Whole numbers up to 9999 as words; longer runs digit by digit, as people read IDs. */
export function numberWords(digits: string): string {
  const n = Number(digits);
  if (digits.length > 4 || (digits.length > 1 && digits.startsWith('0'))) {
    return [...digits].map((d) => ONES[Number(d)]).join(' ');
  }
  return underTenThousand(n);
}

function underTenThousand(n: number): string {
  if (n < 20) return ONES[n];
  if (n < 100) return [TENS[Math.floor(n / 10)], n % 10 ? ONES[n % 10] : ''].join(' ').trim();
  if (n < 1000) {
    const rest = n % 100;
    return `${ONES[Math.floor(n / 100)]} hundred${rest ? ` ${underTenThousand(rest)}` : ''}`;
  }
  const rest = n % 1000;
  return `${ONES[Math.floor(n / 1000)]} thousand${rest ? ` ${underTenThousand(rest)}` : ''}`;
}
