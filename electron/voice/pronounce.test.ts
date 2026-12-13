import { describe, expect, it } from 'vitest';
import { createPronouncer, numberWords, parseLexicon } from './pronounce.js';

// Lines copied from the real dictionary (lexicon-en-us.txt), in its format.
const LEXICON = [
  '# Lexicon: word(s) || space-separated phones',
  'the || ð ə',
  'render || ɹˈ ɛ n d ɚ',
  'talks || tˈ ɔː k s',
  'to || t uː',
  'main || mˈ eɪ n',
  'process || pɹˈ ɑː s ɛ s',
  'over || ˈ oʊ v ɚ',
  'on || ˈ ɔ n',
  'mac || mˈ æ k',
  'os || ˌ o ʊˈ ɛ s',
  'work || wˈ ɜː k',
  'tree || t ɹˈ iː',
  'trees || t ɹˈ iː z',
  'queue || k jˈ uː',
  'scope || s kˈ o ʊ p',
  'diff || dˈ ɪ f',
  'ore || ˈ oː ɹ',
  'purr || pˈ ɜː',
  'tea || tˈ iː',
  'coffee || kˈ ɔ f i',
  'and || æ n d',
  'two || t ˈuː',
  'for a while || f ɚ ɹ ə   wˈ a ɪ l',
].join('\n');

const pronounce = createPronouncer(LEXICON);

describe('parseLexicon', () => {
  it('keeps single words with their phones joined, and skips comments and phrases', () => {
    const entries = parseLexicon(LEXICON);
    expect(entries.get('render')).toBe('ɹˈɛndɚ');
    expect(entries.has('for a while')).toBe(false);
    expect(entries.has('# Lexicon: word(s)')).toBe(false);
  });
});

describe('createPronouncer', () => {
  it('reads dictionary words and keeps the punctuation the voice pauses on', () => {
    expect(pronounce('The main process talks.')).toEqual(['ðə mˈeɪn pɹˈɑːsɛs tˈɔːks.']);
  });

  it('says the words the dictionary lacks instead of skipping them', () => {
    expect(pronounce('Tea or coffee?')).toEqual(['tˈiː ˈoːɹ kˈɔfi?']);
  });

  it('adds regular endings to a known word, restoring a silent e', () => {
    expect(pronounce('diffs scoped queued renderer')).toEqual(['dˈɪfs skˈoʊpt kjˈuːd ɹˈɛndɚɹɚ']);
  });

  it('splits words run together and camelCase names into known words', () => {
    expect(pronounce('worktrees macOS')).toEqual(['wˈɜːktɹˌiːz mˈæk ˌoʊˈɛs']);
  });

  it('spells out short acronyms the dictionary does not know', () => {
    expect(pronounce('over IPC')).toEqual(['ˈoʊvɚ ˈaɪ pˈiː sˈiː']);
  });

  it('sounds out an unknown word rather than dropping it', () => {
    const [sentence] = pronounce('the zorblat');
    expect(sentence.startsWith('ðə ')).toBe(true);
    expect(sentence.length).toBeGreaterThan('ðə '.length + 3);
  });

  it('splits sentences and drops symbols the voice cannot say', () => {
    expect(pronounce('Tea (two). Coffee & tea!')).toEqual(['tˈiː tˈuː.', 'kˈɔfi ænd tˈiː!']);
  });

  it('reads words that name Object.prototype members like any other', () => {
    const [sentence] = pronounce('the constructor');
    expect(sentence.startsWith('ðə ')).toBe(true);
    expect(sentence.length).toBeGreaterThan('ðə '.length + 3);
  });

  it('returns nothing for text without words', () => {
    expect(pronounce('  ')).toEqual([]);
  });
});

describe('numberWords', () => {
  it('reads whole numbers as words', () => {
    expect(numberWords('7')).toBe('seven');
    expect(numberWords('42')).toBe('forty two');
    expect(numberWords('130')).toBe('one hundred thirty');
    expect(numberWords('2026')).toBe('two thousand twenty six');
  });

  it('reads long numbers and leading zeros digit by digit', () => {
    expect(numberWords('12345')).toBe('one two three four five');
    expect(numberWords('007')).toBe('zero zero seven');
  });
});
